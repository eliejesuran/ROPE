/**
 * Quatre téléphones et un groupe : ce dont partent les tests de groupe.
 * Le serveur est simulé (groupServer.ts), le reste est le code de l'app.
 */
import type { Group } from '../../services/groupStore';
import { GroupServer } from './groupServer';

export type User = Awaited<ReturnType<GroupServer['join']>>;
export let server: GroupServer;
export let ana: User, bob: User, cleo: User, dan: User;
export const G = '10000000-0000-4000-8000-000000000001';

/** À appeler une fois par fichier : quatre comptes neufs avant chaque test. */
export function fourPhones(): void {
  beforeEach(async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    server = new GroupServer();
    [ana, bob, cleo, dan] = [await server.join('Ana', 1), await server.join('Bob', 2), await server.join('Cléo', 3), await server.join('Dan', 4)];
  });
  afterEach(() => { for (const u of server.users.values()) u.device.outbox.stop(); });
}

export const group = (u: User): Group => u.device.groupStore.allGroups()[G];
export const label = (u: User) => u.device.groupStore.groupLabel(group(u), u.id);
export const until = async (ready: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 400; i++) {
    if (await ready()) return;
    await new Promise(r => setTimeout(r, 5));
  }
  throw new Error('attente trop longue');
};
/** Tout ce que cette personne a écrit est parti. */
export const flushed = (u: User) => until(async () => ((await u.device.secureFiles.getJSON<any[]>('outbox')) ?? []).every(i => i.refused));

export async function say(u: User, text: string, extra: object = {}): Promise<void> {
  await u.device.outbox.add({ convId: G, contactId: '', group: true, text, expiresIn: null, ...extra });
}
/** Liste rafraîchie : comme l'app au premier plan. */
export const list = (u: User) => u.device.cache.refreshConversations<any>(u.id);
/** Conversation ouverte : tout est rapatrié et lu. */
export const open = async (u: User) => { await list(u); await u.device.groups.receiveGroup(G, u.id, true); };
/** Ce qui s'affiche : « Auteur : texte », ou une ligne de l'app seule. */
export async function screen(u: User): Promise<string[]> {
  return (await u.device.messageStore.getHistory(G)).map(m =>
    m.sender_id === 'note' ? m.plaintext : `${m.sender_id === u.id ? 'Moi' : u.device.groupStore.memberLabel(group(u), m.sender_id)} : ${m.plaintext}`);
}

/** Ana crée « Famille » avec Bob et Cléo ; tous l'ont ouvert une fois. */
export async function family(): Promise<void> {
  await ana.device.groups.createGroup(G, ana.id, 'Famille', [bob.id, cleo.id]);
  await flushed(ana);
  for (const u of [bob, cleo]) await open(u);
}
