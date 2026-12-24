/**
 * Liste des conversations : demandée au serveur, et gardée chiffrée sur ce
 * téléphone pour que l'app s'ouvre dessus sans réseau. La pastille de l'icône
 * suit chaque mise à jour.
 */
import { api } from './api';
import { getJSON, setJSON } from './secureFiles';
import { setBadge } from './unread';

const FILE = 'conversations';

interface Listed {
  conversation_id: string;
  last_ciphertext?: string | null;
  unread_count?: number;       // absent si le serveur n'est pas à jour
}

export async function getCachedConversations<T>(userId: string): Promise<T[]> {
  const cache = await getJSON<{ userId: string; list: T[] }>(FILE);
  return cache?.userId === userId ? cache.list : [];
}

export async function cacheConversations(userId: string, list: Listed[]): Promise<void> {
  await setJSON(FILE, { userId, list: list.map(c => ({ ...c, last_ciphertext: null })) });
}

// La liste et une conversation ouverte la demandent chacune de leur côté : une
// réponse partie plus tôt et arrivée plus tard ne remplace pas la plus récente
let latest = 0;

/** `reading` : conversation affichée, lue même si le serveur ne le sait pas encore. */
export async function refreshConversations<T extends Listed>(userId: string, reading?: string): Promise<T[]> {
  const turn = ++latest;
  const conversations = (await api.contacts.conversations()).conversations
    .map(c => (c.conversation_id === reading ? { ...c, unread_count: 0 } : c));
  if (turn === latest) {
    setBadge(conversations.reduce((sum, c) => sum + (c.unread_count ?? 0), 0));
    cacheConversations(userId, conversations).catch(() => {});
  }
  return conversations;
}

/** Session fermée : plus de pastille, même si une réponse arrive encore. */
export function clearBadge(): void {
  latest++;
  setBadge(0);
}

/** Conversation visée par une notification : connue ici, sinon sur le serveur. */
export async function findConversation<T extends Listed>(userId: string, id: string): Promise<T | undefined> {
  const isIt = (c: T) => c.conversation_id === id;
  return (await getCachedConversations<T>(userId)).find(isIt)
    ?? (await refreshConversations<T>(userId)).find(isIt);
}
