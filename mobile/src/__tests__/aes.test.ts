/**
 * Primitives AES-256-GCM (node-forge) + helpers base64.
 *
 * Enjeu : ces primitives chiffrent TOUT — messages Double Ratchet, état du
 * ratchet sur disque, historique local. Et le format annoncé
 * (`base64(cipher ‖ tag 16 octets)`) doit rester interopérable avec Web Crypto,
 * sinon un futur client web ne pourra plus relire les messages.
 */
import { webcrypto, randomBytes } from 'crypto';
import {
  aesGcmEncryptString, aesGcmDecryptString,
  uint8ArrayToBase64, b64ToU8, u8ToBin, b64ToBin, binToB64, concatU8,
  IV_SIZE, TAG_SIZE,
} from '../services/aes';

const key = () => new Uint8Array(randomBytes(32));

describe('aesGcmEncryptString / aesGcmDecryptString', () => {
  it('fait un aller-retour sur du texte simple', async () => {
    const k = key();
    const { ciphertext, iv } = await aesGcmEncryptString(k, 'Bonjour ROPE');
    expect(await aesGcmDecryptString(k, ciphertext, iv)).toBe('Bonjour ROPE');
  });

  it('gère la chaîne vide', async () => {
    const k = key();
    const { ciphertext, iv } = await aesGcmEncryptString(k, '');
    expect(await aesGcmDecryptString(k, ciphertext, iv)).toBe('');
  });

  it('gère unicode, emojis et accents', async () => {
    const k = key();
    const msg = 'Ça va très bien 🔒🇪🇺 — 日本語も';
    const { ciphertext, iv } = await aesGcmEncryptString(k, msg);
    expect(await aesGcmDecryptString(k, ciphertext, iv)).toBe(msg);
  });

  it('gère un message long (10 000 caractères)', async () => {
    const k = key();
    const msg = 'a'.repeat(10000);
    const { ciphertext, iv } = await aesGcmEncryptString(k, msg);
    expect(await aesGcmDecryptString(k, ciphertext, iv)).toBe(msg);
  });

  it('produit un IV de 12 octets et un tag de 16 octets', async () => {
    const k = key();
    const { ciphertext, iv } = await aesGcmEncryptString(k, 'x');
    expect(b64ToU8(iv).length).toBe(IV_SIZE);
    // 1 octet de clair + tag de 16
    expect(b64ToU8(ciphertext).length).toBe(1 + TAG_SIZE);
  });

  it('un IV aléatoire par message — deux chiffrés identiques sont impossibles', async () => {
    const k = key();
    const a = await aesGcmEncryptString(k, 'même message');
    const b = await aesGcmEncryptString(k, 'même message');
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(a.iv).not.toBe(b.iv);
  });

  it('le chiffré ne contient pas le clair', async () => {
    const k = key();
    const { ciphertext } = await aesGcmEncryptString(k, 'code secret 4242');
    expect(Buffer.from(ciphertext, 'base64').toString('utf8')).not.toContain('4242');
  });

  it('échoue avec une autre clé', async () => {
    const { ciphertext, iv } = await aesGcmEncryptString(key(), 'secret');
    await expect(aesGcmDecryptString(key(), ciphertext, iv)).rejects.toThrow();
  });

  it('échoue si le chiffré est altéré (tag GCM)', async () => {
    const k = key();
    const { ciphertext, iv } = await aesGcmEncryptString(k, 'secret');
    const bytes = b64ToU8(ciphertext);
    bytes[0] ^= 0xff;
    await expect(aesGcmDecryptString(k, uint8ArrayToBase64(bytes), iv)).rejects.toThrow();
  });

  it('échoue si le tag est altéré', async () => {
    const k = key();
    const { ciphertext, iv } = await aesGcmEncryptString(k, 'secret');
    const bytes = b64ToU8(ciphertext);
    bytes[bytes.length - 1] ^= 0xff;
    await expect(aesGcmDecryptString(k, uint8ArrayToBase64(bytes), iv)).rejects.toThrow();
  });

  it('échoue si l\'IV est altéré', async () => {
    const k = key();
    const { ciphertext, iv } = await aesGcmEncryptString(k, 'secret');
    const ivBytes = b64ToU8(iv);
    ivBytes[0] ^= 0xff;
    await expect(aesGcmDecryptString(k, ciphertext, uint8ArrayToBase64(ivBytes))).rejects.toThrow();
  });
});

describe('interopérabilité Web Crypto (format annoncé dans docs/SECURITE.md)', () => {
  const subtle = webcrypto.subtle;
  const bytes = (b64: string) => Buffer.from(b64, 'base64');   // Buffer : typage BufferSource strict

  it('ce que node-forge chiffre, Web Crypto le déchiffre', async () => {
    const raw = randomBytes(32);
    const { ciphertext, iv } = await aesGcmEncryptString(new Uint8Array(raw), 'interop 🔒');

    const webKey = await subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['decrypt']);
    const plain  = await subtle.decrypt({ name: 'AES-GCM', iv: bytes(iv) }, webKey, bytes(ciphertext));
    expect(Buffer.from(plain).toString('utf8')).toBe('interop 🔒');
  });

  it('ce que Web Crypto chiffre, node-forge le déchiffre', async () => {
    const raw = randomBytes(32);
    const webKey  = await subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt']);
    const ivBytes = randomBytes(12);
    const enc = await subtle.encrypt({ name: 'AES-GCM', iv: ivBytes }, webKey, Buffer.from('interop inverse'));

    const plain = await aesGcmDecryptString(
      new Uint8Array(raw),
      uint8ArrayToBase64(new Uint8Array(enc)),
      uint8ArrayToBase64(new Uint8Array(ivBytes)),
    );
    expect(plain).toBe('interop inverse');
  });
});

describe('helpers base64 / binaire', () => {
  it('uint8ArrayToBase64 ↔ b64ToU8 sont réciproques sur les 256 octets', () => {
    const all = new Uint8Array(256);
    for (let i = 0; i < 256; i++) all[i] = i;
    expect([...b64ToU8(uint8ArrayToBase64(all))]).toEqual([...all]);
  });

  it('u8ToBin ↔ b64ToBin ↔ binToB64 restent cohérents', () => {
    const bytes = new Uint8Array([0, 1, 127, 128, 254, 255]);
    const b64 = binToB64(u8ToBin(bytes));
    expect(b64ToBin(b64)).toBe(u8ToBin(bytes));
    expect([...b64ToU8(b64)]).toEqual([...bytes]);
  });

  it('concatU8 concatène dans l\'ordre', () => {
    const out = concatU8(new Uint8Array([1, 2]), new Uint8Array([]), new Uint8Array([3]));
    expect([...out]).toEqual([1, 2, 3]);
  });

  it('concatU8 sans argument renvoie un tableau vide', () => {
    expect(concatU8().length).toBe(0);
  });
});
