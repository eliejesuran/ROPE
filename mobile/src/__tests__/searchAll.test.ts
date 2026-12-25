/** Recherche générale : ce qu'elle réunit, et ce qu'elle ne montre jamais. */
import { encodeContent } from '../services/content';
import { NOTE } from '../services/groupStore';
import type { HistoryMessage } from '../services/messageStore';
import { allMessages } from '../services/searchAll';
import { searchMessages } from '../services/search';

const mockHistory: Record<string, HistoryMessage[] | Error> = {};
const mockPending: Record<string, unknown[]> = {};
jest.mock('../services/messageStore', () => ({
  getHistory: async (id: string) => {
    if (mockHistory[id] instanceof Error) throw mockHistory[id];
    return mockHistory[id] ?? [];
  },
}));
jest.mock('../services/outbox', () => ({ outbox: { pending: async (id: string) => mockPending[id] ?? [] } }));

const stored = (id: string, minute: number, plaintext: string, sender_id = 'paul'): HistoryMessage =>
  ({ id, sender_id, sent_at: `2026-12-25T10:${String(minute).padStart(2, '0')}:00.000Z`, plaintext, expires_at: null });
const find = async (convs: string[], query: string) => searchMessages(await allMessages(convs), query).map(m => `${m.convId}/${m.id}`);

beforeEach(() => {
  for (const k of Object.keys(mockHistory)) delete mockHistory[k];
  for (const k of Object.keys(mockPending)) delete mockPending[k];
});

it('réunit conversations et groupes, le plus récent d\'abord', async () => {
  mockHistory.paul = [stored('1', 1, 'Le gâteau est prêt'), stored('2', 9, 'Encore du gâteau ?')];
  mockHistory.famille = [stored('3', 5, 'Qui apporte le GATEAU ?', 'lea'), stored('4', 6, 'Moi', 'moi')];
  expect(await find(['paul', 'famille'], 'gateau')).toEqual(['paul/2', 'famille/3', 'paul/1']);
  expect(await find(['famille'], 'gateau')).toEqual(['famille/3']);
});

it('un message caché se retrouve par « caché », jamais par son contenu', async () => {
  mockHistory.paul = [
    stored('1', 1, encodeContent({ kind: 'text', text: 'surprise pour Léa', hidden: true })),
    stored('2', 2, encodeContent({ kind: 'photo', text: 'surprise', media: { id: '3f0c1c52-7d0f-4c4e-9a3b-0f7f3f1d2a10', key: 'A'.repeat(43) + '=', size: 10 }, width: 1, height: 1, hidden: true })),
  ];
  expect(await find(['paul'], 'surprise')).toEqual([]);
  expect(JSON.stringify(await allMessages(['paul']))).not.toContain('surprise');
  expect(await find(['paul'], 'caché')).toEqual(['paul/2', 'paul/1']);
});

it('ignore les lignes écrites par l\'app dans un groupe', async () => {
  mockHistory.famille = [stored('n', 1, 'Paul a rejoint le groupe.', NOTE), stored('1', 2, 'Bienvenue Paul')];
  expect(await find(['famille'], 'paul')).toEqual(['famille/1']);
});

it('trouve un message qui attend le réseau, une seule fois s\'il vient de partir', async () => {
  const waiting = { id: 'w', senderId: 'moi', createdAt: '2026-12-25T10:30:00.000Z', text: 'J\'arrive' };
  mockPending.famille = [waiting];
  expect(await find(['famille'], 'arrive')).toEqual(['famille/w']);
  mockHistory.famille = [stored('w', 30, 'J\'arrive', 'moi')];
  expect(await find(['famille'], 'arrive')).toEqual(['famille/w']);
});

it('un historique illisible n\'empêche pas de chercher dans les autres', async () => {
  mockHistory.paul = new Error('fichier abîmé');
  mockHistory.lea = [stored('1', 1, 'Coucou', 'lea')];
  expect(await find(['paul', 'lea'], 'coucou')).toEqual(['lea/1']);
});

it('10 000 messages : une lettre de plus ne se fait pas attendre', async () => {
  mockHistory.paul = Array.from({ length: 10000 }, (_, i) => stored(String(i), i % 60, `Été numéro ${i}, à l'œuvre `.repeat(4)));
  const all = await allMessages(['paul']);
  searchMessages(all, 'e');
  const start = performance.now();
  expect(searchMessages(all, 'ete numero 9999')).toHaveLength(1);
  expect(performance.now() - start).toBeLessThan(100);
});
