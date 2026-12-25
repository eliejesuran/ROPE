/**
 * Photos et messages vocaux : aller-retour avec le serveur.
 *
 * Le serveur ne garde un fichier que le temps de la livraison (30 jours au
 * plus) : dès qu'il est rangé ici, on lui dit de l'effacer. Tous ceux d'une
 * conversation ouverte sont donc récupérés, affichés ou non. Dans un groupe, on
 * peut préférer ne prendre une photo qu'en la touchant.
 */
import { api, isTransient } from './api';
import { decodeContent, mediaOf, type MediaRef } from './content';
import {
  forgetFile, hasMedia, makeMediaDir, mediaPath, openFile,
} from './mediaFiles';
import { uint8ArrayToBase64 } from './aes';
import { onWipe } from './secureFiles';
import * as FileSystem from 'expo-file-system/legacy';

/** Le serveur ne l'a plus : inutile d'insister. */
export class MediaGone extends Error {}

/** Ce fichier n'est pas une photo que ROPE envoie : il n'est pas confié au décodeur d'images. */
export class NotAPhoto extends Error {}

/** L'app envoie du JPEG de 1 600 px au plus (photos.ts). Marge pour une version future. */
const PHOTO_MAX_SIDE = 4096;

/** Dimensions annoncées par l'en-tête d'un JPEG, ou null si ce n'en est pas un. */
export function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 8 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) { i++; continue; }                       // remplissage
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) return { height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8] };
    i += 2 + ((b[i + 2] << 8) | b[i + 3]);
  }
  return null;
}

const gone     = new Set<string>();
const inFlight = new Map<string, Promise<void>>();

/** Récupère un fichier s'il n'est pas déjà sur ce téléphone. */
export function fetchMedia(convId: string, ref: MediaRef): Promise<void> {
  let run = inFlight.get(ref.id);
  if (!run) {
    run = doFetch(convId, ref).finally(() => inFlight.delete(ref.id));
    inFlight.set(ref.id, run);
  }
  return run;
}

async function doFetch(convId: string, ref: MediaRef): Promise<void> {
  if (await hasMedia(convId, ref.id)) return;
  if (gone.has(ref.id)) throw new MediaGone();
  await makeMediaDir(convId);
  const target = mediaPath(convId, ref.id);
  const part   = `${target}.part`;
  try {
    await api.media.download(ref.id, part);
    await openFile(part, ref);      // entier et intact, avant de l'effacer du serveur
    await FileSystem.moveAsync({ from: part, to: target });
  } catch (err: any) {
    await forgetFile(part);
    if (err.status === 404) { gone.add(ref.id); throw new MediaGone(); }
    throw err;
  }
  api.media.remove(ref.id).catch(() => {});   // sinon, le serveur l'efface à 30 jours
}

/** Récupère tout ce qui manque dans une conversation, l'un après l'autre. `photos` : avec les photos. */
export async function fetchAllMedia(
  convId: string, history: Array<{ plaintext: string }>, photos = true,
): Promise<void> {
  for (const { plaintext } of history) {
    const ref = mediaOf(plaintext);
    if (!ref || gone.has(ref.id)) continue;
    if (!photos && decodeContent(plaintext).kind === 'photo') continue;
    try {
      await fetchMedia(convId, ref);
    } catch (err) {
      if (isTransient(err)) return;     // plus de réseau : à la prochaine passe
    }
  }
}

/** Contenu lisible, récupéré au besoin. */
export async function readMedia(convId: string, ref: MediaRef): Promise<Uint8Array> {
  await fetchMedia(convId, ref);
  return openFile(mediaPath(convId, ref.id), ref);
}

// ── Photos déchiffrées, en mémoire ──────────────────────────────────────────
// Jamais écrites en clair sur le disque. Les dernières vues sont gardées, pour
// ne pas les redéchiffrer à chaque défilement.

const CACHE_MAX_CHARS = 12_000_000;
const cache = new Map<string, string>();

export const cachedPhoto = (id: string): string | undefined => cache.get(id);

export async function loadPhoto(convId: string, ref: MediaRef): Promise<string> {
  const known = cache.get(ref.id);
  if (known) return known;
  const bytes = await readMedia(convId, ref);
  // Quelques octets peuvent décrire une image immense, qui épuiserait la mémoire
  const size = jpegSize(bytes);
  if (!size || !size.width || !size.height || Math.max(size.width, size.height) > PHOTO_MAX_SIDE) throw new NotAPhoto();
  const uri = `data:image/jpeg;base64,${uint8ArrayToBase64(bytes)}`;
  cache.set(ref.id, uri);
  let total = 0;
  for (const u of cache.values()) total += u.length;
  for (const [id, u] of cache) {          // la plus ancienne d'abord
    if (total <= CACHE_MAX_CHARS || id === ref.id) break;
    cache.delete(id);
    total -= u.length;
  }
  return uri;
}

onWipe(() => { cache.clear(); gone.clear(); });
