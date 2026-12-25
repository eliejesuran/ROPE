/**
 * Groupes, à plusieurs téléphones : arrivées, départs, exclusions, téléphones changés.
 */
import { createDevice, restartDevice } from './helpers/device';
import {
  fourPhones, G, ana, bob, cleo, dan, family, flushed, group, label, list, open, say, screen, server, until,
} from './helpers/family';

fourPhones();

describe('membres', () => {
  it('un nouveau venu connaît le nom et les descriptions, pas ce qui précède', async () => {
    await family();
    await bob.device.groups.setMyTag(G, bob.id, 'Papa');
    await say(ana, 'Avant');
    await flushed(ana);
    await flushed(bob);
    await open(ana);
    await ana.device.groups.addMembers(G, ana.id, [dan.id]);
    await say(ana, 'Après');
    await flushed(ana);
    await open(dan);
    expect(label(dan)).toBe('Famille');
    expect(group(dan).tags[bob.id].text).toBe('Papa');
    expect(await screen(dan)).toEqual(['Vous faites maintenant partie de ce groupe.', 'Ana : Après']);
    await open(bob);
    expect((await screen(bob)).slice(-2)).toEqual(['Dan a rejoint le groupe.', 'Ana : Après']);
  });

  it('écrire à un groupe qui vient de changer : le nouveau venu reçoit, l\'exclu non', async () => {
    await family();
    await ana.device.groups.addMembers(G, ana.id, [dan.id]);
    await ana.device.groups.removeMember(G, ana.id, cleo.id);
    await flushed(ana);
    await say(bob, 'Qui est là ?');            // Bob ne sait encore rien de tout cela
    await flushed(bob);
    await open(dan);
    expect((await screen(dan)).slice(-1)).toEqual(['Bob : Qui est là ?']);
    expect(server.messages.at(-1)!.envelopes.has(cleo.id)).toBe(false);
    expect(await screen(bob)).toEqual(expect.arrayContaining(['Dan a rejoint le groupe.', 'Cléo ne fait plus partie du groupe.']));
  });

  it('exclu : l\'historique reste, plus rien n\'arrive, et ce qui attendait est refusé', async () => {
    await family();
    await say(ana, 'Souvenir');
    await flushed(ana);
    await open(bob);
    server.offline.add(bob.id);
    await say(bob, 'Attendez-moi');
    await ana.device.groups.removeMember(G, ana.id, bob.id);
    server.offline.delete(bob.id);
    bob.device.outbox.kick();
    await until(async () => (await bob.device.outbox.pending(G))[0]?.refused !== undefined);
    expect((await bob.device.outbox.pending(G))[0].refused).toBe('Vous ne faites plus partie de ce groupe.');
    const [row] = await list(bob);
    expect(row).toMatchObject({ conversation_id: G, unread_count: 0 });
    expect(group(bob).left).toBe(true);
    expect((await screen(bob)).slice(-2)).toEqual(['Ana : Souvenir', 'Vous ne faites plus partie de ce groupe.']);
    expect(await bob.device.secureFiles.getJSON(`groupkeys_${G}`)).toBeNull();
    await open(bob);
    expect((await screen(bob)).filter(l => l.startsWith('Vous ne faites plus'))).toHaveLength(1);   // dit une fois
  });

  it('réinvité : il retrouve son historique et le groupe', async () => {
    await family();
    await ana.device.groups.removeMember(G, ana.id, bob.id);
    await list(bob);
    await ana.device.groups.addMembers(G, ana.id, [bob.id]);
    await say(ana, 'Re !');
    await flushed(ana);
    await open(bob);
    expect(group(bob).left).toBe(false);
    expect((await screen(bob)).slice(-2)).toEqual(['Vous faites de nouveau partie de ce groupe.', 'Ana : Re !']);
    await say(bob, 'Merci');
    await flushed(bob);
    await open(ana);
    expect((await screen(ana)).slice(-1)).toEqual(['Bob : Merci']);
  });

  it('exclu puis réinvité pendant que les autres étaient absents : ils se lisent encore', async () => {
    await family();
    await say(cleo, 'Avant');
    await flushed(cleo);
    await open(bob);
    await ana.device.groups.removeMember(G, ana.id, bob.id);
    await list(bob);
    await ana.device.groups.addMembers(G, ana.id, [bob.id]);
    await say(cleo, 'Après');                  // Cléo n'a rien vu de tout cela
    await flushed(cleo);
    await open(bob);
    expect((await screen(bob)).slice(-1)).toEqual(['Cléo : Après']);
  });

  it('quitter : lecture seule, puis effacement complet', async () => {
    await family();
    await say(ana, 'Coucou');
    await flushed(ana);
    await open(bob);
    await bob.device.groups.leaveGroup(G, bob.id);
    expect((await screen(bob)).slice(-1)).toEqual(['Vous avez quitté le groupe.']);
    expect((await list(bob))).toHaveLength(1);
    await bob.device.groups.deleteGroup(G);
    expect(await list(bob)).toHaveLength(0);
    expect(await bob.device.messageStore.getHistory(G)).toEqual([]);
    expect(Object.keys(bob.device.fs.__export()).filter(f => f.includes(G))).toEqual([]);
    await open(ana);
    expect((await screen(ana)).slice(-1)).toEqual(['Bob ne fait plus partie du groupe.']);
  });

  it('le seul administrateur part : un autre le devient, l\'apprend, et peut agir', async () => {
    await family();
    await ana.device.groups.leaveGroup(G, ana.id);
    await open(bob);
    expect(group(bob).admin).toBe(true);
    expect((await screen(bob)).slice(-2)).toEqual(expect.arrayContaining([
      'Ana ne fait plus partie du groupe.', 'Vous êtes maintenant administrateur du groupe.']));
    await bob.device.groups.renameGroup(G, 'Cousins');
    await bob.device.groups.addMembers(G, bob.id, [dan.id]);
    await flushed(bob);
    for (const u of [cleo, dan]) { await open(u); expect(label(u)).toBe('Cousins'); }
  });

  it('deux administrateurs agissent en même temps : tous finissent d\'accord', async () => {
    await family();
    await ana.device.groups.setAdmin(G, ana.id, bob.id, true);
    await open(bob);
    expect((await screen(bob)).at(-1)).toBe('Vous êtes maintenant administrateur du groupe.');
    await Promise.all([
      ana.device.groups.addMembers(G, ana.id, [dan.id]),
      bob.device.groups.removeMember(G, bob.id, cleo.id),
      ana.device.groups.renameGroup(G, 'A'),
      bob.device.groups.renameGroup(G, 'B'),
    ]);
    await Promise.all([flushed(ana), flushed(bob)]);
    for (const u of [ana, bob, dan]) await open(u);
    expect(new Set([ana, bob, dan].map(label)).size).toBe(1);
    for (const u of [ana, bob, dan]) expect(group(u).members.map(m => m.id).sort()).toEqual([ana.id, bob.id, dan.id]);
  });

  it('plus administrateur : son changement de nom n\'est plus suivi', async () => {
    await family();
    await ana.device.groups.setAdmin(G, ana.id, bob.id, true);
    await open(bob);
    await ana.device.groups.setAdmin(G, ana.id, bob.id, false);
    await open(cleo);
    await bob.device.groups.renameGroup(G, 'Trop tard');
    await flushed(bob);
    for (const u of [ana, cleo]) { await open(u); expect(label(u)).toBe('Famille'); }
  });

  it('tous écrivent en même temps, plusieurs fois : tout le monde lit tout', async () => {
    await family();
    const all = [ana, bob, cleo];
    await Promise.all(all.flatMap(u => [1, 2, 3, 4].map(n => say(u, `${u.name} ${n}`))));
    await Promise.all(all.map(flushed));
    for (const u of all) {
      await open(u);
      const texts = (await u.device.messageStore.getHistory(G)).map(m => m.plaintext).filter(t => /^(Ana|Bob|Cléo) \d$/.test(t));
      expect(texts).toHaveLength(12);
    }
  });

  it('un message d\'un membre parti depuis garde son nom', async () => {
    await family();
    await say(bob, 'Adieu');
    await flushed(bob);
    await bob.device.groups.leaveGroup(G, bob.id);
    await open(cleo);
    expect(await screen(cleo)).toContain('Bob : Adieu');
  });

  it('arrivé, a écrit et reparti en mon absence : lisible, sans nom', async () => {
    await family();
    await ana.device.groups.addMembers(G, ana.id, [dan.id]);
    await flushed(ana);
    await open(dan);
    await say(dan, 'Je passe');
    await flushed(dan);
    await dan.device.groups.leaveGroup(G, dan.id);
    await open(cleo);
    expect(await screen(cleo)).toContain('Ancien membre : Je passe');
  });

  it('une réponse du serveur arrivée en retard ne fait ni partir ni revenir personne', async () => {
    await family();
    const stale = JSON.parse(JSON.stringify({ groups: [server.view(server.groups.get(G)!, ana.id)] }));
    let answer!: (r: any) => void;
    const { list: real } = ana.device.api.groups;
    ana.device.api.groups.list = () => new Promise(r => { answer = r; });
    const late = list(ana);
    await new Promise(r => setTimeout(r, 5));
    await ana.device.groups.addMembers(G, ana.id, [dan.id]);
    answer(stale);
    await late;
    expect(group(ana).members).toHaveLength(4);
    ana.device.api.groups.list = () => new Promise(r => { answer = r; });
    const later = list(ana);
    await new Promise(r => setTimeout(r, 5));
    await ana.device.groups.leaveGroup(G, ana.id);
    answer(stale);
    await later;
    expect(group(ana).left).toBe(true);
    ana.device.api.groups.list = real;
    expect((await screen(ana)).filter(l => /rejoint|nouveau|plus partie/.test(l))).toEqual(['Dan a rejoint le groupe.']);
  });

  it('un groupe créé pendant que la liste arrive n\'est pas pris pour un groupe perdu', async () => {
    let answer!: (r: any) => void;
    ana.device.api.groups.list = () => new Promise(r => { answer = r; });
    const late = list(ana);
    await new Promise(r => setTimeout(r, 5));
    await ana.device.groups.createGroup(G, ana.id, 'Famille', [bob.id]);
    answer({ groups: [] });
    await late;
    expect(group(ana).left).toBe(false);
  });
});

describe('téléphone changé', () => {
  it('ses proches sont prévenus, il retrouve le nom, et la suite est lisible par tous', async () => {
    await family();
    await say(ana, 'Perdu avec l\'ancien téléphone');
    await flushed(ana);
    bob.device.outbox.stop();
    await server.connect(bob, createDevice('Bob (neuf)'));
    server.settle();
    await open(ana);
    await flushed(ana);
    expect((await screen(ana)).slice(-1)).toEqual(['🔑 L\'identité de Bob a changé (réinstallation ou nouvel appareil).']);
    await say(cleo, 'Bienvenue');                              // Cléo n'en sait encore rien
    await flushed(cleo);
    await open(bob);
    expect(label(bob)).toBe('Famille');
    expect((await screen(bob)).slice(-1)).toEqual(['Cléo : Bienvenue']);
    await say(bob, 'Me revoilà');
    await flushed(bob);
    for (const u of [ana, cleo]) { await open(u); expect((await screen(u)).slice(-1)).toEqual(['Bob : Me revoilà']); }
  });

  it('ce qu\'il avait écrit depuis l\'ancien reste lisible', async () => {
    await family();
    await say(bob, 'Dernier mot');
    await flushed(bob);
    await server.connect(bob, createDevice('Bob (neuf)'));
    await open(cleo);
    expect(await screen(cleo)).toContain('Bob : Dernier mot');
  });
});

describe('divers', () => {
  it('serveur d\'avant les groupes : la liste marche sans eux', async () => {
    ana.device.api.groups.list = async () => { throw new ana.device.ApiError('Not found', false, 404); };
    expect(await list(ana)).toEqual([]);
  });

  it('hors ligne : le groupe et son nom viennent du téléphone', async () => {
    await family();
    await list(bob);
    await new Promise(r => setTimeout(r, 20));
    const reopened = restartDevice(bob.device);
    expect((await reopened.cache.getCachedConversations<any>(bob.id)).map(c => c.conversation_id)).toEqual([G]);
    expect(reopened.groupStore.groupLabel(reopened.groupStore.allGroups()[G], bob.id)).toBe('Famille');
  });

  it('compte supprimé : plus aucune trace des groupes', async () => {
    await family();
    await bob.device.crypto.wipeAllCryptoState();
    await bob.device.messageStore.wipeMessageStore();
    expect(bob.device.groupStore.allGroups()).toEqual({});
    expect(Object.keys(bob.device.fs.__export()).filter(f => f.includes('securefiles') || f.includes('msgstore'))).toEqual([]);
  });

  it('surnoms : c\'est le nom que j\'ai choisi qui s\'affiche', async () => {
    await family();
    const { setNickname, getContactBook } = await import('../services/contactBook');
    await setNickname(bob.id, 'Mon Bob');
    expect(ana.device.groupStore.memberLabel(group(ana), bob.id, await getContactBook())).toBe('Mon Bob');
  });

  it('une couleur par personne, qui ne change pas quand d\'autres partent', async () => {
    await family();
    const before = { ...group(bob).colors };
    expect(new Set(Object.values(before)).size).toBe(3);
    await ana.device.groups.removeMember(G, ana.id, cleo.id);
    await ana.device.groups.addMembers(G, ana.id, [dan.id]);
    await list(bob);
    expect(group(bob).colors).toMatchObject(before);
    expect(new Set(Object.values(group(bob).colors)).size).toBe(4);
  });
});
