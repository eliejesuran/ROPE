/**
 * Fusion de la liste affichée : un message déchiffré ne doit jamais redevenir
 * « [Clé incorrecte ou manquante] » parce qu'un second déchiffrement concurrent
 * a échoué (clé à usage unique déjà consommée).
 */
import { mergePage, upsertMessage, sameList, type ListMessage } from '../services/messageList';

const ok  = (id: string, t: string, text: string): ListMessage => ({ id, sent_at: t, plaintext: text });
const err = (id: string, t: string): ListMessage => ({ id, sent_at: t, plaintext: '[Clé incorrecte ou manquante]', error: true });

describe('mergePage', () => {
  it('ne remplace jamais un texte déchiffré par une erreur', () => {
    const prev = [ok('a', '2026-01-01T10:00:00Z', 'Coucou')];
    const page = [err('a', '2026-01-01T10:00:00Z')];
    expect(mergePage(prev, page)[0].plaintext).toBe('Coucou');
  });

  it('remplace une erreur par la version déchiffrée', () => {
    const prev = [err('a', '2026-01-01T10:00:00Z')];
    const page = [ok('a', '2026-01-01T10:00:00Z', 'Coucou')];
    const merged = mergePage(prev, page);
    expect(merged[0].plaintext).toBe('Coucou');
    expect(merged[0].error).toBeFalsy();
  });

  it('garde les messages absents de la page et rétablit l\'ordre chronologique', () => {
    const prev = [ok('live', '2026-01-01T10:05:00Z', 'direct')];
    const page = [ok('b', '2026-01-01T10:03:00Z', 'b'), ok('a', '2026-01-01T10:01:00Z', 'a')];
    expect(mergePage(prev, page).map(m => m.id)).toEqual(['a', 'b', 'live']);
  });
});

describe('upsertMessage', () => {
  it('ajoute un nouveau message', () => {
    expect(upsertMessage([], ok('a', '2026-01-01T10:00:00Z', 'x'))).toHaveLength(1);
  });

  it('un envoi confirmé après une coupure se range avant sa réponse', () => {
    const prev = [ok('reponse', '2026-01-01T10:00:05Z', 'Bien reçu')];
    const next = upsertMessage(prev, ok('moi', '2026-01-01T10:00:00Z', 'Coucou'));
    expect(next.map(m => m.id)).toEqual(['moi', 'reponse']);
  });

  it('remplace une erreur par la version lisible arrivée en direct', () => {
    const next = upsertMessage([err('a', '2026-01-01T10:00:00Z')], ok('a', '2026-01-01T10:00:00Z', 'Coucou'));
    expect(next[0].plaintext).toBe('Coucou');
  });

  it('ignore une erreur quand la version lisible est déjà affichée', () => {
    const prev = [ok('a', '2026-01-01T10:00:00Z', 'Coucou')];
    expect(upsertMessage(prev, err('a', '2026-01-01T10:00:00Z'))).toBe(prev);
  });
});

describe('sameList', () => {
  it('détecte un passage d\'erreur à texte lisible comme un changement', () => {
    expect(sameList([err('a', 't')], [ok('a', 't', '[Clé incorrecte ou manquante]')])).toBe(false);
  });
});
