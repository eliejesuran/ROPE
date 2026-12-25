/**
 * Liste des conversations et des groupes : demandée au serveur, et gardée
 * chiffrée sur ce téléphone pour que l'app s'ouvre dessus sans réseau. La
 * pastille de l'icône suit chaque mise à jour.
 */
import { api } from './api';
import { syncGroups, type GroupRow } from './groups';
import { allGroups, loadGroups } from './groupStore';
import { getJSON, onWipe, setJSON } from './secureFiles';
import { setBadge } from './unread';

const FILE = 'conversations';

interface Listed {
  conversation_id: string;
  last_ciphertext?: string | null;
  last_message_at?: string | null;
  unread_count?: number;       // absent si le serveur n'est pas à jour
  marked_unread?: boolean;     // marquée non lue à la main
  group?: boolean;             // un groupe (groups.ts)
  muted?: boolean;             // groupe en silencieux
}

// ── Marquées non lues à la main ─────────────────────────────────────────────
// Un pense-bête de l'utilisateur, gardé sur ce téléphone : le serveur n'en sait
// rien. La marque part quand la conversation est ouverte.

const MARKS_FILE = 'unread_marks';
let marks: Promise<Set<string>> | null = null;
let shown: Listed[] = [];                        // dernière liste connue, pour la pastille
onWipe(() => { marks = null; shown = []; });

const loadMarks = () => (marks ??= getJSON<string[]>(MARKS_FILE).then(ids => new Set(ids ?? [])));

async function withMarks<T extends Listed>(list: T[]): Promise<T[]> {
  const ids = await loadMarks();
  return list.map(c => ({ ...c, marked_unread: ids.has(c.conversation_id) }));
}

/** Une conversation marquée à la main compte pour un message, un groupe en silencieux pour aucun. */
const badgeOf = (list: Listed[]): number =>
  list.reduce((sum, c) => sum + ((!c.muted && c.unread_count) || (c.marked_unread ? 1 : 0)), 0);

export async function markUnread(convId: string, on: boolean): Promise<void> {
  const ids = await loadMarks();
  if (ids.has(convId) === on) return;
  if (on) ids.add(convId);
  else ids.delete(convId);
  shown = await withMarks(shown);
  if (shown.length) setBadge(badgeOf(shown));
  await setJSON(MARKS_FILE, [...ids]);
}

export async function getCachedConversations<T extends Listed>(userId: string): Promise<T[]> {
  const cache = await getJSON<{ userId: string; list: T[] }>(FILE);
  await loadGroups();                            // leurs noms ne sont pas dans la liste
  const list = cache?.userId === userId
    ? await withMarks(cache.list.filter(c => !c.group || allGroups()[c.conversation_id])) : [];
  if (!shown.length) shown = list;
  return list;
}

export async function cacheConversations(userId: string, list: Listed[]): Promise<void> {
  await setJSON(FILE, { userId, list: list.map(c => ({ ...c, last_ciphertext: null })) });
}

// La liste et une conversation ouverte la demandent chacune de leur côté : une
// réponse partie plus tôt et arrivée plus tard ne remplace pas la plus récente
let latest = 0;

/** Du plus récent au plus ancien ; sans message, à la fin (comme le serveur). */
const byLastMessage = (a: Listed, b: Listed): number =>
  (b.last_message_at ? Date.parse(b.last_message_at) : 0) - (a.last_message_at ? Date.parse(a.last_message_at) : 0);

/** `reading` : conversation affichée, lue même si le serveur ne le sait pas encore. */
export async function refreshConversations<T extends Listed>(userId: string, reading?: string): Promise<T[]> {
  const turn = ++latest;
  const [{ conversations: pairs }, groups] = await Promise.all([api.contacts.conversations(), syncGroups(userId)]);
  const listed: T[] = [...pairs, ...groups as Array<GroupRow & T>];
  const conversations = await withMarks<T>(listed.sort(byLastMessage)
    .map(c => (c.conversation_id === reading ? { ...c, unread_count: 0 } : c)));
  if (turn === latest) {
    shown = conversations;
    setBadge(badgeOf(conversations));
    cacheConversations(userId, conversations).catch(() => {});
  }
  return conversations;
}

/** Session fermée : plus de pastille, même si une réponse arrive encore. */
export function clearBadge(): void {
  latest++;
  shown = [];
  setBadge(0);
}

/** Conversation visée par une notification : connue ici, sinon sur le serveur. */
export async function findConversation<T extends Listed>(userId: string, id: string): Promise<T | undefined> {
  const isIt = (c: T) => c.conversation_id === id;
  return (await getCachedConversations<T>(userId)).find(isIt)
    ?? (await refreshConversations<T>(userId)).find(isIt);
}
