/**
 * URL du backend, fixée au moment du build : Expo remplace
 * process.env.EXPO_PUBLIC_API_URL par sa valeur dans le bundle.
 *
 * - Développement : défaut http://localhost:3000, http accepté (réseau local,
 *   valeur prise dans mobile/.env).
 * - Build de distribution (preview, production) : URL obligatoire, en https.
 *   Sinon l'app s'arrête au démarrage avec un message explicite, au lieu
 *   d'appeler en silence un localhost qui n'existe pas sur le téléphone, ou
 *   d'envoyer des données en clair. mobile/app.config.js bloque déjà le build
 *   dans ce cas : ceci est la seconde barrière.
 */

const DEV_DEFAULT = 'http://localhost:3000';

export function resolveApiUrl(raw: string | undefined, isDev: boolean): string {
  const url = (raw ?? '').trim().replace(/\/+$/, '');
  if (isDev) return url || DEV_DEFAULT;
  if (!url) {
    throw new Error('EXPO_PUBLIC_API_URL manquant dans ce build (voir mobile/eas.json)');
  }
  if (!/^https:\/\/[^\s/]+/.test(url)) {
    throw new Error(`EXPO_PUBLIC_API_URL doit être en https:// dans un build de distribution (reçu : ${url})`);
  }
  return url;
}

// __DEV__ n'existe que dans React Native ; sous Jest (Node), on est en dev.
const isDev = typeof __DEV__ !== 'undefined' ? __DEV__ : process.env.NODE_ENV !== 'production';

export const API_URL = resolveApiUrl(process.env.EXPO_PUBLIC_API_URL, isDev);
