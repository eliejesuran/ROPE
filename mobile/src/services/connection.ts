/**
 * Le serveur est-il joignable ? Déduit des vraies requêtes (api.ts) et du socket
 * (socket.ts), pas du Wi-Fi : un réseau affiché peut ne mener nulle part.
 */
type Listener = (offline: boolean) => void;

let offline = false;
const listeners = new Set<Listener>();

export function isOffline(): boolean {
  return offline;
}

export function setOffline(value: boolean): void {
  if (value === offline) return;
  offline = value;
  for (const l of [...listeners]) l(value);
}

export function onConnectionChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
