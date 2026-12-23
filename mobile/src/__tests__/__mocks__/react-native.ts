/**
 * Mock minimal de react-native : AppState (socket.ts, pour relancer la connexion
 * au retour au premier plan) et Platform (dataExport.ts).
 */
export const Platform = { OS: 'ios' };

type Listener = (state: string) => void;

const listeners: Listener[] = [];

export const AppState = {
  currentState: 'active',
  addEventListener(_event: string, handler: Listener) {
    listeners.push(handler);
    return { remove: () => { const i = listeners.indexOf(handler); if (i >= 0) listeners.splice(i, 1); } };
  },
};

/** Pilotage de test : simule un changement d'état de l'app. */
export function __setAppState(state: string): void {
  AppState.currentState = state;
  for (const l of [...listeners]) l(state);
}
