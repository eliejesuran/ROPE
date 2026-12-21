/**
 * URL du backend, fixée au moment du build : Expo remplace
 * process.env.EXPO_PUBLIC_API_URL par sa valeur dans le bundle.
 *
 * - Développement : http accepté. Sans EXPO_PUBLIC_API_URL (cas normal),
 *   le backend est cherché sur la machine qui sert Metro, port 3000 : l'app
 *   suit le Mac quand son adresse change (Wi-Fi, partage de connexion), au
 *   lieu de viser une IP figée dans mobile/.env. Le simulateur parle à Metro
 *   par localhost, il obtient donc http://localhost:3000. Une URL mise dans
 *   mobile/.env reste prioritaire (backend distant, ngrok).
 * - Build de distribution (preview, production) : URL obligatoire, en https.
 *   Sinon l'app s'arrête au démarrage avec un message explicite, au lieu
 *   d'appeler en silence un localhost qui n'existe pas sur le téléphone, ou
 *   d'envoyer des données en clair. mobile/app.config.js bloque déjà le build
 *   dans ce cas : ceci est la seconde barrière.
 */

const DEV_DEFAULT  = 'http://localhost:3000';
const DEV_API_PORT = 3000;

/**
 * « 192.168.1.41:8081 », « http://localhost:8081/index.bundle?… » ou
 * « [::1]:8081 » → http://<même hôte>:3000. null si rien d'exploitable.
 */
export function devApiUrlFromHost(hostUri: string | null | undefined): string | null {
  const host = (hostUri ?? '')
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')   // schéma
    .split(/[/?#]/)[0]                          // chemin, requête
    .replace(/:\d+$/, '');                      // port de Metro
  if (!host) return null;
  return `http://${host}:${DEV_API_PORT}`;
}

export function resolveApiUrl(raw: string | undefined, isDev: boolean, devHost?: string | null): string {
  const url = (raw ?? '').trim().replace(/\/+$/, '');
  if (isDev) return url || devApiUrlFromHost(devHost) || DEV_DEFAULT;
  if (!url) {
    throw new Error('EXPO_PUBLIC_API_URL manquant dans ce build (voir mobile/eas.json)');
  }
  if (!/^https:\/\/[^\s/]+/.test(url)) {
    throw new Error(`EXPO_PUBLIC_API_URL doit être en https:// dans un build de distribution (reçu : ${url})`);
  }
  return url;
}

// __DEV__ n'existe que dans React Native ; sous Jest (Node), on est en dev.
const inReactNative = typeof __DEV__ !== 'undefined';
const isDev = inReactNative ? __DEV__ : process.env.NODE_ENV !== 'production';

/** Hôte par lequel l'app a joint Metro (développement seulement). */
function metroHost(): string | null {
  if (!inReactNative || !__DEV__) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Constants = require('expo-constants').default;
    const fromManifest: string | undefined = Constants?.expoConfig?.hostUri;
    if (fromManifest) return fromManifest;
  } catch { /* manifeste indisponible : on tente l'URL du bundle */ }
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { NativeModules } = require('react-native');
    const src = NativeModules?.SourceCode;
    const scriptURL: string | undefined = src?.getConstants?.().scriptURL ?? src?.scriptURL;
    if (scriptURL && /^https?:\/\//.test(scriptURL)) return scriptURL;
  } catch { /* rien : défaut localhost */ }
  return null;
}

export const API_URL = resolveApiUrl(process.env.EXPO_PUBLIC_API_URL, isDev, metroHost());

if (inReactNative && __DEV__) console.log('[Config] API :', API_URL);
