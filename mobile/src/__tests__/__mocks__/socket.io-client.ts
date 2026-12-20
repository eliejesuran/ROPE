/**
 * Mock de socket.io-client.
 *
 * Reproduit deux comportements dont dépend socket.ts :
 *   • 'connect_error' est réémis à CHAQUE tentative de reconnexion, pas
 *     seulement à la première ;
 *   • l'émetteur copie sa liste de handlers avant de les appeler, donc un
 *     handler qui fait removeAllListeners() n'empêche pas les suivants de
 *     tourner sur cet événement (comportement de @socket.io/component-emitter).
 */
type Handler = (...args: any[]) => void;

export class FakeSocket {
  id = 'fake-socket-id';
  connected = false;
  disconnectCalls = 0;
  connectCalls = 0;
  readonly emitted: Array<{ event: string; args: any[] }> = [];

  private handlers = new Map<string, Handler[]>();

  constructor(public url: string, public opts: any) {}

  on(event: string, fn: Handler): this {
    const list = this.handlers.get(event) ?? [];
    list.push(fn);
    this.handlers.set(event, list);
    return this;
  }

  once(event: string, fn: Handler): this {
    const wrapper: Handler = (...args) => { this.off(event, wrapper); fn(...args); };
    (wrapper as any).__original = fn;
    return this.on(event, wrapper);
  }

  off(event?: string, fn?: Handler): this {
    if (event === undefined) { this.handlers.clear(); return this; }
    if (!fn) { this.handlers.delete(event); return this; }
    const list = this.handlers.get(event) ?? [];
    this.handlers.set(event, list.filter(h => h !== fn && (h as any).__original !== fn));
    return this;
  }

  removeAllListeners(): this {
    this.handlers.clear();
    return this;
  }

  emit(event: string, ...args: any[]): this {
    this.emitted.push({ event, args });
    return this;
  }

  connect(): this { this.connectCalls++; return this; }

  disconnect(): this {
    this.disconnectCalls++;
    this.connected = false;
    return this;
  }

  // ── Pilotage de test ──────────────────────────────────────────────────

  /** Simule une connexion réussie. */
  __connect(): void {
    this.connected = true;
    this.__fire('connect');
  }

  /** Simule un échec de connexion (initial ou lors d'une reconnexion). */
  __failWith(message: string): void {
    this.connected = false;
    this.__fire('connect_error', new Error(message));
  }

  __fire(event: string, ...args: any[]): void {
    for (const fn of [...(this.handlers.get(event) ?? [])]) fn(...args);
  }

  __listenerCount(event: string): number {
    return (this.handlers.get(event) ?? []).length;
  }
}

const created: FakeSocket[] = [];

export function io(url: string, opts: any): FakeSocket {
  const s = new FakeSocket(url, opts);
  created.push(s);
  return s;
}

export type Socket = FakeSocket;

/** Dernier socket créé par connectSocket(). */
export function __lastSocket(): FakeSocket {
  if (created.length === 0) throw new Error('aucun socket créé');
  return created[created.length - 1];
}

export function __createdCount(): number {
  return created.length;
}
