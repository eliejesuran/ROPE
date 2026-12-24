/**
 * Mock minimal de react-native : AppState (socket.ts, pour relancer la connexion
 * au retour au premier plan), Platform (dataExport.ts), Settings (region.ts) et de quoi charger theme.ts.
 */
export const Platform = { OS: 'ios' };
export const StyleSheet = { create: <T>(styles: T): T => styles };
export const useColorScheme = () => 'dark';
export const Settings = { get: (_key: string): unknown => 'fr_BE' };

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
