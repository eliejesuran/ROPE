# ROPE

> Messagerie privée, numéro de téléphone uniquement, serveurs dans l'Union européenne, RGPD by design.
>
> Textes publics : « vos données restent dans l'UE », serveurs en Allemagne, services choisis dans l'UE autant que possible. Pas de « 100 % européenne » : les notifications passent par les États-Unis (sans contenu) et l'assistance d'Infobip peut accéder aux SMS depuis hors UE, deux exceptions que la politique de confidentialité cite.

## Sprint 1 — Terminé ✅

| Fonctionnalité | Status | Fichiers clés |
|---|---|---|
| Auth OTP (bypass dev : `123456`) | ✅ | `backend/src/controllers/authController.js` |
| Chiffrement AES-256-GCM E2E | ✅ | `mobile/src/services/crypto.ts` (node-forge) |
| Serveur aveugle (jamais de plaintext) | ✅ | `backend/src/controllers/messagesController.js` |
| Messagerie temps réel WebSocket | ✅ | `backend/src/services/websocket.js` |
| Messages alignés gauche/droite | ✅ | `mobile/src/screens/ChatScreen.tsx` |
| Suppression de compte RGPD | ✅ | `backend/src/routes/account.js` |
| Backend Node.js + PostgreSQL + Redis | ✅ | `backend/src/` + `docker-compose.yml` |
| App React Native / Expo 54 | ✅ | `mobile/` |
| Batterie de tests automatisés (205 backend, 210 mobile) | ✅ | `backend/src/__tests__/`, `mobile/src/__tests__/` |
| Token invalide → auto-logout | ✅ | `mobile/src/services/authContext.tsx` |

## Sprint 2 — Terminé ✅

| Fonctionnalité | Status | Fichiers clés |
|---|---|---|
| Fix Android `Alert.prompt` → Modal | ✅ | `mobile/src/screens/ChatScreen.tsx` |
| Index `phone_hash` + fix O(n) scan | ✅ | `backend/src/routes/contacts.js` |
| OTP réel via Infobip | ✅ | `backend/src/services/sms.js` |
| Redis rate-limit OTP (5 req/10 min) | ✅ | `backend/src/controllers/authController.js` |
| X3DH Curve25519 — échange de clés auto | ✅ | `mobile/src/services/crypto.ts` |
| Table `device_keys` + `one_time_prekeys` + `x3dh_sessions` | ✅ | `backend/src/models/db.js` |
| API keys (`/api/keys/bundle`, `/api/keys/x3dh-init`) | ✅ | `backend/src/routes/keys.js` |
| Upload key bundle après login | ✅ | `mobile/src/services/authContext.tsx` |
| Session X3DH auto à l'ouverture d'une conv | ✅ | `mobile/src/screens/ChatScreen.tsx` |
| Double Ratchet (forward secrecy par message) | ✅ | `mobile/src/services/crypto.ts` |

---

## Démarrage rapide

```bash
# Backend
docker compose up -d
curl http://localhost:3000/health

# Tests (Docker doit tourner)
cd backend && npm test

# App mobile (aucune adresse à configurer, voir plus bas)
cd mobile
npx expo start --dev-client
```

**Deux simulateurs iOS** :
```bash
npx expo start --ios
open -n /Applications/Xcode.app/Contents/Developer/Applications/Simulator.app
# Appuyer 'i' dans le terminal Expo pour choisir le device
```

Flux de test complet :
1. iPhone A : n'importe quel numéro → OTP `123456` → connecté
2. iPhone B : numéro différent → OTP `123456` → connecté
3. iPhone A : trouver iPhone B → conversation s'ouvre → chiffrement établi automatiquement (X3DH)
4. iPhone B : ouvre la même conversation → récupère l'init X3DH → même clé dérivée
5. Les deux échangent des messages chiffrés `🔒`

> **Adresse du backend en développement** : l'app la déduit de la machine qui sert Metro, port 3000 (`mobile/src/services/config.ts`). Le simulateur obtient `http://127.0.0.1:3000`, un iPhone sur le même réseau `http://<IP du Mac>:3000`, et l'adresse suit le Mac quand il change de réseau (Wi-Fi, partage de connexion). Le journal de Metro affiche `[Config] API : …` au démarrage de l'app. Ne mettre `EXPO_PUBLIC_API_URL` dans `mobile/.env` que pour un backend ailleurs (`ngrok http 3000`) : une adresse figée là casse l'app dès que le Mac change d'IP. Après toute modification de `mobile/.env` : relancer Metro avec `--clear`.
>
> **Compte de test** (un seul appareil sous la main) : `ROPE_BOT=1 npx jest src/__tests__/devBot.test.ts --testTimeout=99999999` dans `mobile/` lance le compte `+32499000099` contre le backend local. Il répond à chaque message par « Reçu et déchiffré : « … » ». Options et journal : en-tête de `mobile/src/__tests__/devBot.test.ts`.
>
> **Après un changement de version d'un module natif** (`package.json` mobile) : le build de développement installé (simulateur ou iPhone) contient encore l'ancien code natif. Simulateur : `cd mobile/ios && pod install`, puis recompiler. iPhone : nouveau `eas build --profile development --platform ios`.

### ⚠️ Après tout `npm install` côté backend

Le `docker-compose.yml` utilise un volume anonyme `/app/node_modules` pour le hot-reload. Ce volume est créé une fois et **ne se met pas à jour** lors d'un simple `docker compose up -d`, même après un rebuild de l'image. Si le backend démarre avec `Cannot find module '...'` :

```bash
docker compose rm -sf backend && docker compose up -d backend
```

Cela supprime le container **et** son volume anonyme, puis le recrée depuis la nouvelle image avec les bons modules.

---

## Structure des fichiers clés

### Backend (`backend/src/`)

```
app.js                      — factory Express (utilisé par les tests)
index.js                    — entrée principale (DB + Redis + WebSocket + Cron)
controllers/
  authController.js         — request-otp (+ rate-limit Redis), verify-otp, refresh
  messagesController.js     — send (+ expiresIn + push offline), get (filtre expirés), delete
routes/
  auth.js                   — POST /api/auth/request-otp|verify-otp|refresh
  contacts.js               — POST /api/contacts/find, GET /api/contacts/conversations
  messages.js               — GET|POST|DELETE /api/messages
  account.js                — DELETE /api/account, GET /api/account/export (RGPD Art.20)
  keys.js                   — PUT /api/keys/bundle (purge si IK change), GET /api/keys/bundle/:userId
                              GET /api/keys/identity/:userId (sans consommer d'OPK)
                              POST|GET|DELETE /api/keys/x3dh-init, GET /api/keys/status
  push.js                   — POST /api/push/register, DELETE /api/push/unregister
config/
  env.js                    — lecture/vérification des variables : checkEnv() (démarrage refusé en
                              prod si config dangereuse), ALLOWED_ORIGINS, TRUST_PROXY, DATABASE_SSL,
                              REVIEW_ACCOUNTS (comptes de revue des stores)
middleware/
  auth.js                   — JWT verify → req.userId ; compte suspendu → 401 « Compte suspendu »
models/
  db.js                     — schéma PostgreSQL + pool
services/
  sms.js                    — Infobip SMS (OTP_BYPASS_ENABLED=true en dev)
  websocket.js              — socket.io, auth par JWT, online tracking Map<userId,Set<socketId>>
  redis.js                  — rate-limit OTP (5 req/10 min par numéro)
  push.js                   — expo-server-sdk, sendPushNotifications()
  suspension.js             — comptes suspendus : isSuspended(), isPhoneSuspended(), messages d'erreur
  moderationAlerts.js       — push aux numéros de MODERATION_ALERT_PHONES : nouveau signalement, rappel de 9 h
  cron.js                   — node-cron, purge messages expirés (chaque minute) et codes SMS expirés (toutes les 10 min)
__tests__/
  auth.test.js              — OTP flow + rate-limit + parcours sans bypass + comptes de revue
  config.unit.test.js       — 28 tests (vérification de la configuration de production, SMS_SENDERS)
  sms.unit.test.js          — 5 tests (expéditeur par pays, pays fermés, refus d'Infobip en réponse 200)
  cron.test.js              — 5 tests (purge des messages éphémères, des codes SMS expirés, des signalements traités > 12 mois)
  suspension.test.js        — 5 tests (jetons, refresh, connexion sans SMS, introuvable, messages refusés)
  moderationAlerts.test.js  — 4 tests (alerte sans donnée du signalement, rappel, échec sans effet)
  contacts.test.js          — 12 tests (+ contact supprimé : conversation gardée, anonymisée)
  messages.test.js          — 21 tests (+ éphémères)
  account.test.js           — 12 tests (+ export RGPD)
  accountPurge.test.js      — 5 tests (purge complète, message refusé vers un compte supprimé)
  keys.test.js              — 28 tests (+ /status, /identity, invalidation IK, DELETE x3dh-init, spkId)
  push.test.js              — 8 tests (register/unregister)
  security.unit.test.js     — 11 tests (deterministicPhoneHash, normalisePhone)
  crypto.unit.test.js       — 9 tests (AES-GCM Node WebCrypto)
  helpers/auth.js           — createUserAndLogin(), TEST_PUBLIC_KEY
  __mocks__/expo-server-sdk.js — mock CJS pour Jest (expo-server-sdk est ESM)
```

### Mobile (`mobile/src/`)

```
screens/
  AuthScreen.tsx                — login OTP
  ConversationListScreen.tsx    — liste conversations + menu RGPD (export/delete)
  ChatScreen.tsx                — messages, X3DH auto, Double Ratchet, TTL picker éphémères
services/
  api.ts                        — fetch wrapper + tous les endpoints (messages, keys, push, account)
  authContext.tsx               — session, logout, upload key bundle, rotation SPK/OPKs, push token,
                                  wipe si changement de compte (state_owner_phone)
  socket.ts                     — socket.io client, reconnect sur AppState, onReconnect (catch-up)
  aes.ts                        — primitives AES-256-GCM + helpers base64 (partagées)
  secureFiles.ts                — fichiers JSON chiffrés (état DR > 2048 octets SecureStore)
  crypto.ts                     — X3DH (SPK versionnés) + Double Ratchet (mutex par conv) + wipeAllCryptoState()
  messageStore.ts               — store local de plaintext chiffré (les clés DR sont à usage unique),
                                  avec expéditeur et date : historique lisible sans le serveur
  catchUp.ts                    — rattrapage : relance après chaque signal, nouvelles tentatives, pages manquantes
  dataExport.ts                 — export RGPD : fichier JSON remis à la feuille de partage (expo-sharing)
  contact.ts                    — nom affiché d'un contact (« Compte supprimé »)
  legal.ts                      — adresses des pages légales du site (confidentialité, conditions), ouverture
metro.config.js                 — unstable_enablePackageExports pour @noble/curves
```

---

## Architecture de sécurité

```
iPhone A                         Serveur                        iPhone B
   │                                │                               │
   │──IK/SPK/OPKs (pub)────────────►│                               │
   │                                │◄──────────────IK/SPK/OPKs──── │
   │                                │                               │
   │  X3DH(IK_A, EK_A, SPK_B, OPK_B) ──── X3DH init ─────────────►│
   │                    SK = HKDF(DH1‖DH2‖DH3‖DH4)                 │
   │                                │         X3DH(SPK_B,IK_B,EK_A) │
   │                                │                    même SK ←  │
   │                                │                               │
   │  ── Double Ratchet (par message) ──────────────────────────── │
   │  header={dh, n, pn}            │                               │
   │  MK = KDF_CK(CKs)             │                               │
   │──encrypt(AES-256-GCM, MK)─────►│                               │
   │                                │──ciphertext+iv+header────────►│
   │                                │              MK=KDF_CK(CKr) ← │──decrypt──► plaintext
   │                                │        DH ratchet si new dh ← │
```

**Serveur stocke** : `HMAC-SHA256(phone, SERVER_PEPPER)` · clés publiques X3DH · `ciphertext` + `iv` + `ratchet_header`  
**Serveur ne voit jamais** : phone en clair · plaintext · clés privées · SK · clés de message DR

Double Ratchet — propriétés :
- **Forward secrecy** : chaque message a sa propre clé dérivée via `HMAC-SHA256(CK, 0x01)`, effacée après usage
- **Post-compromise security** : DH ratchet automatique à chaque réponse, renouvelle `RK`, `CKs`, `CKr`
- **Messages hors-ordre** : cache des clés sautées jusqu'à 50 par chaîne

Format ciphertext : `base64(cipher_bytes ‖ 16-byte GCM auth tag)` — compatible Web Crypto.

---

## Variables d'environnement

| Variable | Dev | Prod | Rôle |
|---|---|---|---|
| `JWT_SECRET` | `dev_jwt_secret_...` | secret 64 chars aléatoires | Signer les tokens |
| `SERVER_PEPPER` | `dev_pepper_...` | secret 64 chars aléatoires | HMAC du numéro de téléphone |
| `OTP_BYPASS_ENABLED` | `true` | `false` | Bypass SMS Infobip |
| `OTP_BYPASS_CODE` | `123456` | *(non applicable)* | Code OTP fixe dev |
| `DATABASE_URL` | `postgres://rope_user:...@localhost` | construite par `docker-compose.prod.yml` | PostgreSQL |
| `DATABASE_SSL` | *(vide → pas de SSL)* | `disable` (base sur la même machine) ou `require` (base managée) | SSL PostgreSQL ; vide en prod = SSL vérifié |
| `REDIS_URL` | `redis://localhost:6379` | `redis://redis:6379` (interne) | Rate-limit OTP |
| `INFOBIP_BASE_URL` | *(vide)* | URL personnelle Infobip, en `https://` | SMS OTP |
| `INFOBIP_API_KEY` | *(vide)* | clé API Infobip | SMS OTP |
| `SMS_SENDERS` | *(vide)* | `+32:<numéro acheté>,+352:ROPE` | Expéditeur par pays, et liste des pays ouverts (aucun SMS ailleurs). La Belgique refuse « ROPE » : il faut un numéro. Vide = « ROPE » partout |
| `ALLOWED_ORIGINS` | *(vide → `*`)* | `https://ropeapp.eu` | CORS de l'API et de socket.io (navigateurs seulement) |
| `TRUST_PROXY` | *(vide)* | `1` (Caddy) | `req.ip` = IP du client ; sans lui, rate-limit partagé par tous |
| `REVIEW_ACCOUNTS` | *(vide)* | `+numéro:code,...` le temps de la revue, puis vide | Code fixe pour les comptes de revue Apple/Google, sans SMS |
| `MODERATION_ALERT_PHONES` | *(vide)* | `+numéro,...` (compte ROPE avec notifications) | Notification à chaque signalement et à 9 h s'il en reste ; vide = avertissement au démarrage |
| `BACKUP_RECIPIENT` | *(vide)* | `age1...` (clé publique) | Lu par `deploy/backup.sh` seulement, pas par le backend |
| `PORT` | `3000` | `3000` (derrière Caddy) | Port HTTP |
| `NODE_ENV` | `development` | `production` | Vérification de la config au démarrage, SSL DB, rate-limits stricts |

En production, le backend **refuse de démarrer** si la configuration est dangereuse ou incomplète (bypass OTP, secret absent/court/de dev, Infobip, `ALLOWED_ORIGINS`, `TRUST_PROXY`, code de revue trivial) : voir `backend/src/config/env.js` et `docker compose ... logs backend`. Modèle complet : `.env.production.example`.

---

## RGPD

- Numéro hashé HMAC-SHA256 + pepper (jamais stocké en clair)
- `DELETE /api/account` : `phone_hash` → `DELETED_<id>`, ciphertext effacé
- Suppression côté contact : le serveur efface tout, mais les messages **déjà reçus restent sur le téléphone du contact** (annoncé sur `supprimer-mon-compte.html`). Il voit la conversation « Compte supprimé », en lecture seule, et peut la supprimer (menu ⋯). `GET /api/contacts/conversations` la rend avec `contact_deleted: true`, sans nom ni numéro
- Export (art. 20) : un **fichier JSON** (compte, conversations, nombre de messages). Le texte des messages n'y est pas : le serveur ne peut pas le lire
- Logs : UUID seulement, jamais de PII
- Hébergement : UpCloud Oy (entreprise finlandaise, ISO 27001), serveur à Francfort (Allemagne, UE, zone DE-FRA1)

---

## Sprint 3 — Terminé ✅

| Fonctionnalité | Status | Fichiers clés |
|---|---|---|
| Notifications push (APNs iOS / FCM Android via Expo) | ✅ | `backend/src/services/push.js`, `routes/push.js`, `mobile/src/services/authContext.tsx` |
| Table `device_tokens` + `/api/push/register` | ✅ | `backend/src/models/db.js`, `backend/src/routes/push.js` |
| Online tracking WebSocket → push si hors-ligne | ✅ | `backend/src/services/websocket.js`, `controllers/messagesController.js` |
| Messages éphémères (TTL: 1h / 24h / 7j, bouton 🔥 dans l'UI) | ✅ | `backend/src/controllers/messagesController.js`, `mobile/src/screens/ChatScreen.tsx` |
| Cron purge messages expirés (chaque minute) | ✅ | `backend/src/services/cron.js` |
| Export données RGPD Art. 20 | ✅ | `backend/src/routes/account.js`, `mobile/src/screens/ConversationListScreen.tsx` |
| Rotation SPK (> 7j) / replenishment OPKs (< 5) | ✅ | `backend/src/routes/keys.js`, `mobile/src/services/authContext.tsx`, `crypto.ts` |

---

## Tests manuels Sprint 3

### Push notifications (nécessite un **dev build EAS** — pas Expo Go)

> ⚠️ **Expo Go ne supporte plus les push distants depuis le SDK 53.** `registerPushToken()` est automatiquement sauté dans Expo Go (log `[Push] Expo Go ne supporte pas les push distants`). Le warning `No "projectId" found` est aussi lié : le token Expo nécessite un projet EAS.

Préparation (une fois) :
```bash
npm install -g eas-cli
eas login                       # compte Expo gratuit
cd mobile && eas init           # ajoute extra.eas.projectId dans app.json
eas build --profile development --platform ios   # nécessite Apple Developer (99$/an) pour APNs
# installer le build sur l'iPhone, puis : npx expo start --dev-client
```

Test :
1. iPhone A connecté → passer en arrière-plan (ou couper le WiFi)
2. iPhone B envoie un message → iPhone A doit recevoir une notification push
3. Tapper la notif → l'app s'ouvre sur la bonne conversation
4. Vérifier côté backend : `SELECT * FROM device_tokens;` doit contenir le token Expo
5. Au logout iPhone A → token supprimé de `device_tokens`

### Messages éphémères
1. Ouvrir une conversation → appuyer sur le bouton `∞` à gauche de l'input → passer à `🔥1h`
2. Envoyer un message → vérifier que la bulle affiche `🔥 59min`
3. Vérifier en DB : `SELECT expires_at FROM messages ORDER BY sent_at DESC LIMIT 1;`
4. Tester le cron : `UPDATE messages SET expires_at = NOW() - INTERVAL '1 second' WHERE id = '...';` → attendre 1 min → le message doit avoir `deleted_at` et `ciphertext = ''`
5. Recharger la conversation → le message expiré n'apparaît plus

### Export RGPD
1. Ouvrir le menu `⋯` → « Exporter mes données (RGPD) »
2. La feuille de partage s'ouvre avec `rope-export-AAAA-MM-JJ.json` → « Enregistrer dans Fichiers » → l'ouvrir : compte, conversations, nombre de messages
3. Vérifier que le ciphertext n'apparaît jamais dans la réponse : `GET /api/account/export` avec un token valide

### Rattrapage après une coupure
1. iPhone B, conversation ouverte → mode avion
2. iPhone A envoie 3 messages
3. iPhone B : couper le mode avion → les 3 messages arrivent en quelques secondes, dans l'ordre, sans rien toucher
4. Écrire **depuis** l'iPhone en mode avion n'est pas mis en file d'attente : alerte « Message non envoyé », le texte reste dans le champ

### Suppression de compte, vue du contact
1. A et B échangent quelques messages → B supprime son compte
2. A : la conversation devient « Compte supprimé », l'historique reste lisible, le champ de saisie disparaît
3. A : menu `⋯` de la conversation → « Supprimer la conversation » → elle quitte la liste

### Rotation SPK / replenishment OPKs
1. Après login, vérifier : `GET /api/keys/status` → `{ opkCount: 10, spkId: 1, spkCreatedAt: "..." }`
2. Simuler OPKs bas : `DELETE FROM one_time_prekeys WHERE user_id = '...' AND key_id > 3;` → se déconnecter / reconnecter → `opkCount` doit remonter à 13 (10 nouveaux ajoutés)
3. Simuler SPK ancien : `UPDATE device_keys SET spk_created_at = NOW() - INTERVAL '8 days' WHERE user_id = '...';` → reconnecter → `spk_id` doit passer à 2

---

## ⚠️ Bugs connus — audit crypto (12/06/2026)

**Symptôme** : les messages s'affichent `[Clé incorrecte ou manquante]` ; le timer 🔥 reste correct car `expires_at` est une métadonnée hors chiffrement.

**Cause racine — architecture incompatible avec le Double Ratchet** : l'app re-télécharge l'historique du serveur et le re-déchiffre à **chaque** ouverture de conversation (`loadMessages`). Or les clés DR sont à usage unique (forward secrecy) : un message ne peut être déchiffré qu'**une seule fois**, puis sa clé est effacée et la chaîne avance. Tout re-déchiffrement échoue par design — y compris pour ses propres messages, qu'on n'a jamais pu déchiffrer (clé de la chaîne d'envoi, pas de réception). Le modèle correct (Signal) : déchiffrer une fois à la réception, stocker le plaintext en local, ne jamais re-déchiffrer.

| # | Gravité | Statut | Fichier | Bug | Fix |
|---|---|---|---|---|---|
| 1 | 🔴 Critique | ✅ Corrigé 12/06 | `ChatScreen.tsx` `loadMessages` | Re-déchiffrement de l'historique à chaque ouverture — impossible avec DR (clés à usage unique) → toute la conv affiche l'erreur dès la réouverture | **`messageStore.ts`** : plaintext persisté localement après le 1er (et seul possible) déchiffrement — fichier JSON par conv chiffré AES-256-GCM (clé en SecureStore), TTL éphémères honoré localement |
| 2 | 🔴 Critique | ✅ Corrigé 12/06 | `ChatScreen.tsx` `decrypt` | Ses **propres** messages étaient passés à `drDecrypt` (aucun test sur `sender_id`) → `header.dh` = sa propre clé ratchet → échec garanti | Cache-first ; plaintext stocké au moment de l'envoi ; jamais de `drDecrypt` sur ses propres messages |
| 3 | 🔴 Critique | ⚠️ Procédure | État SecureStore des 2 appareils | Ratchets des téléphones **déjà désynchronisés** par l'ancien `Promise.all` + l'ancien logout/delete ne purgeait **aucun** état crypto local (SecureStore survit) | La suppression de compte purge désormais tout (`wipeAllCryptoState` + `wipeMessageStore`). Pour des comptes supprimés avec l'ancien code : re-créer les comptes suffit (nouvelle conv = X3DH neuf, l'état périmé est orphelin) |
| 4 | 🟠 Élevé | ✅ Corrigé 12/06 | `ChatScreen.tsx`, `crypto.ts` | Race : message socket pendant la boucle `loadMessages` → deux `drDecrypt` concurrents (pas de mutex) + doublon dans la liste | Mutex par conversation (`withDRLock`) autour de `drEncrypt`/`drDecrypt` + dédup par `id` + merge au lieu d'écrasement dans `loadMessages` |
| 5 | 🟠 Élevé | ✅ Supprimé 12/06 | `ChatScreen.tsx` (migration) | La branche `initiator` de la migration Sprint-2 était inatteignable (404 serveur à l'initiateur) → les deux appareils migraient en `responder` → conv bloquée | Code de migration **supprimé** (plus aucune conv Sprint-2 n'existe) : `conv_key` sans état DR → ré-établissement X3DH complet |
| 6 | 🟠 Élevé | ✅ Corrigé 12/06 | `crypto.ts`, `keys.js`, `db.js` | La rotation écrasait `spk_priv` → un X3DH init posté contre l'**ancien** SPK devenait irrésoluble (`x3dhResponder` lisait le SPK courant) → SK divergents | SPK versionnés `spk_priv_<id>`/`spk_pub_<id>` conservés sur 3 rotations (~3 sem.) ; `spk_id` stocké dans `x3dh_sessions` et rejoué côté responder ; throw explicite si le SPK n'existe plus |
| 7 | 🟠 Élevé | ✅ Corrigé 12/06 | `keys.js` `PUT /bundle` | `spk_created_at` jamais rafraîchi à la rotation (le `DEFAULT NOW()` ne joue qu'à l'INSERT) → passé 7 jours, **rotation à chaque login** (aggrave le bug 6) | `spk_created_at = NOW()` dans le `ON CONFLICT DO UPDATE` quand `spk_id` change |
| 8 | 🟡 Moyen | ✅ Corrigé 12/06 | `keys.js`, `crypto.ts`, `ChatScreen.tsx` | `x3dh_sessions` jamais supprimée ni invalidée — après réinstallation, le réinstallé consommait un init périmé, et l'**autre** participant gardait son vieux ratchet à jamais | IK changé dans `PUT /bundle` → purge OPKs + inits ; `DELETE /x3dh-init/:convId` + retry client ; **protocole de reset de session** (voir ci-dessous) |
| 9 | 🟡 Moyen | ✅ Corrigé 12/06 | `crypto.ts` `x3dhResponder` | OPK privée manquante ignorée **en silence** → SK différent de celui de l'initiateur, sans erreur visible | `throw` explicite → l'UI affiche « Chiffrement non établi » au lieu de messages cassés |
| 10 | 🟡 Moyen | ✅ Corrigé 12/06 | `crypto.ts`, `secureFiles.ts` | L'état DR (jusqu'à 50 `MK_skipped`) peut dépasser la limite **2048 octets** de SecureStore → écriture en échec selon la plateforme | `dr_<convId>` déplacé vers un fichier chiffré AES-256-GCM (clé en SecureStore), migration transparente depuis SecureStore |
| 11 | ⚪ Mineur | ✅ Corrigé 12/06 | `ChatScreen.tsx` `formatExpiry` | Le compte à rebours 🔥 était figé (calculé au render, aucun tick) | Tick 30 s (`extraData` FlatList) |
| 12 | 🟠 Élevé | ✅ Corrigé 12/06 | `authContext.tsx` | Connexion d'un **autre compte** sur le même téléphone : l'état crypto du compte précédent (IK, ratchets, plaintexts) était réutilisé tel quel → sessions désynchronisées + fuite d'historique entre comptes | Marqueur `state_owner_phone` ; si le numéro change → `wipeAllCryptoState()` + `wipeMessageStore()` avant de générer les clés |
| 13 | 🟠 Élevé | ✅ Corrigé 12/06 | `ChatScreen.tsx`, `socket.ts` | iOS coupe le socket en arrière-plan ; les messages envoyés pendant ce temps n'étaient **jamais** affichés tant que la conv restait ouverte (« messages perdus ») — et le push ne réveille pas Expo Go | Catch-up : refetch sur reconnexion socket (`onReconnect`) + retour au premier plan (`AppState`) + **poll 8 s** tant que la conv est ouverte — peu coûteux car le store local rend l'opération idempotente (cache hits, re-render sauté si rien de neuf) |
| 14 | 🟡 Moyen | ✅ Corrigé 12/06 | `ChatScreen.tsx` | Seuls les 50 derniers messages étaient chargés (`LIMIT 50`), aucune pagination dans l'UI → au-delà, les anciens messages semblaient « perdus » | Pagination `before=` via `onStartReached` (scroll vers le haut) + `maintainVisibleContentPosition` |
| 15 | 🟠 Élevé | ✅ Corrigé 23/12 | `catchUp.ts`, `ChatScreen.tsx`, `ConversationListScreen.tsx`, `socket.ts` | Test sur iPhone : après le mode avion, messages manqués. Le retour au premier plan lançait une requête avant que le réseau ne marche ; la reconnexion du socket se greffait sur elle au lieu d'en lancer une autre ; l'échec n'était pas retenté (le poll ne tourne que socket coupé). La liste, elle, n'avait aucun rattrapage | `createCatchUp` : un signal pendant une passe en relance une, un échec passager est retenté (1, 2, 4, 8 s). Lectures coupées à 15 s. Plus de 50 messages manqués : pages remontées jusqu'à l'historique connu. Session non établie hors ligne : refaite au retour du réseau. `pingTimeout` 60 → 20 s : un téléphone coupé passe plus vite « hors ligne », donc reçoit ses push |
| 16 | 🟠 Élevé | ✅ Corrigé 23/12 | `contacts.js`, `messageStore.ts`, `ChatScreen.tsx` | La suppression d'un compte faisait disparaître la conversation chez le contact, contrairement à ce qu'annonce le site ; les textes restaient sur son téléphone, invisibles et impossibles à effacer | Store local autonome (expéditeur + date) ; conversation « Compte supprimé » en lecture seule, que le contact peut supprimer. Envoi vers un compte supprimé refusé (403), rien n'est stocké |
| 17 | 🟡 Moyen | ✅ Corrigé 23/12 | `dataExport.ts` | L'export RGPD n'était qu'une alerte, alors que le site et la politique de confidentialité promettent un fichier lisible par machine | Fichier JSON + feuille de partage (`expo-sharing`), effacé du cache après partage sur iOS |

### Architecture du store local (fix bugs 1+2 — modèle Signal)

```
Réception (socket ou fetch) ──► drDecrypt UNE fois ──► messageStore (fichier chiffré)
Envoi                        ──► drEncrypt           ──► messageStore (plaintext local)
Affichage (toute ouverture)  ──► messageStore d'abord, sans réseau ; puis le serveur, pour les seuls messages jamais vus
```

- `mobile/src/services/messageStore.ts` — un fichier JSON par conversation dans `documentDirectory/msgstore/`, chiffré AES-256-GCM avec `msgstore_key` (SecureStore). Les entrées portent `expires_at` → les éphémères disparaissent aussi du store local, même hors-ligne.
- Ses propres messages sans cache (autre appareil) → placeholder `[Envoyé depuis un autre appareil]`, jamais de tentative de déchiffrement.
- Suppression de compte → `wipeAllCryptoState()` (IK, SPK, OPKs, états DR via le registre `conv_registry`) + `wipeMessageStore()` (RGPD).
- `expo-notifications` réaligné `^56.0.17` → `~0.32.17` (version SDK 54 — l'ancienne cassait les types et risquait des erreurs natives dans Expo Go).

### Protocole de reset de session (fix complet du bug 8 — modèle Signal)

Un ratchet est par nature fragile à la désynchronisation : si un participant réinstalle l'app (nouvelle IK, nouveau ratchet), l'autre ne pourra plus jamais s'engrener dessus. Le reset fonctionne par **épinglage d'identité** (TOFU — *trust on first use*) :

1. **Épinglage** : au X3DH, chaque côté stocke l'IK publique du contact (`peer_ik_<convId>`, SecureStore).
2. **Détection à l'ouverture** : `establishSession` appelle `GET /api/keys/identity/:userId` (renvoie l'IK **sans consommer d'OPK**, contrairement à `GET /bundle`) et compare. Différente → `wipeConversationCrypto()` (conv_key + état DR + peer_ik, **l'historique déchiffré est conservé**) → bandeau 🔑 → X3DH neuf.
3. **Détection en pleine conversation** : un échec de `drDecrypt` sur un message jamais vu déclenche une re-vérification d'identité (une fois par montage). Si l'identité a changé : reset + re-handshake + re-fetch — le message déclencheur devient déchiffrable (il est en tête de la nouvelle chaîne d'envoi, n=0).
4. **Côté serveur** : changement d'IK dans `PUT /bundle` → purge des OPKs et inits en attente (jamais de consommation d'init périmé).

**Tout le tableau est corrigé — la crypto est prête pour le déploiement** (reste la checklist sécurité du Sprint 4 au moment de la mise en ligne).

---

## Sprint 4 — Mise en ligne (Production EU)

| Fonctionnalité | Status | Fichiers clés |
|---|---|---|
| `.env.*` ignorés par Git (secrets de prod) | ✅ | `.gitignore` |
| Config de prod vérifiée au démarrage (refus si dangereuse) | ✅ | `backend/src/config/env.js`, `index.js` |
| `trust proxy` derrière Caddy, CORS socket.io restreint | ✅ | `app.js`, `services/websocket.js` |
| Comptes de revue App Store / Play Store (`REVIEW_ACCOUNTS`) | ✅ | `controllers/authController.js` |
| OTP tiré par `crypto.randomInt` (au lieu de `Math.random`) | ✅ | `controllers/authController.js` |
| Image de prod, compose de prod, Caddyfile, modèle `.env.production` | ✅ | `backend/Dockerfile.prod`, `docker-compose.prod.yml`, `Caddyfile` |
| Initialisation du VPS (pare-feu, SSH, fail2ban, journaux 30 j) | ✅ | `deploy/cloud-init.yml` |
| Serveur UpCloud créé (Francfort, DE-FRA1, 1 vCPU / 1 Go, Ubuntu 26.04), initialisé par le script | ✅ 21/12 | `deploy/cloud-init.yml` |
| **En ligne** : API `https://api.ropeapp.eu` et site `https://ropeapp.eu` (pages légales comprises), certificats Let's Encrypt obtenus par Caddy | ✅ 21/12 | `docker-compose.prod.yml`, `Caddyfile` |
| Test fermé : seuls les numéros de `REVIEW_ACCOUNTS` peuvent se connecter, aucun SMS envoyé (voir « Test fermé » plus bas) | ✅ 21/12 | `.env.production` (serveur) |
| Dépendances mobiles alignées sur Expo SDK 54 avant le premier build natif (expo-doctor 18/18) | ✅ 21/12 | `mobile/package.json` |
| Apple Developer Program | ✅ | — |
| Distribution iOS interne sur 2 iPhone, sans TestFlight (voir « Étapes mobile »). Test concluant le 23/12 ; trois écarts corrigés (bugs 15 à 17), ⚠ à revérifier avec un nouveau build : serveur à mettre à jour d'abord | ✅ 23/12 | `mobile/eas.json` (profil `preview`) |
| Infobip : compte d'essai créé (15 SMS, envoyés seulement aux numéros vérifiés). Reste l'offre payante, les pays autorisés et la demande de région UE verrouillée (le DPA, lui, s'applique déjà : rien à signer) | ⏳ | `backend/src/services/sms.js` |
| Google Play Console | ⏳ compte à créer | — |
| URL d'API par profil EAS, vérifiée au build et au démarrage | ✅ | `mobile/eas.json`, `mobile/app.config.js`, `mobile/src/services/config.ts` |
| CI GitHub Actions (backend + mobile, à chaque push) | ✅ | `.github/workflows/ci.yml` |
| Nom de domaine : **`ropeapp.eu`** (`.eu` réservé aux résidents UE/EEE ; `rope.app` était pris). Remplacé partout le 21/12 | ✅ acheté chez Infomaniak ; DNS A `@`, `www`, `api` → serveur (21/12) | `mobile/eas.json`, `.env.production.example`, `dossier-soumission/` |
| Sauvegardes chiffrées chaque nuit (age, clé privée hors du serveur, 14 jours) + exercice de restauration. Testées sur Ubuntu 26.04 contre une copie de la pile de prod (empreintes des tables identiques après restauration, échecs sans fichier partiel ni base abîmée) | ✅ installées sur le serveur le 21/12 (timer chaque nuit, première sauvegarde restaurée sur le Mac) | `deploy/backup.sh`, `deploy/restore.sh`, `deploy/verify-backup.sh`, `deploy/rope-backup.{service,timer}` |
| Lecture des signalements (règle 1.2 d'Apple) : liste, alerte au-delà de 24 h, `traiter <id>` | ✅ 21/12 | `deploy/reports.sh` |
| Suspension des comptes abusifs : plus de connexion (aucun SMS), jetons refusés, introuvable, plus de messages reçus. Posée et levée par `reports.sh suspendre` et `reports.sh lever` | ✅ 21/12 | `services/suspension.js`, `middleware/auth.js`, `deploy/reports.sh` |
| Alertes de modération : notification au(x) numéro(s) de `MODERATION_ALERT_PHONES` à chaque signalement, rappel à 9 h (Bruxelles) s'il en reste ; aucune donnée du signalement dans la notification | ✅ 21/12 | `services/moderationAlerts.js`, `services/cron.js` |
| Signalements traités supprimés après 12 mois (politique de confidentialité) | ✅ 21/12 | `services/cron.js` |
| Codes SMS expirés effacés (toutes les 10 min) : la politique de confidentialité l'annonce | ✅ 21/12 | `backend/src/services/cron.js` |
| Chiffrement déclaré à Apple (`ITSAppUsesNonExemptEncryption: true`, déclaration ANSSI pour la France), iPad désactivé (`supportsTablet: false`) | ✅ 21/12 | `mobile/app.json`, `dossier-soumission/04`, section D |
| Pages légales dans l'app (Apple 5.1.1, Google Play) : liens « Confidentialité » et « Conditions d'utilisation » en pied de la liste des conversations. Acceptation des conditions obligatoire avant l'envoi du code, avec la tolérance zéro écrite à l'écran (Apple 1.2) | ✅ 22/12, ⚠ adresses à vérifier sur le site avant le build | `mobile/src/services/legal.ts`, `AuthScreen.tsx`, `ConversationListScreen.tsx` |

### Infrastructure dans l'Union européenne

| Tâche | Service EU | Notes |
|---|---|---|
| VPS backend | **UpCloud** (Francfort : DE-FRA1) | 1 vCPU / 1 Go suffit pour les tests (1 Go de swap ajouté par `cloud-init.yml`), 2 vCPU / 4 Go à l'ouverture au public. Ubuntu Server 26.04 ou 24.04 LTS (script testé sur les deux). Entreprise finlandaise, ISO 27001 |
| Base de données | Self-hosted sur le même VPS (choix actuel, `docker-compose.prod.yml`) | Réseau Docker interne, aucun port publié |
| Redis | Self-hosted sur le VPS (container Docker) | Rate-limit OTP seulement, rien à persister |
| Reverse proxy + TLS | **Caddy** (Let's Encrypt auto) | Remplace Nginx, zéro config SSL |
| Domaine | **Infomaniak** (Suisse, pays reconnu adéquat par l'UE) | Registrar et DNS ; le MX pointe vers la messagerie Infomaniak (adresses `support@`, `privacy@`) |
| SMS OTP | **Infobip** (déjà intégré) ou un fournisseur européen | Contrat avec Infobip Ltd (Royaume-Uni, pays adéquat). Données dans ses centres de données de l'UE par défaut (DPA, art. 6.2), mais support possible depuis hors UE : demander par écrit la région UE verrouillée |
| Push notifications | **Expo Push Service** (intermédiaire US) | Seul le token opaque transite, pas de contenu |
| Object storage (futures pièces jointes) | **UpCloud Managed Object Storage** (région EU) | Compatible S3 |
| Monitoring | **Grafana Cloud EU** (région Frankfurt) ou self-hosted | Stack Grafana+Prometheus sur le VPS |
| Backups | Exports PostgreSQL chiffrés sur le serveur (`deploy/backup.sh`) + copie sur le Mac ; **UpCloud Simple Backup** (disque entier) en option | Chiffrement **age** (X25519 + ChaCha20-Poly1305) avant écriture, clé privée jamais sur le serveur |

### Fichiers de production (prêts, testés en local le 20/12/2026)

| Fichier | Rôle |
|---|---|
| `docker-compose.prod.yml` | Postgres + Redis (internes, aucun port publié) + backend + Caddy (seul exposé : 80/443). Journaux via journald. |
| `Caddyfile` | HTTPS auto (Let's Encrypt) : `API_DOMAIN` → backend (WebSocket inclus), `SITE_DOMAIN` → site vitrine et pages légales. Aucun journal d'accès. |
| `backend/Dockerfile.prod` | Node 24, dépendances de prod seules, utilisateur `node`, code en lecture seule, healthcheck |
| `.env.production.example` | Modèle des secrets. La copie `.env.production` n'existe que sur le serveur (ignorée par Git). |
| `deploy/cloud-init.yml` | Initialisation du VPS : Docker, pare-feu 22/80/443, SSH par clé, root interdit, fail2ban, mises à jour auto, swap 1 Go, journaux 30 jours, `age`, utilisateur `rope` |
| `deploy/backup.sh` + `rope-backup.{service,timer}` | Sauvegarde chiffrée de la base et de `.env.production`, chaque nuit vers 3 h 30, conservation 14 jours (`~/backups`) |
| `deploy/verify-backup.sh` | Exercice de restauration sur le Mac, dans une base jetable : ne touche pas à la production |
| `deploy/restore.sh` | Restauration en production (écrase la base, `--ecraser-la-base` obligatoire), en une transaction |
| `deploy/reports.sh` | Signalements : `ssh -i ~/.ssh/rope_upcloud rope@<IP> ROPE/deploy/reports.sh` (à traiter), `… tous`, `… traiter <id>`, `… suspendre <compte>`, `… lever <compte>`, `… suspendus` |

Test local de la pile complète (sans toucher la pile de dev) : `API_DOMAIN=api.localhost`, `SITE_DOMAIN=localhost`, `LOG_DRIVER=json-file` (journald n'existe pas sous Docker Desktop), projet `-p rope-smoke`.

### Mise en ligne, pas à pas

1. **Serveur (UpCloud)** — d'abord *Account → Initialization scripts* : créer un script et y coller `deploy/cloud-init.yml` en entier. Puis créer le serveur : zone Francfort (DE-FRA1), modèle **Ubuntu Server 26.04 LTS** (ou 24.04), 1 vCPU / 1 Go pour les tests, sa **clé SSH**, **service de métadonnées activé** (obligatoire pour les modèles cloud-init), et le script d'initialisation créé juste avant. Attendre 5 minutes, puis `ssh -i ~/.ssh/rope_upcloud rope@<IP>` (root est désactivé ; la clé du Mac s'appelle `rope_upcloud`, pas `id_ed25519`, d'où le `-i`). Suivi : `sudo cloud-init status --wait --long`.
2. **DNS** (zone Infomaniak) — **modifier** les A existants de `ropeapp.eu` et `www` (page de parking d'Infomaniak), **ajouter** `api` ; tous → IP du serveur. Ne pas toucher au MX. AAAA seulement une fois le HTTPS vérifié. Caddy ne peut obtenir les certificats qu'une fois le DNS propagé. Un résolveur qui a cherché un nom avant sa création garde la réponse « n'existe pas » jusqu'à 1 h (TTL négatif de la zone) : attendre, ou tester sans lui avec `curl --resolve api.ropeapp.eu:443:<IP> https://api.ropeapp.eu/health`.
3. **Code** — sur le serveur : `git clone https://github.com/eliejesuran/ROPE.git` (dépôt public : pas de clé de déploiement. S'il devient privé : clé de déploiement en lecture seule, *Settings → Deploy keys*).
4. **Site vitrine** — `dossier-soumission/` n'est pas dans Git : sur le Mac, il est dans `~/Twake/`. Depuis le Mac (les notes internes `LISEZMOI.md` et `Caddyfile.exemple` restent hors du site, sinon elles seraient publiques) :
   ```bash
   ssh -i ~/.ssh/rope_upcloud rope@<IP> mkdir -p ROPE/dossier-soumission/site
   rsync -av --exclude LISEZMOI.md --exclude Caddyfile.exemple --exclude .DS_Store -e "ssh -i ~/.ssh/rope_upcloud" ~/Twake/dossier-soumission/site/ rope@<IP>:ROPE/dossier-soumission/site/
   ```
5. **Secrets** — sur le serveur, les trois secrets sont générés et écrits sans s'afficher :
   ```bash
   cp .env.production.example .env.production && chmod 600 .env.production
   sed -i "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 32)/; s/^JWT_SECRET=.*/JWT_SECRET=$(openssl rand -hex 32)/; s/^SERVER_PEPPER=.*/SERVER_PEPPER=$(openssl rand -hex 32)/" .env.production
   nano .env.production   # ACME_EMAIL, Infobip (ou test fermé, ci-dessous), REVIEW_ACCOUNTS
   ```
6. **Lancer** :
   ```bash
   docker compose --env-file .env.production -f docker-compose.prod.yml up -d --build
   docker compose --env-file .env.production -f docker-compose.prod.yml logs -f backend   # « Démarrage refusé » = config à corriger
   curl https://api.ropeapp.eu/health
   ```
7. **Mettre à jour** : `git pull`, puis la même commande `up -d --build`.

⚠️ **`SERVER_PEPPER` ne change jamais après la mise en ligne** : tous les numéros sont hachés avec, un nouveau pepper rend chaque compte introuvable. `JWT_SECRET` peut tourner (tout le monde est déconnecté).

### Test fermé (en place depuis le 21/12, en attendant Infobip)

Le backend refuse de démarrer sans Infobip. Pour tester à quelques personnes sans SMS :

```
INFOBIP_BASE_URL=https://sms-desactive.invalid   # .invalid ne se résout jamais : aucun numéro ne sort du serveur
INFOBIP_API_KEY=test-ferme
REVIEW_ACCOUNTS=+32470000000:CODE1,+32480000000:CODE2   # un code à 6 chiffres par personne : shuf -i 100000-999999 -n 2
```

- Les numéros listés se connectent avec leur code fixe ; tout autre numéro reçoit une erreur (l'envoi du SMS échoue) : personne d'autre ne peut créer de compte.
- Les codes servent de mot de passe pendant le test : à transmettre en privé. Après quelques essais faux, le serveur exige un nouveau code.
- Passage à Infobip (pas à pas : `00-MISE-EN-LIGNE.md` du dossier de soumission) : vraie URL et vraie clé, `SMS_SENDERS`, retirer les numéros de `REVIEW_ACCOUNTS` (les comptes restent, ils se connecteront par SMS), puis `docker compose --env-file .env.production -f docker-compose.prod.yml up -d`. L'essai Infobip n'envoie qu'aux numéros vérifiés sur le compte ; avant l'offre payante, limiter les pays de destination (fraude aux SMS surtaxés) et demander la région UE verrouillée (checklist sécurité, ligne DPA).

### Sauvegardes

Chaque nuit, `deploy/backup.sh` exporte la base et `.env.production` (sans `SERVER_PEPPER`, une base restaurée ne retrouve aucun compte), les chiffre avec **age** vers une clé publique, et garde 14 jours de sauvegardes dans `~/backups`. La clé privée reste sur le Mac : qui prend le serveur ne peut pas lire les sauvegardes. Rien n'est écrit en clair sur le disque. La politique de confidentialité annonce ces 14 jours (section 6).

1. **Clé, sur le Mac** (une fois). Ranger aussi une copie du fichier de clé dans le gestionnaire de mots de passe : clé perdue = sauvegardes illisibles.
   ```bash
   brew install age
   mkdir -p ~/.config/rope && age-keygen -pq=false -o ~/.config/rope/sauvegarde-age.txt && chmod 600 ~/.config/rope/sauvegarde-age.txt
   ```
   La commande affiche `Public key: age1...` : c'est la clé publique, à mettre sur le serveur (la retrouver : `age-keygen -y ~/.config/rope/sauvegarde-age.txt`). `-pq=false` est obligatoire : depuis la version 1.4, `age-keygen` crée par défaut une clé post-quantique (`age1pq1...`) que l'`age` d'Ubuntu (1.2.1) ne sait pas utiliser. Au déchiffrement, l'`age` du Mac affiche un avertissement sur les ordinateurs quantiques : il est attendu. Passer en post-quantique quand Ubuntu fournira `age` 1.3 ou plus (nouvelle clé, `BACKUP_RECIPIENT` à remplacer).
2. **Serveur** : `git pull` ; ajouter `BACKUP_RECIPIENT=age1...` dans `.env.production` ; puis
   ```bash
   sudo apt install -y age      # déjà là sur un serveur créé avec le cloud-init.yml actuel
   sudo cp ~/ROPE/deploy/rope-backup.service ~/ROPE/deploy/rope-backup.timer /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now rope-backup.timer
   sudo systemctl start rope-backup.service && journalctl -u rope-backup.service -n 5 --no-pager   # première sauvegarde tout de suite
   systemctl list-timers rope-backup.timer                                                       # prochaine exécution
   ```
3. **Copie hors du serveur**, depuis le Mac (chiffrée : sans risque hors du serveur). `--delete` applique aussi les 14 jours à la copie. Dossier hors d'iCloud Drive :
   ```bash
   rsync -av --delete -e "ssh -i ~/.ssh/rope_upcloud" rope@<IP>:backups/ ~/ROPE-sauvegardes/
   ```
4. **Exercice de restauration** (chaque mois, et après toute modification du schéma) : restaure dans une base jetable sur le Mac, ne touche pas à la production.
   ```bash
   deploy/verify-backup.sh ~/ROPE-sauvegardes/rope-AAAAMMJJ-HHMMSS.dump.age
   ```
5. **Restauration en production** (écrase la base ; tout ce qui a été écrit depuis la sauvegarde est perdu). Déchiffrée sur le Mac, envoyée par SSH, en une transaction (échec = base inchangée), backend arrêté puis relancé :
   ```bash
   age -d -i ~/.config/rope/sauvegarde-age.txt ~/ROPE-sauvegardes/rope-AAAAMMJJ-HHMMSS.dump.age \
     | ssh -i ~/.ssh/rope_upcloud rope@<IP> ROPE/deploy/restore.sh --ecraser-la-base
   ```
   Sur un **nouveau** serveur : déchiffrer aussi `rope-AAAAMMJJ-HHMMSS.env.age` pour retrouver `.env.production` (même `SERVER_PEPPER`), lancer la pile, puis restaurer.

### Étapes mobile (Expo / App Stores)

Projet EAS déjà créé (compte Expo `exjesu`, `extra.eas.projectId` dans `app.json`), EAS CLI installée et connectée. Comptes : Apple Developer ✅, Expo ✅, Google Play Console ⏳ (25 $ une fois).

**iPhone de test, sans TestFlight ni relecture Apple** (distribution interne = « ad hoc », profil `preview`) :

```bash
cd mobile
eas device:create                               # « Website » : lien/QR à ouvrir dans Safari sur CHAQUE iPhone, puis Réglages → Profil téléchargé → Installer
eas build --profile preview --platform ios      # connexion Apple faite par le propriétaire du compte ; accepter la clé push
```

- Le lien/QR de fin de build installe l'app. iOS 16+ exige le **mode développeur** (Réglages → Confidentialité et sécurité → Mode développeur, puis redémarrage).
- La liste des appareils est inscrite dans le profil d'installation : un iPhone ajouté plus tard = refaire `eas build`.
- EAS envoie le dossier `mobile/` **tel qu'il est sur le disque**, modifications non commitées comprises.
- Android : `eas build --profile preview --platform android` produit un APK installable directement.

**Stores** (après le test sur appareils réels). Avant chaque build : ouvrir sur un téléphone les adresses de `mobile/src/services/legal.ts` (un lien mort pendant la revue = rejet). Sur un réseau filtré (GIAL), ropeapp.eu est bloqué : tester en 4G.

```bash
eas build --platform ios --profile production
eas build --platform android --profile production
eas submit --platform ios
eas submit --platform android
```

**URL de l'API** : dans `mobile/eas.json`, profils `preview` et `production` (`EXPO_PUBLIC_API_URL`, pas un secret : elle finit dans l'app). `ROPE_RELEASE=1` y active le garde-fou de `mobile/app.config.js` : un build de distribution sans URL https est refusé avant l'envoi. Le profil `development` vise le backend local, sur la machine qui sert Metro (`mobile/.env` seulement pour un backend distant). `preview` produit un APK Android installable directement.

### Checklist sécurité avant mise en ligne

Les points marqués 🔒 sont imposés par le code ou la configuration : le serveur refuse de démarrer, ou le script d'initialisation les applique. Cochés le 21/12 : le backend de production a démarré (donc la vérification de config est passée) et `ufw status` a été constaté sur le serveur.

- [x] 🔒 `JWT_SECRET` et `SERVER_PEPPER` générés (64 chars, `openssl rand -hex 32`) — refus de démarrer sinon
- [x] 🔒 `OTP_BYPASS_ENABLED=false` en prod — figé dans `docker-compose.prod.yml` + refus de démarrer sinon
- [x] PostgreSQL : sur le même VPS, trafic limité au réseau Docker interne (`DATABASE_SSL=disable`, aucun port publié). Si base managée un jour : `DATABASE_SSL=require`
- [x] 🔒 Firewall VPS : seuls 80, 443, 22 (SSH par clé uniquement, root interdit) — `deploy/cloud-init.yml`
- [x] 🔒 Fail2ban sur SSH — `deploy/cloud-init.yml` (constaté le 22/12 : actif, adresses déjà bannies)
- [x] 🔒 `ALLOWED_ORIGINS` restreint (API et socket.io) — dérivé de `SITE_DOMAIN`
- [x] 🔒 `TRUST_PROXY=1` derrière Caddy (rate-limit par client)
- [ ] Rotation de `JWT_SECRET` tous les 90 jours (agenda) — **jamais `SERVER_PEPPER`**
- [x] Backups PostgreSQL testés (restore drill) — installés sur le serveur le 21/12 ; première sauvegarde copiée sur le Mac et restaurée par `verify-backup.sh` (10 tables, comme la production). À refaire chaque mois (« Sauvegardes »)
- [x] 🔒 Rétention des logs 30 jours (journald, `deploy/cloud-init.yml`) — pas de PII (UUID et 4 derniers chiffres seulement) (constaté le 22/12 : `MaxRetentionSec=30day`)
- [ ] `REVIEW_ACCOUNTS` vidé après l'approbation des stores
- [ ] DPA (Data Processing Agreement) : celui d'UpCloud est intégré à ses conditions d'utilisation (contraignant dès leur acceptation, sous-traitants = ses filiales à 100 %, liste en annexe 1). Reste à le relire. Infobip : rien à signer, son DPA fait partie des conditions acceptées à l'inscription (conditions art. 6.3, DPA art. 7.1). Restent : (1) s'abonner aux changements de sous-traitants (formulaire en bas de https://www.infobip.com/policies/processors, le DPA l'exige, art. 5.1) ; (2) demander par écrit (un e-mail suffit, art. 6.2) le centre de données « EU region-locked » avec un support limité à l'UE et aux pays adéquats ; (3) garder une copie datée du PDF du DPA (version 2.0 du 01/09/2026)

### Roadmap Sprint 4+

- Multi-appareils (refonte `device_keys` en `(user_id, device_id)`)
- Rotation automatique des tokens JWT (refresh token flow)
- CI/CD GitHub Actions → deploy auto sur le serveur UpCloud
- Audit de sécurité externe (pentest)
- Politique de confidentialité + CGU (obligatoire App Store)
