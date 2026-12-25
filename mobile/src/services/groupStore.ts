/**
 * Ce que ce téléphone sait de ses groupes.
 *
 * Le serveur donne la liste des membres et les administrateurs. Le nom du groupe
 * et les descriptions viennent des membres, chiffrés. Le reste (photos à la
 * demande, ce qui a changé et quand) n'existe qu'ici.
 *
 * Fichier chiffré (secureFiles.ts), effacé avec le reste à la suppression du
 * compte. Un groupe quitté y reste, en lecture seule, jusqu'à ce qu'on l'efface.
 */
import * as Crypto from 'expo-crypto';
import { api, type ServerGroup } from './api';
import { contactLabel } from './contact';
import { getContactBook, type ContactBook } from './contactBook';
import { cleanLabel, decodeGroupInfo, GROUP_NAME_MAX, type GroupInfo } from './content';
import { forgetGroupKeys } from './groupCrypto';
import { setPlaintext } from './messageStore';
import { getJSON, onWipe, setJSON } from './secureFiles';

export interface Person { name: string | null; last4: string; ik: string | null }
export interface Member extends Person { id: string; admin: boolean; joinedAt: string }

export interface Group {
  id: string;
  version: number;
  name: string | null;                       // null : pas encore reçu
  nameAt: string | null;
  members: Member[];                         // moi compris
  former: Record<string, Person>;            // partis, ou d'avant un changement de téléphone
  tags: Record<string, { text: string; at: string }>;
  colors: Record<string, number>;            // rang dans theme.people, gardé pour toujours
  informed: Record<string, string>;          // membre → identité à qui le nom a été donné
  admin: boolean;
  muted: boolean;
  autoPhotos: boolean;                       // faux : une photo ne vient que si on la touche
  left: boolean;
}

/** Auteur des lignes écrites par l'app (« Paul a rejoint le groupe »). Aucun compte ne porte ce nom. */
export const NOTE = 'note';

const FILE = 'groups';
let groups: Readonly<Record<string, Group>> = {};
let loading: Promise<void> | null = null;
const seenAt = new Map<string, number>();    // dernière nouvelle sûre : membre, ou parti
const listeners = new Set<() => void>();

onWipe(() => {
  groups = {};
  loading = Promise.resolve();
  seenAt.clear();
  changed();
});

function changed(): void {
  for (const l of [...listeners]) l();
}

export function loadGroups(): Promise<void> {
  loading ??= getJSON<Record<string, Group>>(FILE).then(stored => {
    groups = { ...stored, ...groups };
    changed();
  });
  return loading;
}

/** État courant, remplacé à chaque changement : se compare par référence. */
export const allGroups = (): Readonly<Record<string, Group>> => groups;

export function subscribeGroups(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

async function save(group: Group): Promise<void> {
  groups = { ...groups, [group.id]: group };
  changed();
  await setJSON(FILE, groups);
}

/** Change un groupe connu. La mémoire suit tout de suite, le disque ensuite. */
export async function updateGroup(id: string, change: (g: Group) => Partial<Group>): Promise<void> {
  await loadGroups();
  const current = groups[id];
  if (current) await save({ ...current, ...change(current) });
}

export async function forgetGroup(id: string): Promise<void> {
  await loadGroups();
  const { [id]: _, ...rest } = groups;
  groups = rest;
  changed();
  await setJSON(FILE, groups);
}

// ── Noms ────────────────────────────────────────────────────────────────────

export function personLabel(id: string, person: Person | undefined, book?: ContactBook | null): string {
  if (!person) return book?.nicknames[id] ?? book?.matches.find(m => m.id === id)?.name ?? 'Ancien membre';
  return contactLabel({ contact_id: id, display_name: person.name, phone_last4: person.last4 }, book);
}

export const personOf = (group: Group, id: string): Person | undefined =>
  group.members.find(m => m.id === id) ?? group.former[id];

/** Nom d'un membre, présent ou parti. */
export const memberLabel = (group: Group, id: string, book?: ContactBook | null): string =>
  personLabel(id, personOf(group, id), book);

/** Nom du groupe ; tant qu'il n'est pas connu, celui de ses membres. */
export function groupLabel(group: Group, selfId: string, book?: ContactBook | null): string {
  if (group.name) return group.name;
  const others = group.members.filter(m => m.id !== selfId).map(m => personLabel(m.id, m, book));
  if (others.length === 0) return 'Groupe';
  return `Groupe (${others.slice(0, 3).join(', ')}${others.length > 3 ? '…' : ''})`;
}

/** Une ligne dans la conversation. Elle ne quitte pas ce téléphone. */
export async function addNote(
  groupId: string, text: string, at = new Date().toISOString(), id = `note-${Crypto.randomUUID()}`,
): Promise<void> {
  await setPlaintext(groupId, id, text, null, { senderId: NOTE, sentAt: at });
  changed();                                 // la conversation ouverte relit son historique
}

// ── Membres, d'après le serveur ─────────────────────────────────────────────

let merging: Promise<unknown> = Promise.resolve();
/** L'un après l'autre : comparer puis écrire ne supporte pas d'être entrecoupé. */
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const next = merging.then(run);
  merging = next.catch(() => {});
  return next;
}

/**
 * Range la liste des membres, demandée à `since`, et dit dans la conversation ce
 * qui a changé. Une réponse partie avant ce que l'on sait déjà est ignorée.
 */
export function mergeServerGroup(
  selfId: string, server: ServerGroup, since: number, welcome = 'Vous faites maintenant partie de ce groupe.',
): Promise<void> {
  return inTurn(async () => {
    await loadGroups();
    const known = groups[server.id];
    const late  = since < (seenAt.get(server.id) ?? 0);
    if (known && late && (known.left || server.version < known.version)) return;
    seenAt.set(server.id, Date.now());

    const members: Member[] = server.members.map(m => ({
      id: m.id, name: m.display_name, last4: m.phone_last4, ik: m.ik_pub, admin: m.is_admin, joinedAt: m.joined_at,
    }));
    const before = new Map((known?.members ?? []).map(m => [m.id, m]));
    const now = new Set(members.map(m => m.id));
    const book = await getContactBook();
    const notes: Array<{ text: string; at?: string }> = [];

    const former = { ...known?.former };
    const informed = { ...known?.informed };
    for (const m of before.values()) {
      if (now.has(m.id)) continue;
      former[m.id] = { name: m.name, last4: m.last4, ik: m.ik };
      delete informed[m.id];
      if (!known!.left && m.id !== selfId) notes.push({ text: `${personLabel(m.id, m, book)} ne fait plus partie du groupe.` });
    }
    for (const m of members) {
      if (m.id === selfId) continue;
      const old = before.get(m.id);
      if (!old) {
        if (known && !known.left) notes.push({ text: `${personLabel(m.id, m, book)} a rejoint le groupe.`, at: m.joinedAt });
      } else if (old.ik && m.ik && old.ik !== m.ik) {
        // Ses derniers messages, écrits depuis l'ancien téléphone, restent lisibles
        former[m.id] = { name: old.name, last4: old.last4, ik: old.ik };
        notes.push({ text: `🔑 L'identité de ${personLabel(m.id, m, book)} a changé (réinstallation ou nouvel appareil).` });
      }
    }
    if (!known) notes.push({ text: welcome, at: server.joined_at });
    else if (known.left) notes.push({ text: 'Vous faites de nouveau partie de ce groupe.', at: server.joined_at });
    else if (server.is_admin && !known.admin) notes.push({ text: 'Vous êtes maintenant administrateur du groupe.' });
    else if (!server.is_admin && known.admin) notes.push({ text: 'Vous n\'êtes plus administrateur du groupe.' });

    const next: Group = {
      ...(known ?? { name: null, nameAt: null, tags: {}, autoPhotos: true }),
      id: server.id, version: server.version, admin: server.is_admin, muted: server.muted, left: false,
      members, former, informed, colors: withColors(known?.colors, members),
    };
    if (JSON.stringify(next) !== JSON.stringify(known)) await save(next);
    for (const n of notes) await addNote(server.id, n.text, n.at);
  });
}

/** Une couleur par personne : la moins utilisée, puis toujours la même. */
function withColors(known: Record<string, number> = {}, members: Member[]): Record<string, number> {
  const colors = { ...known };
  for (const { id } of members) {
    if (id in colors) continue;
    const uses = Array<number>(PEOPLE_COLORS).fill(0);
    for (const c of Object.values(colors)) uses[c]++;
    colors[id] = uses.indexOf(Math.min(...uses));
  }
  return colors;
}
export const PEOPLE_COLORS = 8;              // autant que theme.people

/** On n'en fait plus partie, de notre fait ou non. L'historique reste, ses clés non. */
export function markLeft(groupId: string, note: string): Promise<void> {
  return inTurn(async () => {
    await loadGroups();
    seenAt.set(groupId, Date.now());
    if (!groups[groupId] || groups[groupId].left) return;
    await updateGroup(groupId, () => ({ left: true, admin: false }));
    await forgetGroupKeys(groupId);
    await addNote(groupId, note);
  });
}

/** Membres et administrateurs du moment. Exclu entre-temps : le groupe passe en lecture seule. */
export async function refreshMembers(id: string, selfId: string): Promise<void> {
  const since = Date.now();
  try {
    await mergeServerGroup(selfId, (await api.groups.get(id)).group, since);
  } catch (err: any) {
    if (err.status === 403) await markLeft(id, 'Vous ne faites plus partie de ce groupe.');
    throw err;
  }
}

/** Groupes absents d'une liste demandée à `since` : sauf ceux que l'on vient de rejoindre ou de créer. */
export async function markMissing(present: string[], since: number): Promise<void> {
  await loadGroups();
  const listed = new Set(present);
  for (const g of Object.values(groups)) {
    if (!g.left && !listed.has(g.id) && (seenAt.get(g.id) ?? 0) < since) {
      await markLeft(g.id, 'Vous ne faites plus partie de ce groupe.');
    }
  }
}

// ── Nom et descriptions, d'après les membres ────────────────────────────────

/**
 * Applique un message d'information. Le nom ne vient que d'un administrateur,
 * une description que de la personne concernée. Rend la ligne à montrer, ou null.
 */
export async function applyInfo(
  groupId: string, senderId: string, sentAt: string, info: GroupInfo, selfId: string,
): Promise<string | null> {
  await loadGroups();
  const group = groups[groupId];
  if (!group) return null;
  const sender = group.members.find(m => m.id === senderId);
  const trusted = !sender || sender.admin;   // parti depuis : il l'était peut-être
  const change: Partial<Group> = {};
  let note: string | null = null;

  // Un rappel ne peut pas se dater dans l'avenir, pour l'emporter à jamais
  const at = info.at && info.at < sentAt ? info.at : sentAt;
  if (info.name && trusted && (!group.nameAt || at > group.nameAt)) {
    change.name = info.name;
    change.nameAt = at;
    if (info.name !== group.name || senderId === selfId) {
      const who = senderId === selfId ? 'Vous avez' : `${memberLabel(group, senderId, await getContactBook())} a`;
      if (!info.at) note = `${who} nommé le groupe « ${info.name} ».`;
    }
  }

  const tags = { ...group.tags };
  if (info.tags && trusted) {
    for (const [id, text] of Object.entries(info.tags)) tags[id] ??= { text, at };
  }
  if (info.tag !== undefined && (!tags[senderId] || sentAt > tags[senderId].at)) {
    tags[senderId] = { text: info.tag, at: sentAt };
  }
  change.tags = tags;

  // Un nom part à tout le groupe : ses membres du moment n'attendent plus rien de nous
  if (info.name && trusted) change.informed = { ...group.informed, ...identitiesOf(group, sentAt) };
  await updateGroup(groupId, () => change);
  return note;
}

/** Une information que l'on a envoyée est arrivée au serveur, qui lui donne sa date (outbox.ts). */
export async function infoSent(
  item: { convId: string; senderId: string; text: string }, result: { id: string; sentAt: string },
): Promise<void> {
  const info = decodeGroupInfo(item.text);
  const note = info && await applyInfo(item.convId, item.senderId, result.sentAt, info, item.senderId);
  if (note) await addNote(item.convId, note, result.sentAt, result.id);
}

/** Membres présents à cette date, et leur identité. */
export const identitiesOf = (group: Group, at: string): Record<string, string> =>
  Object.fromEntries(group.members.flatMap(m => (m.ik && m.joinedAt <= at ? [[m.id, m.ik]] : [])));

export const cleanName = (name: string): string => cleanLabel(name, GROUP_NAME_MAX);
