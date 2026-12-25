/**
 * Groupes : ce que l'on y fait, et ce que l'on en reçoit.
 *
 * Le nom et les descriptions partent par la file d'envoi, comme un message, mais
 * silencieux : ni bulle, ni notification, ni non-lu chez les autres.
 */
import { api, type GroupMessage } from './api';
import { cleanLabel, decodeContent, decodeGroupInfo, encodeGroupInfo, summary, TAG_MAX, type GroupInfo } from './content';
import { getContactBook } from './contactBook';
import { openFromGroup, UnknownIdentity } from './groupCrypto';
import {
  addNote, allGroups, applyInfo, cleanName, forgetGroup, identitiesOf, loadGroups, markLeft,
  markMissing, memberLabel, mergeServerGroup, NOTE, personOf, refreshMembers, updateGroup,
} from './groupStore';
import { deleteConversationStore, getHistory, getPlaintext, setPlaintext, type HistoryMessage } from './messageStore';
import { outbox } from './outbox';
import type { Preview } from './inbox';

export const GROUP_MAX = 30;                 // comme le serveur, soi compris

// ── Liste des groupes ───────────────────────────────────────────────────────

/** Une ligne de la liste des conversations. Le nom et les membres : groupStore. */
export interface GroupRow {
  conversation_id: string;
  group: true;
  muted: boolean;
  unread_count: number;
  waiting_count: number;
  last_message_at: string | null;
}

/** Groupes du compte, d'après le serveur, plus ceux que l'on a quittés sans les effacer. */
export async function syncGroups(selfId: string): Promise<GroupRow[]> {
  await loadGroups();
  const since = Date.now();
  let served;
  try {
    served = (await api.groups.list()).groups;
  } catch (err: any) {
    if (err.status === 404) return [];       // serveur d'avant les groupes
    throw err;
  }
  for (const g of served) await mergeServerGroup(selfId, g, since);
  await markMissing(served.map(g => g.id), since);
  for (const g of served) await informNewcomers(g.id, selfId);
  const left = Object.values(allGroups()).filter(g => g.left);
  return [
    ...served.map((g): GroupRow => ({
      conversation_id: g.id, group: true, muted: g.muted,
      unread_count: g.unread_count, waiting_count: g.waiting_count, last_message_at: g.last_message_at,
    })),
    ...await Promise.all(left.map(async (g): Promise<GroupRow> => ({
      conversation_id: g.id, group: true, muted: false, unread_count: 0, waiting_count: 0,
      last_message_at: (await getHistory(g.id)).at(-1)?.sent_at ?? null,
    }))),
  ];
}

// ── Nom et descriptions ─────────────────────────────────────────────────────

const sendInfo = (convId: string, info: GroupInfo): Promise<void> =>
  outbox.add({ convId, contactId: '', group: true, silent: true, text: encodeGroupInfo(info), expiresIn: null });

const tagsOf = (id: string): Record<string, string> =>
  Object.fromEntries(Object.entries(allGroups()[id]?.tags ?? {}).filter(([, t]) => t.text).map(([who, t]) => [who, t.text]));

/** Laisse à celui qui a ajouté quelqu'un le temps de lui donner le nom du groupe. */
const OTHERS_TURN_MS = 60 * 1000;

/**
 * Un nouveau venu, ou un membre qui a changé de téléphone, ne connaît ni le nom
 * du groupe ni les descriptions : un administrateur les lui envoie. Tout le
 * groupe reçoit ce rappel, chacun n'en prend que ce qu'il ignorait.
 */
async function informNewcomers(id: string, selfId: string, now = false): Promise<void> {
  const group = allGroups()[id];
  if (!group?.admin || !group.name || group.left) return;
  const waiting = group.members.filter(m =>
    m.id !== selfId && m.ik && group.informed[m.id] !== m.ik
    && (now || Date.now() - Date.parse(m.joinedAt) > OTHERS_TURN_MS));
  if (waiting.length === 0) return;
  await updateGroup(id, g => ({
    informed: { ...g.informed, ...Object.fromEntries(waiting.map(m => [m.id, m.ik!])) },
  }));
  await sendInfo(id, { name: group.name, at: group.nameAt ?? undefined, tags: tagsOf(id) });
}

/** Nom du groupe : visible ici tout de suite, chez les autres à l'envoi. */
export async function renameGroup(id: string, name: string): Promise<void> {
  const clean = cleanName(name);
  if (!clean || clean === allGroups()[id]?.name) return;
  await updateGroup(id, () => ({ name: clean }));
  await sendInfo(id, { name: clean, tags: tagsOf(id) });
}

/** Description que l'on se donne dans ce groupe. Vide : plus de description. */
export async function setMyTag(id: string, selfId: string, text: string): Promise<void> {
  const clean = cleanLabel(text, TAG_MAX);
  if (clean === (allGroups()[id]?.tags[selfId]?.text ?? '')) return;
  await updateGroup(id, g => ({
    tags: { ...g.tags, [selfId]: { text: clean, at: g.tags[selfId]?.at ?? '' } },
  }));
  await sendInfo(id, { tag: clean });
}

// ── Membres ─────────────────────────────────────────────────────────────────

/** `id` : gardé par l'écran, pour que réessayer après une coupure ne crée pas deux groupes. */
export async function createGroup(
  id: string, selfId: string, name: string, memberIds: string[], tag = '',
): Promise<void> {
  const since = Date.now();
  await loadGroups();
  const isNew = !allGroups()[id];
  await mergeServerGroup(selfId, (await api.groups.create(id, memberIds)).group, since, 'Vous avez créé le groupe.');
  if (isNew) await updateGroup(id, g => ({ informed: identitiesOf(g, new Date().toISOString()) }));
  await renameGroup(id, name);
  if (tag) await setMyTag(id, selfId, tag);
}

export async function addMembers(id: string, selfId: string, memberIds: string[]): Promise<void> {
  const since = Date.now();
  await mergeServerGroup(selfId, (await api.groups.add(id, memberIds)).group, since);
  await informNewcomers(id, selfId, true);
}

export async function removeMember(id: string, selfId: string, memberId: string): Promise<void> {
  await api.groups.remove(id, memberId);
  await refreshMembers(id, selfId);
}

export async function setAdmin(id: string, selfId: string, memberId: string, admin: boolean): Promise<void> {
  const since = Date.now();
  await mergeServerGroup(selfId, (await api.groups.setAdmin(id, memberId, admin)).group, since);
}

/** Ni notification ni pastille pour ce groupe. Le serveur doit le savoir : c'est lui qui notifie. */
export async function setMuted(id: string, muted: boolean): Promise<void> {
  await api.groups.setMuted(id, muted);
  await updateGroup(id, () => ({ muted }));
}

/** Réglage de ce téléphone : une photo ne se télécharge que si on la touche. */
export const setAutoPhotos = (id: string, autoPhotos: boolean): Promise<void> =>
  updateGroup(id, () => ({ autoPhotos }));

/** Quitte le groupe. L'historique reste lisible, jusqu'à `deleteGroup`. */
export async function leaveGroup(id: string, selfId: string): Promise<void> {
  try {
    await api.groups.remove(id, selfId);
  } catch (err: any) {
    if (err.status !== 403) throw err;       // déjà parti, ou exclu
  }
  await outbox.removeConversation(id);
  await markLeft(id, 'Vous avez quitté le groupe.');
}

/** Efface de ce téléphone un groupe que l'on a quitté. */
export async function deleteGroup(id: string): Promise<void> {
  await outbox.removeConversation(id);
  await deleteConversationStore(id);
  await forgetGroup(id);
}

// ── Messages reçus ──────────────────────────────────────────────────────────

const PAGE = 50;            // comme le serveur
const MAX_PAGES = 100;
const turns = new Map<string, Promise<unknown>>();

/**
 * Range ce qui attend sur le serveur, du plus ancien au plus récent.
 *
 * `reading` : la conversation est à l'écran, tout ce qui est rangé est lu. Sinon,
 * seules les informations silencieuses le sont ; le reste demeure « non lu ».
 * Une passe à la fois par groupe : une clé ne sert qu'une fois. Rend vrai s'il y
 * a du nouveau à afficher.
 */
export function receiveGroup(id: string, selfId: string, reading: boolean): Promise<boolean> {
  const run = (turns.get(id) ?? Promise.resolve()).then(() => receive(id, selfId, reading));
  turns.set(id, run.catch(() => {}));
  return run;
}

async function receive(id: string, selfId: string, reading: boolean): Promise<boolean> {
  await loadGroups();
  if (allGroups()[id]?.left) return false;
  const pass = { refreshed: false };
  let news = false;
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { messages } = await api.groups.pending(id, after);
    const done: string[] = [];
    for (const m of messages) {
      const result = await take(id, m, selfId, pass);
      news ||= result === 'shown';
      if (result === 'unreadable') {
        // Un essai de plus attend l'ouverture de la conversation, puis c'est dit une fois
        if (!reading && !m.silent) continue;
        if (!m.silent) {
          const author = memberLabel(allGroups()[id], m.sender_id, await getContactBook());
          await addNote(id, `Un message de ${author} n'a pas pu être lu sur ce téléphone.`, m.sent_at, m.id);
          news = true;
        }
      }
      if (reading || m.silent) done.push(m.id);
    }
    if (done.length) await api.groups.markRead(id, done);
    if (messages.length < PAGE) break;
    after = messages[messages.length - 1].id;
  }
  return news;
}

async function take(
  id: string, m: GroupMessage, selfId: string, pass: { refreshed: boolean },
): Promise<'known' | 'shown' | 'hidden' | 'unreadable'> {
  if (await getPlaintext(id, m.id) !== null) return 'known';
  const open = () => openFromGroup(id, m, ik => isIdentityOf(id, m.sender_id, ik, pass.refreshed));
  let text: string;
  try {
    text = await open().catch(async err => {
      if (!(err instanceof UnknownIdentity) || pass.refreshed) throw err;
      pass.refreshed = true;                 // notre liste des membres est peut-être en retard
      await refreshMembers(id, selfId);
      return open();
    });
  } catch (err: any) {
    if (err.status !== undefined || err.transient) throw err;       // le serveur, pas le message
    console.warn('[Groupe] Message illisible :', err.message);
    return 'unreadable';
  }
  const info = decodeGroupInfo(text);
  if (info) {
    const note = await applyInfo(id, m.sender_id, m.sent_at, info, selfId);
    if (note) await addNote(id, note, m.sent_at, m.id);
    else await setPlaintext(id, m.id, text);           // sans auteur ni date : connu, pas affiché
    return note ? 'shown' : 'hidden';
  }
  await setPlaintext(id, m.id, text, m.expires_at, { senderId: m.sender_id, sentAt: m.sent_at });
  return 'shown';
}

/** Un auteur dont on ne sait rien (arrivé et reparti en notre absence) est accepté, une fois la liste relue. */
function isIdentityOf(id: string, senderId: string, ik: string, refreshed: boolean): boolean {
  const group = allGroups()[id];
  if (!group || senderId === NOTE) return false;
  if (!personOf(group, senderId)) return refreshed;
  return group.former[senderId]?.ik === ik || group.members.some(m => m.id === senderId && m.ik === ik);
}

// ── Aperçu dans la liste ────────────────────────────────────────────────────

const passes = new Map<string, string>();    // groupe → état du serveur déjà rapatrié

/** Range les messages d'un groupe fermé, s'il y en a de nouveaux. Ils restent non lus. */
export async function receiveUnreadGroup(row: GroupRow, selfId: string): Promise<boolean> {
  const state = `${row.last_message_at} ${row.waiting_count}`;
  if (!row.waiting_count || passes.get(row.conversation_id) === state) return false;
  await receiveGroup(row.conversation_id, selfId, false);
  passes.set(row.conversation_id, state);
  return true;
}

/** Le début du dernier message, avec son auteur. `waiting` : écrit ici, pas encore parti. */
export function previewOfGroup(
  row: GroupRow, history: HistoryMessage[], selfId: string, nameOf: (id: string) => string, waiting?: { text: string },
): Preview {
  const last = waiting
    ? { sender_id: selfId, plaintext: waiting.text, expires_at: null }
    : history[history.length - 1];
  const received = passes.get(row.conversation_id) === `${row.last_message_at} ${row.waiting_count}`;
  if (!waiting && row.unread_count > 0 && !received) return { text: 'Nouveau message', until: null };
  if (!last) return { text: ' ', until: null };
  const line = summary(decodeContent(last.plaintext)).replace(/\s+/g, ' ').trim().slice(0, 200);
  if (last.sender_id === NOTE) return { text: line, until: null };
  return { text: `${last.sender_id === selfId ? 'Vous' : nameOf(last.sender_id)} : ${line}`, until: last.expires_at };
}
