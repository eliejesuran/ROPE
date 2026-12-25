/** Photos et messages vocaux : chiffrés sur le disque, vérifiés avant d'être effacés du serveur. */
import * as nodeCrypto from 'crypto';
import { createDevice, restartDevice, type Device } from './helpers/device';
import type { MediaRef } from '../services/content';

const CONV = 'conv-1';
/** En-tête d'un JPEG de cette taille, suivi d'octets au hasard. */
const jpeg = (width: number, height: number): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8,
    height >> 8, height & 255, width >> 8, width & 255, 3]),
  nodeCrypto.randomBytes(5000),
]));
const BYTES = jpeg(1600, 1200);
const SOURCE = 'file:///cache/ImagePicker/photo.jpg';
const path = (id: string) => `file:///doc/media/${CONV}/${id}`;
const raw = (bytes: Uint8Array) => `b64:${Buffer.from(bytes).toString('base64')}`;

let alice: Device, bob: Device;

/** Serveur de fichiers simulé, branché sur l'api d'un appareil. */
function connect(device: Device, server: Map<string, string>, state: { online: boolean }) {
  const fail = (message: string, transient: boolean, status?: number) =>
    Object.assign(new Error(message), { transient, status });
  const calls = { download: 0 };
  device.api.media.download = async (id, uri) => {
    calls.download++;
    if (!state.online) throw fail('Pas de connexion', true);
    if (!server.has(id)) throw fail('absent', false, 404);
    device.fs.__corrupt(uri, server.get(id)!);
  };
  device.api.media.remove = async id => { server.delete(id); return { success: true }; };
  return calls;
}

async function seal(device = alice, bytes = BYTES): Promise<MediaRef> {
  device.fs.__corrupt(SOURCE, raw(bytes));
  return device.mediaFiles.sealFile(CONV, SOURCE);
}

beforeEach(() => { alice = createDevice('alice'); bob = createDevice('bob'); });

describe('sur le téléphone', () => {
  it('la copie gardée est chiffrée, et se rouvre à l\'identique', async () => {
    const ref = await seal();
    const stored = Buffer.from(alice.fs.__raw(path(ref.id))!.slice(4), 'base64');
    expect(stored.length).toBe(ref.size);
    expect(stored.includes(Buffer.from(BYTES.slice(0, 32)))).toBe(false);
    expect(await alice.mediaFiles.openFile(path(ref.id), ref)).toEqual(BYTES);
  });

  it('format AES-256-GCM standard : OpenSSL l\'ouvre avec la même clé', async () => {
    const ref = await seal();
    const sealed = Buffer.from(alice.fs.__raw(path(ref.id))!.slice(4), 'base64');
    const d = nodeCrypto.createDecipheriv('aes-256-gcm', Buffer.from(ref.key, 'base64'), sealed.subarray(0, 12));
    d.setAuthTag(sealed.subarray(-16));
    const clear = Buffer.concat([d.update(sealed.subarray(12, -16)), d.final()]);
    expect(Buffer.compare(clear, Buffer.from(BYTES))).toBe(0);
  });

  it('une clé par fichier : la même photo envoyée deux fois ne se reconnaît pas', async () => {
    const [a, b] = [await seal(), await seal()];
    expect(a.key).not.toBe(b.key);
    expect(alice.fs.__raw(path(a.id))).not.toBe(alice.fs.__raw(path(b.id)));
  });

  it('un octet modifié, ou une autre clé : refusé', async () => {
    const [ref, other] = [await seal(), await seal()];
    await expect(alice.mediaFiles.openFile(path(ref.id), other)).rejects.toThrow();
    const sealed = Buffer.from(alice.fs.__raw(path(ref.id))!.slice(4), 'base64');
    sealed[100] ^= 1;
    alice.fs.__corrupt(path(ref.id), raw(sealed));
    await expect(alice.mediaFiles.openFile(path(ref.id), ref)).rejects.toThrow();
  });
});

describe('réception', () => {
  const setup = async () => {
    const ref = await seal();
    const server = new Map([[ref.id, alice.fs.__raw(path(ref.id))!]]);
    const state = { online: true };
    return { ref, server, state, calls: connect(bob, server, state) };
  };

  it('rangé ici, puis effacé du serveur ; ensuite lu sans réseau', async () => {
    const { ref, server, state, calls } = await setup();
    expect(await bob.media.readMedia(CONV, ref)).toEqual(BYTES);
    expect(server.size).toBe(0);
    state.online = false;
    expect(await bob.media.readMedia(CONV, ref)).toEqual(BYTES);
    expect(calls.download).toBe(1);
  });

  it('demandé deux fois en même temps : un seul téléchargement', async () => {
    const { ref, calls } = await setup();
    await Promise.all([bob.media.fetchMedia(CONV, ref), bob.media.fetchMedia(CONV, ref)]);
    expect(calls.download).toBe(1);
  });

  it('arrivé abîmé : pas gardé, et surtout pas effacé du serveur', async () => {
    const { ref, server } = await setup();
    const good = server.get(ref.id)!;
    server.set(ref.id, good.slice(0, 200));
    await expect(bob.media.fetchMedia(CONV, ref)).rejects.toThrow();
    expect(server.size).toBe(1);
    expect(bob.fs.__files().filter(f => f.includes('/media/'))).toEqual([]);
    server.set(ref.id, good);
    expect(await bob.media.readMedia(CONV, ref)).toEqual(BYTES);
  });

  it('sans réseau : réessayable. Plus sur le serveur : dit une fois pour toutes', async () => {
    const { ref, server, state, calls } = await setup();
    state.online = false;
    await expect(bob.media.fetchMedia(CONV, ref)).rejects.toMatchObject({ transient: true });
    state.online = true;
    server.clear();
    await expect(bob.media.fetchMedia(CONV, ref)).rejects.toBeInstanceOf(bob.media.MediaGone);
    await expect(bob.media.fetchMedia(CONV, ref)).rejects.toBeInstanceOf(bob.media.MediaGone);
    expect(calls.download).toBe(2);
  });

  it('tous les fichiers d\'une conversation, même jamais affichés', async () => {
    const refs = [await seal(), await seal(), await seal()];
    const server = new Map(refs.map(r => [r.id, alice.fs.__raw(path(r.id))!]));
    server.delete(refs[1].id);                     // un manquant n'arrête pas les autres
    connect(bob, server, { online: true });
    const plaintexts = refs.map(media => ({
      plaintext: bob.content.encodeContent({ kind: 'photo', text: '', media, width: 10, height: 10 }),
    }));
    await bob.media.fetchAllMedia(CONV, [{ plaintext: 'Bonjour' }, ...plaintexts]);
    expect(await Promise.all(refs.map(r => bob.mediaFiles.hasMedia(CONV, r.id)))).toEqual([true, false, true]);
  });

  it('photo gardée en mémoire, pas en clair sur le disque', async () => {
    const { ref } = await setup();
    const uri = await bob.media.loadPhoto(CONV, ref);
    expect(uri).toBe(`data:image/jpeg;base64,${Buffer.from(BYTES).toString('base64')}`);
    expect(bob.media.cachedPhoto(ref.id)).toBe(uri);
    const clear = Buffer.from(BYTES).toString('base64').slice(0, 60);
    expect(Object.values(bob.fs.__export()).some(v => v.includes(clear))).toBe(false);
  });
});

describe('effacement', () => {
  const keep = async (ref: MediaRef, expiresAt?: string) => alice.messageStore.setPlaintext(CONV, `msg-${ref.id}`,
    alice.content.encodeContent({ kind: 'voice', text: '', media: ref, seconds: 2, levels: [] }),
    expiresAt, { senderId: 'moi', sentAt: new Date().toISOString() });

  it('message éphémère expiré : son fichier part avec lui, pas les autres', async () => {
    const [old, kept] = [await seal(), await seal()];
    await keep(old, new Date(Date.now() - 1000).toISOString());
    await keep(kept);
    alice = restartDevice(alice);
    await alice.messageStore.getHistory(CONV);
    expect(await alice.mediaFiles.hasMedia(CONV, old.id)).toBe(false);
    expect(await alice.mediaFiles.hasMedia(CONV, kept.id)).toBe(true);
  });

  it('conversation supprimée, puis compte effacé', async () => {
    const ref = await seal();
    await alice.messageStore.deleteConversationStore(CONV);
    expect(await alice.mediaFiles.hasMedia(CONV, ref.id)).toBe(false);

    await seal();
    await alice.mediaFiles.writeClear('vocal.m4a', BYTES);
    await alice.messageStore.wipeMessageStore();
    expect(alice.fs.__files().filter(f => /media|clair|ImagePicker/.test(f))).toEqual([]);
  });

  it('au démarrage, plus aucune copie lisible ; les copies chiffrées restent', async () => {
    const ref = await seal();
    await alice.mediaFiles.writeClear('vocal.m4a', BYTES);
    await alice.mediaFiles.sweepClearFiles();
    expect(alice.fs.__files()).toEqual([path(ref.id)]);
  });
});

describe('ce qui est confié au décodeur d\'images', () => {
  const load = async (bytes: Uint8Array<ArrayBuffer>) => alice.media.loadPhoto(CONV, await seal(alice, bytes));

  it('une photo ordinaire passe', async () => {
    await expect(load(jpeg(1600, 1200))).resolves.toMatch(/^data:image\/jpeg;base64,/);
  });

  it('une image démesurée est refusée, quelles que soient les dimensions du message', async () => {
    await expect(load(jpeg(65000, 65000))).rejects.toBeInstanceOf(alice.media.NotAPhoto);
    await expect(load(jpeg(1600, 0))).rejects.toBeInstanceOf(alice.media.NotAPhoto);
  });

  it('un fichier qui n\'est pas un JPEG est refusé', async () => {
    const png = new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), nodeCrypto.randomBytes(200)]));
    for (const bytes of [png, new Uint8Array([0xff, 0xd8]), new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])]) {
      await expect(load(bytes)).rejects.toBeInstanceOf(alice.media.NotAPhoto);
    }
  });
});
