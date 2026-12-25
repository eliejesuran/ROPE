/**
 * File d'envoi : un message écrit part, tout de suite ou au retour du réseau.
 *
 * Il est gardé chiffré sur ce téléphone jusqu'à ce que le serveur l'ait
 * confirmé, même si la conversation ou l'app est fermée entre-temps. Trois règles :
 *   • une réponse perdue ne crée pas de doublon : chaque message porte un
 *     identifiant tiré ici, et le serveur reconnaît un renvoi ;
 *   • une clé Double Ratchet sert une fois : le message est chiffré au moment de
 *     partir, et ce qui est chiffré est gardé et renvoyé tel quel. Il n'est
 *     rechiffré que si la session a été reconstruite entre-temps ;
 *   • si l'identité du contact a changé depuis l'écriture, rien ne part tout
 *     seul : c'est à l'utilisateur de décider.
 *
 * Un message de groupe suit le même chemin, par un autre transport (en bas) :
 * chiffré pour chaque membre, et refait si le groupe a changé entre-temps.
 */
import { AppState } from 'react-native';
import * as Crypto from 'expo-crypto';
import { api, isTransient } from './api';
import { createCatchUp } from './catchUp';
import { onConnectionChange } from './connection';
import { drCanSend, drEncrypt, getKnownPeerIk, getSessionRole } from './crypto';
import { sealForGroup, type Recipient } from './groupCrypto';
import { allGroups, infoSent, loadGroups, refreshMembers } from './groupStore';
import { mediaPath, removeMedia } from './mediaFiles';
import { setPlaintext } from './messageStore';
import { getJSON, onWipe, setJSON } from './secureFiles';
import { openSession } from './session';

export interface OutgoingPayload {
  ciphertext:    string;
  iv:            string;
  ratchetHeader: string;
  session:       string;   // clé éphémère de la session qui a chiffré
}

export interface Outgoing {
  id:        string;           // identifiant d'envoi (client_id du serveur)
  convId:    string;           // conversation, ou groupe
  contactId: string;           // vide dans un groupe
  group?:    boolean;
  silent?:   boolean;          // nom du groupe, description : rien à montrer
  senderId:  string;
  text:      string;           // contenu encodé (content.ts)
  mediaId?:  string;           // photo ou vocal, chiffré sur ce téléphone (mediaFiles.ts)
  uploaded?: boolean;          // le serveur a le fichier, le message peut partir
  expiresIn: number | null;    // compté par le serveur, à partir de l'envoi réel
  createdAt: string;
  peerIk:    string | null;    // identité du contact quand le message a été écrit
  payload?:  OutgoingPayload;
  refused?:  string;           // motif : n'est plus retenté tout seul
}

/** Ce que le serveur a attribué au message. */
export interface SentInfo { id: string; sentAt: string; expiresAt: string | null }

export interface OutboxEvent {
  pending: Outgoing[];
  sent?:   Outgoing & { result: SentInfo };
}

/** Le chemin d'un message, de ce téléphone au serveur. */
export interface Transport {
  /** Session vérifiée auprès du serveur, établie au besoin. */
  openSession(item: Outgoing): Promise<void>;
  canSend(convId: string):     Promise<boolean>;
  /** Clé éphémère de la session en cours : change si elle est reconstruite. */
  sessionId(convId: string):   Promise<string | null>;
  peerIk(convId: string):      Promise<string | null>;
  encrypt(convId: string, text: string, item: Outgoing): Promise<{ ciphertext: string; iv: string; header: unknown }>;
  /** Envoie la photo ou le vocal. Refait sans doublon après une réponse perdue. */
  upload(item: Outgoing):      Promise<void>;
  send(item: Outgoing, payload: OutgoingPayload): Promise<SentInfo>;
}

export interface OutboxDeps extends Transport {
  load():                      Promise<Outgoing[] | null>;
  save(items: Outgoing[]):     Promise<void>;
  newId():                     string;
  /** Messages de groupe. `refresh` : relit la liste des membres. */
  group?:                      Transport & { refresh(item: Outgoing): Promise<void> };
  /** Message abandonné : sa photo ou son vocal quitte le téléphone. */
  discard(item: Outgoing):     void;
  /** Range le texte dans l'historique : il ne pourra jamais être redéchiffré. */
  store(item: Outgoing, result: SentInfo): Promise<void>;
}

export const IDENTITY_CHANGED =
  'L\'identité de votre contact a changé depuis que vous avez écrit ce message. Renvoyez-le si vous êtes sûr de votre contact.';

const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 15000];
const GROUP_CHANGES_MAX = 3;   // membres ajoutés ou retirés pendant l'envoi

const statusOf = (err: unknown): number | undefined => (err as { status?: number })?.status;

/** Refus du serveur, dit simplement. */
function refusalText(err: unknown, group?: boolean): string {
  switch (statusOf(err)) {
    case 403: return group ? 'Vous ne faites plus partie de ce groupe.' : 'Ce contact ne peut pas recevoir ce message.';
    case 413: return 'Ce message est trop long.';
    default:  return 'Le serveur a refusé ce message.';
  }
}

export function createOutbox(deps: OutboxDeps) {
  let items: Outgoing[] = [];
  let loading: Promise<void> | null = null;
  let self: string | null = null;                 // compte connecté
  let adding: Promise<unknown> = Promise.resolve();
  let localFailures = 0;                          // passes ratées de suite, hors réseau
  const listeners = new Map<string, Set<(e: OutboxEvent) => void>>();

  const find    = (id: string) => items.find(i => i.id === id);
  const pending = (convId: string) => items.filter(i => i.convId === convId && i.senderId === self && !i.silent);
  const route   = (item: Outgoing): Transport => (item.group && deps.group) || deps;

  function emit(convId: string, sent?: OutboxEvent['sent']): void {
    const event = { pending: pending(convId), sent };
    for (const l of [...(listeners.get(convId) ?? [])]) l(event);
  }

  function load(): Promise<void> {
    loading ??= deps.load().then(stored => { items = [...(stored ?? []), ...items]; });
    return loading;
  }

  async function update(id: string, change: Partial<Outgoing>): Promise<void> {
    items = items.map(i => (i.id === id ? { ...i, ...change } : i));
    await deps.save(items);
  }

  // Une passe : tout ce qui attend, dans l'ordre d'écriture. Une panne de réseau
  // l'arrête (catchUp la relance) ; un problème propre à une conversation ne
  // bloque que celle-ci.
  async function pass(): Promise<void> {
    await load();
    const stuck = new Set<string>();
    let localError: unknown;
    for (;;) {
      const item = items.find(i => i.senderId === self && !i.refused && !stuck.has(i.convId));
      if (!item) break;
      try {
        if (!(await deliver(item))) stuck.add(item.convId);
      } catch (err) {
        if (isTransient(err) || statusOf(err) === 401) throw err;
        stuck.add(item.convId);
        // Un refus du serveur pendant l'ouverture de session (contact sans clés)
        // ne se règle pas en insistant ; une erreur locale, si
        if (statusOf(err) === undefined) localError = err;
        console.warn('[Outbox] Conversation en attente :', (err as Error).message);
      }
    }
    if (localError) throw localError;
    localFailures = 0;
  }

  /** Faux si la conversation ne peut pas encore envoyer. */
  async function deliver(item: Outgoing): Promise<boolean> {
    if (!item.group || !deps.group) return transmit(item);
    for (let changes = 0; ; changes++) {
      try {
        return await transmit(item);
      } catch (err) {
        const status = statusOf(err);
        if (status !== 409 && status !== 403) throw err;
        if (status === 403 || changes >= GROUP_CHANGES_MAX) {
          await refuse(item.id, refusalText(err, true));
          return true;
        }
      }
      // Un membre de plus, de moins, ou qui a changé de téléphone : rechiffrer
      try {
        await deps.group.refresh(item);
      } catch (err) {
        if (statusOf(err) !== 403) throw err;
        await refuse(item.id, refusalText(err, true));
        return true;
      }
      if (!find(item.id)) return true;
      await update(item.id, { payload: undefined });
      item = find(item.id)!;
    }
  }

  async function transmit(item: Outgoing, reuploading = false): Promise<boolean> {
    const { id, convId } = item;
    const via = route(item);
    await via.openSession(item);

    const peerIk = await via.peerIk(convId);
    if (item.peerIk && peerIk && peerIk !== item.peerIk) {
      await refuse(id, IDENTITY_CHANGED);
      return true;
    }

    // Le fichier d'abord : le message ne doit jamais arriver sans sa photo
    if (item.mediaId && !item.uploaded) {
      if (!(await via.canSend(convId))) return false;
      try {
        await via.upload(item);
      } catch (err) {
        if (!find(id)) return true;
        if (isTransient(err) || statusOf(err) === 401 || statusOf(err) === undefined) throw err;
        await refuse(id, (err as Error).message);
        return true;
      }
      if (!find(id)) return true;
      await update(id, { uploaded: true });
    }

    const session = await via.sessionId(convId);
    let payload = item.payload;
    if (!payload || payload.session !== session) {
      // Répondant sans chaîne d'envoi : le premier message du contact l'ouvrira
      if (!session || !(await via.canSend(convId))) return false;
      const { ciphertext, iv, header } = await via.encrypt(convId, item.text, item);
      if ((await via.sessionId(convId)) !== session) throw new Error('session remplacée pendant le chiffrement');
      payload = { ciphertext, iv, ratchetHeader: JSON.stringify(header), session };
      if (!find(id)) return true;
      await update(id, { payload });
    }

    let result: SentInfo;
    try {
      result = await via.send(item, payload);
    } catch (err) {
      if (statusOf(err) === 410 && item.mediaId && !reuploading) {
        // Resté trop longtemps en attente, le fichier a été purgé du serveur
        await update(id, { uploaded: false });
        const again = find(id);
        return again ? transmit(again, true) : true;
      }
      if (!find(id)) return true;   // vu entre-temps sur le serveur, ou effacé
      if (isTransient(err) || statusOf(err) === 401 || statusOf(err) === undefined) throw err;
      if (item.group && (statusOf(err) === 409 || statusOf(err) === 403)) throw err;   // deliver
      await refuse(id, refusalText(err));
      return true;
    }
    await confirm(id, result);
    return true;
  }

  async function refuse(id: string, reason: string): Promise<void> {
    const item = find(id);
    if (!item) return;
    if (item.silent) {          // rien à l'écran pour le dire, ni pour insister
      items = items.filter(i => i.id !== id);
      await deps.save(items);
      return;
    }
    await update(id, { refused: reason, payload: undefined });
    emit(item.convId);
  }

  /** Le serveur a le message : il quitte la file pour l'historique. */
  async function confirm(id: string, result: SentInfo): Promise<void> {
    const item = find(id);
    if (!item) return;
    // L'historique d'abord : si l'app est tuée entre les deux, le message sera
    // renvoyé, reconnu par le serveur, et rangé de nouveau à l'identique
    await deps.store(item, result);
    if (!find(id)) return;
    items = items.filter(i => i.id !== id);
    emit(item.convId, item.silent ? undefined : { ...item, result });
    await deps.save(items);
  }

  // Sans réseau, on insiste tant que l'app est ouverte. Une erreur locale (clés
  // du contact invalides…) s'arrête après 3 essais : chacun lui coûte une clé à
  // usage unique. Le prochain signal (premier plan, nouveau message) réessaiera.
  const queue = createCatchUp(
    pass,
    err => isTransient(err) || (statusOf(err) === undefined && ++localFailures <= 3),
    RETRY_DELAYS_MS,
  );

  return {
    /** Compte connecté : reprend ce qui attendait. */
    start(userId: string): void { self = userId; queue.request(); },
    /** Déconnexion : la file reste sur le téléphone, rien ne part. */
    stop(): void { self = null; },
    /** Relance maintenant (retour du réseau, session devenue utilisable). */
    kick(): void { queue.request(); },

    /** Ajoute un message, déjà affichable quand la promesse se résout. */
    add(message: {
      convId: string; contactId: string; text: string; expiresIn: number | null; mediaId?: string;
      group?: boolean; silent?: boolean;
    }): Promise<void> {
      const senderId = self;
      // L'un après l'autre : deux messages rapprochés gardent leur ordre
      const run = adding.then(async () => {
        if (!senderId) return;
        await load();
        const peerIk = await deps.peerIk(message.convId);
        items = [...items, {
          ...message, id: deps.newId(), senderId, peerIk, createdAt: new Date().toISOString(),
        }];
        emit(message.convId);
        await deps.save(items).finally(() => { queue.request(); });
      });
      adding = run.catch(() => {});
      return run;
    },

    async pending(convId: string): Promise<Outgoing[]> {
      await load();
      return pending(convId);
    },

    subscribe(convId: string, listener: (e: OutboxEvent) => void): () => void {
      const set = listeners.get(convId) ?? new Set();
      listeners.set(convId, set.add(listener));
      return () => { set.delete(listener); };
    },

    /**
     * Un de mes messages, lu sur le serveur : s'il attendait encore ici, c'est
     * que la réponse s'est perdue. Rend son texte, ou null s'il est inconnu.
     */
    async recognise(msg: {
      id: string; client_id?: string | null; iv: string; sent_at: string; expires_at?: string | null;
    }): Promise<string | null> {
      await load();
      const item = items.find(i => i.id === msg.client_id || i.payload?.iv === msg.iv);
      if (!item) return null;
      await confirm(item.id, { id: msg.id, sentAt: msg.sent_at, expiresAt: msg.expires_at ?? null });
      return item.text;
    },

    /**
     * L'utilisateur insiste : le message repart, pour l'identité actuelle. Sous
     * un nouvel identifiant : c'est un nouvel envoi, pas le renvoi du premier.
     */
    async retry(id: string): Promise<void> {
      const item = find(id);
      if (!item?.refused) return;
      const peerIk = await deps.peerIk(item.convId);
      await update(id, { id: deps.newId(), refused: undefined, peerIk });
      emit(item.convId);
      queue.request();
    },

    async remove(id: string): Promise<void> {
      const item = find(id);
      if (!item) return;
      items = items.filter(i => i.id !== id);
      emit(item.convId);
      deps.discard(item);
      await deps.save(items);
    },

    async removeConversation(convId: string): Promise<void> {
      await load();
      items = items.filter(i => i.convId !== convId);
      emit(convId);
      await deps.save(items);
    },

    /** Données locales effacées : la mémoire suit le disque. */
    reset(): void {
      const convs = new Set(items.map(i => i.convId));
      items = [];
      loading = Promise.resolve();
      for (const c of convs) emit(c);
    },
  };
}

// ── File de l'app ───────────────────────────────────────────────────────────

const FILE = 'outbox';
/** Une session vérifiée récemment n'est pas revérifiée à chaque message. */
const SESSION_MAX_AGE_MS = 10 * 60 * 1000;

const membersToReach = (i: { convId: string; senderId: string }): Recipient[] =>
  (allGroups()[i.convId]?.members ?? [])
    .flatMap(({ id, ik, joinedAt }) => (id !== i.senderId && ik ? [{ id, ik, joinedAt }] : []));

/** Change dès qu'un membre arrive, part ou change de téléphone. */
const membersMark = (groupId: string): string =>
  [allGroups()[groupId]?.version, ...(allGroups()[groupId]?.members ?? []).map(m => `${m.id}:${m.ik}`).sort()].join(' ');

export const outbox = createOutbox({
  load:        () => getJSON<Outgoing[]>(FILE),
  save:        items => setJSON(FILE, items),
  newId:       () => Crypto.randomUUID(),
  openSession: i => openSession(i.convId, i.senderId, i.contactId, api.keys, SESSION_MAX_AGE_MS),
  canSend:     drCanSend,
  sessionId:   async convId => (await getSessionRole(convId))?.ekPub ?? null,
  peerIk:      getKnownPeerIk,
  encrypt:     drEncrypt,
  upload:      i => api.media.upload(i.mediaId!, i.convId, mediaPath(i.convId, i.mediaId!)),
  discard:     i => { if (i.mediaId) removeMedia(i.convId, i.mediaId); },
  send:        (i, p) => api.messages.send(i.convId, p.ciphertext, p.iv, p.ratchetHeader, i.expiresIn, i.id, i.mediaId),
  store:       (i, r) => (i.silent
    ? infoSent(i, r)
    : setPlaintext(i.convId, r.id, i.text, r.expiresAt, { senderId: i.senderId, sentAt: r.sentAt })),
  group: {
    openSession: loadGroups,
    canSend:     async () => true,
    sessionId:   async groupId => membersMark(groupId),
    peerIk:      async () => null,          // un changement est dit dans la conversation, sans bloquer
    encrypt:     async (groupId, text, i) => {
      const version = allGroups()[groupId]?.version;      // lue avec les membres, à qui elle correspond
      const { ciphertext, iv, envelopes } = await sealForGroup(
        groupId, i.id, text, membersToReach(i), async ids => (await api.groups.bundles(groupId, ids)).bundles);
      return { ciphertext, iv, header: { version, envelopes } };
    },
    upload:      i => api.media.upload(i.mediaId!, i.convId, mediaPath(i.convId, i.mediaId!), true),
    send:        (i, p) => api.groups.send(i.convId, {
      ...JSON.parse(p.ratchetHeader), id: i.id, ciphertext: p.ciphertext, iv: p.iv,
      expiresIn: i.expiresIn, mediaId: i.mediaId, silent: i.silent,
    }),
    refresh:     i => refreshMembers(i.convId, i.senderId),
  },
});

onWipe(() => outbox.reset());
onConnectionChange(offline => { if (!offline) outbox.kick(); });
AppState.addEventListener('change', state => { if (state === 'active') outbox.kick(); });
