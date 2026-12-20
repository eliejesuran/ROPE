import { io, Socket } from 'socket.io-client';
import * as SecureStore from 'expo-secure-store';
import { AppState } from 'react-native';

const BASE_URL = process.env.EXPO_PUBLIC_API_URL || 'http://localhost:3000';

let socket: Socket | null = null;

// Module-level — added once, not on every connectSocket() call (fixes the listener leak)
AppState.addEventListener('change', (state) => {
  if (state === 'active' && socket && !socket.connected) {
    console.log('[Socket] App active, reconnecting...');
    socket.connect();
  }
});

export async function connectSocket(): Promise<Socket> {
  const token = await SecureStore.getItemAsync('auth_token');
  if (!token) throw new Error('No auth token');

  if (socket?.connected) return socket;

  if (socket) {
    socket.removeAllListeners();
    socket.disconnect();
    socket = null;
  }

  const s = io(BASE_URL, {
    auth: { token },
    transports: ['websocket'],
    reconnection: true,
    reconnectionDelay: 2000,
    reconnectionAttempts: Infinity,
    timeout: 10000,
  });
  socket = s;

  // Handler permanent : 'connect_error' est réémis à CHAQUE tentative de
  // reconnexion, pas seulement à la première. Seule une erreur
  // d'authentification justifie de démolir le socket — un jeton refusé ne
  // redeviendra jamais valide. Détruire le socket sur une erreur réseau
  // annulerait `reconnectionAttempts: Infinity` et tuerait le temps réel
  // jusqu'au redémarrage de l'app.
  s.on('connect_error', (err) => {
    if (isAuthError(err)) {
      console.error('[Socket] Authentification refusée :', err.message);
      s.removeAllListeners();
      s.disconnect();
      if (socket === s) socket = null;
      return;
    }
    console.warn('[Socket] Connexion échouée, nouvelle tentative :', err.message);
  });

  // Promesse de la PREMIÈRE tentative uniquement : ses deux handlers se
  // retirent l'un l'autre, sinon celui qui n'a pas tiré resterait armé.
  return new Promise((resolve, reject) => {
    const onConnect = () => {
      s.off('connect_error', onFirstError);
      console.log('[Socket] Connecté :', s.id);
      resolve(s);
    };
    const onFirstError = (err: Error) => {
      s.off('connect', onConnect);
      reject(err);
    };
    s.once('connect', onConnect);
    s.once('connect_error', onFirstError);
  });
}

// authContext distingue ces deux cas : jeton refusé → session effacée,
// erreur réseau → session conservée, l'app continue sans temps réel.
function isAuthError(err: Error): boolean {
  return err.message === 'Invalid token' || err.message === 'Authentication required';
}

export function getSocket(): Socket | null {
  return socket;
}

export function disconnectSocket() {
  socket?.removeAllListeners();
  socket?.disconnect();
  socket = null;
}

export function onNewMessage(callback: (msg: any) => void) {
  if (!socket) return;
  socket.off('message:new');
  socket.on('message:new', callback);
}

export function offNewMessage() {
  socket?.off('message:new');
}

// 'connect' fires again after every reconnection (e.g. app back from
// background) — messages sent meanwhile were never delivered via socket,
// so screens use this to trigger a catch-up fetch.
let reconnectCb: (() => void) | null = null;

export function onReconnect(callback: () => void) {
  offReconnect();
  reconnectCb = callback;
  socket?.on('connect', callback);
}

export function offReconnect() {
  if (reconnectCb) {
    socket?.off('connect', reconnectCb);
    reconnectCb = null;
  }
}
