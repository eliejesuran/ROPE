/**
 * Mock de expo-secure-store — trousseau en mémoire.
 *
 * Une instance de ce module = un appareil (voir helpers/device.ts, qui isole
 * le registre de modules Jest par appareil simulé).
 *
 * Reproduit la limite documentée de 2048 octets par valeur (elle fait échouer
 * l'écriture sur Android) : toute écriture au-delà est enregistrée dans
 * __oversizeWrites() pour être assertée par les tests.
 */
export const MAX_VALUE_BYTES = 2048;

const keychain = new Map<string, string>();
const oversize: Array<{ key: string; bytes: number }> = [];
let throwOnOversize = false;

export async function getItemAsync(key: string): Promise<string | null> {
  const v = keychain.get(key);
  return v === undefined ? null : v;
}

export async function setItemAsync(key: string, value: string): Promise<void> {
  const bytes = Buffer.byteLength(value, 'utf8');
  if (bytes > MAX_VALUE_BYTES) {
    oversize.push({ key, bytes });
    if (throwOnOversize) {
      throw new Error(`Encrypted value cannot be longer than ${MAX_VALUE_BYTES} bytes`);
    }
  }
  keychain.set(key, value);
}

export async function deleteItemAsync(key: string): Promise<void> {
  keychain.delete(key);
}

// ── Helpers de test ─────────────────────────────────────────────────────────

export function __keys(): string[] {
  return [...keychain.keys()].sort();
}

export function __oversizeWrites(): Array<{ key: string; bytes: number }> {
  return [...oversize];
}

export function __setThrowOnOversize(on: boolean): void {
  throwOnOversize = on;
}

/** Copie du trousseau — sert à simuler un redémarrage de l'app. */
export function __export(): Record<string, string> {
  return Object.fromEntries(keychain);
}

export function __import(data: Record<string, string>): void {
  keychain.clear();
  for (const [k, v] of Object.entries(data)) keychain.set(k, v);
}
