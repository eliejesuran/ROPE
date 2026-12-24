import { createEchoGuard, SETTLE_MS } from '../services/composer';

describe('champ de saisie : un message envoyé part une fois, corrigé', () => {
  let time = 0;
  const guard = () => createEchoGuard(() => time);
  beforeEach(() => { time = 1000; jest.useFakeTimers(); });
  afterEach(() => jest.useRealTimers());

  it('ignore le texte envoyé, renvoyé par iOS après l\'effacement', () => {
    const g = guard();
    g.sent('On se voit demain');
    time += 40;
    expect(g.isEcho('On se voit demain')).toBe(true);
    expect(g.isEcho('On se voit demain ')).toBe(true);
  });

  it('envoie la version corrigée quand elle arrive à temps', async () => {
    const g = guard();
    const text = g.sent('Ik ga naar hius');
    time += 7;
    expect(g.isEcho('Ik ga naar huis ')).toBe(true);
    expect(await text).toBe('Ik ga naar huis');
  });

  it.each([
    ['Bonjoir', 'bonjour', 'Bonjour'],
    ['Avec Mraie', 'Avec marie', 'Avec Marie'],
    ['Ihpone', 'iPhone', 'iPhone'],
    ['nonjour', 'bonjour', 'bonjour'],
  ])('majuscule tapée gardée : « %s », corrigé en « %s », part en « %s »', async (typed, echo, expected) => {
    const g = guard();
    const text = g.sent(typed);
    expect(g.isEcho(echo)).toBe(true);
    expect(await text).toBe(expected);
  });

  it('un raccourci iOS développé juste après l\'envoi part développé', async () => {
    const g = guard();
    const text = g.sent('alors jsp');
    time += 20;
    expect(g.isEcho('alors je ne sais pas')).toBe(true);
    expect(await text).toBe('alors je ne sais pas');
  });

  it('sans correction, le texte part tel quel après un court instant', async () => {
    const text = guard().sent('Bonjour');
    await jest.advanceTimersByTimeAsync(SETTLE_MS);
    expect(await text).toBe('Bonjour');
  });

  it('une nouvelle frappe pendant l\'attente n\'y change rien', async () => {
    const g = guard();
    const text = g.sent('Bonjour');
    time += 50;
    expect(g.isEcho('t')).toBe(false);
    expect(await text).toBe('Bonjour');
  });

  it.each([
    ['On se voit demzin', 'On se voit demain'],
    ['Bonjoir', 'Bonjour'],
    ['nonjour', 'bonjour'],
    ['parceque', 'parce que'],
    ['ca va etre', 'ca va être'],
  ])('correction tardive (téléphone occupé) : « %s » → « %s » ignorée', (typed, fixed) => {
    const g = guard();
    g.sent(typed);
    time += 1200;
    expect(g.isEcho(fixed)).toBe(true);
  });

  it('laisse passer une nouvelle frappe, même immédiate', () => {
    const g = guard();
    g.sent('oui');
    expect(g.isEcho('o')).toBe(false);     // premier caractère du message suivant
    expect(g.isEcho('ok')).toBe(false);
    expect(g.isEcho('oui')).toBe(false);   // la frappe a repris : plus rien n'est filtré
  });

  it('laisse passer un autre mot inséré d\'un coup (saisie glissée, collage)', () => {
    const g = guard();
    g.sent('oui');
    time += SETTLE_MS + 200;
    expect(g.isEcho('demain')).toBe(false);
    const h = guard();
    h.sent('On se voit demain');
    expect(h.isEcho('Autre phrase')).toBe(false);
  });

  it('ne filtre rien passé le délai, ni avant un envoi, ni pour une lettre', async () => {
    const g = guard();
    expect(g.isEcho('Bonjour')).toBe(false);
    g.sent('Bonjour');
    time += 1501;
    expect(g.isEcho('Bonjour')).toBe(false);
    expect(await g.sent('k')).toBe('k');
    expect(g.isEcho('k')).toBe(false);
  });

  it('le champ vidé n\'est pas un retour, et ne désarme pas la garde', () => {
    const g = guard();
    g.sent('Bonjour');
    expect(g.isEcho('')).toBe(false);
    expect(g.isEcho('Bonjour')).toBe(true);
  });
});
