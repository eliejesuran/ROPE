/**
 * Établissement de session X3DH + Double Ratchet, réconcilié avec le serveur.
 *
 * Règle centrale : LE SERVEUR EST L'ARBITRE. Une session locale n'est utilisable
 * que si elle correspond à l'init que le serveur détient (même EK, bon rôle).
 * Toute autre situation — session absente, incomplète, sans rôle enregistré
 * (anciennes versions), ou init remplacée par le pair — reconstruit la session
 * à partir de ce que le serveur atteste.
 *
 * L'historique déchiffré (messageStore) n'est jamais touché.
 */
import * as SecureStore from 'expo-secure-store';
import { isTransient } from './api';
import { getJSON, setJSON } from './secureFiles';
import {
  prepareX3DHInitiator,
  x3dhResponder,
  getSessionRole,
  getConversationKey,
  hasDRState,
  wipeConversationCrypto,
  withConversationLock,
  isMissingLocalKeyError,
  getKnownPeerIk,
  setKnownPeerIk,
  retireSharedSecret,
} from './crypto';

export interface X3DHInitRecord {
  initiatorId: string;
  ikPub:       string;
  ekPub:       string;
  opkId:       number | null;
  spkId:       number | null;
}

export type SessionRoleName = 'initiator' | 'responder';

/** Sous-ensemble de l'API serveur utilisé par l'établissement de session. */
export interface KeysApi {
  /** null si aucune init n'existe. Lève en cas d'erreur réseau. */
  getX3DHInit(convId: string): Promise<X3DHInitRecord | null>;
  getBundle(userId: string): Promise<Parameters<typeof prepareX3DHInitiator>[1]>;
  postX3DHInit(
    convId: string,
    data: { ikPub: string; ekPub: string; opkId: number | null; spkId: number | null },
  ): Promise<unknown>;
  deleteX3DHInit(convId: string): Promise<unknown>;
}

/** Avec l'identité du contact, pour repérer un changement de téléphone. */
export interface SessionApi extends KeysApi {
  getIdentity(userId: string): Promise<{ ikPub: string }>;
}

const MAX_ATTEMPTS = 3;
const ALREADY_EXISTS = 'X3DH init already exists';

function errorMessage(err: unknown): string {
  return (err as Error)?.message ?? '';
}

async function hasCompleteLocalSession(convId: string): Promise<boolean> {
  return (await getConversationKey(convId)) !== null && (await hasDRState(convId));
}

/**
 * Garantit une session utilisable pour `convId` et renvoie le rôle de cet appareil.
 *
 * @param myIkPub clé d'identité publique locale (publiée dans l'init si on initie)
 */
export async function ensureSession(
  convId: string,
  selfId: string,
  peerId: string,
  myIkPub: string,
  keys: KeysApi,
): Promise<SessionRoleName> {
  // Sérialisé avec drEncrypt/drDecrypt de la même conversation : deux
  // établissements concurrents (ouverture + revérification) ou un déchiffrement
  // pendant une reconstruction corrompraient l'état du ratchet.
  return withConversationLock(convId, () => establish(convId, selfId, peerId, myIkPub, keys, 1));
}

async function establish(
  convId: string,
  selfId: string,
  peerId: string,
  myIkPub: string,
  keys: KeysApi,
  attempt: number,
): Promise<SessionRoleName> {
  const local    = await getSessionRole(convId);
  const complete = await hasCompleteLocalSession(convId);

  let serverInit: X3DHInitRecord | null;
  try {
    serverInit = await keys.getX3DHInit(convId);
  } catch (err) {
    // Hors ligne : une session locale complète reste utilisable
    if (local && complete) return local.role;
    throw err;
  }

  // Session locale confirmée par le serveur ? On la garde telle quelle.
  if (local && complete && serverInit && serverInit.ekPub === local.ekPub) {
    const iAmInitiator = serverInit.initiatorId === selfId;
    await retireSharedSecret(convId);
    if (local.role === 'initiator' && iAmInitiator)  return 'initiator';
    if (local.role === 'responder' && !iAmInitiator) return 'responder';
  }

  // Sinon : on repart de ce que le serveur atteste (l'historique reste en place).
  // Sauf l'identité du contact : le serveur n'en est pas l'arbitre. Elle reste
  // épinglée, même si la suite échoue, et une autre est toujours annoncée.
  const pinned = await getKnownPeerIk(convId);
  await wipeConversationCrypto(convId);
  if (pinned) await setKnownPeerIk(convId, pinned);
  const announce = async (ikPub: string) => {
    if (pinned && ikPub !== pinned) await setIdentityAlert(convId, true);
  };

  if (serverInit && serverInit.initiatorId !== selfId) {
    try {
      await announce(serverInit.ikPub);
      await x3dhResponder(convId, serverInit);
      return 'responder';
    } catch (err) {
      if (!isMissingLocalKeyError(err)) throw err;
      // Init irrécupérable : l'OPK ou la SPK qu'elle référence n'existe plus
      // sur cet appareil (réinstallation, compte reconnecté, init posée sur un
      // ancien bundle). On la retire pour que le pair reconstruise, puis on
      // initie nous-mêmes.
      await keys.deleteX3DHInit(convId);
    }
  } else if (serverInit) {
    // Notre propre init, dont le secret local a disparu : impossible à reprendre
    await keys.deleteX3DHInit(convId);
  }

  // Initiateur : préparer SANS persister, publier, puis persister seulement si accepté
  const bundle   = await keys.getBundle(peerId);
  const prepared = await prepareX3DHInitiator(convId, bundle);
  try {
    await keys.postX3DHInit(convId, {
      ikPub:  myIkPub,
      ekPub:  prepared.ekPub,
      opkId:  prepared.opkId,
      spkId:  prepared.spkId,
    });
  } catch (err) {
    // Échec transitoire (réseau, serveur) : rien n'a été persisté, on relancera
    if (errorMessage(err) !== ALREADY_EXISTS) throw err;
    // Course perdue : l'init gagnant fait foi, notre préparation est abandonnée
    if (attempt >= MAX_ATTEMPTS) throw new Error('X3DH : conflit d\'init non résolu');
    return establish(convId, selfId, peerId, myIkPub, keys, attempt + 1);
  }

  await announce(bundle.ikPub);
  await prepared.commit();
  return 'initiator';
}

// ── Ouverture : identité du contact, puis session ───────────────────────────
// Partagée par l'écran de conversation et la file d'envoi (outbox.ts).

const opening     = new Map<string, Promise<void>>();   // une seule à la fois par conversation
const confirmedAt = new Map<string, number>();          // dernière confirmation par le serveur

/**
 * Vérifie l'identité du contact et garantit une session utilisable. Hors ligne,
 * une session locale complète suffit ; sinon, lève l'erreur réseau.
 *
 * @param maxAgeMs une session confirmée depuis moins longtemps n'est pas revérifiée
 */
export function openSession(
  convId: string, selfId: string, peerId: string, keys: SessionApi, maxAgeMs = 0,
): Promise<void> {
  let run = opening.get(convId);
  if (!run) {
    run = open(convId, selfId, peerId, keys, maxAgeMs).finally(() => opening.delete(convId));
    opening.set(convId, run);
  }
  return run;
}

async function open(
  convId: string, selfId: string, peerId: string, keys: SessionApi, maxAgeMs: number,
): Promise<void> {
  const complete = await hasCompleteLocalSession(convId);
  if (complete && Date.now() - (confirmedAt.get(convId) ?? 0) < maxAgeMs) return;

  // Une identité changée (réinstallation, autre téléphone) ne se resynchronise
  // jamais : la session est démontée et refaite. L'historique reste.
  try {
    const { ikPub: peerIk } = await keys.getIdentity(peerId);
    const known = await getKnownPeerIk(convId);
    if (known && known !== peerIk) {
      console.warn('[X3DH] Peer identity changed — resetting session');
      await setIdentityAlert(convId, true);   // d'abord : l'alerte ne doit pas se perdre
      await wipeConversationCrypto(convId);
    }
    // Confiance au premier usage ; la session qui suit doit venir de cette identité
    if (known !== peerIk) await setKnownPeerIk(convId, peerIk);
  } catch (err) {
    if (isTransient(err)) {
      if (complete) return;   // hors ligne : inutile d'attendre une seconde requête
      throw err;
    }
    // Contact sans clés publiées : ensureSession tranche
  }

  let reached = false;
  const myIkPub = (await SecureStore.getItemAsync('ik_pub'))!;
  await ensureSession(convId, selfId, peerId, myIkPub, {
    ...keys,
    getX3DHInit: async id => {
      const init = await keys.getX3DHInit(id);
      reached = true;
      return init;
    },
  });
  if (reached) confirmedAt.set(convId, Date.now());
}

// Le changement peut être découvert par la file d'envoi, conversation fermée :
// l'alerte est gardée jusqu'à ce qu'elle ait été affichée.
const ALERTS_FILE = 'identity_alerts';

export async function hasIdentityAlert(convId: string): Promise<boolean> {
  return (await getJSON<Record<string, true>>(ALERTS_FILE))?.[convId] === true;
}

export async function setIdentityAlert(convId: string, on: boolean): Promise<void> {
  const alerts = (await getJSON<Record<string, true>>(ALERTS_FILE)) ?? {};
  if (on === (alerts[convId] === true)) return;
  if (on) alerts[convId] = true;
  else delete alerts[convId];
  await setJSON(ALERTS_FILE, alerts);
}
