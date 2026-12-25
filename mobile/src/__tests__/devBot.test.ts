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
 *           ROPE_BOT_PHOTO  (JPEG envoyé quand on lui écrit « photo »)
 *           ROPE_BOT_VOICE  (M4A envoyé quand on lui écrit « vocal »)
 *           ROPE_BOT_NAME   (nom du compte : dans un groupe, il répond quand on le nomme)
 *           ROPE_BOT_CODE   (code fixe d'un compte de REVIEW_ACCOUNTS, avec
 *                            EXPO_PUBLIC_API_URL : ouvre un compte de revue en production)
 * Il répond en citant le message, et renvoie les photos et vocaux reçus. Un
 * message caché, ou « caché », reçoit une réponse cachée ; « lien », une adresse web.
 *
 * Groupes : plusieurs bots à la fois, chacun son numéro, son nom et son dossier.
 * « Marie, bonjour » fait répondre Marie, « tous » les fait répondre tous. Et :
 * « Marie description Cousine », « Marie nomme Les cousins », « Marie retire Paul »,
 * « Marie ajoute Paul », « Marie quitte », « Marie photo ».
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createDevice } from './helpers/device';
import type { Content } from '../services/content';

const ENABLED = process.env.ROPE_BOT === '1';
const PHONE   = process.env.ROPE_BOT_PHONE ?? '+32499000099';
const MINUTES = Number(process.env.ROPE_BOT_MINUTES ?? 45);
const NAME    = process.env.ROPE_BOT_NAME ?? '';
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
    const code = process.env.ROPE_BOT_CODE ?? devCode;
    if (!code) throw new Error('Le backend doit tourner avec OTP_BYPASS_ENABLED=true (ou ROPE_BOT_CODE)');
    const { publicKey: ikPub } = await bot.crypto.getOrCreateDeviceKeypair();
    const { token, user } = await bot.api.auth.verifyOtp(PHONE, code, ikPub);
    await bot.store.setItemAsync('auth_token', token);

    const spk = await bot.crypto.getOrCreateSignedPreKey();
    const opkCount = await bot.api.keys.getStatus().then(s => s.opkCount).catch(() => 0);
    const opks = opkCount < 5 ? await bot.crypto.generateOneTimePreKeys(10) : [];
    await bot.api.keys.uploadBundle({
      ikPub, ikSigningPub: spk.ikSigningPub, spkPub: spk.spkPub,
      spkSig: spk.spkSig, spkId: spk.spkId, oneTimePreKeys: opks,
    });
    if (NAME) await bot.api.account.updateDisplayName(NAME);
    bot.outbox.start(user.id);
    persist();
    log(`PRÊT — numéro du compte de test : ${PHONE}`);

    async function send(convId: string, content: Content): Promise<void> {
      const media = 'media' in content ? content.media : undefined;
      if (media) await bot.api.media.upload(media.id, convId, bot.mediaFiles.mediaPath(convId, media.id));
      const enc = await bot.crypto.drEncrypt(convId, bot.content.encodeContent(content));
      await bot.api.messages.send(
        convId, enc.ciphertext, enc.iv, JSON.stringify(enc.header), null, undefined, media?.id,
      );
    }
    const sendText = (convId: string, text: string) => send(convId, { kind: 'text', text });

    async function seal(convId: string, bytes: Uint8Array) {
      const uri = 'file:///cache/a-envoyer';
      bot.fs.__corrupt(uri, `b64:${Buffer.from(bytes).toString('base64')}`);
      return bot.mediaFiles.sealFile(convId, uri);
    }

    /** Réponse à un message : il est cité, et une photo ou un vocal revient. */
    async function answer(convId: string, message: { id: string; sender_id: string }, content: Content): Promise<void> {
      const quote = bot.content.quoteOf(message, content);
      const link = /lien/i.test(content.text) && 'La page est ici : https://ropeapp.eu/en/ (en anglais).';
      const { ROPE_BOT_PHOTO: photo, ROPE_BOT_VOICE: voice } = process.env;
      if (content.kind === 'photo' || content.kind === 'voice') {
        const bytes = await bot.media.readMedia(convId, content.media);
        log(`fichier ouvert : ${bytes.length} octets, début ${Buffer.from(bytes.slice(0, 12)).toString('hex')}`);
        fs.writeFileSync(path.join(DIR, `recu.${content.kind === 'photo' ? 'jpg' : 'm4a'}`), bytes);
        await send(convId, { ...content, media: await seal(convId, bytes), quote });
      } else if (content.hidden || /cach/i.test(content.text)) {
        await send(convId, { kind: 'text', text: link || 'Le code du portail est 4821.', quote, hidden: true });
      } else if (photo && /photo/i.test(content.text)) {
        const media = await seal(convId, fs.readFileSync(photo));
        await send(convId, { kind: 'photo', text: link || 'Une photo pour toi', media, width: 1200, height: 900, quote });
      } else if (voice && /vocal/i.test(content.text)) {
        const media = await seal(convId, fs.readFileSync(voice));
        const levels = Array.from({ length: 32 }, (_, i) => Math.round(4 + 4 * Math.sin(i)));
        await send(convId, { kind: 'voice', text: '', media, seconds: 4, levels, quote });
      } else {
        await send(convId, { kind: 'text', text: link || 'Bien reçu.', quote });
      }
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
          const content = bot.content.decodeContent(text);
          log(`${who} → « ${bot.content.summary(content)} »`);
          await answer(convId, m, content);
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

    // ── Groupes : par les mêmes services que l'app ──────────────────────────
    async function handleGroup(id: string): Promise<void> {
      if (bot.groupStore.allGroups()[id].left) return;
      await bot.groups.receiveGroup(id, user.id, true);
      for (const m of await bot.messageStore.getHistory(id)) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        const content = bot.content.decodeContent(m.plaintext);
        if (m.sender_id === user.id) continue;
        log(`groupe → « ${bot.content.summary(content)} »`);
        if (m.sender_id === 'note' || !new RegExp(`\\b(${NAME || 'bot'}|tous)\\b`, 'i').test(content.text)) continue;
        await obey(id, m, content);
        log('groupe ← fait');
      }
    }

    async function obey(id: string, m: { id: string; sender_id: string }, content: Content): Promise<void> {
      const { groups, groupStore } = bot;
      const [, order, rest = ''] = /(description|nomme|retire|ajoute|quitte|photo)\s*(.*)$/i.exec(content.text) ?? [];
      const known = async (name: string) => (await bot.api.contacts.conversations()).conversations
        .find((c: any) => c.display_name === name)?.contact_id;
      const member = groupStore.allGroups()[id].members.find(x => x.name === rest)?.id;
      const say = (c: Content, mediaId?: string) => bot.outbox.add({
        convId: id, contactId: '', group: true, text: bot.content.encodeContent(c as any), expiresIn: null, mediaId,
      });
      const { ROPE_BOT_PHOTO: photo } = process.env;
      switch (order?.toLowerCase()) {
        case 'description': return groups.setMyTag(id, user.id, rest);
        case 'nomme':       return groups.renameGroup(id, rest);
        case 'retire':      return groups.removeMember(id, user.id, member!);
        case 'ajoute':      return groups.addMembers(id, user.id, [await known(rest)]);
        case 'quitte':      return groups.leaveGroup(id, user.id);
        case 'photo': {
          const media = await seal(id, fs.readFileSync(photo!));
          return say({ kind: 'photo', text: 'Une photo pour vous', media, width: 1200, height: 900 }, media.id);
        }
        default: return say({ kind: 'text', text: 'Bien reçu.', quote: bot.content.quoteOf(m, content) });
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
        for (const g of await bot.groups.syncGroups(user.id)) {
          await handleGroup(g.conversation_id).catch((err: any) => log(`groupe : ${err.message}`));
        }
      } catch (err: any) {
        log(`erreur : ${err.message}`);
      }
      persist();
      await sleep(POLL_MS);
    }
    bot.outbox.stop();
    log('ARRÊT — durée écoulée');
  }, (MINUTES + 2) * 60_000);
});
