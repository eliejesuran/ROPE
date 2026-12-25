/**
 * Tous les messages lisibles sur ce téléphone, conversations et groupes mêlés :
 * la matière de la recherche générale. Rien n'est demandé au serveur, qui ne
 * connaît ni les textes ni ce qui est cherché.
 */
import { decodeContent, summary } from './content';
import { NOTE } from './groupStore';
import { getHistory } from './messageStore';
import { outbox } from './outbox';

export interface AnyMessage {
  id: string;
  convId: string;
  sender_id: string;
  sent_at: string;
  expires_at: string | null;
  /** Ce qui s'en affiche : une photo se retrouve par « photo », un message caché ne dit rien. */
  plaintext: string;
}

/** Du plus ancien au plus récent, messages en attente d'envoi compris. */
export async function allMessages(convIds: string[]): Promise<AnyMessage[]> {
  const lists = await Promise.all(convIds.map(async (convId) => {
    const waiting = await outbox.pending(convId).catch(() => []);
    const history = await getHistory(convId).catch(() => []);
    // Dans un groupe, un message garde son identifiant : confirmé à l'instant, il serait là deux fois
    const stored = new Set(history.map(m => m.id));
    return [
      ...history.filter(m => m.sender_id !== NOTE),
      ...waiting.filter(p => !stored.has(p.id)).map(p => ({
        id: p.id, sender_id: p.senderId, sent_at: p.createdAt, expires_at: null, plaintext: p.text,
      })),
    ].map((m): AnyMessage => ({
      id: m.id, convId, sender_id: m.sender_id, sent_at: m.sent_at, expires_at: m.expires_at,
      plaintext: summary(decodeContent(m.plaintext)),
    }));
  }));
  // Dates toutes au même format (ISO, UTC) : l'ordre du texte est celui du temps
  return lists.flat().sort((a, b) => (a.sent_at < b.sent_at ? -1 : a.sent_at > b.sent_at ? 1 : 0));
}
