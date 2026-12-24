/**
 * Entretien de la session : jeton de 30 jours renouvelé, clés publiées tenues à
 * jour, sans jamais reprendre le compte à un autre téléphone.
 */
import * as SecureStore from 'expo-secure-store';
import { api, ApiError } from '../services/api';
import { getOrCreateDeviceKeypair, getOrCreateSignedPreKey } from '../services/crypto';
import { renewKeys, renewToken, upkeep, upkeepDone } from '../services/upkeep';

const ME = 'moi';
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

let uploads: any[];
let server: { ikPub: string | null; opkCount: number; spkId: number | null; spkCreatedAt: string | null };

beforeEach(async () => {
  uploads = [];
  const { publicKey } = await getOrCreateDeviceKeypair();
  const { spkId } = await getOrCreateSignedPreKey();
  server = { ikPub: publicKey, opkCount: 10, spkId, spkCreatedAt: daysAgo(1) };
  api.keys.getIdentity = async () => {
    if (!server.ikPub) throw new ApiError('No key bundle for this user', false, 404);
    return { userId: ME, ikPub: server.ikPub };
  };
  api.keys.getStatus = async () => server;
  api.keys.uploadBundle = async (bundle) => { uploads.push(bundle); };
  await SecureStore.setItemAsync('auth_token', 'ancien');
  api.auth.refresh = async () => ({ token: 'neuf' });
});

describe('jeton', () => {
  it('est remplacé par le nouveau', async () => {
    await renewToken();
    expect(await SecureStore.getItemAsync('auth_token')).toBe('neuf');
  });

  it('se déconnecter pendant la demande ne rouvre pas la session', async () => {
    api.auth.refresh = async () => {
      await SecureStore.deleteItemAsync('auth_token');
      return { token: 'neuf' };
    };
    await renewToken();
    expect(await SecureStore.getItemAsync('auth_token')).toBeNull();
  });
});

describe('clés publiées', () => {
  it('rien à faire : rien n\'est envoyé', async () => {
    await renewKeys(ME);
    expect(uploads).toEqual([]);
  });

  it('clés à usage unique presque épuisées : dix nouvelles', async () => {
    server.opkCount = 4;
    await renewKeys(ME);
    expect(uploads).toHaveLength(1);
    expect(uploads[0].oneTimePreKeys).toHaveLength(10);
    expect(uploads[0].spkId).toBe(server.spkId);
  });

  it('clé signée d\'une semaine : changée', async () => {
    server.spkCreatedAt = daysAgo(8);
    await renewKeys(ME);
    expect(uploads[0].spkId).toBe(server.spkId! + 1);
    expect(uploads[0].oneTimePreKeys).toEqual([]);
  });

  it('envoi raté : la même clé est renvoyée, celle du serveur reste utilisable', async () => {
    const online = api.keys.uploadBundle;
    server.spkCreatedAt = daysAgo(8);
    api.keys.uploadBundle = async () => { throw new ApiError('réseau', true); };
    for (let i = 0; i < 5; i++) await renewKeys(ME).catch(() => {});
    expect(await SecureStore.getItemAsync(`spk_priv_${server.spkId}`)).toBeTruthy();

    api.keys.uploadBundle = online;
    await renewKeys(ME);
    expect(uploads[0].spkId).toBe(server.spkId! + 1);
  });

  it('compte ouvert depuis sur un autre téléphone : ne lui reprend rien', async () => {
    Object.assign(server, { ikPub: 'autre-telephone', opkCount: 0, spkCreatedAt: daysAgo(30) });
    await renewKeys(ME);
    expect(uploads).toEqual([]);
  });

  it('envoi coupé à la première connexion : les clés sont publiées ici', async () => {
    Object.assign(server, { ikPub: null, opkCount: 0, spkId: null, spkCreatedAt: null });
    await renewKeys(ME);
    expect(uploads[0].oneTimePreKeys).toHaveLength(10);
  });
});

describe('cadence', () => {
  afterEach(() => jest.restoreAllMocks());

  it('une fois par jour, et dès le retour suivant après un échec', async () => {
    let calls = 0;
    let offline = true;
    api.auth.refresh = async () => {
      calls++;
      if (offline) throw new ApiError('réseau', true);
      return { token: 'neuf' };
    };
    await upkeep(ME);
    offline = false;
    await upkeep(ME);
    await upkeep(ME);
    expect(calls).toBe(2);

    const later = Date.now() + DAY + 1000;
    jest.spyOn(Date, 'now').mockReturnValue(later);
    await upkeep(ME);
    expect(calls).toBe(3);

    upkeepDone();                                // connexion : tout est neuf
    await upkeep(ME);
    expect(calls).toBe(3);
  });
});
