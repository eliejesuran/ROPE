/**
 * Groupes, à plusieurs téléphones : créer, écrire, lire, nommer (helpers/family.ts).
 */
import { restartDevice } from './helpers/device';
import {
  fourPhones, G, ana, bob, cleo, dan, family, flushed, group, label, list, open, say, screen, server,
} from './helpers/family';

fourPhones();

describe('créer', () => {
  it('chacun reçoit le nom, lisible par eux et pas par le serveur', async () => {
    await family();
    expect([ana, bob, cleo].map(label)).toEqual(['Famille', 'Famille', 'Famille']);
    expect(JSON.stringify(server.messages)).not.toContain('Famille');
    expect(await screen(ana)).toEqual(['Vous avez créé le groupe.', 'Vous avez nommé le groupe « Famille ».']);
    expect(await screen(bob)).toEqual(['Vous faites maintenant partie de ce groupe.', 'Ana a nommé le groupe « Famille ».']);
    expect([ana, bob].map(u => group(u).admin)).toEqual([true, false]);
  });

  it('en attendant le nom, le groupe porte celui de ses membres', async () => {
    await ana.device.groups.createGroup(G, ana.id, 'Famille', [bob.id, cleo.id, dan.id]);
    await list(bob);
    expect(label(bob)).toBe('Groupe (Ana, Cléo, Dan)');
  });

  it('réponse perdue : réessayer ne crée pas deux groupes', async () => {
    server.loseNextReply = true;
    await expect(ana.device.groups.createGroup(G, ana.id, 'Famille', [bob.id])).rejects.toThrow();
    await ana.device.groups.createGroup(G, ana.id, 'Famille', [bob.id]);
    await flushed(ana);
    await open(bob);
    expect(server.groups.size).toBe(1);
    expect(label(bob)).toBe('Famille');
  });

  it('ma description dès la création', async () => {
    await ana.device.groups.createGroup(G, ana.id, 'Famille', [bob.id], 'Maman');
    await flushed(ana);
    await open(bob);
    expect(group(bob).tags[ana.id].text).toBe('Maman');
  });
});

describe('écrire', () => {
  it('chacun lit les autres, dans l\'ordre', async () => {
    await family();
    await say(ana, 'Bonjour');
    await flushed(ana);
    await say(bob, 'Salut Ana');
    await flushed(bob);
    for (const u of [ana, bob, cleo]) await open(u);
    expect((await screen(cleo)).slice(-2)).toEqual(['Ana : Bonjour', 'Bob : Salut Ana']);
    expect((await screen(ana)).slice(-2)).toEqual(['Moi : Bonjour', 'Bob : Salut Ana']);
    expect(JSON.stringify(server.messages)).not.toMatch(/Bonjour|Salut/);
  });

  it('120 messages en retard, sur plusieurs sessions : tous lisibles', async () => {
    await family();
    const sent = Array.from({ length: 120 }, (_, i) => `n° ${i}`);
    for (const text of sent) await say(ana, text);
    await flushed(ana);
    await open(bob);
    expect((await screen(bob)).slice(-120)).toEqual(sent.map(t => `Ana : ${t}`));
    expect((await bob.device.secureFiles.getJSON<any>(`groupkeys_${G}`)).in[ana.id].length).toBeLessThanOrEqual(3);
  });

  it('messages perdus en route (blocage levé, purge) : la suite reste lisible', async () => {
    await family();
    for (let i = 0; i < 100; i++) await say(ana, `perdu ${i}`);
    await flushed(ana);
    for (const m of server.messages) m.envelopes.delete(bob.id);
    await say(ana, 'Tu me lis ?');
    await flushed(ana);
    await open(bob);
    expect((await screen(bob)).slice(-1)).toEqual(['Ana : Tu me lis ?']);
  });

  it('réponse perdue : renvoyé, reçu une seule fois', async () => {
    await family();
    server.loseNextReply = true;
    await say(ana, 'Une fois');
    await flushed(ana).catch(() => {});
    ana.device.outbox.kick();
    await flushed(ana);
    await open(bob);
    expect((await screen(bob)).filter(l => l.includes('Une fois'))).toHaveLength(1);
    expect((await screen(ana)).filter(l => l.includes('Une fois'))).toHaveLength(1);
  });

  it('écrit sans réseau, app fermée puis rouverte : il part', async () => {
    await family();
    server.offline.add(ana.id);
    await say(ana, 'Depuis le train');
    ana.device.outbox.stop();
    const reopened = restartDevice(ana.device);
    server.offline.delete(ana.id);
    Object.assign(reopened.api.groups, ana.device.api.groups);
    ana.device = reopened;
    ana.device.outbox.start(ana.id);
    await flushed(ana);
    await open(bob);
    expect((await screen(bob)).slice(-1)).toEqual(['Ana : Depuis le train']);
    expect(label(ana)).toBe('Famille');
  });

  it('dans une conversation à deux, une information de groupe ne s\'affiche pas en clair', () => {
    const text = ana.device.content.encodeGroupInfo({ name: 'x' });
    expect(ana.device.content.decodeContent(text).kind).toBe('unknown');
  });
});

it('message accessoire d\'une version plus récente : ni bulle, ni non lu, ni erreur', async () => {
  await family();
  await say(ana, 'Bonjour');
  await flushed(ana);
  await open(bob);
  await say(ana, '\u0001rope1:{"kind":"reaction","quiet":true,"to":"x","emoji":"👍"}', { silent: true });
  await flushed(ana);
  expect((await list(bob))[0].unread_count).toBe(0);
  await open(bob);
  expect((await screen(bob)).at(-1)).toBe('Ana : Bonjour');
  await say(ana, 'La suite');
  await flushed(ana);
  await open(bob);
  expect((await screen(bob)).slice(-2)).toEqual(['Ana : Bonjour', 'Ana : La suite']);
});

describe('lu et non lu', () => {
  it('la liste range le message sans le marquer lu, l\'ouvrir le marque', async () => {
    await family();
    await say(ana, 'Coucou');
    await flushed(ana);
    const row = async () => (await list(bob))[0];
    expect((await row()).unread_count).toBe(1);
    const nameOf = (id: string) => bob.device.groupStore.memberLabel(group(bob), id);
    const preview = async () => bob.device.groups.previewOfGroup(await row(), await bob.device.messageStore.getHistory(G), bob.id, nameOf).text;
    expect(await preview()).toBe('Nouveau message');
    expect(await bob.device.groups.receiveUnreadGroup(await row(), bob.id)).toBe(true);
    expect(await preview()).toBe('Ana : Coucou');
    expect(await bob.device.groups.receiveUnreadGroup(await row(), bob.id)).toBe(false);   // rien de neuf
    expect((await row()).unread_count).toBe(1);
    await open(bob);
    expect((await row()).unread_count).toBe(0);
    expect((await screen(bob)).filter(l => l.includes('Coucou'))).toHaveLength(1);
  });

  it('liste et conversation en même temps : chaque message déchiffré une fois', async () => {
    await family();
    for (let i = 0; i < 10; i++) await say(ana, `m${i}`);
    await flushed(ana);
    await Promise.all([
      bob.device.groups.receiveGroup(G, bob.id, false), bob.device.groups.receiveGroup(G, bob.id, true),
      bob.device.groups.receiveGroup(G, bob.id, true),
    ]);
    expect((await screen(bob)).slice(-10)).toEqual(Array.from({ length: 10 }, (_, i) => `Ana : m${i}`));
  });

  it('lecture non confirmée au serveur : redemandée, sans rien relire', async () => {
    await family();
    await say(ana, 'Coucou');
    await flushed(ana);
    const { markRead } = bob.device.api.groups;
    bob.device.api.groups.markRead = async () => { throw new bob.device.ApiError('Pas de connexion.', true); };
    await expect(open(bob)).rejects.toThrow();
    bob.device.api.groups.markRead = markRead;
    await open(bob);
    expect((await list(bob))[0].waiting_count).toBe(0);
    expect((await screen(bob)).filter(l => /Coucou|pas pu/.test(l))).toEqual(['Ana : Coucou']);
  });

  it('silencieux : réglage de chacun, connu du serveur et du téléphone', async () => {
    await family();
    await bob.device.groups.setMuted(G, true);
    await say(ana, 'Coucou');
    await flushed(ana);
    const [row] = await list(bob);
    expect(row).toMatchObject({ unread_count: 1, muted: true });
    expect(group(bob).muted).toBe(true);
    expect((await list(cleo))[0].muted).toBe(false);
  });
});

describe('nom et descriptions', () => {
  it('renommé par un administrateur : partout. Par un autre : nulle part', async () => {
    await family();
    await ana.device.groups.renameGroup(G, '  La\nfamille  ');
    await flushed(ana);
    await say(bob, bob.device.content.encodeGroupInfo({ name: 'Pirates' }), { silent: true });
    await say(bob, bob.device.content.encodeGroupInfo({ name: 'Pirates', tags: { [ana.id]: 'Sorcière' } }), { silent: true });
    await flushed(bob);
    for (const u of [ana, cleo]) {
      await open(u);
      expect(label(u)).toBe('La famille');
      expect(group(u).tags[ana.id]).toBeUndefined();
    }
  });

  it('une description ne concerne que son auteur, change et s\'efface', async () => {
    await family();
    await bob.device.groups.setMyTag(G, bob.id, 'Papa');
    await flushed(bob);
    await open(ana);
    expect(group(ana).tags[bob.id].text).toBe('Papa');
    expect(await screen(ana)).toHaveLength(2);                 // rien dans la conversation
    await bob.device.groups.setMyTag(G, bob.id, '');
    await flushed(bob);
    await open(ana);
    expect(group(ana).tags[bob.id].text).toBe('');
  });

  it('un rappel du nom ne remplace pas un nom plus récent, même daté de l\'avenir', async () => {
    await family();
    await say(ana, ana.device.content.encodeGroupInfo({ name: 'Piège', at: '2999-01-01T00:00:00.000Z' }), { silent: true });
    await flushed(ana);
    await open(bob);
    expect(label(bob)).toBe('Piège');                          // pris, mais daté de son envoi
    await ana.device.groups.renameGroup(G, 'Vrai nom');
    await flushed(ana);
    await say(ana, ana.device.content.encodeGroupInfo({ name: 'Vieux', at: '2020-01-01T00:00:00.000Z' }), { silent: true });
    await flushed(ana);
    await open(bob);
    expect(label(bob)).toBe('Vrai nom');
  });

  it('informations piégées : nettoyées ou ignorées', () => {
    const { decodeGroupInfo, encodeGroupInfo, cleanLabel } = ana.device.content;
    const read = (v: any) => decodeGroupInfo(encodeGroupInfo(v));
    expect(read({ name: 7, tag: {}, tags: 'x', at: 'hier' })).toEqual({});
    expect(read({ name: '   ' })).toEqual({});
    expect(read({ tag: `a\u202Eb\u0000c${'x'.repeat(99)}` })!.tag).toBe(`ab c${'x'.repeat(26)}`);
    expect(read({ tags: { [ana.id]: 'ok', __proto__: 'x', autre: 'non', [bob.id]: 3 } })!.tags).toEqual({ [ana.id]: 'ok' });
    expect(decodeGroupInfo('Bonjour')).toBeNull();
    expect(decodeGroupInfo('\u0001rope1:{')).toBeNull();
    expect(cleanLabel('👨‍👩‍👧 Famille', 40)).toBe('👨‍👩‍👧 Famille');
  });
});
