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
- **iOS** : build interne installé sur 2 iPhone. `expo-contacts`, `expo-system-ui` et `expo-sharing` ajoutés depuis : **nouveau build EAS nécessaire**.
- **Android** : jamais essayé sur un appareil. Compte Google Play à créer.
- **Avant l'ouverture au public** : Infobip payant (pays limités, région UE verrouillée), pages légales à jour sur le site, `REVIEW_ACCOUNTS` vidé après la revue.

## Commandes

```bash
docker compose up -d && curl http://localhost:3000/health      # backend local, OTP 123456
cd mobile && npx expo start --dev-client                       # adresse du backend déduite de Metro, port 3000
cd backend && npm test                                         # 219 tests, ~50 s. ⚠ vide la base locale
cd mobile && npx jest && npx tsc --noEmit                      # 316 tests + types
cd mobile && npx expo-doctor                                   # après tout changement de dépendance
```

- Lancer les quatre vérifications en parallèle, dans un seul appel. Les tests backend partagent une base : ne pas les découper entre eux (`*.unit.test.js` à part, sans base).
- Contact de test qui répond tout seul : `ROPE_BOT=1 npx jest src/__tests__/devBot.test.ts --testTimeout=99999999` (compte `+32499000099`, options en tête du fichier). Bout en bout réel : `ROPE_LIVE=1 npx jest src/__tests__/live.test.ts`.
- `Cannot find module` côté backend après un `npm install` : `docker compose rm -sf backend && docker compose up -d backend` (volume anonyme `/app/node_modules`).
- `EXPO_PUBLIC_API_URL` dans `mobile/.env` : seulement pour un backend distant, puis `expo start --clear`.
- Module natif ajouté ou mis à jour : simulateur = `cd mobile/ios && LANG=en_US.UTF-8 pod install` puis recompiler ; iPhone = nouveau `eas build`. `expo prebuild` réécrit les scripts `ios`/`android` de `package.json` : les remettre à `expo start --ios/--android`.
- CI GitHub Actions à chaque push (backend, types, jest mobile).

## Règles à ne pas casser

**Chiffrement**
- Le serveur ne voit jamais de texte, de clé privée ni de numéro en clair. Journaux : UUID seulement.
- Une clé Double Ratchet sert **une fois**. Déchiffrer à la réception, écrire dans `messageStore`, ne jamais redéchiffrer. Jamais de `drDecrypt` sur ses propres messages.
- `drEncrypt`/`drDecrypt` passent par le verrou par conversation (`withDRLock`).
- Toute nouvelle donnée locale : fichier chiffré (`secureFiles`), et effacée par `wipeAllCryptoState()`.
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

**Git** : commits en français, sans `Co-Authored-By`.

## Carte des fichiers

**Backend (`backend/src/`)** : `app.js` (Express, limites), `index.js` (démarrage), `config/env.js` (refus de démarrer si config dangereuse), `models/db.js` (schéma), `middleware/auth.js` (JWT, comptes suspendus)
- `controllers/authController.js` : OTP, comptes de revue, refresh · `messagesController.js` : envoi, lecture, suppression, push
- `routes/contacts.js` : `find` (crée la conversation), `match` (synchronisation), `conversations` · `account.js` : suppression, export, nom · `keys.js` : bundles et inits X3DH · `moderation.js` : signalements, blocages · `push.js`
- `services/` : `websocket`, `push`, `sms` (Infobip), `redis` (quotas), `cron` (purges), `suspension`, `moderationAlerts`, `logger`
- `__tests__/bugsConnus.test.js` : bugs ouverts, écrits en `test.failing` (rouge = corrigé, passer en `test`)

**Mobile (`mobile/`)** : `App.tsx` (écrans `conversations | profile | chat`, question du nom)
- `src/screens/` : `AuthScreen`, `ConversationListScreen`, `ChatScreen`, `ProfileScreen` · `src/components/` : `Sheet`, `Stars`, `useKeyboardOpen`
- Messages : `crypto.ts`, `aes.ts`, `session.ts` (établissement, reset), `messageStore.ts` (texte local chiffré), `messageList.ts` (fusion), `catchUp.ts` (rattrapage), `composer.ts` (retour de l'autocorrection), `socket.ts`
- Contacts : `contact.ts` (nom affiché : surnom > carnet > profil > numéro), `contactBook.ts` (surnoms, carnet), `phonebook.ts` (synchronisation), `phone.ts` (format E.164), `affinity.ts` (étoiles)
- Socle : `api.ts`, `authContext.tsx`, `config.ts`, `secureFiles.ts`, `prefs.ts`, `theme.ts`, `dates.ts`, `legal.ts`, `dataExport.ts`

**Étoiles** (`affinity.ts`) : calcul local. Chaque message pèse moitié moins tous les 30 jours, 20 par jour et par sens au plus. Score = 2 × le plus petit des deux sens + 0,25 × l'écart : un échange compte plus qu'un monologue. 1 à 5 étoiles sur une échelle logarithmique, par rapport au contact le plus proche.

## À faire : bugs ouverts

| Priorité | Bug | Piste |
|---|---|---|
| 🔴 1 | Toucher une notification ouvre l'app, pas la conversation | Écouter `addNotificationResponseReceivedListener` ; `data.conversationId` est déjà envoyé |
| 🔴 2 | Session perdue après 30 jours : jeton jamais renouvelé, et refus (401) géré seulement au démarrage | Appeler `/api/auth/refresh` au lancement ; un 401 en cours de route ramène à la connexion |
| 🟠 3 | `/contacts/find` sans quota par compte : on peut tester des numéros en série, et chaque essai crée une conversation chez l'autre | Même quota Redis que `/match` ; créer la conversation au premier message |
| 🟠 4 | Message de plus de 7 500 caractères environ : refusé, erreur incompréhensible | Limite et compteur dans le champ ; limite JSON relevée pour cette route |
| 🟠 5 | Un inconnu peut vider les clés à usage unique d'un compte (`bugsConnus`) | Exiger une conversation, limiter par paire |
| 🟠 6 | Erreurs du serveur affichées en anglais (code, limites) | Codes d'erreur traduits dans l'app |
| 🟠 7 | Connexion : `0470…` refusé, il faut `+32…` | `toE164` avec le pays du téléphone |
| 🟡 8 | Android : clavier et marges jamais vérifiés sur un appareil | Essai avec un APK `preview` |
| 🟡 9 | Entrées mal formées : erreur 500 au lieu de 400 (9 cas dans `bugsConnus`) | Valider UUID, dates et entiers |
| 🟡 10 | Étoiles à jour seulement après ouverture de la conversation | Compter aussi à la réception |
| ⚪ 11 | Pagination : deux messages à la même milliseconde, un peut manquer | Curseur `(sent_at, id)` |
| ⚪ 12 | Écran de démarrage blanc en mode nuit | Variante sombre dans `app.json` |
| ⚪ 13 | `conversations` renvoie un texte chiffré inutile ; dépendances mobiles inutilisées (ngrok, navigation, presse-papiers, gesture-handler, screens) ; cas OTP périmé dans `bugsConnus` | Nettoyage |

## À faire : fonctionnalités

Taille : S = un écran ou un fichier, M = app et serveur, L = nouvelle architecture.

| Priorité | Fonctionnalité | Taille | Pourquoi, et points à trancher |
|---|---|---|---|
| **1. Avant l'ouverture** | | | |
| 1 | Envoi différé hors ligne | M | Écrire sans réseau est refusé aujourd'hui. File locale chiffrée, identifiant d'envoi pour éviter les doublons |
| 2 | Messages non lus : compteur et pastille | M | Impossible de voir qui a écrit |
| 3 | État du message : envoyé, reçu | S | Le doute sur l'envoi est le premier reproche fait à une messagerie |
| 4 | Dates entre les messages, copier un message | S | Attendu partout |
| **2. Juste après** | | | |
| 5 | **Avis vocal à l'équipe de développement** | M | Voir ci-dessous |
| 6 | Vérification d'un contact (code de sécurité ou QR) | S | Le changement de clé est détecté, mais pas vérifiable |
| 7 | Verrouillage Face ID, aperçu masqué dans le sélecteur d'apps | S | Cohérent avec la promesse de confidentialité |
| 8 | Messages vocaux entre contacts | M | Réutilise l'enregistreur du n° 5, mais chiffré de bout en bout |
| 9 | Photos et fichiers chiffrés | L | UpCloud Object Storage (UE) ; clé par fichier |
| 10 | Recherche dans ses messages | S | Locale : le serveur ne peut pas la faire |
| 11 | Couper le son d'une conversation ; accusés de lecture désactivables | S | |
| **3. Plus tard** | | | |
| 12 | Transfert vers un nouveau téléphone, puis multi-appareils | L | Refonte `device_keys` en `(user_id, device_id)` |
| 13 | Groupes | L | Chiffrement de groupe à choisir |
| 14 | App en néerlandais et en anglais | M | |
| 15 | Déploiement automatique, audit de sécurité externe | M | Audit avant une grande ouverture |

**Avis vocal (n° 5), proposition** : « Donner mon avis » dans « Profil et réglages », enregistrement de 60 s au plus, réécoute avant l'envoi, ou texte. Ce message va à l'équipe, pas à un contact : le dire à l'écran, et le chiffrer sur le téléphone avec une clé publique de l'équipe pour que le serveur ne puisse pas l'écouter. Micro demandé au premier usage. Quota par compte, suppression après 90 jours et avec le compte, lecture par un script `deploy/` comme les signalements. À prévoir : `expo-audio` (nouveau build), politique de confidentialité, déclarations des stores. À trancher : qui écoute, et la durée de conservation.
