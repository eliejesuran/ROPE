import { createEchoGuard } from '../services/composer';

describe('champ de saisie : le message envoyé ne revient pas', () => {
  let time = 0;
  const guard = () => createEchoGuard(() => time);
  beforeEach(() => { time = 1000; });

  it('ignore le texte envoyé, renvoyé par iOS après l\'effacement', () => {
    const g = guard();
    g.sent('On se voit demain');
    time += 40;
    expect(g.isEcho('On se voit demain')).toBe(true);
    expect(g.isEcho('On se voit demain ')).toBe(true);
  });

  it('ignore aussi sa version corrigée (dernier mot)', () => {
    const g = guard();
    g.sent('On se voit demzin');
    expect(g.isEcho('On se voit demain')).toBe(true);
    const h = guard();
    h.sent('Bonjoir');
    expect(h.isEcho('Bonjour')).toBe(true);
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
    expect(g.isEcho('demain')).toBe(false);
  });

  it('ne filtre rien passé le délai, ni avant un envoi, ni pour une lettre', () => {
    const g = guard();
    expect(g.isEcho('Bonjour')).toBe(false);
    g.sent('Bonjour');
    time += 701;
    expect(g.isEcho('Bonjour')).toBe(false);
    g.sent('k');
    expect(g.isEcho('k')).toBe(false);
  });

  it('le champ vidé n\'est pas un retour, et ne désarme pas la garde', () => {
    const g = guard();
    g.sent('Bonjour');
    expect(g.isEcho('')).toBe(false);
    expect(g.isEcho('Bonjour')).toBe(true);
  });
});
