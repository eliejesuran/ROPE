// Limites communes aux messages à deux et aux messages de groupe.

// Par compte et par jour. Un message ordinaire pèse moins de 1 ko, enregistrement compris
const BYTES_MAX_PER_DAY = 20 * 1024 * 1024;
const ROW_BYTES = 512;

const TTL_MAX_S = 365 * 24 * 60 * 60;   // l'app propose 7 jours au plus
const isTtl = (value) => Number.isInteger(value) && value > 0 && value <= TTL_MAX_S;

module.exports = { BYTES_MAX_PER_DAY, ROW_BYTES, TTL_MAX_S, isTtl };
