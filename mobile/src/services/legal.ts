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
import { Alert, Linking } from 'react-native';

export const SITE_URL = 'https://ropeapp.eu';
export const PRIVACY_URL = `${SITE_URL}/confidentialite.html`;
export const TERMS_URL = `${SITE_URL}/cgu.html`;
export const SUPPORT_EMAIL = 'support@ropeapp.eu';

/** Ouvre une page légale dans le navigateur ; en cas d'échec, donne l'adresse. */
export async function openLegalPage(url: string): Promise<void> {
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert('Page indisponible', `Ouvrez cette adresse dans votre navigateur :\n${url}`);
  }
}
