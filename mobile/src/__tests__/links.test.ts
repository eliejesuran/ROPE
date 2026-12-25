import { hasLink, splitLinks } from '../services/links';

const urls = (text: string) => splitLinks(text).flatMap(p => p.url ?? []);
const shown = (text: string) => splitLinks(text).flatMap(p => (p.url ? p.text : []));

describe('adresses reconnues', () => {
  it.each([
    ['https://ropeapp.eu', 'https://ropeapp.eu'],
    ['http://exemple.be/a?b=c&d=1#e', 'http://exemple.be/a?b=c&d=1#e'],
    ['www.exemple.be/page', 'https://www.exemple.be/page'],
    ['https://exemple.be:8080/x', 'https://exemple.be:8080/x'],
    ['https://fr.wikipedia.org/wiki/Événement_(théorie)', 'https://fr.wikipedia.org/wiki/Événement_(théorie)'],
    // Majuscule posée par le clavier en début de phrase
    ['Https://Exemple.be/Page', 'https://Exemple.be/Page'],
    ['Www.exemple.be', 'https://Www.exemple.be'],
  ])('%s', (text, url) => {
    expect(splitLinks(text)).toEqual([{ text, url }]);
  });

  it('plusieurs dans une phrase, sans perdre un caractère', () => {
    const text = 'Voir https://a.be/x, puis\nwww.b.be !';
    expect(splitLinks(text)).toEqual([
      { text: 'Voir ' }, { text: 'https://a.be/x', url: 'https://a.be/x' },
      { text: ', puis\n' }, { text: 'www.b.be', url: 'https://www.b.be' }, { text: ' !' },
    ]);
    expect(splitLinks(text).map(p => p.text).join('')).toBe(text);
  });

  it.each([
    ['(voir https://a.be/x).', 'https://a.be/x'],
    ['C\'est sur https://a.be/x...', 'https://a.be/x'],
    ['Tu as vu https://a.be/x?', 'https://a.be/x'],
    ['« https://a.be/x »', 'https://a.be/x'],
    ['«https://a.be/x»', 'https://a.be/x'],
    ['"https://a.be/x"', 'https://a.be/x'],
    ['(https://a.be/x_(y))', 'https://a.be/x_(y)'],
  ])('sans la ponctuation de la phrase : %s', (text, url) => {
    expect(shown(text)).toEqual([url]);
  });
});

describe('laissé en texte', () => {
  it.each([
    'Bonjour', '', 'www.', 'https://', 'www.exemple', 'https://exemple', 'https://.', 'https://...',
    'moi@www.exemple.be', 'javascript:alert(1)', 'file:///etc/passwd', 'tel:0499000000', 'rope://x.be',
    // Ouvrirait pirate.com, pas banque.be
    'https://banque.be@pirate.com', 'https://banque.be\\@pirate.com', 'https://banque.be:x@pirate.com/a',
  ])('%s', text => {
    expect(hasLink(text)).toBe(false);
    expect(splitLinks(text).map(p => p.text).join('')).toBe(text);
  });
});

it('une adresse s\'arrête à un caractère invisible', () => {
  expect(urls('https://a.be/\u202Egnp.exe')).toEqual(['https://a.be/']);
  expect(urls('https://a.be\u200B/x')).toEqual(['https://a.be']);
});

it('un message fait pour bloquer l\'app est traité aussitôt', () => {
  const start = Date.now();
  for (const text of [
    'https://a.be/' + ')'.repeat(10000), 'https://' + '.'.repeat(10000), 'https://a' + '.a'.repeat(5000) + '@',
    'www.'.repeat(2500), 'https://'.repeat(1250), '('.repeat(10000),
  ]) splitLinks(text);
  expect(Date.now() - start).toBeLessThan(500);
});
