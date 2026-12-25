/**
 * Test de bout en bout contre le backend RÉEL (http://localhost:3000).
 *
 * Désactivé par défaut (il écrit dans la base de développement). Lancer :
 *   ROPE_LIVE=1 npx jest src/__tests__/live.test.ts
 *
 * Reproduit le scénario de production : Alice initie, Bob a un état
 * d'initiateur hérité (ancienne version), puis Coucou → lecture par Bob.
 */
import { randomBytes } from 'crypto';
import { createDevice, type Device } from './helpers/device';

const LIVE = process.env.ROPE_LIVE === '1';
const describeLive = LIVE ? describe : describe.skip;

/** Même séquence que AuthScreen + authContext.verifyOtp + uploadKeyBundle. */
async function login(dev: Device, phone: string): Promise<{ id: string }> {
  const { devCode } = await dev.api.auth.requestOtp(phone);
  const { publicKey } = await dev.crypto.getOrCreateDeviceKeypair();
  const { token, user } = await dev.api.auth.verifyOtp(phone, devCode!, publicKey);
  await dev.store.setItemAsync('auth_token', token);

  const spk  = await dev.crypto.getOrCreateSignedPreKey();
  const opks = await dev.crypto.generateOneTimePreKeys(10);
  await dev.api.keys.uploadBundle({
    ikPub: publicKey,
    ikSigningPub: spk.ikSigningPub,
    spkPub: spk.spkPub,
    spkSig: spk.spkSig,
    spkId: spk.spkId,
    oneTimePreKeys: opks,
  });
  return user;
}

describeLive('bout en bout contre le backend réel', () => {
  const suffix = String(Date.now()).slice(-7);
  const PHONE_A = `+32499${suffix}`;
  const PHONE_B = `+32498${suffix}`;

  it('Coucou d\'Alice est lisible par Bob, même avec un état d\'initiateur hérité chez Bob', async () => {
    const alice = createDevice('alice');
    const bob   = createDevice('bob');

    const a = await login(alice, PHONE_A);
    const b = await login(bob, PHONE_B);
    const { conversationId: conv } = await alice.api.contacts.find(PHONE_B);

    const myIkA = (await alice.crypto.getOrCreateDeviceKeypair()).publicKey;
    const myIkB = (await bob.crypto.getOrCreateDeviceKeypair()).publicKey;

    // Alice initie : son init est publiée sur le serveur
    expect(await alice.session.ensureSession(conv, a.id, b.id, myIkA, alice.api.keys)).toBe('initiator');

    // Bob a un état d'initiateur hérité, que le serveur n'a jamais accepté
    await bob.crypto.x3dhInitiator(conv, await bob.api.keys.getBundle(a.id));

    // Bob se réaligne sur l'init du serveur
    expect(await bob.session.ensureSession(conv, b.id, a.id, myIkB, bob.api.keys)).toBe('responder');

    // Coucou : envoyé par Alice, lu et déchiffré par Bob à travers le vrai serveur
    const hello = await alice.crypto.drEncrypt(conv, 'Coucou');
    await alice.api.messages.send(conv, hello.ciphertext, hello.iv, JSON.stringify(hello.header), null);

    const { messages } = await bob.api.messages.get(conv);
    const wire = messages.find((m: any) => m.sender_id === a.id);
    expect(wire).toBeDefined();
    expect(await bob.crypto.drDecrypt(
      conv, wire.ciphertext, wire.iv, JSON.parse(wire.ratchet_header),
    )).toBe('Coucou');

    // Réponse de Bob, lue par Alice
    const reply = await bob.crypto.drEncrypt(conv, 'Salut');
    await bob.api.messages.send(conv, reply.ciphertext, reply.iv, JSON.stringify(reply.header), null);
    const { messages: back } = await alice.api.messages.get(conv);
    const answer = back.find((m: any) => m.sender_id === b.id);
    expect(await alice.crypto.drDecrypt(
      conv, answer.ciphertext, answer.iv, JSON.parse(answer.ratchet_header),
    )).toBe('Salut');

    // Photo : chiffrée par Alice, relue par Bob, puis effacée du vrai serveur
    const bytes = new Uint8Array(randomBytes(400_000));
    alice.fs.__corrupt('file:///cache/photo.jpg', `b64:${Buffer.from(bytes).toString('base64')}`);
    const media = await alice.mediaFiles.sealFile(conv, 'file:///cache/photo.jpg');
    await alice.api.media.upload(media.id, conv, alice.mediaFiles.mediaPath(conv, media.id));
    const sealed = await alice.crypto.drEncrypt(conv, alice.content.encodeContent({
      kind: 'photo', text: 'La mer', media, width: 1600, height: 1200, quote: { id: answer.id, from: b.id, text: 'Salut' },
    }));
    await alice.api.messages.send(
      conv, sealed.ciphertext, sealed.iv, JSON.stringify(sealed.header), null, undefined, media.id,
    );
    const received = (await bob.api.messages.get(conv)).messages.at(-1);
    const content = bob.content.decodeContent(await bob.crypto.drDecrypt(
      conv, received.ciphertext, received.iv, JSON.parse(received.ratchet_header),
    ));
    if (content.kind !== 'photo') throw new Error(`reçu : ${content.kind}`);
    expect(content.quote?.text).toBe('Salut');
    expect(Buffer.compare(await bob.media.readMedia(conv, content.media), bytes)).toBe(0);
    await new Promise(resolve => setTimeout(resolve, 300));
    await expect(alice.api.media.download(media.id, 'file:///cache/x')).rejects.toMatchObject({ status: 404 });
  });
});
