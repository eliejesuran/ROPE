/**
 * Faux serveur de groupes, en mémoire : mêmes règles que backend/src/services/groups.js
 * pour ce qui compte ici (enveloppes, 409, lecture, membres). Le vrai est essayé
 * par live.test.ts.
 */
import type { GroupMessage, ServerGroup } from '../../services/api';
import { createDevice, FakeKeyServer, type Device } from './device';

interface User { id: string; device: Device; name: string | null; last4: string }
interface Stored extends Omit<GroupMessage, 'envelope'> { groupId: string; envelopes: Map<string, { ik: string; data: string }> }
interface GroupRecord {
  id: string; version: number; created: string; last: string | null;
  members: Map<string, { admin: boolean; muted: boolean; joined: string }>;
}

export class GroupServer {
  keys = new FakeKeyServer();
  users = new Map<string, User>();
  groups = new Map<string, GroupRecord>();
  messages: Stored[] = [];
  files = new Map<string, Set<string>>();       // fichier → membres qui l'attendent
  offline = new Set<string>();                  // appareils sans réseau
  loseNextReply = false;                        // traité par le serveur, réponse perdue en route
  private clock = 0;

  /** L'heure, jamais deux fois la même : l'ordre du serveur ne dépend pas de la vitesse du test. */
  now(): string { return new Date(this.clock = Math.max(this.clock + 1, Date.now())).toISOString(); }
  /** Les membres actuels sont là depuis longtemps. */
  settle(): void {
    for (const g of this.groups.values()) for (const m of g.members.values()) m.joined = new Date(Date.parse(m.joined) - 300_000).toISOString();
  }

  async join(name: string, n: number): Promise<User> {
    const id = `00000000-0000-4000-8000-00000000000${n}`;
    const user = { id, device: createDevice(name), name, last4: `000${n}` };
    this.users.set(id, user);
    await this.connect(user);
    return user;
  }

  /** Publie les clés de l'appareil et branche son API sur ce serveur. */
  async connect(user: User, device = user.device): Promise<void> {
    user.device = device;
    const known = this.users.has(user.id) && await this.identity(user.id).catch(() => null);
    await this.keys.uploadBundle(device, user.id, 5);
    const ik = this.keys.getIdentity(user.id).ikPub;
    if (known && known !== ik) for (const m of this.messages) if (m.envelopes.get(user.id)?.ik !== ik) m.envelopes.delete(user.id);
    Object.assign(device.api.groups, this.api(user.id, device));
    device.api.contacts.conversations = async () => { this.reach(user.id, device); return { conversations: [] }; };
    device.outbox.start(user.id);
  }

  private async identity(id: string) { return this.keys.getIdentity(id).ikPub; }
  private reach(id: string, device: Device): void {
    if (this.offline.has(id)) throw new device.ApiError('Pas de connexion.', true);
  }

  view(g: GroupRecord, me: string): ServerGroup {
    const mine = g.members.get(me)!;
    const waiting = this.messages.filter(m => m.groupId === g.id && m.envelopes.has(me));
    return {
      id: g.id, version: g.version, created_at: g.created, joined_at: mine.joined, is_admin: mine.admin, muted: mine.muted,
      last_message_at: g.last && g.last > mine.joined ? g.last : mine.joined,
      unread_count: waiting.filter(m => !m.silent).length, waiting_count: waiting.length,
      members: [...g.members].map(([id, m]) => {
        const u = this.users.get(id)!;
        return { id, display_name: u.name, phone_last4: u.last4, is_admin: m.admin, joined_at: m.joined, ik_pub: this.keys.getIdentity(id).ikPub };
      }),
    };
  }

  private leave(g: GroupRecord, id: string): void {
    g.members.delete(id);
    g.version++;
    for (const m of this.messages) if (m.groupId === g.id) m.envelopes.delete(id);
    if (g.members.size && ![...g.members.values()].some(m => m.admin)) [...g.members.values()][0].admin = true;
  }

  private api(me: string, device: Device): Device['api']['groups'] {
    const refuse = (status: number, text: string): never => { throw new device.ApiError(text, status === 429, status); };
    const enter = (id: string, admin = false): GroupRecord => {
      const g = this.groups.get(id);
      if (!g?.members.has(me)) return refuse(403, 'Vous ne faites plus partie de ce groupe.');
      if (admin && !g.members.get(me)!.admin) return refuse(403, 'Seul un administrateur du groupe peut faire cela.');
      return g;
    };
    // Comme le réseau : du JSON aller et retour, et jamais dans l'instant
    const call = <A extends unknown[], R>(run: (...args: A) => R) => async (...args: A): Promise<R> => {
      await new Promise(r => setTimeout(r, 0));
      this.reach(me, device);
      const answer = JSON.stringify(run(...JSON.parse(JSON.stringify(args), (_, v) => v ?? undefined)));
      if (this.loseNextReply) {
        this.loseNextReply = false;
        throw new device.ApiError('Pas de connexion.', true);
      }
      return JSON.parse(answer);
    };
    const admit = (g: GroupRecord, ids: string[]) => {
      for (const id of ids) if (!g.members.has(id)) g.members.set(id, { admin: false, muted: false, joined: this.now() });
      g.version++;
    };
    return {
      list: call(() => ({ groups: [...this.groups.values()].filter(g => g.members.has(me)).map(g => this.view(g, me)) })),
      get: call((id: string) => ({ group: this.view(enter(id), me) })),
      create: call((id: string, ids: string[]) => {
        if (!this.groups.has(id)) {
          const g: GroupRecord = { id, version: 0, created: this.now(), last: null, members: new Map() };
          g.members.set(me, { admin: true, muted: false, joined: g.created });
          admit(g, ids);
          this.groups.set(id, g);
        }
        return { group: this.view(enter(id), me) };
      }),
      add: call((id: string, ids: string[]) => { const g = enter(id, true); admit(g, ids); return { group: this.view(g, me) }; }),
      remove: call((id: string, who: string) => { this.leave(enter(id, who !== me), who); return { success: true }; }),
      setAdmin: call((id: string, who: string, admin: boolean) => {
        const g = enter(id, true);
        g.members.get(who)!.admin = admin;
        g.version++;
        return { group: this.view(g, me) };
      }),
      setMuted: call((id: string, muted: boolean) => { enter(id).members.get(me)!.muted = muted; return { success: true }; }),
      bundles: call((id: string, ids: string[]) => {
        const g = enter(id);
        return { bundles: ids.filter(i => g.members.has(i)).map(userId => ({ userId, ...this.keys.getBundle(userId) })) };
      }),
      send: call((id: string, m: any) => {
        const again = this.messages.find(x => x.id === m.id);
        if (again) return { id: again.id, sentAt: again.sent_at, expiresAt: again.expires_at };
        const g = enter(id);
        if (m.version !== g.version) return refuse(409, 'Le groupe a changé');
        const others = [...g.members.keys()].filter(x => x !== me);
        const given = new Map<string, any>(m.envelopes.map((e: any) => [e.to, e]));
        if (others.some(x => given.get(x)?.ik !== this.keys.getIdentity(x).ikPub)) return refuse(409, 'Le groupe a changé');
        const sent_at = this.now();
        const expires_at = m.expiresIn ? new Date(Date.parse(sent_at) + m.expiresIn * 1000).toISOString() : null;
        this.messages.push({
          id: m.id, groupId: id, sender_id: me, ciphertext: m.ciphertext, iv: m.iv, silent: !!m.silent, sent_at, expires_at,
          envelopes: new Map(others.map(x => [x, { ik: given.get(x).ik, data: given.get(x).data }])),
        });
        if (!m.silent) g.last = sent_at;
        if (m.mediaId) this.files.set(m.mediaId, new Set(others));
        return { id: m.id, sentAt: sent_at, expiresAt: expires_at };
      }),
      pending: call((id: string, after?: string) => {
        enter(id);
        const from = after ? this.messages.findIndex(m => m.id === after) + 1 : 0;
        return {
          messages: this.messages.slice(from).filter(m => m.groupId === id && m.envelopes.has(me)).slice(0, 50)
            .map(({ envelopes, groupId, ...m }) => ({ ...m, envelope: envelopes.get(me)!.data })),
        };
      }),
      markRead: call((id: string, ids: string[]) => {
        for (const m of this.messages) if (m.groupId === id && ids.includes(m.id)) m.envelopes.delete(me);
        return { success: true };
      }),
    };
  }
}
