/**
 * Dernière liste de conversations connue, gardée chiffrée sur ce téléphone :
 * sans réseau, l'app s'ouvre quand même sur les conversations.
 */
import { getJSON, setJSON } from './secureFiles';

const FILE = 'conversations';

export async function getCachedConversations<T>(userId: string): Promise<T[]> {
  const cache = await getJSON<{ userId: string; list: T[] }>(FILE);
  return cache?.userId === userId ? cache.list : [];
}

export async function cacheConversations(
  userId: string,
  list: Array<{ last_ciphertext?: string | null }>,
): Promise<void> {
  await setJSON(FILE, { userId, list: list.map(c => ({ ...c, last_ciphertext: null })) });
}
