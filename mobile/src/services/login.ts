/**
 * Connexion, et à qui appartient ce que garde ce téléphone.
 *
 * Un autre compte n'hérite jamais des clés ni des messages du précédent. Mais
 * rien n'est effacé avant que le serveur n'ait accepté le code : un numéro mal
 * tapé, ou un curieux, ne doit pas pouvoir détruire l'historique.
 */
import * as FileSystem from 'expo-file-system/legacy';
import * as SecureStore from 'expo-secure-store';
import { api } from './api';
import { getOrCreateDeviceKeypair, prepareIdentity, wipeAllCryptoState } from './crypto';
import { wipeMessageStore } from './messageStore';

// Même forme que sur le serveur, quelle que soit la saisie (« +32 475… », « 0032475… »)
function normalisePhone(phone: string): string {
  const stripped = phone.replace(/[\s\-.()]/g, '');
  return stripped.startsWith('00') ? `+${stripped.slice(2)}` : stripped;
}

export async function logIn(phone: string, code: string) {
  const me    = normalisePhone(phone);
  const owner = await SecureStore.getItemAsync('state_owner_phone');
  const fresh = owner !== null && owner !== me ? await prepareIdentity() : null;
  const { publicKey } = fresh ?? await getOrCreateDeviceKeypair();

  const { token, user } = await api.auth.verifyOtp(phone, code, publicKey);

  if (fresh) {
    await wipeAllCryptoState();
    await wipeMessageStore();
    await fresh.save();
  }
  await SecureStore.setItemAsync('state_owner_phone', me);
  await SecureStore.setItemAsync('auth_token', token);
  await SecureStore.setItemAsync('user_data', JSON.stringify(user));
  return { user, publicKey };
}

const INSTALLED = 'installed';
const DATA_DIRS = ['securefiles', 'msgstore', 'media'];

/**
 * Une app fraîchement installée demande un code, même si le trousseau du
 * téléphone, qu'iOS garde après une suppression, contient encore une session.
 *
 * Une app mise à jour depuis une version sans cette marque a déjà des fichiers :
 * elle n'est pas neuve, rien n'est effacé. Dans le doute (disque illisible), non plus.
 */
export async function forgetPreviousInstall(): Promise<void> {
  try {
    const files = await FileSystem.readDirectoryAsync(FileSystem.documentDirectory!);
    if (files.includes(INSTALLED)) return;
    if (!DATA_DIRS.some(d => files.includes(d))) {
      for (const key of ['auth_token', 'user_data', 'push_token']) await SecureStore.deleteItemAsync(key);
      await wipeAllCryptoState();
      await wipeMessageStore();
    }
    await FileSystem.writeAsStringAsync(`${FileSystem.documentDirectory}${INSTALLED}`, '1');
  } catch (err: any) {
    console.warn('[Auth] Installation non vérifiée :', err.message);
  }
}
