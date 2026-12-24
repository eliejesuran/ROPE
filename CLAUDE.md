# ROPE

Messagerie privée chiffrée de bout en bout, compte = numéro de téléphone. Backend Node/Express/PostgreSQL/Redis (`backend/`), app React Native / Expo SDK 54 (`mobile/`). Serveur en Allemagne (UpCloud, Francfort). L'utilisateur parle français : réponses, commits, textes de l'app et commentaires en français.

**Détails, à ouvrir au besoin :**
- [docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md) : mise en ligne, test fermé, sauvegardes, builds EAS et stores, variables d'environnement, checklist de sécurité
- [docs/SECURITE.md](docs/SECURITE.md) : X3DH, Double Ratchet, store local, reset de session, RGPD, contacts
- [docs/HISTORIQUE.md](docs/HISTORIQUE.md) : ce qui est livré, bugs corrigés et leur cause (à relire avant de toucher au même code)
- [docs/TESTS-MANUELS.md](docs/TESTS-MANUELS.md) : essais sur iPhone
- [docs/RGPD.md](docs/RGPD.md) : registre des traitements

## État (24/12/2026)

- **Production** : API `https://api.ropeapp.eu`, site `https://ropeapp.eu`. Test fermé : seuls les numéros de `REVIEW_ACCOUNTS` se connectent, aucun SMS envoyé.
- **iOS** : build interne (profil `preview`) pour 2 iPhone, à installer par-dessus l'ancien, jamais après suppression (messages perdus). Commit du dernier build : `cd mobile && npx eas-cli build:list --platform ios --limit 1` ; ce qui manque dedans : `git log <commit>.. -- mobile`.
- **Android** : jamais essayé sur un appareil. Compte Google Play à créer.
- **Avant l'ouverture au public** : Infobip payant (pays limités, région UE verrouillée), `REVIEW_ACCOUNTS` vidé après la revue. Pages légales du site à jour depuis le 24/12.

## Commandes

```bash
docker compose up -d && curl http://localhost:3000/health      # backend local, OTP 123456
cd mobile && npx expo start --dev-client                       # adresse du backend déduite de Metro, port 3000
cd backend && npm test                                         # 228 tests, ~50 s. ⚠ vide la base locale
cd mobile && npx jest && npx tsc --noEmit                      # 365 tests + types
cd mobile && npx expo-doctor                                   # après tout changement de dépendance
```

- Lancer les quatre vérifications en parallèle, dans un seul appel. Tests backend plus rapides (20 s) et sans vider la base locale : répartir les fichiers sur des bases à part, `TEST_DB=rope_test_1 TEST_REDIS_DB=1 npx jest --runInBand --forceExit <fichiers>` (`docker exec rope_postgres createdb -U rope_user rope_test_1` la première fois). Deux lots ne partagent jamais une base ; `*.unit.test.js` n'en ont pas besoin.
- Contact de test qui répond tout seul : `ROPE_BOT=1 npx jest src/__tests__/devBot.test.ts --testTimeout=99999999` (compte `+32499000099`, options en tête du fichier). Bout en bout réel : `ROPE_LIVE=1 npx jest src/__tests__/live.test.ts`.
- `Cannot find module` côté backend après un `npm install` : `docker compose rm -sf backend && docker compose up -d backend` (volume anonyme `/app/node_modules`).
- `EXPO_PUBLIC_API_URL` dans `mobile/.env` : seulement pour un backend distant, puis `expo start --clear`.
- Module natif ajouté ou mis à jour : simulateur = `cd mobile/ios && LANG=en_US.UTF-8 pod install` puis recompiler ; iPhone = nouveau `eas build`. `expo prebuild` réécrit les scripts `ios`/`android` de `package.json` : les remettre à `expo start --ios/--android`.
- Simulateur piloté par outil : la frappe continue 2 à 4 s après le retour de la commande. Attendre avant de lire le champ, sinon des lettres paraissent perdues.
- CI GitHub Actions à chaque push (backend, types, jest mobile).

## Règles à ne pas casser

**Chiffrement**
- Le serveur ne voit jamais de texte, de clé privée ni de numéro en clair. Journaux : UUID seulement.
- Une clé Double Ratchet sert **une fois**. Déchiffrer à la réception, écrire dans `messageStore`, ne jamais redéchiffrer. Jamais de `drDecrypt` sur ses propres messages.
- `drEncrypt`/`drDecrypt` passent par le verrou par conversation (`withDRLock`).
- Un message part par `outbox.add`, jamais par `api.messages.send` : c'est la file qui chiffre, renvoie et évite les doublons (`client_id`).
- Toute nouvelle donnée locale : fichier chiffré (`secureFiles`), et effacée par `wipeAllCryptoState()` (copie en mémoire : `onWipe`).
- SecureStore est limité à 2 048 octets par valeur.

**Production**
- `SERVER_PEPPER` ne change **jamais** : tous les comptes deviendraient introuvables.
- Ordre : sauvegarde, serveur, puis app. Le serveur doit rester compatible avec les apps déjà installées.
- Dépôt GitHub **public** : aucun secret, aucun numéro réel, et jamais `dossier-soumission/` (source : `~/Twake/dossier-soumission/`).
- Ne rien publier (site, stores, serveur) sans l'accord de l'utilisateur.

**Textes publics**
- Dire « vos données restent dans l'UE », jamais « 100 % européenne » : les notifications passent par les États-Unis (sans contenu) et l'assistance d'Infobip peut accéder aux SMS depuis hors UE.
- Une fonctionnalité qui touche aux données change aussi : politique de confidentialité (FR et EN), fiches et déclarations des stores, `docs/RGPD.md`.

**Interface**
- Couleurs par `makeStyles`/`useTheme` (jour et nuit), jamais en dur. Contraste AA vérifié par `theme.test.ts`.
- Zones tactiles : `TOUCH` (48) au moins, `TOUCH_PRIMARY` (52) pour l'action principale.
- Chaque `TextInput` reçoit `INPUT_RESET` : iOS réutilise les vues natives, l'espacement du champ code déteint sinon sur les autres.
- `Alert` : 3 boutons au plus sur Android. Au-delà : `components/Sheet.tsx`. Pas deux `Modal` à la suite sur iOS : changer le contenu de la même feuille.
- Ses propres bulles sont à **gauche** : choix voulu.
- `ChatScreen` : la liste est mémoïsée (`messageList`), taper ne la redessine pas. Tout nouvel état lu par `renderMessage` va dans ses dépendances.

**Git** : commits en français, sans `Co-Authored-By`.

## Carte des fichiers

**Backend (`backend/src/`)** : `app.js` (Express, limites), `index.js` (démarrage), `config/env.js` (refus de démarrer si config dangereuse), `models/db.js` (schéma), `middleware/auth.js` (JWT, comptes suspendus)
- `controllers/authController.js` : OTP, comptes de revue, refresh · `messagesController.js` : envoi, lecture, suppression, push
- `routes/contacts.js` : `find` (crée la conversation), `match` (synchronisation), `conversations` · `account.js` : suppression, export, nom · `keys.js` : bundles et inits X3DH · `moderation.js` : signalements, blocages · `push.js`
- `services/` : `websocket`, `push`, `sms` (Infobip), `redis` (quotas), `cron` (purges), `suspension`, `moderationAlerts`, `logger`
- `__tests__/bugsConnus.test.js` : bugs ouverts, écrits en `test.failing` (rouge = corrigé, passer en `test`)

**Mobile (`mobile/`)** : `App.tsx` (écrans `conversations | profile | chat`, question du nom)
- `src/screens/` : `AuthScreen`, `ConversationListScreen`, `ChatScreen`, `ProfileScreen` · `src/components/` : `Sheet`, `Stars`, `OfflineBanner`, `MessageSearch`, `useKeyboardOpen`
- Messages : `crypto.ts`, `aes.ts`, `session.ts` (établissement, reset), `messageStore.ts` (texte local chiffré), `messageList.ts` (fusion), `catchUp.ts` (rattrapage), `outbox.ts` (file d'envoi, renvois), `connection.ts` (en ligne ou non), `composer.ts` (correction automatique à l'envoi), `search.ts` (recherche locale), `socket.ts`
- Contacts : `contact.ts` (nom affiché : surnom > carnet > profil > numéro), `contactBook.ts` (surnoms, carnet), `phonebook.ts` (synchronisation), `phone.ts` (format E.164), `affinity.ts` (étoiles)
- Socle : `api.ts`, `authContext.tsx`, `config.ts`, `secureFiles.ts`, `prefs.ts`, `theme.ts`, `dates.ts` (liste, séparateurs de jour), `legal.ts`, `dataExport.ts`, `conversationCache.ts` (liste hors ligne)

**Étoiles** (`affinity.ts`) : calcul local. Chaque message pèse moitié moins tous les 30 jours, 20 par jour et par sens au plus. Score = 2 × le plus petit des deux sens + 0,25 × l'écart : un échange compte plus qu'un monologue. 1 à 5 étoiles sur une échelle logarithmique, par rapport au contact le plus proche.

## À faire : bugs ouverts

| Priorité | Bug | Piste |
|---|---|---|
| 🔴 1 | Toucher une notification ouvre l'app, pas la conversation | Écouter `addNotificationResponseReceivedListener` ; `data.conversationId` est déjà envoyé |
| 🔴 2 | Déconnexion après 30 jours : jeton jamais renouvelé (son refus ramène à la connexion, à tout moment) | Appeler `/api/auth/refresh` au lancement |
| 🟠 3 | `/contacts/find` sans quota par compte : on peut tester des numéros en série, et chaque essai crée une conversation chez l'autre | Même quota Redis que `/match` ; créer la conversation au premier message |
| 🟠 4 | Un inconnu peut vider les clés à usage unique d'un compte (`bugsConnus`) | Exiger une conversation, limiter par paire |
| 🟠 5 | Erreurs du serveur affichées en anglais (code, limites) | Codes d'erreur traduits dans l'app |
| 🟠 6 | Connexion : `0470…` refusé, il faut `+32…` | `toE164` avec le pays du téléphone |
| 🟡 7 | Android : clavier et marges jamais vérifiés sur un appareil | Essai avec un APK `preview` |
| 🟡 8 | Entrées mal formées : erreur 500 au lieu de 400 (9 cas dans `bugsConnus`) | Valider UUID, dates et entiers |
| 🟡 9 | Étoiles à jour seulement après ouverture de la conversation | Compter aussi à la réception |
| 🟡 10 | Beaucoup de messages manqués d'un coup : lent (150 messages : 15 à 20 s au simulateur), rien ne s'affiche avant la fin | `setPlaintext` réécrit tout le fichier de la conversation à chaque message : écrire et afficher par lots |
| ⚪ 11 | Pagination : deux messages à la même milliseconde, un peut manquer | Curseur `(sent_at, id)` |
| ⚪ 12 | Écran de démarrage blanc en mode nuit | Variante sombre dans `app.json` |
| ⚪ 13 | `conversations` renvoie un texte chiffré inutile ; dépendances mobiles inutilisées (ngrok, navigation, `@react-native-clipboard/clipboard`, gesture-handler, screens ; `expo-clipboard` sert, le garder) ; cas OTP périmé dans `bugsConnus` | Nettoyage |

## À faire : fonctionnalités

Taille : S = un écran ou un fichier, M = app et serveur, L = nouvelle architecture.

| Priorité | Fonctionnalité | Taille | Pourquoi, et points à trancher |
|---|---|---|---|
| **1. Avant l'ouverture** | | | |
| 1 | Messages non lus : compteur et pastille | M | Impossible de voir qui a écrit |
| 2 | État du message : reçu, lu | S | « En attente » et « Non envoyé » existent (`outbox`) ; manque ce qui se passe chez le contact |
| **2. Juste après** | | | |
| 3 | **Avis vocal à l'équipe de développement** | M | Voir ci-dessous |
| 4 | Vérification d'un contact (code de sécurité ou QR) | S | Le changement de clé est détecté, mais pas vérifiable |
| 5 | Verrouillage Face ID, aperçu masqué dans le sélecteur d'apps | S | Cohérent avec la promesse de confidentialité |
| 6 | Messages vocaux entre contacts | M | Réutilise l'enregistreur du n° 3, mais chiffré de bout en bout |
| 7 | Photos et fichiers chiffrés | L | UpCloud Object Storage (UE) ; clé par fichier |
| 8 | Couper le son d'une conversation ; accusés de lecture désactivables | S | |
| **3. Plus tard** | | | |
| 9 | Transfert vers un nouveau téléphone, puis multi-appareils | L | Refonte `device_keys` en `(user_id, device_id)` |
| 10 | Recherche dans toutes les conversations | S | La recherche actuelle porte sur une conversation (`search.ts`) |
| 11 | Groupes | L | Chiffrement de groupe à choisir |
| 12 | App en néerlandais et en anglais | M | |
| 13 | Déploiement automatique, audit de sécurité externe | M | Audit avant une grande ouverture |

**Avis vocal (n° 3), proposition** : « Donner mon avis » dans « Profil et réglages », enregistrement de 60 s au plus, réécoute avant l'envoi, ou texte. Ce message va à l'équipe, pas à un contact : le dire à l'écran, et le chiffrer sur le téléphone avec une clé publique de l'équipe pour que le serveur ne puisse pas l'écouter. Micro demandé au premier usage. Quota par compte, suppression après 90 jours et avec le compte, lecture par un script `deploy/` comme les signalements. À prévoir : `expo-audio` (nouveau build), politique de confidentialité, déclarations des stores. À trancher : qui écoute, et la durée de conservation.
