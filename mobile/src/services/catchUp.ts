/**
 * Rattrapage : va chercher sur le serveur ce que le socket n'a pas livré.
 *
 * Au retour du réseau, plusieurs signaux arrivent presque ensemble (app au
 * premier plan, socket reconnecté), et le premier tombe souvent AVANT que le
 * réseau ne marche vraiment. Deux règles en découlent :
 *   • un signal reçu pendant une passe en relance une après elle : il ne doit
 *     jamais se confondre avec une passe déjà condamnée à échouer ;
 *   • une passe qui échoue pour une raison passagère est retentée toute seule.
 *     Le socket reconnecté ne suffit pas : il ne rejoue pas les messages manqués.
 */
const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000];

export interface CatchUp {
  /** Demande une passe. Résout quand elle est finie, réussie ou non. */
  request(): Promise<void>;
  /** Arrête tout (écran quitté) : plus aucune passe ni nouvelle tentative. */
  stop(): void;
}

export function createCatchUp(
  pass: () => Promise<void>,
  shouldRetry: (err: unknown) => boolean,
  delays: number[] = RETRY_DELAYS_MS,
): CatchUp {
  let running: Promise<void> | null = null;
  let again    = false;
  let stopped  = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function run(): Promise<void> {
    do {
      again = false;
      try {
        await pass();
        failures = 0;
      } catch (err) {
        if (stopped || again) continue;
        if (shouldRetry(err)) {
          const delay = delays[Math.min(failures, delays.length - 1)];
          failures++;
          timer = setTimeout(request, delay);
        }
      }
    } while (again && !stopped);
  }

  function request(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (running) { again = true; return running; }
    clearTimeout(timer);
    running = run().finally(() => { running = null; });
    return running;
  }

  return {
    request,
    stop() { stopped = true; clearTimeout(timer); },
  };
}

/**
 * Récupère les messages manqués, dans l'ordre chronologique.
 *
 * Le serveur rend les messages par pages, la plus récente d'abord. Après une
 * longue absence, une seule page laisserait un trou entre elle et l'historique
 * local : on remonte jusqu'à un message déjà connu, ou jusqu'au début de
 * l'historique local. Tout est rendu du plus ancien au plus récent, l'ordre
 * dans lequel le Double Ratchet doit déchiffrer.
 *
 * `enough` : sans historique local, dit si les pages lues suffisent. Une seule
 * après une réinstallation (le reste est illisible), davantage pour un contact
 * tout neuf qui a déjà beaucoup écrit.
 */
export async function fetchMissed<T extends { id: string; sent_at: string }>(
  fetchPage: (before?: string) => Promise<T[]>,
  local: Array<{ id: string; sent_at: string }>,
  pageSize = 50,
  maxPages = 10,
  enough: (messages: T[]) => boolean = () => true,
): Promise<{ messages: T[]; reachedStart: boolean }> {
  const known = new Set(local.map(m => m.id));
  const localStart = local.length ? new Date(local[0].sent_at).getTime() : null;

  let messages = await fetchPage();
  let lastSize = messages.length;
  for (let pages = 1; pages < maxPages && lastSize >= pageSize; pages++) {
    const oldest = messages[0];
    const joined = localStart === null
      ? enough(messages)
      : known.has(oldest.id)
      || new Date(oldest.sent_at).getTime() <= localStart;
    if (joined) break;
    const older = await fetchPage(oldest.sent_at);
    lastSize = older.length;
    messages = [...older, ...messages];
  }
  return { messages, reachedStart: lastSize < pageSize };
}
