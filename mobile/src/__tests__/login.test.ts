/** Connexion : ce qui est gardé, ce qui est effacé, et quand (services/login.ts). */
import * as SecureStore from 'expo-secure-store';
import * as FileSystem from 'expo-file-system/legacy';
import { api } from '../services/api';
import { getOrCreateDeviceKeypair } from '../services/crypto';
import { getPlaintext, setPlaintext } from '../services/messageStore';
import { forgetPreviousInstall, logIn } from '../services/login';

const ME = '+32471000001';
const OTHER = '+32471000002';
const verify = jest.spyOn(api.auth, 'verifyOtp');
const accept = () => verify.mockResolvedValue({
  token: 'jeton', user: { id: 'u1', displayName: '', phoneLast4: '0001' },
});
const disk = FileSystem as any, keychain = SecureStore as any;

beforeEach(async () => {
  keychain.__import({});
  disk.__import({});
  accept();
  await logIn(ME, '111111');
  await setPlaintext('conv', 'm1', 'souvenir');
});

describe('changement de compte', () => {
  it('code refusé : rien n\'est effacé', async () => {
    const before = await getOrCreateDeviceKeypair();
    verify.mockRejectedValue(new Error('Ce code est faux ou a expiré.'));
    await expect(logIn(OTHER, '000000')).rejects.toThrow('faux');
    expect(await getPlaintext('conv', 'm1')).toBe('souvenir');
    expect(await getOrCreateDeviceKeypair()).toEqual(before);
    expect(await SecureStore.getItemAsync('state_owner_phone')).toBe(ME);
  });

  it('code accepté : l\'autre compte part d\'une identité neuve, celle envoyée au serveur', async () => {
    const before = await getOrCreateDeviceKeypair();
    const { publicKey } = await logIn(OTHER, '222222');
    expect(await getPlaintext('conv', 'm1')).toBeNull();
    expect(publicKey).not.toBe(before.publicKey);
    expect(await getOrCreateDeviceKeypair()).toEqual({ publicKey });
    expect(verify).toHaveBeenLastCalledWith(OTHER, '222222', publicKey);
  });

  it('même compte, numéro écrit autrement : tout est gardé', async () => {
    const before = await getOrCreateDeviceKeypair();
    await logIn('0032 471 00 00 01', '111111');
    expect(await getPlaintext('conv', 'm1')).toBe('souvenir');
    expect(await getOrCreateDeviceKeypair()).toEqual(before);
  });
});

describe('installation', () => {
  it('mise à jour depuis une version sans marque : session, clés et messages gardés', async () => {
    const keys = keychain.__keys();
    await forgetPreviousInstall();
    await forgetPreviousInstall();
    expect(keychain.__keys()).toEqual(keys);
    expect(await getPlaintext('conv', 'm1')).toBe('souvenir');
  });

  it('app réinstallée : le trousseau d\'avant ne rouvre pas la session', async () => {
    disk.__import({});                       // iOS efface les fichiers, pas le trousseau
    await forgetPreviousInstall();
    expect(keychain.__keys()).toEqual([]);

    await logIn(ME, '111111');               // la suite se garde normalement
    const keys = keychain.__keys();
    await forgetPreviousInstall();
    expect(keychain.__keys()).toEqual(keys);
  });

  it('disque illisible : rien n\'est effacé', async () => {
    const spy = jest.spyOn(FileSystem, 'readDirectoryAsync').mockRejectedValue(new Error('illisible'));
    const keys = keychain.__keys();
    await forgetPreviousInstall();
    spy.mockRestore();
    expect(keychain.__keys()).toEqual(keys);
  });
});
