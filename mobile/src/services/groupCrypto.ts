/**
 * Chiffrement des messages de groupe.
 *
 * Le contenu est chiffré une seule fois, avec une clé tirée au hasard. Cette clé
 * part ensuite à chaque membre dans une « enveloppe » que lui seul peut ouvrir :
 * une session de groupe à sens unique, propre à chaque couple (crypto.ts). Une
 * clé d'enveloppe sert une fois, comme dans une conversation à deux.
 *
 * L'enveloppe dit aussi de quel message elle est la clé (groupe, identifiant,
 * empreinte du contenu) : un membre de mèche avec le serveur ne peut ni la
 * recoller sur un autre texte, ni la rejouer ailleurs.
 */
import * as Crypto from 'expo-crypto';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { aesGcmDecryptString, aesGcmEncryptString, b64ToU8, uint8ArrayToBase64 } from './aes';
import {
  forgetChain, openFromChain, openSendingChain, sealWithChain, withConversationLock,
  type DRHeader, type GroupInit, type KeyBundle, type SendingChain,
} from './crypto';
import { deleteJSON, getJSON, setJSON } from './secureFiles';

/** Un membre n'est plus là, ou a changé de téléphone : à refaire avec la liste à jour. */
export class GroupChanged extends Error {
  readonly status = 409;       // comme la réponse du serveur dans le même cas
  constructor() { super('Le groupe a changé'); }
}

/** `joinedAt` : parti puis revenu, un membre a effacé ses sessions, il lui en faut de neuves. */
export interface Recipient { id: string; ik: string; joinedAt: string }

/** Ce que le serveur remet à un membre. `data` est opaque pour lui. */
export interface SealedEnvelope { to: string; ik: string; data: string }

interface Envelope { i: GroupInit; h: DRHeader; c: string; v: string }

interface GroupKeys {
  out: Record<string, { ik: string; joinedAt: string; since: number; chain: SendingChain }>;   // par membre
  in:  Record<string, string[]>;               // sessions reçues, par membre
}

// Le contact garde de quoi lire 50 messages dans le désordre (MAX_SKIP) : une
// session plus courte reste lisible même s'il en a manqué, bloqué ou perdu
const CHAIN_MAX = 45;
const CHAIN_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const RECEIVED_KEPT = 3;

const fileOf = (groupId: string) => `groupkeys_${groupId}`;
const loadKeys = async (groupId: string): Promise<GroupKeys> =>
  (await getJSON<GroupKeys>(fileOf(groupId))) ?? { out: {}, in: {} };

const fingerprint = (ciphertext: string, iv: string): string =>
  uint8ArrayToBase64(sha256(utf8ToBytes(`${iv}.${ciphertext}`)));

/**
 * Chiffre un message pour tous les autres membres. `fetchBundles` donne les clés
 * publiques de ceux à qui l'on n'a pas encore de session, ou plus.
 */
export function sealForGroup(
  groupId: string, messageId: string, text: string, recipients: Recipient[],
  fetchBundles: (userIds: string[]) => Promise<Array<KeyBundle & { userId: string }>>,
): Promise<{ ciphertext: string; iv: string; envelopes: SealedEnvelope[] }> {
  return withConversationLock(groupId, async () => {
    const keys = await loadKeys(groupId);
    const usable = ({ id, ik, joinedAt }: Recipient) => {
      const out = keys.out[id];
      return out?.ik === ik && out.joinedAt === joinedAt && out.chain.n < CHAIN_MAX && Date.now() - out.since < CHAIN_MAX_AGE_MS;
    };
    const missing = recipients.filter(r => !usable(r));
    const bundles = missing.length ? await fetchBundles(missing.map(r => r.id)) : [];
    for (const { id, ik, joinedAt } of missing) {
      const bundle = bundles.find(b => b.userId === id);
      if (bundle?.ikPub !== ik) throw new GroupChanged();
      keys.out[id] = { ik, joinedAt, since: Date.now(), chain: await openSendingChain(bundle) };
    }

    const key = await Crypto.getRandomBytesAsync(32);
    const { ciphertext, iv } = await aesGcmEncryptString(key, text);
    const secret = JSON.stringify({
      k: uint8ArrayToBase64(key), h: fingerprint(ciphertext, iv), g: groupId, m: messageId,
    });
    const envelopes: SealedEnvelope[] = [];
    const out: GroupKeys['out'] = {};           // un membre parti n'y est plus
    for (const { id, ik } of recipients) {
      const { chain, header, ...sealed } = await sealWithChain(keys.out[id].chain, secret);
      out[id] = { ...keys.out[id], chain };
      const envelope: Envelope = { i: chain.init, h: header, c: sealed.ciphertext, v: sealed.iv };
      envelopes.push({ to: id, ik, data: JSON.stringify(envelope) });
    }
    await setJSON(fileOf(groupId), { ...keys, out });
    return { ciphertext, iv, envelopes };
  });
}

/**
 * Déchiffre un message reçu, une seule fois. `trusted` dit si une identité est
 * bien celle de l'expéditeur annoncé par le serveur. Lève s'il est illisible.
 */
export async function openFromGroup(
  groupId: string,
  msg: { id: string; sender_id: string; ciphertext: string; iv: string; envelope: string },
  trusted: (ik: string) => boolean,
): Promise<string> {
  const { i: init, h: header, c, v } = JSON.parse(msg.envelope) as Envelope;
  if (!trusted(init.ik)) throw new UnknownIdentity();
  return withConversationLock(groupId, async () => {
    // Nom de fichier : l'empreinte de la clé éphémère désigne la session
    const session = `g-${groupId}-${msg.sender_id}-${bytesToHex(sha256(utf8ToBytes(init.ek))).slice(0, 16)}`;
    const secret = JSON.parse(await openFromChain(session, init, header, c, v));
    await keepRecent(groupId, msg.sender_id, session);
    if (secret.g !== groupId || secret.m !== msg.id || secret.h !== fingerprint(msg.ciphertext, msg.iv)) {
      throw new Error('enveloppe d\'un autre message');
    }
    return aesGcmDecryptString(b64ToU8(secret.k), msg.ciphertext, msg.iv);
  });
}

/** L'identité annoncée n'est pas celle que l'on connaît : la liste des membres est peut-être en retard. */
export class UnknownIdentity extends Error {
  constructor() { super('identité inattendue'); }
}

/** Les dernières sessions de chaque membre suffisent : les plus vieilles ne serviront plus. */
async function keepRecent(groupId: string, senderId: string, session: string): Promise<void> {
  const keys = await loadKeys(groupId);
  const sessions = keys.in[senderId] ?? [];
  if (sessions[sessions.length - 1] === session) return;
  const next = [...sessions.filter(s => s !== session), session];
  for (const old of next.splice(0, Math.max(0, next.length - RECEIVED_KEPT))) await forgetChain(old);
  keys.in[senderId] = next;
  await setJSON(fileOf(groupId), keys);
}

/** Groupe quitté : ses clés ne serviront plus. */
export function forgetGroupKeys(groupId: string): Promise<void> {
  return withConversationLock(groupId, async () => {
    const keys = await loadKeys(groupId);
    for (const session of Object.values(keys.in).flat()) await forgetChain(session);
    await deleteJSON(fileOf(groupId));
  });
}
