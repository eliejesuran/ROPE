import { io, Socket } from 'socket.io-client';
import * as SecureStore from 'expo-secure-store';
import { AppState } from 'react-native';
import { API_URL as BASE_URL } from './config';
import { api } from './api';
import { setOffline } from './connection';

let socket: Socket | null = null;

// Module-level — added once, not on every connectSocket() call (fixes the listener leak)
AppState.addEventListener('change', (state) => {
  // App quittée ou téléphone verrouillé : le dire au serveur. iOS gèle l'app sans
  // fermer la connexion, et le serveur nous croirait en ligne jusqu'à 45 s : les
  // messages reçus entre-temps n'auraient ni notification ni pastille.
  if (state === 'background') {
    socket?.disconnect();
    return;
  }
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
    // Relu à chaque connexion : le jeton est renouvelé en cours de route (upkeep.ts)
    auth: (send) => {
      SecureStore.getItemAsync('auth_token')
        .then(current => send({ token: current ?? token }), () => send({ token }));
    },
    transports: ['websocket'],
    reconnection: true,
    reconnectionDelay: 2000,
    reconnectionAttempts: Infinity,
    timeout: 10000,
  });
  socket = s;
  // Un écran a pu s'abonner avant que le socket n'existe (premier affichage
  // après la connexion, démarrage hors ligne)
  if (newMessageCb) s.on('message:new', newMessageCb);
  if (groupEventCb) listenToGroups(s, groupEventCb);
  if (reconnectCb)  s.on('connect', reconnectCb);

  s.on('connect', () => setOffline(false));
  // Socket coupé : le réseau, ou lui seul ? Une requête tranche, sauf si c'est
  // nous qui l'avons coupé (app en arrière-plan)
  s.on('disconnect', (reason) => {
    if (reason !== 'io client disconnect') api.ping().catch(() => {});
  });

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
      authRejectedCb?.();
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

// Jeton refusé → session effacée (onAuthRejected). Erreur réseau → session
// conservée, l'app continue sans temps réel.
function isAuthError(err: Error): boolean {
  return err.message === 'Invalid token' || err.message === 'Authentication required';
}

let authRejectedCb: (() => void) | null = null;

/** Jeton refusé par le serveur, au démarrage ou à n'importe quelle reconnexion. */
export function onAuthRejected(callback: () => void) {
  authRejectedCb = callback;
}

export function getSocket(): Socket | null {
  return socket;
}

export function disconnectSocket() {
  socket?.removeAllListeners();
  socket?.disconnect();
  socket = null;
}

// Les abonnements sont gardés ici, pas seulement sur le socket : ils sont
// rebranchés sur chaque nouveau socket (voir connectSocket).
let newMessageCb: ((msg: any) => void) | null = null;

export function onNewMessage(callback: (msg: any) => void) {
  offNewMessage();
  newMessageCb = callback;
  socket?.on('message:new', callback);
}

export function offNewMessage() {
  newMessageCb = null;
  socket?.off('message:new');
}

// Groupes : un message attend, ou les membres ont changé (`changed`). L'événement
// ne porte que l'identifiant du groupe ; à l'écran d'aller chercher la suite.
type GroupListener = (groupId: string, changed: boolean) => void;
let groupEventCb: GroupListener | null = null;

function listenToGroups(s: Socket, callback: GroupListener) {
  s.on('group:message', ({ groupId }: { groupId: string }) => callback(groupId, false));
  s.on('group:changed', ({ groupId }: { groupId: string }) => callback(groupId, true));
}

export function onGroupEvent(callback: GroupListener) {
  offGroupEvent();
  groupEventCb = callback;
  if (socket) listenToGroups(socket, callback);
}

export function offGroupEvent() {
  groupEventCb = null;
  socket?.off('group:message');
  socket?.off('group:changed');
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
