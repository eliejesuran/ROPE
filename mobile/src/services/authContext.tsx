import React, { createContext, useContext, useState, useEffect } from 'react';
import * as SecureStore from 'expo-secure-store';
import * as Notifications from 'expo-notifications';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { AppState, Platform } from 'react-native';
import { api } from './api';
import {
  getOrCreateSignedPreKey,
  generateOneTimePreKeys,
} from './crypto';
import { forgetPreviousInstall, logIn } from './login';
import { outbox } from './outbox';
import { connectSocket, disconnectSocket, onAuthRejected } from './socket';
import { clearBadge } from './conversationCache';
import { renewKeys, upkeep, upkeepDone } from './upkeep';

interface User {
  id: string;
  displayName: string | null;
  phoneLast4: string;
}

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  requestOtp: (phone: string) => Promise<{ devCode?: string }>;
  verifyOtp: (phone: string, code: string) => Promise<void>;
  logout: () => Promise<void>;
  /** Nom vu par les contacts ; null l'efface. */
  updateDisplayName: (name: string | null) => Promise<void>;
}

const LOGOUT_WAIT_MS = 3000;

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // La file d'envoi suit le compte connecté
  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    outbox.start(userId);
    return () => outbox.stop();
  }, [userId]);

  // Jeton, clés et notifications, au lancement puis au retour dans l'app
  useEffect(() => {
    if (!userId) return;
    upkeep(userId);
    registerPushToken({ ask: false });
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') upkeep(userId);
    });
    return () => sub.remove();
  }, [userId]);

  useEffect(() => {
    // Jeton refusé, au démarrage ou plus tard : retour à la connexion. Les
    // messages et les clés restent sur le téléphone pour ce même compte.
    onAuthRejected(async () => {
      console.warn('[Auth] Token rejected by server, clearing session');
      await SecureStore.deleteItemAsync('auth_token');
      await SecureStore.deleteItemAsync('user_data');
      clearBadge();
      setUser(null);
    });

    // Restaurer la session existante au démarrage, sans attendre le réseau :
    // hors ligne, l'app s'ouvre sur ce que le téléphone sait déjà
    (async () => {
      try {
        await forgetPreviousInstall();
        const token = await SecureStore.getItemAsync('auth_token');
        const userData = await SecureStore.getItemAsync('user_data');

        if (token && userData) {
          const parsed = JSON.parse(userData);
          setUser(parsed);
          console.log('[Auth] Session restored for userId:', parsed.id);
          connectSocket().catch((err) => {
            console.warn('[Auth] Socket unavailable for now:', err.message);
          });
        }
      } catch (err) {
        console.warn('[Auth] Failed to restore session:', err);
        await SecureStore.deleteItemAsync('auth_token');
        await SecureStore.deleteItemAsync('user_data');
      } finally {
        setIsLoading(false);
      }
    })();
  }, []);

  async function uploadKeyBundle(ikPub: string) {
    const spk  = await getOrCreateSignedPreKey();
    const uploaded = await SecureStore.getItemAsync('opks_uploaded');
    const opks = uploaded ? [] : await generateOneTimePreKeys(10);
    await api.keys.uploadBundle({
      ikPub,
      ikSigningPub:  spk.ikSigningPub,
      spkPub:        spk.spkPub,
      spkSig:        spk.spkSig,
      spkId:         spk.spkId,
      oneTimePreKeys: opks,
    });
    if (!uploaded) await SecureStore.setItemAsync('opks_uploaded', 'true');
  }

  /** `ask` : demander l'autorisation si elle ne l'a jamais été (à la connexion). */
  async function registerPushToken({ ask }: { ask: boolean }) {
    try {
      // Remote push was removed from Expo Go in SDK 53+ — a development build
      // (eas build --profile development) is required to test notifications.
      if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) {
        console.log('[Push] Expo Go ne supporte pas les push distants — build EAS requis');
        return;
      }

      const { status: existing } = await Notifications.getPermissionsAsync();
      let finalStatus = existing;
      if (existing !== 'granted' && ask) {
        const { status } = await Notifications.requestPermissionsAsync();
        finalStatus = status;
      }
      if (finalStatus !== 'granted') return;

      const projectId = Constants.expoConfig?.extra?.eas?.projectId;
      const { data: token } = await Notifications.getExpoPushTokenAsync(
        projectId ? { projectId } : undefined
      );
      const platform = Platform.OS === 'ios' ? 'ios' : 'android';
      await api.push.register(token, platform);
      await SecureStore.setItemAsync('push_token', token);
    } catch (err: any) {
      console.warn('[Push] Token registration failed:', err.message);
    }
  }

  const requestOtp = async (phone: string) => {
    const result = await api.auth.requestOtp(phone);
    return { devCode: result.devCode };
  };

  const verifyOtp = async (phone: string, code: string) => {
    const { user: loggedIn, publicKey } = await logIn(phone, code);
    upkeepDone();
    setUser(loggedIn);

    connectSocket().catch((err) => {
      console.warn('[Auth] Socket connect failed after login:', err.message);
    });

    // Upload key bundle then check rotation + push in background
    uploadKeyBundle(publicKey)
      .then(() => renewKeys(loggedIn.id))
      .catch((err) => console.warn('[Auth] Key bundle upload failed:', err.message));

    registerPushToken({ ask: true });
  };

  const logout = async () => {
    disconnectSocket();
    const pushToken = await SecureStore.getItemAsync('push_token');
    if (pushToken) {
      api.push.unregister(pushToken).catch(() => {});
      await SecureStore.deleteItemAsync('push_token');
    }
    // Avant d'oublier le jeton, qui sert à le demander. Sans réseau, on n'attend pas
    await Promise.race([
      api.auth.logout().catch(() => {}),
      new Promise(resolve => setTimeout(resolve, LOGOUT_WAIT_MS)),
    ]);
    await SecureStore.deleteItemAsync('auth_token');
    await SecureStore.deleteItemAsync('user_data');
    clearBadge();
    setUser(null);
  };

  const updateDisplayName = async (name: string | null) => {
    if (!user) return;
    const { displayName } = await api.account.updateDisplayName(name);
    const next = { ...user, displayName };
    await SecureStore.setItemAsync('user_data', JSON.stringify(next));
    setUser(next);
  };

  return (
    <AuthContext.Provider value={{ user, isLoading, requestOtp, verifyOtp, logout, updateDisplayName }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
