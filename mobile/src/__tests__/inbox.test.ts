/**
 * Messages reçus et aperçu de la liste : une clé ne sert qu'une fois, et ce qui
 * est déchiffré pour l'aperçu doit être retrouvé intact en ouvrant la conversation.
 */
import { createDevice, establishSession, FakeKeyServer, restartDevice, send, type Device } from './helpers/device';

const CONV = 'conv-1';
const ALICE = 'alice';
const BOB = 'bob';
const at = (i: number) => new Date(Date.UTC(2026, 11, 25, 10, 0, i)).toISOString();

let alice: Device;
let bob: Device;
let wire: any[];           // ce que le serveur garde, du plus ancien au plus récent
let peeks: number;

/** Branche `device` sur le faux serveur de messages. */
function plug(device: Device): Device {
  device.api.messages.peek = async (_conv: string, before?: string) => {
    peeks++;
    const page = wire.filter(m => !before || m.sent_at < before).slice(-50);
    return { messages: page };
  };
  return device;
}

async function write(from: Device, text: string, extra = {}): Promise<any> {
  const m = await send(from, CONV, text);
  const msg = {
    id: m.id, sender_id: from.name, ciphertext: m.ciphertext, iv: m.iv, ratchet_header: m.ratchetHeader,
    sent_at: at(wire.length), expires_at: null, delivered_at: null, read_at: null, ...extra,
  };
  wire.push(msg);
  return msg;
}

/** La conversation, telle que la liste la reçoit. */
const listed = () => {
  const unread = wire.filter(m => m.sender_id === ALICE && !m.delivered_at && !m.read_at);
  return {
    conversation_id: CONV,
    last_message_at: wire.length ? wire[wire.length - 1].sent_at : null,
    unread_count: unread.length,
  };
};
const preview = async (device = bob) =>
  device.inbox.previewOf(listed(), await device.messageStore.getHistory(CONV), BOB).text;

beforeEach(async () => {
  wire = [];
  peeks = 0;
  alice = createDevice(ALICE);
  bob = plug(createDevice(BOB));
  const server = new FakeKeyServer();
  await server.uploadBundle(alice, ALICE);
  await server.uploadBundle(bob, BOB);
  await establishSession(alice, ALICE, BOB, CONV, server);
  await establishSession(bob, BOB, ALICE, CONV, server);
});

describe('une clé, un déchiffrement', () => {
  it('la liste et la conversation tombent ensemble sur le même message', async () => {
    const m = await write(alice, 'Coucou');
    const texts = await Promise.all([bob.inbox.openReceived(CONV, m), bob.inbox.openReceived(CONV, m)]);
    expect(texts).toEqual(['Coucou', 'Coucou']);
    expect(await bob.inbox.openReceived(CONV, m)).toBe('Coucou');       // rangé, pas redéchiffré
  });

  it('message illisible : erreur, et les suivants passent', async () => {
    const [bad, good] = [await write(alice, 'un'), await write(alice, 'deux')];
    await expect(bob.inbox.openReceived(CONV, { ...bad, ciphertext: good.ciphertext })).rejects.toThrow();
    expect(await bob.inbox.openReceived(CONV, good)).toBe('deux');
    expect(await bob.inbox.openReceived(CONV, bad)).toBe('un');
  });
});

describe('messages arrivés conversation fermée', () => {
  it('annoncés, puis montrés, puis retrouvés après un redémarrage', async () => {
    await write(alice, 'Un');
    await write(alice, 'On se voit\n  demain ?');
    expect(await preview()).toBe('Nouveau message');
    expect(await bob.inbox.receiveUnread(listed(), BOB)).toBe(true);
    expect(await preview()).toBe('On se voit demain ?');

    const history = await restartDevice(bob).messageStore.getHistory(CONV);
    expect(history.map(m => m.plaintext)).toEqual(['Un', 'On se voit\n  demain ?']);
  });

  it('tout est déjà là : aucune requête', async () => {
    await write(alice, 'Un');
    await bob.inbox.receiveUnread(listed(), BOB);
    expect(await bob.inbox.receiveUnread(listed(), BOB)).toBe(false);
    expect(peeks).toBe(1);
  });

  it('deux demandes en même temps : une seule passe, et les deux l\'apprennent', async () => {
    await write(alice, 'Un');
    const both = [bob.inbox.receiveUnread(listed(), BOB), bob.inbox.receiveUnread(listed(), BOB)];
    expect(await Promise.all(both)).toEqual([true, true]);
    expect(peeks).toBe(1);
  });

  it('120 messages manqués arrivent dans l\'ordre, plusieurs pages', async () => {
    for (let i = 0; i < 120; i++) await write(alice, `m${i}`);
    expect(await bob.inbox.receiveUnread(listed(), BOB)).toBe(true);
    const history = await bob.messageStore.getHistory(CONV);
    expect(history.map(m => m.plaintext)).toEqual(Array.from({ length: 120 }, (_, i) => `m${i}`));
  });

  it('nos messages et ceux d\'avant une réinstallation ne bloquent pas l\'aperçu', async () => {
    wire.push({ ...(await write(alice, 'perdu')), ciphertext: 'AAAA', delivered_at: at(0) });
    wire.shift();
    wire.push({ id: 'moi', sender_id: BOB, ciphertext: 'AAAA', iv: 'AAAA', ratchet_header: '{}', sent_at: at(1), delivered_at: null, read_at: null });
    await write(alice, 'Nouveau départ');
    await bob.inbox.receiveUnread(listed(), BOB);
    expect(await preview()).toBe('Nouveau départ');
  });

  it('illisible : on s\'arrête là, sans insister à chaque mise à jour', async () => {
    await write(alice, 'Un');
    await write(alice, 'Deux', { ciphertext: 'AAAA' });
    expect(await bob.inbox.receiveUnread(listed(), BOB)).toBe(true);
    expect(await preview()).toBe('Nouveau message');
    expect(await bob.inbox.receiveUnread(listed(), BOB)).toBe(false);
    expect(peeks).toBe(1);
  });

  it('réseau coupé : retenté à la mise à jour suivante', async () => {
    await write(alice, 'Un');
    const { peek } = bob.api.messages;
    bob.api.messages.peek = async () => { throw new bob.ApiError('hors ligne', true); };
    expect(await bob.inbox.receiveUnread(listed(), BOB)).toBe(false);
    bob.api.messages.peek = peek;
    expect(await bob.inbox.receiveUnread(listed(), BOB)).toBe(true);
  });

  it('serveur pas à jour, sans cette lecture : l\'aperçu attend l\'ouverture', async () => {
    await write(alice, 'Un');
    bob.api.messages.peek = async () => { peeks++; throw new bob.ApiError('Not found', false, 404); };
    await bob.inbox.receiveUnread(listed(), BOB);
    await bob.inbox.receiveUnread(listed(), BOB);
    expect(await preview()).toBe('Nouveau message');
    expect(peeks).toBe(1);
  });

  it('contact sans session sur ce téléphone : la liste n\'en crée pas', async () => {
    await write(alice, 'Un');
    const neuf = plug(createDevice('neuf'));
    expect(await neuf.inbox.receiveUnread(listed(), BOB)).toBe(false);
    expect(peeks).toBe(0);
    expect(await neuf.crypto.hasDRState(CONV)).toBe(false);
  });
});

// Une réaction, écrite par une version plus récente que celle-ci
const REACTION = '\u0001rope1:{"kind":"reaction","quiet":true,"to":"x","emoji":"👍"}';

it('message accessoire d\'une version plus récente : rien à lire, et la suite passe', async () => {
  await write(alice, 'Bonjour');
  await write(alice, REACTION);
  await bob.inbox.receiveUnread(listed(), BOB);
  expect(await preview()).toBe('Bonjour');
  await write(alice, 'La suite');
  await bob.inbox.receiveUnread(listed(), BOB);
  expect(await preview()).toBe('La suite');
  expect((await bob.messageStore.getHistory(CONV)).map(m => m.plaintext)).toEqual(['Bonjour', 'La suite']);
});

describe('texte de l\'aperçu', () => {
  const c = { conversation_id: CONV, last_message_at: at(0), unread_count: 0 };
  const line = (plaintext: string, sender_id = ALICE, expires_at: string | null = null) =>
    bob.inbox.previewOf(c, [{ id: 'x', sender_id, sent_at: at(0), plaintext, expires_at }], BOB);

  it('le nôtre est annoncé, et ce qui n\'est pas encore parti passe devant', () => {
    expect(line('Salut', BOB).text).toBe('Vous : Salut');
    expect(bob.inbox.previewOf(c, [], BOB, { text: 'En route' }).text).toBe('Vous : En route');
  });

  it('message caché : rien de son contenu', () => {
    const { text } = line(bob.content.encodeContent({ kind: 'text', text: 'Code 4821', hidden: true }));
    expect(text).toBe('🙈 Message caché');
  });

  it('message éphémère : montré jusqu\'à son expiration', () => {
    expect(line('Bientôt parti', ALICE, at(30))).toEqual({ text: 'Bientôt parti', until: at(30) });
  });

  it('rien sur ce téléphone', () => {
    expect(bob.inbox.previewOf(c, [], BOB).text).toBe('🔒 Message chiffré');
    expect(bob.inbox.previewOf({ ...c, last_message_at: null }, [], BOB).text).toBe('Démarrer la conversation');
  });
});
