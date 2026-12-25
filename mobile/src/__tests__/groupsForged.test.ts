/**
 * Groupes : ce qu'un serveur ou un membre malveillant pourrait tenter, et les photos.
 */
import {
  fourPhones, G, ana, bob, cleo, family, flushed, group, list, open, say, screen, server, type User,
} from './helpers/family';

fourPhones();

describe('messages truqués', () => {
  const last = () => server.messages.at(-1)!;
  const illegible = async (u: User) => { await open(u); return (await screen(u)).slice(-1)[0]; };

  it.each([
    ['contenu remplacé', () => { const [a, b] = server.messages.slice(-2); b.ciphertext = a.ciphertext; b.iv = a.iv; }],
    ['enveloppe d\'un autre message', () => { const [a, b] = server.messages.slice(-2); b.envelopes.set(cleo.id, a.envelopes.get(cleo.id)!); a.envelopes.delete(cleo.id); }],
    ['expéditeur remplacé', () => { last().sender_id = bob.id; }],
    ['enveloppe d\'un autre membre', () => { last().envelopes.set(cleo.id, last().envelopes.get(bob.id)!); }],
    ['enveloppe illisible', () => { last().envelopes.set(cleo.id, { ik: '', data: '{}' }); }],
  ])('%s : signalé une fois, et la suite reste lisible', async (_name, tamper) => {
    await family();
    await say(ana, 'Premier');
    await say(ana, 'Second');
    await flushed(ana);
    tamper();
    expect(await illegible(cleo)).toMatch(/^Un message de (Ana|Bob) n'a pas pu être lu sur ce téléphone\.$/);
    await open(cleo);
    expect((await screen(cleo)).filter(l => l.includes('pas pu être lu'))).toHaveLength(1);
    await say(ana, 'Suite');
    await flushed(ana);
    expect(await illegible(cleo)).toBe('Ana : Suite');
  });

  it('un faux premier message ne détruit pas la clé à usage unique du vrai', async () => {
    await family();
    await say(cleo, 'Bonjour Bob');                            // première session de Cléo vers Bob
    await flushed(cleo);
    const m = last();
    const good = m.envelopes.get(bob.id)!;
    const broken = JSON.parse(good.data);
    server.messages.push({ ...m, id: '20000000-0000-4000-8000-000000000001', envelopes: new Map([[bob.id, { ik: good.ik, data: JSON.stringify({ ...broken, c: `${broken.c.slice(0, -4)}AAA=` }) }]]) });
    server.messages.splice(-2, 2, server.messages.at(-1)!, m);  // le faux arrive d'abord
    await open(bob);
    expect((await screen(bob)).slice(-2).sort()).toEqual(['Cléo : Bonjour Bob', 'Un message de Cléo n\'a pas pu être lu sur ce téléphone.']);
  });

  it('le même message remis deux fois ne s\'affiche qu\'une fois', async () => {
    await family();
    await say(ana, 'Unique');
    await flushed(ana);
    const copy = new Map(last().envelopes);
    await open(bob);
    last().envelopes = copy;
    await open(bob);
    expect((await screen(bob)).filter(l => /Unique|pas pu/.test(l))).toEqual(['Ana : Unique']);
  });
});

describe('photos', () => {
  const photo = (u: User) => u.device.content.encodeContent({
    kind: 'photo', text: '', width: 10, height: 10,
    media: { id: '30000000-0000-4000-8000-000000000001', key: `${'A'.repeat(43)}=`, size: 320_000 },
  });
  const voice = (u: User) => u.device.content.encodeContent({
    kind: 'voice', text: '', seconds: 2, levels: [], media: { id: '30000000-0000-4000-8000-000000000002', key: `${'A'.repeat(43)}=`, size: 9000 },
  });

  it('réglage gardé par ce téléphone ; un vocal vient quand même', async () => {
    await family();
    const wanted: string[] = [];
    bob.device.api.media.download = async (id: string) => { wanted.push(id); throw new bob.device.ApiError('absent', false, 404); };
    const history = [{ plaintext: photo(bob) }, { plaintext: voice(bob) }];
    await bob.device.groups.setAutoPhotos(G, false);
    expect([group(bob), group(ana)].map(g => g.autoPhotos)).toEqual([false, true]);
    await bob.device.media.fetchAllMedia(G, history, group(bob).autoPhotos);
    expect(wanted).toEqual(['30000000-0000-4000-8000-000000000002']);
    await list(bob);
    expect(group(bob).autoPhotos).toBe(false);                 // une mise à jour ne l'efface pas
    await bob.device.media.fetchAllMedia(G, history);
    expect(wanted).toHaveLength(2);
  });
});
