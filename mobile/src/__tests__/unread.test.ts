/** Messages non lus : liste gardée sur le téléphone et pastille de l'icône. */
import { api } from '../services/api';
import {
  cacheConversations, clearBadge, findConversation, getCachedConversations, refreshConversations,
} from '../services/conversationCache';
import { unreadLabel, unreadSpoken } from '../services/unread';
import { __badges } from './__mocks__/expo-notifications';

const ME = 'moi';
const conv = (id: string, unread_count?: number) => ({ conversation_id: id, unread_count, last_ciphertext: 'x' });
const serve = (...list: any[]) => {
  api.contacts.conversations = async () => ({ conversations: list });
};
const flush = () => new Promise(resolve => setTimeout(resolve, 20));

beforeEach(() => { __badges.length = 0; });

it('la pastille est le total de toutes les conversations', async () => {
  serve(conv('a', 2), conv('b', 0), conv('c', 3));
  await refreshConversations(ME);
  expect(__badges).toEqual([5]);
});

it('serveur pas encore à jour : pas de compteur, pas de pastille', async () => {
  serve(conv('a'), conv('b'));
  await refreshConversations(ME);
  expect(__badges).toEqual([0]);
});

it('la conversation affichée est lue, même si le serveur ne le sait pas encore', async () => {
  serve(conv('a', 2), conv('b', 1));
  await refreshConversations(ME, 'a');
  await flush();
  expect(__badges).toEqual([1]);
  expect((await getCachedConversations<any>(ME)).map(c => c.unread_count)).toEqual([0, 1]);
});

it('une réponse ancienne arrivée en retard ne remplace pas la plus récente', async () => {
  let answerOld!: (r: any) => void;
  api.contacts.conversations = () => new Promise(resolve => { answerOld = resolve; });
  const old = refreshConversations(ME);
  serve(conv('a', 0));
  await refreshConversations(ME);
  answerOld({ conversations: [conv('a', 4)] });
  await old;
  await flush();
  expect(__badges).toEqual([0]);
  expect((await getCachedConversations<any>(ME))[0].unread_count).toBe(0);
});

it('déconnexion : pastille retirée, une réponse en route ne la remet pas', async () => {
  let answer!: (r: any) => void;
  api.contacts.conversations = () => new Promise(resolve => { answer = resolve; });
  const pending = refreshConversations(ME);
  clearBadge();
  answer({ conversations: [conv('a', 4)] });
  await pending;
  expect(__badges).toEqual([0]);
});

describe('notification touchée', () => {
  it('ouvre une conversation connue sans attendre le réseau', async () => {
    await cacheConversations(ME, [conv('a', 1)]);
    api.contacts.conversations = async () => { throw new Error('hors ligne'); };
    expect((await findConversation<any>(ME, 'a'))?.conversation_id).toBe('a');
  });

  it('demande au serveur une conversation toute neuve', async () => {
    await cacheConversations(ME, []);
    serve(conv('nouvelle', 1));
    expect((await findConversation<any>(ME, 'nouvelle'))?.conversation_id).toBe('nouvelle');
  });

  it('ne trouve rien pour un autre compte', async () => {
    await cacheConversations('autre', [conv('a', 1)]);
    serve();
    expect(await findConversation<any>(ME, 'a')).toBeUndefined();
  });
});

it('textes', () => {
  expect([unreadLabel(3), unreadLabel(99), unreadLabel(100)]).toEqual(['3', '99', '99+']);
  expect([unreadSpoken(1), unreadSpoken(120)]).toEqual(['1 message non lu', '120 messages non lus']);
});
