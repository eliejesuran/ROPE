/**
 * Messages reçus : déchiffrés une seule fois, puis rangés sur ce téléphone.
 *
 * Une clé Double Ratchet sert une fois. La conversation ouverte et la liste
 * peuvent tomber sur le même message au même moment : toutes deux passent par
 * ici et partagent le même déchiffrement.
 */
import { api, isTransient } from './api';
import { decodeContent, summary } from './content';
import { decryptMessage, drDecrypt, hasDRState, type DRHeader } from './crypto';
import { getHistory, getPlaintext, setPlaintext, type HistoryMessage } from './messageStore';
import { onWipe } from './secureFiles';

export interface ReceivedMessage {
  id: string;
  sender_id: string;
  ciphertext: string;
  iv: string;
  ratchet_header?: string | null;
  sent_at: string;
  expires_at?: string | null;
  delivered_at?: string | null;
  read_at?: string | null;
}

const PAGE = 50;            // taille des pages du serveur
const MAX_PAGES = 10;
const opening = new Map<string, Promise<string>>();

/** Texte d'un message reçu, déjà rangé ou déchiffré maintenant. Lève s'il est illisible. */
export function openReceived(convId: string, msg: ReceivedMessage): Promise<string> {
  let run = opening.get(msg.id);
  if (!run) {
    run = open(convId, msg).finally(() => opening.delete(msg.id));
    opening.set(msg.id, run);
  }
  return run;
}

async function open(convId: string, msg: ReceivedMessage): Promise<string> {
  const known = await getPlaintext(convId, msg.id);
  if (known !== null) return known;
  const text = msg.ratchet_header
    ? await drDecrypt(convId, msg.ciphertext, msg.iv, JSON.parse(msg.ratchet_header) as DRHeader)
    : await decryptMessage(msg.ciphertext, msg.iv, convId);
  await setPlaintext(convId, msg.id, text, msg.expires_at, { senderId: msg.sender_id, sentAt: msg.sent_at });
  return text;
}

// ── Aperçu dans la liste ────────────────────────────────────────────────────

export interface Listed {
  conversation_id: string;
  last_message_at: string | null;
  unread_count?: number;
}

// Dernière passe de chaque conversation : refaite seulement s'il y a du nouveau
const passes = new Map<string, { until: string | null; complete: boolean }>();
const running = new Map<string, Promise<boolean>>();
onWipe(() => passes.clear());

function upToDate(c: Listed, history: HistoryMessage[]): boolean {
  if (!c.last_message_at) return true;
  const last = history[history.length - 1];
  if (last && new Date(last.sent_at) >= new Date(c.last_message_at)) return true;
  // Le tout dernier a pu expirer entre-temps : il ne viendra plus
  const pass = passes.get(c.conversation_id);
  return pass?.complete === true && pass.until === c.last_message_at;
}

/** Les `count` messages non lus, du plus ancien au plus récent : l'ordre du Double Ratchet. */
async function fetchUnread(convId: string, selfId: string, count: number): Promise<ReceivedMessage[]> {
  let unread: ReceivedMessage[] = [];
  let before: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const messages: ReceivedMessage[] = (await api.messages.peek(convId, before)).messages;
    // Les nôtres sont déjà rangés ; ceux déjà lus ailleurs (réinstallation) sont perdus
    unread = [
      ...messages.filter(m => m.sender_id !== selfId && !m.delivered_at && !m.read_at),
      ...unread,
    ];
    if (unread.length >= count || messages.length < PAGE) break;
    before = messages[0].sent_at;
  }
  return unread;
}

/**
 * Range les messages arrivés conversation fermée. Ils restent non lus pour le
 * serveur. Rend vrai si l'aperçu a pu changer.
 *
 * Au premier message illisible, on s'arrête : refaire une session est l'affaire
 * de la conversation, une fois ouverte (session.ts), jamais de la liste.
 */
export function receiveUnread(c: Listed, selfId: string): Promise<boolean> {
  // La liste se redessine pendant une passe : les deux attendent la même
  const key = `${c.conversation_id} ${c.last_message_at}`;
  let run = running.get(key);
  if (!run) {
    run = receive(c, selfId).finally(() => running.delete(key));
    running.set(key, run);
  }
  return run;
}

async function receive(c: Listed, selfId: string): Promise<boolean> {
  const id = c.conversation_id;
  if (!c.unread_count || upToDate(c, await getHistory(id))) return false;
  if (passes.get(id)?.until === c.last_message_at || !(await hasDRState(id))) return false;
  let received = 0;
  let complete = false;
  try {
    for (const m of await fetchUnread(id, selfId, c.unread_count)) {
      await openReceived(id, m);
      received++;
    }
    complete = true;
  } catch (err: any) {
    if (isTransient(err)) return received > 0;
    console.warn('[Aperçu] Conversation à ouvrir pour lire la suite :', err.message);
  }
  passes.set(id, { until: c.last_message_at, complete });
  return received > 0 || complete;
}

export interface Preview {
  text: string;
  until: string | null;    // message éphémère : il quitte la liste à son expiration
}

/** Le début du dernier message, pour la liste. `waiting` : écrit ici, pas encore parti. */
export function previewOf(
  c: Listed, history: HistoryMessage[], selfId: string, waiting?: { text: string },
): Preview {
  const last = waiting
    ? { sender_id: selfId, plaintext: waiting.text, expires_at: null }
    : history[history.length - 1];
  if (!waiting && c.unread_count && !upToDate(c, history)) return { text: 'Nouveau message', until: null };
  if (!last) return { text: c.last_message_at ? '🔒 Message chiffré' : 'Démarrer la conversation', until: null };
  const line = summary(decodeContent(last.plaintext)).replace(/\s+/g, ' ').trim().slice(0, 200);
  return { text: last.sender_id === selfId ? `Vous : ${line}` : line, until: last.expires_at };
}
