import * as SecureStore from 'expo-secure-store';
import { API_URL as BASE_URL } from './config';

async function getToken(): Promise<string | null> {
  return SecureStore.getItemAsync('auth_token');
}

/**
 * `transient` : l'échec vient du réseau ou d'un serveur momentanément
 * indisponible, la même requête peut réussir plus tard. Un refus du serveur
 * (403, 404…) ne l'est pas : réessayer ne servirait à rien.
 */
export class ApiError extends Error {
  constructor(message: string, readonly transient: boolean) {
    super(message);
    this.name = 'ApiError';
  }
}

export function isTransient(err: unknown): boolean {
  return (err as ApiError)?.transient === true;
}

const OFFLINE     = 'Pas de connexion. Vérifiez votre réseau, puis réessayez.';
const UNAVAILABLE = 'Le serveur ne répond pas. Réessayez dans un instant.';

// Une lecture lancée juste avant le retour du réseau peut rester pendue une
// minute (délai d'iOS). Seules les lectures sont coupées : abandonner un envoi
// ne dirait pas si le serveur l'a reçu.
const READ_TIMEOUT_MS = 15000;

async function request<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = await getToken();

  const isRead  = !options.method || options.method === 'GET';
  const abort   = isRead ? new AbortController() : null;
  const timeout = abort ? setTimeout(() => abort.abort(), READ_TIMEOUT_MS) : undefined;

  try {
    let res: Response;
    try {
      res = await fetch(`${BASE_URL}${path}`, {
        ...options,
        ...(abort ? { signal: abort.signal } : {}),
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...options.headers,
        },
      });
    } catch {
      throw new ApiError(OFFLINE, true);
    }

    let data: any;
    try {
      data = await res.json();
    } catch {
      // Réponse coupée en route, ou page d'erreur du proxy (backend arrêté)
      throw new ApiError(UNAVAILABLE, true);
    }
    if (!res.ok) {
      throw new ApiError(data.error || 'Request failed', res.status >= 500 || res.status === 429);
    }
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

// ── Auth ──────────────────────────────────────────────────────────────────────

export const api = {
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
    get: (conversationId: string, before?: string) =>
      request<{ messages: any[] }>(
        `/api/messages/${conversationId}${before ? `?before=${before}` : ''}`
      ),

    send: (conversationId: string, ciphertext: string, iv: string, ratchetHeader?: string, expiresIn?: number | null) =>
      request<{ id: string; sentAt: string; expiresAt: string | null }>('/api/messages', {
        method: 'POST',
        body: JSON.stringify({ conversationId, ciphertext, iv, ratchetHeader, expiresIn: expiresIn ?? undefined }),
      }),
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
    report: (conversationId: string, reason: 'harassment' | 'spam' | 'illegal' | 'other') =>
      request<{ success: boolean }>('/api/moderation/reports', {
        method: 'POST',
        body: JSON.stringify({ conversationId, reason }),
      }),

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
