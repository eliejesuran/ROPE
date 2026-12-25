/**
 * Pages légales du site (dossier-soumission/site, servi par Caddy sur SITE_DOMAIN).
 *
 * Exigences des stores :
 * - Apple 5.1.1 et Google Play : lien vers la politique de confidentialité
 *   DANS l'app, facile à trouver (pas seulement dans la fiche du store).
 * - Apple 1.2 (contenu échangé entre utilisateurs) : l'utilisateur accepte des
 *   conditions qui ne tolèrent aucun contenu ni comportement abusif.
 *
 * ⚠ Ces adresses doivent être celles du site en ligne : un lien mort pendant la
 * revue d'Apple vaut un rejet. Les ouvrir sur un téléphone avant chaque build.
 */
export const SITE_URL = 'https://ropeapp.eu';
export const PRIVACY_URL = `${SITE_URL}/confidentialite.html`;
export const TERMS_URL = `${SITE_URL}/cgu.html`;
export const SUPPORT_EMAIL = 'support@ropeapp.eu';
