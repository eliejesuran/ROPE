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
import {
  prepareX3DHInitiator,
  x3dhResponder,
  getSessionRole,
  getConversationKey,
  hasDRState,
  wipeConversationCrypto,
  withConversationLock,
  isMissingLocalKeyError,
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
    if (local.role === 'initiator' && iAmInitiator)  return 'initiator';
    if (local.role === 'responder' && !iAmInitiator) return 'responder';
  }

  // Sinon : on repart de ce que le serveur atteste (l'historique reste en place)
  await wipeConversationCrypto(convId);

  if (serverInit && serverInit.initiatorId !== selfId) {
    try {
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

  await prepared.commit();
  return 'initiator';
}
