/**
 * Compte de test « bot » : permet d'essayer ROPE avec un seul iPhone.
 *
 * Il tourne sur le Mac avec le MÊME code de chiffrement que l'app
 * (services/crypto.ts, services/session.ts) contre le backend local, et
 * répond automatiquement à chaque message reçu. Son trousseau est conservé
 * dans ROPE_BOT_DIR : un redémarrage du bot garde ses clés et ses sessions.
 *
 * Désactivé par défaut. Lancer :
 *   ROPE_BOT=1 npx jest src/__tests__/devBot.test.ts
 * Options : ROPE_BOT_PHONE  (défaut +32499000099)
 *           ROPE_BOT_MINUTES (défaut 45)
 *           ROPE_BOT_DIR    (journal + trousseau, défaut $TMPDIR/rope-bot)
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createDevice } from './helpers/device';

const ENABLED = process.env.ROPE_BOT === '1';
const PHONE   = process.env.ROPE_BOT_PHONE ?? '+32499000099';
const MINUTES = Number(process.env.ROPE_BOT_MINUTES ?? 45);
const DIR     = process.env.ROPE_BOT_DIR ?? path.join(os.tmpdir(), 'rope-bot');
const POLL_MS = 5000;   // 2 requêtes par cycle : bien sous la limite de 1000 / 15 min

const LOG   = path.join(DIR, 'bot.log');
const STATE = path.join(DIR, 'state.json');

function log(...parts: unknown[]): void {
  fs.appendFileSync(LOG, `${new Date().toLocaleTimeString('fr-BE')} ${parts.join(' ')}\n`);
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

(ENABLED ? describe : describe.skip)('compte de test ROPE', () => {
  it('répond aux messages reçus', async () => {
    fs.mkdirSync(DIR, { recursive: true });
    const bot = createDevice('bot');

    // ── État persistant ──────────────────────────────────────────────────────
    let saved: { keychain?: Record<string, string>; disk?: Record<string, string>; seen?: string[]; greeted?: string[] } = {};
    if (fs.existsSync(STATE)) {
      saved = JSON.parse(fs.readFileSync(STATE, 'utf8'));
      if (saved.keychain) bot.store.__import(saved.keychain);
      if (saved.disk) bot.fs.__import(saved.disk);
    }
    const seen     = new Set(saved.seen ?? []);       // messages déjà traités
    const greeted  = new Set(saved.greeted ?? []);    // conversations saluées
    const ready    = new Set<string>();               // sessions vérifiées depuis le lancement
    const failures = new Map<string, number>();
    const persist = () => fs.writeFileSync(STATE, JSON.stringify({
      keychain: bot.store.__export(), disk: bot.fs.__export(),
      seen: [...seen], greeted: [...greeted],
    }));

    // ── Connexion et publication des clés, comme authContext ────────────────
    const { devCode } = await bot.api.auth.requestOtp(PHONE);
    if (!devCode) throw new Error('Le backend doit tourner avec OTP_BYPASS_ENABLED=true');
    const { publicKey: ikPub } = await bot.crypto.getOrCreateDeviceKeypair();
    const { token, user } = await bot.api.auth.verifyOtp(PHONE, devCode, ikPub);
    await bot.store.setItemAsync('auth_token', token);

    const spk = await bot.crypto.getOrCreateSignedPreKey();
    const opkCount = await bot.api.keys.getStatus().then(s => s.opkCount).catch(() => 0);
    const opks = opkCount < 5 ? await bot.crypto.generateOneTimePreKeys(10) : [];
    await bot.api.keys.uploadBundle({
      ikPub, ikSigningPub: spk.ikSigningPub, spkPub: spk.spkPub,
      spkSig: spk.spkSig, spkId: spk.spkId, oneTimePreKeys: opks,
    });
    persist();
    log(`PRÊT — numéro du compte de test : ${PHONE}`);

    async function sendText(convId: string, text: string): Promise<void> {
      const enc = await bot.crypto.drEncrypt(convId, text);
      await bot.api.messages.send(convId, enc.ciphertext, enc.iv, JSON.stringify(enc.header), null);
    }

    async function handle(c: { conversation_id: string; contact_id: string; phone_last4: string }): Promise<void> {
      const convId = c.conversation_id;
      const who = `…${c.phone_last4}`;

      // Session réconciliée avec le serveur (comme ChatScreen), une fois au
      // premier passage puis à chaque message illisible
      if (!ready.has(convId)) {
        try {
          const role = await bot.session.ensureSession(convId, user.id, c.contact_id, ikPub, bot.api.keys);
          ready.add(convId);
          log(`${who} session prête (${role === 'initiator' ? 'initiateur' : 'répondeur'})`);
          // Initiateur : le bot écrit en premier pour que l'iPhone puisse répondre
          if (role === 'initiator' && !greeted.has(convId)) {
            await sendText(convId, 'Bonjour, je suis le compte de test ROPE. Écris-moi, je réponds à chaque message.');
            greeted.add(convId);
            log(`${who} ← message d'accueil envoyé`);
          }
        } catch (err: any) {
          log(`${who} session impossible : ${err.message}`);
          return;
        }
      }

      const { messages } = await bot.api.messages.get(convId);
      for (const m of messages) {
        if (seen.has(m.id)) continue;
        if (m.sender_id === user.id) { seen.add(m.id); continue; }
        try {
          if (!m.ratchet_header) throw new Error('message sans en-tête Double Ratchet');
          const text = await bot.crypto.drDecrypt(convId, m.ciphertext, m.iv, JSON.parse(m.ratchet_header));
          seen.add(m.id);
          log(`${who} → « ${text} »`);
          await sendText(convId, `Reçu et déchiffré : « ${text} »`);
          log(`${who} ← réponse envoyée`);
        } catch (err: any) {
          const n = (failures.get(m.id) ?? 0) + 1;
          failures.set(m.id, n);
          ready.delete(convId);   // revérifier la session au prochain passage
          if (n >= 3) {
            seen.add(m.id);
            log(`${who} message ${m.id.slice(0, 8)} illisible après 3 essais : ${err.message}`);
          }
        }
      }
    }

    // ── Boucle principale ────────────────────────────────────────────────────
    const end = Date.now() + MINUTES * 60_000;
    while (Date.now() < end) {
      try {
        const { conversations } = await bot.api.contacts.conversations();
        for (const c of conversations) {
          if (!c.contact_deleted) await handle(c);
        }
      } catch (err: any) {
        log(`erreur : ${err.message}`);
      }
      persist();
      await sleep(POLL_MS);
    }
    log('ARRÊT — durée écoulée');
  }, (MINUTES + 2) * 60_000);
});
