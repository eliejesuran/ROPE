/**
 * Mock de expo-file-system/legacy — système de fichiers en mémoire.
 * Une instance de ce module = un appareil (voir helpers/device.ts).
 */
export const documentDirectory = 'file:///doc/';
export const cacheDirectory    = 'file:///cache/';

const disk = new Map<string, string>();

export async function getInfoAsync(uri: string): Promise<{ exists: boolean; uri: string; size?: number }> {
  const content = disk.get(uri);
  return content === undefined
    ? { exists: false, uri }
    : { exists: true, uri, size: Buffer.byteLength(content, 'utf8') };
}

export async function readAsStringAsync(uri: string): Promise<string> {
  const content = disk.get(uri);
  if (content === undefined) throw new Error(`File does not exist: ${uri}`);
  return content;
}

export async function writeAsStringAsync(uri: string, contents: string): Promise<void> {
  disk.set(uri, contents);
}

export async function makeDirectoryAsync(_uri: string, _opts?: { intermediates?: boolean }): Promise<void> {
  // Répertoires implicites — les chemins complets servent de clés.
}

/** Noms des fichiers et des dossiers, sans chemin, comme le vrai module. */
export async function readDirectoryAsync(uri: string): Promise<string[]> {
  const inside = [...disk.keys()].filter(k => k.startsWith(uri)).map(k => k.slice(uri.length).split('/')[0]);
  return [...new Set(inside)];
}

export async function deleteAsync(uri: string, opts: { idempotent?: boolean } = {}): Promise<void> {
  if (uri.endsWith('/')) {                     // suppression récursive d'un dossier
    for (const key of [...disk.keys()]) if (key.startsWith(uri)) disk.delete(key);
    return;
  }
  if (!disk.has(uri) && !opts.idempotent) throw new Error(`File does not exist: ${uri}`);
  disk.delete(uri);
}

export async function moveAsync({ from, to }: { from: string; to: string }): Promise<void> {
  const content = disk.get(from);
  if (content === undefined) throw new Error(`File does not exist: ${from}`);
  disk.set(to, content);
  disk.delete(from);
}

// ── Transferts : vraies requêtes HTTP (live.test.ts, devBot.test.ts) ────────
export enum FileSystemSessionType { BACKGROUND = 0, FOREGROUND = 1 }
export enum FileSystemUploadType { BINARY_CONTENT = 0, MULTIPART = 1 }

export function createUploadTask(url: string, fileUri: string, options: any) {
  return {
    async uploadAsync() {
      const body = Buffer.from(disk.get(fileUri)!.slice('b64:'.length), 'base64');
      const res = await fetch(url, { method: options.httpMethod, headers: options.headers, body });
      return { status: res.status, body: await res.text() };
    },
    async cancelAsync() {},
  };
}

export function createDownloadResumable(url: string, fileUri: string, options: any) {
  return {
    async downloadAsync() {
      const res = await fetch(url, { headers: options.headers });
      // Comme le vrai module : le corps est écrit même si c'est une erreur
      disk.set(fileUri, `b64:${Buffer.from(await res.arrayBuffer()).toString('base64')}`);
      return { status: res.status, uri: fileUri };
    },
    async cancelAsync() {},
  };
}

// ── Helpers de test ─────────────────────────────────────────────────────────

export function __files(): string[] {
  return [...disk.keys()].sort();
}

export function __raw(uri: string): string | undefined {
  return disk.get(uri);
}

export function __corrupt(uri: string, contents: string): void {
  disk.set(uri, contents);
}

/** Copie du disque — sert à simuler un redémarrage de l'app. */
export function __export(): Record<string, string> {
  return Object.fromEntries(disk);
}

export function __import(data: Record<string, string>): void {
  disk.clear();
  for (const [k, v] of Object.entries(data)) disk.set(k, v);
}
