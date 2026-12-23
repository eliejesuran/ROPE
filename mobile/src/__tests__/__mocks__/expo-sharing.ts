/** Mock de expo-sharing : retient ce qui a été partagé, et le contenu à cet instant. */
import * as FileSystem from './expo-file-system-legacy';

export const __shared: Array<{ uri: string; content: string; options: any }> = [];
let available = true;
let failure: Error | null = null;

export async function isAvailableAsync(): Promise<boolean> { return available; }

export async function shareAsync(uri: string, options: any): Promise<void> {
  __shared.push({ uri, content: await FileSystem.readAsStringAsync(uri), options });
  if (failure) throw failure;
}

export function __setAvailable(v: boolean): void { available = v; }
export function __failWith(err: Error | null): void { failure = err; }
