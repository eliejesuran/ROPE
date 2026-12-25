import * as FileSystem from 'expo-file-system/legacy';
import * as SecureStore from 'expo-secure-store';
import { API_URL as BASE_URL } from './config';
import { setOffline } from './connection';
import type { KeyBundle } from './crypto';

async function getToken(): Promise<string | null> {
  return SecureStore.getItemAsync('auth_token');
}

/**
 * `transient` : l'échec vient du réseau ou d'un serveur momentanément
 * indisponible, la même requête peut réussir plus tard. Un refus du serveur
 * (403, 404…) ne l'est pas : réessayer ne servirait à rien.
 */
export class ApiError extends Error {
  /** `status` : réponse HTTP du serveur, absente s'il n'a pas répondu. */
  constructor(message: string, readonly transient: boolean, readonly status?: number) {
    super(message);
    this.name = 'ApiError';
  }
}

export function isTransient(err: unknown): boolean {
  return (err as ApiError)?.transient === true;
}

const OFFLINE     = 'Pas de connexion. Vérifiez votre réseau, puis réessayez.';
const UNAVAILABLE = 'Le serveur ne répond pas. Réessayez dans un instant.';

// Une requête lancée juste avant une coupure peut rester pendue une minute sur
// iOS, sans fin sur Android. Couper une écriture ne dit pas si le serveur l'a
// reçue, comme toute réponse perdue : elles supportent d'être refaites (message :
// clientId ; session : ensureSession).
const READ_TIMEOUT_MS  = 15000;
const WRITE_TIMEOUT_MS = 20000;
const FILE_TIMEOUT_MS  = 120000;

async function request<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = await getToken();

  const isRead  = !options.method || options.method === 'GET';
  const abort   = new AbortController();
  const timeout = setTimeout(() => abort.abort(), isRead ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS);

  try {
    let res: Response;
    try {
      res = await fetch(`${BASE_URL}${path}`, {
        ...options,
        signal: abort.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...options.headers,
        },
      });
    } catch {
      setOffline(true);
      throw new ApiError(OFFLINE, true);
    }

    let data: any;
    try {
      data = await res.json();
    } catch {
      // Réponse coupée en route, ou page d'erreur du proxy (backend arrêté)
      setOffline(true);
      throw new ApiError(UNAVAILABLE, true, res.status);
    }
    setOffline(false);
    if (!res.ok) {
      throw new ApiError(data.error || 'Échec de la demande', res.status >= 500 || res.status === 429, res.status);
    }
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Envoi ou réception d'un fichier, de disque à réseau sans passer par
 * JavaScript. Mêmes erreurs que `request`.
 */
async function transfer(
  mediaPath: string,
  start: (url: string, options: { headers: Record<string, string>; sessionType: number }) =>
    { run: () => Promise<{ status: number; body?: string } | null | undefined>; cancel: () => Promise<void> },
): Promise<void> {
  const token = await getToken();
  const task = start(`${BASE_URL}/api/media/${mediaPath}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    // Au premier plan : en arrière-plan, iOS attendrait le réseau sans rien dire
    sessionType: FileSystem.FileSystemSessionType.FOREGROUND,
  });
  const timeout = setTimeout(() => { task.cancel().catch(() => {}); }, FILE_TIMEOUT_MS);
  let res: { status: number; body?: string } | null | undefined;
  try {
    res = await task.run();
  } catch {
    res = null;
  } finally {
    clearTimeout(timeout);
  }
  if (!res) {
    setOffline(true);
    throw new ApiError(OFFLINE, true);
  }
  setOffline(false);
  if (res.status >= 200 && res.status < 300) return;
  let error = UNAVAILABLE;
  try { error = JSON.parse(res.body ?? '').error || error; } catch { /* page du proxy */ }
  throw new ApiError(error, res.status >= 500 || res.status === 429, res.status);
}

export interface ServerGroup {
  id: string;
  version: number;              // augmente à chaque changement de membre
  created_at: string;
  joined_at: string;
  is_admin: boolean;
  muted: boolean;
  last_message_at: string;
  unread_count: number;
  waiting_count: number;        // non lus, et changements de nom ou de description
  members: Array<{
    id: string; display_name: string | null; phone_last4: string;
    is_admin: boolean; joined_at: string; ik_pub: string | null;
  }>;
}

export interface GroupMessage {
  id: string;
  sender_id: string;
  ciphertext: string;
  iv: string;
  envelope: string;             // clé du message, chiffrée pour ce téléphone
  silent: boolean;
  sent_at: string;
  expires_at: string | null;
}

export type ReportReason = 'harassment' | 'spam' | 'illegal' | 'other';

const post = (body?: unknown) => ({ method: 'POST', body: JSON.stringify(body ?? {}) });
const put  = (body: unknown) => ({ method: 'PUT', body: JSON.stringify(body) });

// ── Auth ──────────────────────────────────────────────────────────────────────

export const api = {
  /** Le serveur répond-il ? Met à jour l'état de la connexion (connection.ts). */
  ping: () => request<{ status: string }>('/health'),

  auth: {
    requestOtp: (phone: string) =>
      request<{ success: boolean; devCode?: string }>('/api/auth/request-otp', {
        method: 'POST',
        body: JSON.stringify({ phone }),
      }),

    verifyOtp: (phone: string, code: string, publicKey: string) =>
      request<{ token: string; user: { id: string; displayName: string; phoneLast4: string } }>(
        '/api/auth/verify-otp',
        { method: 'POST', body: JSON.stringify({ phone, code, publicKey }) }
      ),

    /** Nouveau jeton de 30 jours, contre l'actuel. */
    refresh: () => request<{ token: string }>('/api/auth/refresh', { method: 'POST' }),

    /** Ferme la session côté serveur : le jeton ne vaut plus rien, plus de notifications. */
    logout: () => request<{ success: boolean }>('/api/auth/logout', { method: 'POST' }),
  },

  contacts: {
    find: (phone: string) =>
      request<{
        user: { id: string; displayName: string; phoneLast4: string; publicKey: string };
        conversationId: string;
      }>('/api/contacts/find', { method: 'POST', body: JSON.stringify({ phone }) }),

    conversations: () =>
      request<{ conversations: any[] }>('/api/contacts/conversations'),

    /** Lesquels de ces numéros (E.164, 250 au plus) ont ROPE. Rien n'est conservé. */
    match: (phones: string[]) =>
      request<{
        matches: Array<{ phone: string; id: string; displayName: string | null; phoneLast4: string }>;
      }>('/api/contacts/match', { method: 'POST', body: JSON.stringify({ phones }) }),
  },

  messages: {
    /** Vaut lecture : seulement pour une conversation ouverte. */
    get: (conversationId: string, before?: string) =>
      request<{ messages: any[] }>(
        `/api/messages/${conversationId}${before ? `?before=${before}` : ''}`
      ),

    /** Les mêmes messages, qui restent non lus (aperçu de la liste, inbox.ts). */
    peek: (conversationId: string, before?: string) =>
      request<{ messages: any[] }>(
        `/api/messages/${conversationId}/peek${before ? `?before=${before}` : ''}`
      ),

    /** `clientId` : identifiant d'envoi. Renvoyé après une réponse perdue, il évite le doublon. */
    send: (conversationId: string, ciphertext: string, iv: string, ratchetHeader?: string, expiresIn?: number | null, clientId?: string, mediaId?: string) =>
      request<{ id: string; sentAt: string; expiresAt: string | null }>('/api/messages', {
        method: 'POST',
        body: JSON.stringify({ conversationId, ciphertext, iv, ratchetHeader, expiresIn: expiresIn ?? undefined, clientId, mediaId }),
      }),
  },

  /** Groupes (groups.ts). Le serveur connaît les membres, pas le nom du groupe. */
  groups: {
    list: () => request<{ groups: ServerGroup[] }>('/api/groups'),
    get:  (id: string) => request<{ group: ServerGroup }>(`/api/groups/${id}`),
    /** `id` tiré par l'app : refait après une réponse perdue, il ne crée pas deux groupes. */
    create: (id: string, memberIds: string[]) =>
      request<{ group: ServerGroup }>('/api/groups', post({ id, memberIds })),
    add: (id: string, memberIds: string[]) =>
      request<{ group: ServerGroup }>(`/api/groups/${id}/members`, post({ memberIds })),
    /** Soi-même : quitter le groupe. */
    remove: (id: string, userId: string) =>
      request<{ success: boolean }>(`/api/groups/${id}/members/${userId}`, { method: 'DELETE' }),
    setAdmin: (id: string, userId: string, admin: boolean) =>
      request<{ group: ServerGroup }>(`/api/groups/${id}/members/${userId}/admin`, put({ admin })),
    setMuted: (id: string, muted: boolean) =>
      request<{ success: boolean }>(`/api/groups/${id}/muted`, put({ muted })),
    bundles: (id: string, userIds: string[]) =>
      request<{ bundles: Array<KeyBundle & { userId: string }> }>(`/api/groups/${id}/bundles`, post({ userIds })),
    send: (id: string, message: {
      id: string; version: number; ciphertext: string; iv: string; envelopes: unknown;
      expiresIn: number | null; mediaId?: string; silent?: boolean;
    }) => request<{ id: string; sentAt: string; expiresAt: string | null }>(`/api/groups/${id}/messages`, post(message)),
    /** Ce qui attend ce téléphone, du plus ancien au plus récent. Ne le marque pas lu. */
    pending: (id: string, after?: string) =>
      request<{ messages: GroupMessage[] }>(`/api/groups/${id}/messages${after ? `?after=${after}` : ''}`),
    /** Rangés ici : le serveur efface ce qui nous était destiné. */
    markRead: (id: string, ids: string[]) =>
      request<{ success: boolean }>(`/api/groups/${id}/messages/read`, post({ ids })),
  },

  /** Photos et messages vocaux, déjà chiffrés (mediaFiles.ts). */
  media: {
    upload: (id: string, conversationId: string, fileUri: string, inGroup = false) =>
      transfer(`${id}?${inGroup ? 'groupId' : 'conversationId'}=${conversationId}`, (url, options) => {
        const task = FileSystem.createUploadTask(url, fileUri, {
          ...options,
          headers: { ...options.headers, 'Content-Type': 'application/octet-stream' },
          httpMethod: 'PUT',
          uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
        });
        return { run: () => task.uploadAsync(), cancel: () => task.cancelAsync() };
      }),

    download: (id: string, fileUri: string) =>
      transfer(id, (url, options) => {
        const task = FileSystem.createDownloadResumable(url, fileUri, options);
        return { run: () => task.downloadAsync(), cancel: () => task.cancelAsync() };
      }),

    remove: (id: string) => request<{ success: boolean }>(`/api/media/${id}`, { method: 'DELETE' }),
  },

  account: {
    delete: () => request('/api/account', { method: 'DELETE' }),
    export: () => request<{
      exportedAt: string;
      user: { id: string; phoneLast4: string; displayName: string | null; createdAt: string };
      conversations: Array<{ id: string; contactLast4: string; contactDisplayName: string | null; startedAt: string; messageCount: number }>;
      note: string;
    }>('/api/account/export'),
    /** null = plus de nom : les contacts voient la fin du numéro. */
    updateDisplayName: (displayName: string | null) =>
      request<{ displayName: string | null }>('/api/account/display-name', {
        method: 'PATCH',
        body: JSON.stringify({ displayName }),
      }),
  },

  keys: {
    uploadBundle: (bundle: {
      ikPub: string; ikSigningPub: string;
      spkPub: string; spkSig: string; spkId: number;
      oneTimePreKeys: Array<{ id: number; pub: string }>;
    }) => request('/api/keys/bundle', { method: 'PUT', body: JSON.stringify(bundle) }),

    getBundle: (userId: string) =>
      request<{
        userId: string; ikPub: string; ikSigningPub: string;
        spkPub: string; spkSig: string; spkId: number;
        opk: { id: number; pub: string } | null;
      }>(`/api/keys/bundle/${userId}`),

    getIdentity: (userId: string) =>
      request<{ userId: string; ikPub: string }>(`/api/keys/identity/${userId}`),

    postX3DHInit: (conversationId: string, data: { ikPub: string; ekPub: string; opkId: number | null; spkId?: number | null }) =>
      request('/api/keys/x3dh-init', {
        method: 'POST',
        body: JSON.stringify({ conversationId, ...data }),
      }),

    /** null s'il n'existe aucune init pour cette conversation. */
    getX3DHInit: async (conversationId: string):
      Promise<{ initiatorId: string; ikPub: string; ekPub: string; opkId: number | null; spkId: number | null } | null> => {
      try {
        return await request<{ initiatorId: string; ikPub: string; ekPub: string; opkId: number | null; spkId: number | null }>(
          `/api/keys/x3dh-init/${conversationId}`
        );
      } catch (err: any) {
        if (err.message === 'No X3DH init found') return null;
        throw err;
      }
    },

    deleteX3DHInit: (conversationId: string) =>
      request(`/api/keys/x3dh-init/${conversationId}`, { method: 'DELETE' }),

    getStatus: () =>
      request<{ opkCount: number; spkId: number | null; spkCreatedAt: string | null }>(
        '/api/keys/status'
      ),
  },

  push: {
    register: (token: string, platform: 'ios' | 'android') =>
      request('/api/push/register', {
        method: 'POST',
        body: JSON.stringify({ token, platform }),
      }),
    unregister: (token: string) =>
      request('/api/push/unregister', {
        method: 'DELETE',
        body: JSON.stringify({ token }),
      }),
  },

  moderation: {
    // Seul le motif est transmis, jamais le contenu des messages
    report: (conversationId: string, reason: ReportReason) =>
      request<{ success: boolean }>('/api/moderation/reports', post({ conversationId, reason })),

    /** Un membre, ou tout le groupe si `userId` est absent. */
    reportInGroup: (groupId: string, reason: ReportReason, userId?: string) =>
      request<{ success: boolean }>('/api/moderation/reports', post({ groupId, userId, reason })),

    blockedIds: async () =>
      (await request<{ blockedIds: string[] }>('/api/moderation/blocks')).blockedIds,

    block: (userId: string) =>
      request<{ success: boolean }>('/api/moderation/blocks', {
        method: 'POST',
        body: JSON.stringify({ userId }),
      }),

    unblock: (userId: string) =>
      request<{ success: boolean }>(`/api/moderation/blocks/${userId}`, { method: 'DELETE' }),
  },
};
