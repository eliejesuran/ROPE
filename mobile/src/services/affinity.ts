/**
 * Étoiles des contacts (1 à 5) : à qui parle-t-on le plus, ces temps-ci ?
 *
 * Tout est calculé sur le téléphone, à partir de l'historique local : le
 * serveur ne reçoit ni les étoiles ni le classement.
 *
 *   1. Chaque message pèse 1, puis la moitié tous les 30 jours : une amitié
 *      active passe devant une vieille conversation.
 *   2. Au plus 20 messages comptent par jour et par sens : une journée de
 *      bavardage ne vaut pas des mois d'échanges.
 *   3. Un échange compte plus qu'un monologue : un message sans réponse ne
 *      pèse qu'un quart. Un contact envahissant ne devient pas un proche.
 *   4. Les étoiles suivent une échelle logarithmique, rapportée au contact le
 *      plus proche, mais jamais à moins de 60 points : avec trois messages en
 *      tout, personne n'a 5 étoiles.
 *
 * Aucun message échangé : aucune étoile. Les messages éphémères ne comptent
 * que jusqu'à leur disparition : en garder une trace trahirait leur promesse.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const HALF_LIFE_DAYS = 30;
const DAILY_CAP = 20;
const ONE_WAY_WEIGHT = 0.25;
const FIVE_STARS_FLOOR = 60;

export interface AffinityMessage {
  sender_id: string;
  sent_at: string;
}

export function affinityScore(messages: AffinityMessage[], myId: string, now = Date.now()): number {
  const perDay = new Map<string, number>();   // « sens:âge en jours » → nombre
  for (const m of messages) {
    const ageMs = now - new Date(m.sent_at).getTime();
    if (Number.isNaN(ageMs)) continue;
    const age = Math.max(0, Math.floor(ageMs / DAY_MS));
    const key = `${m.sender_id === myId ? 'out' : 'in'}:${age}`;
    perDay.set(key, Math.min(DAILY_CAP, (perDay.get(key) ?? 0) + 1));
  }

  let sent = 0;
  let received = 0;
  for (const [key, count] of perDay) {
    const [way, age] = key.split(':');
    const weight = count * 0.5 ** (Number(age) / HALF_LIFE_DAYS);
    if (way === 'out') sent += weight; else received += weight;
  }
  const mutual = Math.min(sent, received);
  return 2 * mutual + ONE_WAY_WEIGHT * (Math.max(sent, received) - mutual);
}

/** Étoiles (0 à 5) de chaque contact, à partir des scores de tous. */
export function starsFor(scores: Record<string, number>): Record<string, number> {
  const top = Math.max(FIVE_STARS_FLOOR, ...Object.values(scores));
  const stars: Record<string, number> = {};
  for (const [id, score] of Object.entries(scores)) {
    stars[id] = score <= 0
      ? 0
      : Math.min(5, Math.max(1, Math.round(5 * Math.log1p(score) / Math.log1p(top))));
  }
  return stars;
}
