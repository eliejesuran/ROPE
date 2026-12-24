/**
 * Mock de expo-crypto : getRandomBytesAsync adossé au CSPRNG de Node.
 * (aléa réel — les tests crypto doivent valider de vraies clés)
 */
import { randomBytes, randomUUID as nodeRandomUUID } from 'crypto';

export async function getRandomBytesAsync(byteCount: number): Promise<Uint8Array> {
  return new Uint8Array(randomBytes(byteCount));
}

export function getRandomBytes(byteCount: number): Uint8Array {
  return new Uint8Array(randomBytes(byteCount));
}

export function randomUUID(): string {
  return nodeRandomUUID();
}
