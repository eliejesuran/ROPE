import { excerpt, fold, searchMessages } from '../services/search';

const msg = (id: string, plaintext?: string, error?: boolean) => ({ id, plaintext, error });
const ids = (list: Array<{ id: string }>) => list.map(m => m.id);

describe('fold', () => {
  it('ignore majuscules, accents, ligatures, apostrophes et espaces du clavier', () => {
    expect(fold('Été')).toBe('ete');
    expect(fold('CŒUR')).toBe('coeur');
    expect(fold('l\u2019été')).toBe('l\'ete');
    expect(fold('demain\u00a0?')).toBe('demain ?');
  });
});

describe('searchMessages', () => {
  const list = [
    msg('1', 'On se voit cet été ?'),
    msg('2', 'Oui, à Liège'),
    msg('3', 'L\u2019ÉTÉ sera chaud 🌞'),
    msg('4', '[Clé incorrecte ou manquante]', true),
    msg('5'),
  ];

  it('rend les plus récents d\'abord', () => {
    expect(ids(searchMessages(list, 'ete'))).toEqual(['3', '1']);
    expect(ids(searchMessages(list, 'l\'été'))).toEqual(['3']);
    expect(ids(searchMessages(list, '🌞'))).toEqual(['3']);
  });

  it('ne trouve ni un message illisible, ni un message sans texte', () => {
    expect(searchMessages(list, 'clé')).toEqual([]);
  });

  it('ne rend rien pour une recherche vide, et ne touche pas à la liste', () => {
    expect(searchMessages(list, '   ')).toEqual([]);
    searchMessages(list, 'ete');
    expect(ids(list)).toEqual(['1', '2', '3', '4', '5']);
  });

  it('prend les caractères spéciaux au pied de la lettre', () => {
    expect(ids(searchMessages([msg('a', 'prix (10 €)'), msg('b', 'prix')], '(10'))).toEqual(['a']);
    expect(searchMessages([msg('a', 'abc')], '.*')).toEqual([]);
  });
});

describe('excerpt', () => {
  it('laisse un message court entier, sur une seule ligne', () => {
    expect(excerpt('Rendez-vous\nà la gare', 'gare')).toBe('Rendez-vous à la gare');
  });

  it('montre le mot trouvé au milieu d\'un long message, sans couper de mot', () => {
    const text = `${'blabla '.repeat(40)}rendez-vous à la gare`;
    const shown = excerpt(text, 'GARE');
    expect(shown).toMatch(/^…blabla /);
    expect(shown.length).toBeLessThan(60);
    expect(shown).toMatch(/gare$/);
  });

  it('garde entier un texte sans espace', () => {
    const text = `${'x'.repeat(80)}gare`;
    expect(excerpt(text, 'gare')).toBe(text);
  });
});
