/**
 * Photos et messages vocaux, sur ce téléphone.
 *
 * Chaque fichier est chiffré (AES-256-GCM) avec une clé à lui, tirée au hasard.
 * La clé voyage dans le message, donc de bout en bout, et reste dans
 * messageStore, lui-même chiffré. C'est la même copie chiffrée qui part au
 * serveur et qui est gardée ici : aucun contenu lisible n'est écrit sur le
 * disque, et un message effacé rend son fichier illisible.
 *
 * Disposition : IV (12 octets) ‖ contenu chiffré ‖ étiquette GCM (16 octets)
 *
 * @noble/ciphers et pas node-forge (aes.ts) : même algorithme, mais node-forge
 * est bien trop lent pour des centaines de ko.
 */
import { gcm } from '@noble/ciphers/aes';
import * as Crypto from 'expo-crypto';
import { File } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';
import { b64ToU8, concatU8, IV_SIZE, uint8ArrayToBase64 } from './aes';
import type { MediaRef } from './content';

const DIR = `${FileSystem.documentDirectory}media/`;
const dirOf = (convId: string) => `${DIR}${convId}/`;

/** Copie chiffrée d'un fichier, sur ce téléphone. */
export const mediaPath = (convId: string, id: string) => `${dirOf(convId)}${id}`;

export async function hasMedia(convId: string, id: string): Promise<boolean> {
  return (await FileSystem.getInfoAsync(mediaPath(convId, id))).exists;
}

export async function makeMediaDir(convId: string): Promise<void> {
  await FileSystem.makeDirectoryAsync(dirOf(convId), { intermediates: true }).catch(() => {});
}

/** Chiffre un fichier du téléphone et range la copie. L'original est à effacer par l'appelant. */
export async function sealFile(convId: string, uri: string): Promise<MediaRef> {
  const bytes  = await new File(uri).bytes();
  const key    = await Crypto.getRandomBytesAsync(32);
  const iv     = await Crypto.getRandomBytesAsync(IV_SIZE);
  const sealed = concatU8(iv, gcm(key, iv).encrypt(bytes));
  const id     = Crypto.randomUUID();
  await makeMediaDir(convId);
  new File(mediaPath(convId, id)).write(sealed);
  return { id, key: uint8ArrayToBase64(key), size: sealed.length };
}

/** Contenu lisible d'une copie chiffrée. Lève une erreur si elle est abîmée ou falsifiée. */
export async function openFile(uri: string, ref: MediaRef): Promise<Uint8Array> {
  const sealed = await new File(uri).bytes();
  return gcm(b64ToU8(ref.key), sealed.subarray(0, IV_SIZE)).decrypt(sealed.subarray(IV_SIZE));
}

export async function removeMedia(convId: string, id: string): Promise<void> {
  await FileSystem.deleteAsync(mediaPath(convId, id), { idempotent: true }).catch(() => {});
}

export async function removeConversationMedia(convId: string): Promise<void> {
  await FileSystem.deleteAsync(dirOf(convId), { idempotent: true }).catch(() => {});
}

// ── Copies lisibles ─────────────────────────────────────────────────────────
// Le sélecteur de photos, l'enregistreur et le lecteur audio passent par des
// fichiers en clair, dans le cache de l'app. Effacés dès qu'ils ont servi, et au
// démarrage si l'app a été fermée au milieu.

const CLEAR_DIR = `${FileSystem.cacheDirectory}clair/`;
const NATIVE_DIRS = ['ImagePicker/', 'ImageManipulator/', 'ExpoAudio/', 'Audio/'];

/** Écrit une copie lisible, à effacer avec `forgetFile` dès qu'elle a servi. */
export async function writeClear(name: string, bytes: Uint8Array): Promise<string> {
  await FileSystem.makeDirectoryAsync(CLEAR_DIR, { intermediates: true }).catch(() => {});
  const uri = `${CLEAR_DIR}${name}`;
  new File(uri).write(bytes);
  return uri;
}

export async function forgetFile(uri: string): Promise<void> {
  await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
}

export async function sweepClearFiles(): Promise<void> {
  for (const uri of [CLEAR_DIR, ...NATIVE_DIRS.map(d => `${FileSystem.cacheDirectory}${d}`)]) await forgetFile(uri);
}

/** Tout effacer : suppression du compte, ou autre compte sur ce téléphone. */
export async function wipeMediaFiles(): Promise<void> {
  await FileSystem.deleteAsync(DIR, { idempotent: true }).catch(() => {});
  await sweepClearFiles();
}
