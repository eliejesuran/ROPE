/**
 * Entretien de la session, à chaque lancement de l'app. Le jeton vaut 30 jours :
 * sans renouvellement, l'app se déconnecterait d'elle-même. Et comme on ne se
 * reconnecte plus, c'est ici, et plus à la connexion, que les clés publiées
 * sont renouvelées.
 */
import * as SecureStore from 'expo-secure-store';
import { api } from './api';
import {
  generateOneTimePreKeys, getOrCreateDeviceKeypair, getOrCreateSignedPreKey, rotateSignedPreKey,
} from './crypto';

const SPK_MAX_AGE_DAYS = 7;
const OPK_MIN = 5;
const OPK_BATCH = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

export async function renewToken(): Promise<void> {
  const before = await SecureStore.getItemAsync('auth_token');
  if (!before) return;
  const { token } = await api.auth.refresh();
  // Déconnexion pendant la demande : ne pas rouvrir la session
  if (await SecureStore.getItemAsync('auth_token') === before) {
    await SecureStore.setItemAsync('auth_token', token);
  }
}

/** Recomplète les clés à usage unique et change la clé signée chaque semaine. */
export async function renewKeys(userId: string): Promise<void> {
  const { publicKey: ikPub } = await getOrCreateDeviceKeypair();
  // Compte ouvert depuis sur un autre téléphone : publier nos clés lui
  // reprendrait le compte et casserait ses conversations. Aucune clé publiée
  // (envoi coupé à la connexion) : les publier maintenant.
  const published = await api.keys.getIdentity(userId).then(
    r => r.ikPub,
    err => { if (err.status === 404) return null; throw err; },
  );
  if (published !== null && published !== ikPub) return;

  const status = await api.keys.getStatus();
  const ageDays = status.spkCreatedAt
    ? (Date.now() - new Date(status.spkCreatedAt).getTime()) / DAY_MS
    : 0;
  const rotate = ageDays >= SPK_MAX_AGE_DAYS;
  const refill = status.opkCount < OPK_MIN;
  if (!rotate && !refill) return;

  // Une rotation dont l'envoi a échoué est renvoyée telle quelle. En refaire une
  // à chaque lancement effacerait la clé que le serveur distribue encore.
  const current = await getOrCreateSignedPreKey();
  const spk = rotate && current.spkId === status.spkId ? await rotateSignedPreKey() : current;
  await api.keys.uploadBundle({
    ikPub,
    ikSigningPub: spk.ikSigningPub,
    spkPub: spk.spkPub,
    spkSig: spk.spkSig,
    spkId: spk.spkId,
    oneTimePreKeys: refill ? await generateOneTimePreKeys(OPK_BATCH) : [],
  });
}

let last = 0;

/** À appeler quand la session vient d'être ouverte : rien à entretenir avant demain. */
export function upkeepDone(): void {
  last = Date.now();
}

/**
 * Lancement ou retour dans l'app : une fois par jour au plus. Un échec (pas de
 * réseau) est sans conséquence, le prochain retour réessaie.
 */
export async function upkeep(userId: string): Promise<void> {
  if (Date.now() - last < DAY_MS) return;
  last = Date.now();
  try {
    await renewToken();
    await renewKeys(userId);
  } catch (err: any) {
    last = 0;
    console.warn('[Upkeep]', err.message);
  }
}
