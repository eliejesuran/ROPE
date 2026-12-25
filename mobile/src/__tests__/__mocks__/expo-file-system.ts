/**
 * Mock de expo-file-system (nouvelle interface) : même disque en mémoire que
 * expo-file-system/legacy. Un fichier binaire y est rangé en base64, marqué.
 */
import { __corrupt, __raw } from './expo-file-system-legacy';

const BINARY = 'b64:';

export class File {
  constructor(readonly uri: string) {}

  async bytes(): Promise<Uint8Array> {
    const raw = __raw(this.uri);
    if (raw === undefined) throw new Error(`File does not exist: ${this.uri}`);
    return new Uint8Array(raw.startsWith(BINARY)
      ? Buffer.from(raw.slice(BINARY.length), 'base64')
      : Buffer.from(raw, 'utf8'));
  }

  write(content: Uint8Array): void {
    __corrupt(this.uri, BINARY + Buffer.from(content).toString('base64'));
  }
}
