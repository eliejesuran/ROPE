/** Contenu des messages : ce qu'un autre téléphone envoie n'est jamais cru sur parole. */
import {
  clock, decodeContent, encodeContent, isQuiet, mediaOf, QUOTE_MAX, quoteOf, summary, type Content,
} from '../services/content';
import { BARS, levelFromDb, resample } from '../services/levels';

const media = { id: '3f0c1c1e-0000-4000-8000-000000000001', key: `${'A'.repeat(43)}=`, size: 1234 };
const quote = { id: 'srv-1', from: 'user-1', text: 'Salut' };
const photo: Content = { kind: 'photo', text: 'La mer', media, width: 1600, height: 1200 };
const voice: Content = { kind: 'voice', text: '', media, seconds: 7.4, levels: [0, 5, 9] };
const forged = (value: unknown) => decodeContent('\u0001rope1:' + JSON.stringify(value));

describe('aller-retour', () => {
  it('un texte simple reste du texte simple, lisible par toutes les versions', () => {
    expect(encodeContent({ kind: 'text', text: 'Bonjour {"a":1}' })).toBe('Bonjour {"a":1}');
    expect(decodeContent('Bonjour')).toEqual({ kind: 'text', text: 'Bonjour' });
    expect(decodeContent('')).toEqual({ kind: 'text', text: '' });
  });

  it.each<[string, Content]>([
    ['réponse', { kind: 'text', text: 'Oui 👍', quote }],
    ['photo', photo],
    ['photo en réponse', { ...photo, quote } as Content],
    ['vocal', voice],
  ])('%s', (_n, content) => {
    expect(decodeContent(encodeContent(content))).toEqual(content);
  });

  it('un texte qui imite la marque reste un texte', () => {
    const text = '\u0001rope1:{"kind":"photo"}';
    expect(decodeContent(encodeContent({ kind: 'text', text }))).toEqual({ kind: 'text', text });
  });
});

describe('message caché', () => {
  const text: Content = { kind: 'text', text: 'Code 4821', quote, hidden: true };

  it.each<[string, Content]>([
    ['texte', text], ['photo', { ...photo, hidden: true } as Content], ['vocal', { ...voice, hidden: true } as Content],
  ])('%s : aller-retour, fichier retrouvé', (_n, content) => {
    expect(decodeContent(encodeContent(content))).toEqual(content);
    expect(mediaOf(encodeContent(content))).toEqual('media' in content ? media : null);
  });

  it('rien de son contenu dans la liste, une citation ou la recherche', () => {
    for (const content of [text, { ...photo, hidden: true } as Content]) {
      expect(summary(content)).toBe('🙈 Message caché');
      expect(quoteOf({ id: 'srv-1', sender_id: 'user-1' }, content).text).toBe('🙈 Message caché');
    }
  });

  it('une app d\'avant demande une mise à jour au lieu de le montrer', () => {
    // Ce que lisent les versions précédentes : `kind`, puis le fichier à la racine
    const sent = JSON.parse(encodeContent({ ...photo, hidden: true } as Content).slice('\u0001rope1:'.length));
    expect(['text', 'photo', 'voice']).not.toContain(sent.kind);
    expect(sent.media).toBeUndefined();
    expect(sent.text).toBeUndefined();
  });

  it.each<[string, unknown]>([
    ['sans contenu', { kind: 'hidden' }],
    ['contenu inconnu', { kind: 'hidden', content: { kind: 'video' } }],
    ['caché dans un caché', { kind: 'hidden', content: { kind: 'hidden', content: { kind: 'text', text: 'a' } } }],
  ])('mal formé (%s) : « unknown »', (_n, value) => {
    expect(forged(value)).toEqual({ kind: 'unknown', text: '' });
  });
});

describe('contenu reçu mal formé', () => {
  it.each<[string, unknown]>([
    ['rien', null],
    ['genre inconnu (version plus récente)', { kind: 'video', media }],
    ['photo sans fichier', { ...photo, media: undefined }],
    ['identifiant qui sort du dossier', { ...photo, media: { ...media, id: '../../securefiles/outbox' } }],
    ['clé de mauvaise longueur', { ...photo, media: { ...media, key: 'AAAA' } }],
    ['taille absurde', { ...photo, media: { ...media, size: 1e12 } }],
    ['dimensions nulles', { ...photo, width: 0 }],
    ['dimensions en texte', { ...photo, height: '1200' }],
    ['durée négative', { ...voice, seconds: -1 }],
  ])('%s : « unknown », sans erreur', (_n, value) => {
    expect(forged(value)).toEqual({ kind: 'unknown', text: '' });
  });

  it('JSON coupé', () => expect(decodeContent('\u0001rope1:{"kind":').kind).toBe('unknown'));

  it('forme d\'onde ramenée à des barres affichables', () => {
    const content = forged({ ...voice, levels: [4, 99, -3, 'x', null, ...Array(500).fill(2)] }) as any;
    expect(content.levels.slice(0, 5)).toEqual([4, 0, 0, 0, 0]);
    expect(content.levels.length).toBeLessThanOrEqual(64);
  });

  it('citation mal formée ignorée, texte gardé ; extrait trop long coupé', () => {
    expect(forged({ kind: 'text', text: 'Oui', quote: { id: 3 } })).toEqual({ kind: 'text', text: 'Oui' });
    const long = forged({ kind: 'text', text: 'Oui', quote: { ...quote, text: 'a'.repeat(5000) } }) as any;
    expect(long.quote.text).toHaveLength(QUOTE_MAX);
  });
});

describe('genre d\'une version plus récente, dit accessoire', () => {
  const quiet = (value: unknown) => isQuiet('\u0001rope1:' + JSON.stringify(value));

  it('une réaction est tue', () => {
    expect(quiet({ kind: 'reaction', quiet: true, to: 'srv-1', emoji: '👍' })).toBe(true);
  });

  it.each<[string, unknown]>([
    ['genre inconnu ordinaire', { kind: 'video', media }],
    ['marque qui n\'est pas « true »', { kind: 'reaction', quiet: 1 }],
    ['texte', { kind: 'text', text: 'Bonjour', quiet: true }],
    ['photo', { ...photo, quiet: true }],
    ['message caché', { kind: 'hidden', content: { kind: 'text', text: 'a' }, quiet: true }],
    ['rien', null],
  ])('%s : toujours montré', (_n, value) => expect(quiet(value)).toBe(false));

  it('texte simple, JSON coupé : toujours montrés', () => {
    expect(isQuiet('{"kind":"reaction","quiet":true}')).toBe(false);
    expect(isQuiet('\u0001rope1:{"kind":"reaction","quiet":true')).toBe(false);
  });
});

describe('citation', () => {
  const message = { id: 'srv-9', sender_id: 'user-2' };

  it('reprend l\'auteur et une ligne du message', () => {
    expect(quoteOf(message, { kind: 'text', text: 'Un\n  deux' })).toEqual({ id: 'srv-9', from: 'user-2', text: 'Un deux' });
    expect(quoteOf(message, photo).text).toBe('📷 La mer');
    expect(quoteOf(message, voice).text).toBe('🎤 Message vocal (0:07)');
  });

  it('un message éphémère n\'est jamais recopié : il survivrait dans la réponse', () => {
    const quoted = quoteOf({ ...message, expires_at: '2026-12-25T00:00:00Z' }, { kind: 'text', text: 'secret' });
    expect(quoted.text).not.toContain('secret');
  });

  it('un long texte est coupé sans casser un emoji', () => {
    const { text } = quoteOf(message, { kind: 'text', text: '😀'.repeat(500) });
    expect(text.length).toBeLessThanOrEqual(QUOTE_MAX + 1);
    expect(text).toMatch(/^(😀)+…$/u);
  });
});

it('mediaOf : le fichier d\'une photo ou d\'un vocal, rien pour un texte', () => {
  expect(mediaOf(encodeContent(photo))).toEqual(media);
  expect(mediaOf('Bonjour')).toBeNull();
});

it('résumé et durée', () => {
  expect(summary({ ...photo, text: '' } as Content)).toBe('📷 Photo');
  expect([0, 7.4, 59.6, 92].map(clock)).toEqual(['0:00', '0:07', '1:00', '1:32']);
});

describe('forme d\'onde', () => {
  it('du silence à la voix forte', () => {
    expect([undefined, -160, -50, -25, 0, 6, NaN].map(levelFromDb)).toEqual([0, 0, 0, 5, 9, 9, 0]);
  });

  it('même nombre de barres pour 1 seconde et 5 minutes, sans perdre les pics', () => {
    expect(resample([])).toEqual(Array(BARS).fill(0));
    expect(resample([3])).toEqual(Array(BARS).fill(3));
    const long = Array(3000).fill(1); long[1500] = 9;
    expect(resample(long)).toHaveLength(BARS);
    expect(Math.max(...resample(long))).toBe(9);
  });
});
