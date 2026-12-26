# ROPE

Messagerie privée chiffrée de bout en bout, compte = numéro de téléphone. Backend Node/Express/PostgreSQL/Redis (`backend/`), app React Native / Expo SDK 54 (`mobile/`). Serveur en Allemagne (UpCloud, Francfort). L'utilisateur parle français : réponses, commits, textes de l'app et commentaires en français.

**Détails, à ouvrir au besoin :**
- [docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md) : mise en ligne, test fermé, sauvegardes, builds EAS et stores, variables d'environnement, checklist de sécurité
- [docs/SECURITE.md](docs/SECURITE.md) : X3DH, Double Ratchet, store local, reset de session, RGPD, contacts
- [docs/HISTORIQUE.md](docs/HISTORIQUE.md) : ce qui est livré, bugs corrigés et leur cause (à relire avant de toucher au même code)
- [docs/TESTS-MANUELS.md](docs/TESTS-MANUELS.md) : essais sur iPhone
- [docs/RGPD.md](docs/RGPD.md) : registre des traitements

## État (26/12/2026)

- **Production** : API `https://api.ropeapp.eu`, site `https://ropeapp.eu`. Test fermé : seuls les numéros de `REVIEW_ACCOUNTS` se connectent, aucun SMS envoyé.
- **Groupes** : en ligne depuis le 25/12, **pas encore essayés sur de vrais iPhone**. Il faut le build interne `c4b9c8ba` ou plus récent, qui contient aussi les messages cachés, le bouton ＋ et la recherche générale. Quelqu'un dont l'app n'est pas à jour (`users.groups_ready` faux) peut être ajouté : ses messages l'attendent, sans notification ni pastille.
- **App Store** : build de production n° 2 (`10aeafcc`) envoyé le 26/12 et accepté par le contrôle automatique d'Apple ; le n° 1 a été refusé (bug 51). En attente : validation de l'attestation ANSSI par Apple. Restent ensuite, dans App Store Connect : répondre sur le chiffrement, choisir ce build, soumettre avec « Publier manuellement ». Plus de build iPhone gratuit avant le 1ᵉʳ janvier. Le contenu de `mobile/` ajouté depuis part dans la version de janvier, avec les réactions.
- **iOS, essais** : build interne (profil `preview`) pour 2 iPhone (un 3ᵉ : [DEPLOIEMENT.md](docs/DEPLOIEMENT.md), « Ajouter un testeur »), à installer par-dessus l'ancien, jamais après suppression (messages perdus). Commit du dernier build : `cd mobile && npx eas-cli build:list --platform ios --limit 1` ; ce qui manque dedans : `git log <commit>.. -- mobile`.
- **Android** : jamais essayé sur un appareil. Compte Google Play à créer.
- **Avant l'ouverture au public** : SMSBOX (intégré, jamais essayé avec une vraie clé ; Infobip abandonné le 25/12, son code reste), 24 pays dont la Belgique, la France et Israël, voir [DEPLOIEMENT.md](docs/DEPLOIEMENT.md) « Passage à SMSBOX » ; `REVIEW_ACCOUNTS` vidé après la revue. Visuels refaits le 25/12 (`~/Twake/dossier-soumission/visuels/`) ; ceux de Google Play viennent de l'iPhone, à reprendre sur Android.

## Commandes

```bash
docker compose up -d && curl http://localhost:3000/health      # backend local, OTP 123456
cd mobile && npx expo start --dev-client                       # adresse du backend déduite de Metro, port 3000
cd backend && npm test                                         # 359 tests, ~1 min. ⚠ vide la base locale
cd mobile && npx jest && npx tsc --noEmit                      # 620 tests + types
cd mobile && npx expo-doctor                                   # après tout changement de dépendance, puis ouvrir l'app
```

- Lancer les quatre vérifications en parallèle, dans un seul appel. Tests backend plus rapides (30 s) et sans vider la base locale : quatre lots sur des bases à part (`unread contacts auth sms session limits` · `bugsConnus messages.test suspension keys health push` · `account moderation cron config crypto security media clientKey` · `groups`), `TEST_DB=rope_test_1 TEST_REDIS_DB=1 npx jest --runInBand --forceExit <fichiers>` (`docker exec rope_postgres createdb -U rope_user rope_test_1` la première fois). Deux lots ne partagent jamais une base ; `*.unit.test.js` n'en ont pas besoin.
- Contact de test qui répond tout seul : `ROPE_BOT=1 npx jest src/__tests__/devBot.test.ts --testTimeout=99999999` (compte `+32499000099`, options en tête du fichier). Il répond en citant, renvoie les photos et vocaux reçus, répond caché à un message caché ou à « caché », en envoie sur « photo » ou « vocal » (`ROPE_BOT_PHOTO`, `ROPE_BOT_VOICE`), et une adresse web sur « lien ». Groupe à plusieurs : un robot par membre (`ROPE_BOT_NAME`, `ROPE_BOT_PHONE`, `ROPE_BOT_DIR`), ordres dans [TESTS-MANUELS.md](docs/TESTS-MANUELS.md#groupes). Bout en bout réel : `ROPE_LIVE=1 npx jest src/__tests__/live.test.ts`.
- `Cannot find module` côté backend après un `npm install` : `docker compose rm -sf backend && docker compose up -d backend` (volume anonyme `/app/node_modules`).
- `EXPO_PUBLIC_API_URL` dans `mobile/.env` : seulement pour un backend distant, puis `expo start --clear`.
- Module natif ajouté ou mis à jour : simulateur = `cd mobile/ios && LANG=en_US.UTF-8 pod install` puis recompiler ; iPhone = nouveau `eas build`. `expo prebuild` réécrit les scripts `ios`/`android` de `package.json` : les remettre à `expo start --ios/--android`.
- Simulateur piloté par outil : la frappe continue 2 à 4 s après le retour de la commande. Attendre avant de lire le champ, sinon des lettres paraissent perdues. Sans champ actif, « r » recharge l'app et « i » ouvre l'inspecteur. Le clavier corrige les mots (« ajoute » devient « stoute »).
- Premier vocal au simulateur : macOS demande le micro du Mac. Sans réponse, tous les modules Expo de l'app attendent (surnom non enregistré, etc.) : relancer l'app.
- Notification au simulateur (il n'en reçoit pas de vraie) : `xcrun simctl push <udid> be.eliejesuran.rope fichier.json`, voir [TESTS-MANUELS.md](docs/TESTS-MANUELS.md).
- CI GitHub Actions à chaque push (backend, types, jest mobile).

## Règles à ne pas casser

**Chiffrement**
- Le serveur ne voit jamais de texte, de clé privée ni de numéro en clair. Journaux : UUID seulement.
- Une clé Double Ratchet sert **une fois**. Déchiffrer à la réception, écrire dans `messageStore`, ne jamais redéchiffrer. Jamais de `drDecrypt` sur ses propres messages.
- `drEncrypt`/`drDecrypt` passent par le verrou par conversation (`withDRLock`).
- Un message part par `outbox.add`, jamais par `api.messages.send` : c'est la file qui chiffre, renvoie et évite les doublons (`client_id`).
- Toute nouvelle donnée locale : fichier chiffré (`secureFiles`), et effacée par `wipeAllCryptoState()` (copie en mémoire : `onWipe`).
- Photo, vocal, réponse : `encodeContent`/`decodeContent` (`content.ts`). Jamais `plaintext` affiché tel quel. Nouveau genre de message : les apps installées l'affichent « demande une version plus récente », donc serveur et deux téléphones d'abord. Genre accessoire (réaction) : l'envoyer avec `quiet: true`, les apps qui ne le connaissent pas n'affichent alors rien (`isQuiet`).
- Un message reçu se déchiffre par `openReceived` (`inbox.ts`), jamais directement : la liste et la conversation peuvent vouloir le même au même moment. La liste ne crée ni ne refait jamais de session.
- **Groupe** : clé du contenu chiffrée pour chaque membre (`groupCrypto.ts`). Nom et descriptions passent par `outbox.add` avec `silent`, jamais en clair au serveur. Réception par `receiveGroup`/`receiveUnreadGroup` seulement ; l'événement temps réel ne porte que `{groupId}`. Tout envoi porte `version` : 409 = relire les membres et rechiffrer.
- Message caché : afficher par `summary()` ou après le toucher, jamais `content.text` dans un aperçu, une citation ou une copie. Discrétion d'affichage, pas un verrou : ne pas promettre plus.
- Copie lisible d'une photo ou d'une voix (`cache/`) : effacée par `forgetFile` dès qu'elle a servi. Nouveau module natif qui écrit des fichiers : son dossier va dans `NATIVE_DIRS` (`mediaFiles.ts`).
- SecureStore est limité à 2 048 octets par valeur.
- Identité d'un contact (`peer_ik_`) : elle survit à une reconstruction de session, et toute autre identité déclenche l'alerte 🔑. Le serveur n'en est pas l'arbitre (`session.ts`).
- Rien n'est effacé à la connexion avant que le serveur ait accepté le code (`login.ts`).
- Ne republier ses clés que si le serveur porte encore notre identité (`upkeep.ts`) : sinon on reprend le compte à un autre téléphone.

**Serveur**
- Toute entrée passe par `services/validate.js` avant une requête SQL. Un gestionnaire WebSocket ne lit jamais `payload` dans sa signature : l'erreur arrêterait le serveur.
- Message pour l'utilisateur : `UserError`, en français. Restent en anglais, car les apps installées les comparent : `No X3DH init found`, `Invalid token`, `Authentication required`.
- **Non lu** = ni `delivered_at` ni `read_at` (`services/unread.js`). `GET /api/messages/:id` vaut lecture : jamais en arrière-plan, où l'on prend `/api/messages/:id/peek`. La marque « non lue » posée à la main reste sur le téléphone (`markUnread`).
- **Membres d'un groupe** : toute écriture passe par `enter()` (`services/groups.js`), qui verrouille le groupe, et tout changement de membre augmente `version`. Un groupe garde toujours un administrateur (`repair`).
- **Un compte, une session** : se connecter ailleurs, se déconnecter ou supprimer son compte augmente `users.token_version` et ferme l'ancienne (`services/session.js`). Jamais de `jwt.verify` ailleurs.
- Tout ce qu'un compte peut créer a un plafond (messages, fichiers, clés, signalements, jetons) : en prévoir un pour toute nouveauté, testé dans `limits.test.js`.
- Table `media` : effacée dès réception, exclue des sauvegardes, plafonnée (`MEDIA_TOTAL_MAX_MB`). Toute nouvelle façon d'effacer un message efface aussi son fichier.
- Quotas par jour : `services/quota.js`. Tests : `jest.mock('../services/redis')`.

**Production**
- `SERVER_PEPPER` ne change **jamais** : tous les comptes deviendraient introuvables.
- Ordre : sauvegarde, serveur, puis app. Le serveur doit rester compatible avec les apps déjà installées.
- Rapport d'audit : `docs/AUDIT-SECURITE.md`, sur ce Mac seulement, jamais dans Git.
- Dépôt GitHub **public** : aucun secret, aucun numéro réel, et jamais `dossier-soumission/` (source : `~/Twake/dossier-soumission/`).
- Ne rien publier (site, stores, serveur) sans l'accord de l'utilisateur.

**Textes publics**
- Dire « vos données restent dans l'UE », jamais « 100 % européenne » : les notifications passent par les États-Unis (sans contenu). Dire « nos serveurs ne stockent jamais votre numéro en clair », jamais « votre numéro n'est jamais stocké en clair » : SMSBOX le garde 13 mois.
- Une fonctionnalité qui touche aux données change aussi : politique de confidentialité (FR et EN), fiches et déclarations des stores, `docs/RGPD.md`.

**Interface**
- Couleurs par `makeStyles`/`useTheme` (jour et nuit), jamais en dur. Contraste AA vérifié par `theme.test.ts`.
- Zones tactiles : `TOUCH` (48) au moins, `TOUCH_PRIMARY` (52) pour l'action principale.
- Chaque `TextInput` reçoit `INPUT_RESET` : iOS réutilise les vues natives, l'espacement du champ code déteint sinon sur les autres.
- `Alert` : 3 boutons au plus sur Android. Au-delà : `components/Sheet.tsx`. Pas deux `Modal` à la suite sur iOS : changer le contenu de la même feuille. Galerie, appareil photo : ouverts une fois la feuille refermée (`onClosed`), sinon iOS refuse en silence.
- Glisser une ligne : `components/SwipeRow.tsx`. Le geste n'est jamais le seul moyen (appui long, action VoiceOver).
- Ses propres bulles sont à **droite**, celles du contact à gauche (inversé le 24/12, demande de l'utilisateur).
- 📷 et 🎤 s'effacent à la **première lettre**, pas au toucher du champ, et reviennent quand il est vide (demande de l'utilisateur).
- Adresse web dans un message : `LinkedText`. `http(s)` seulement, et le lien ouvre toujours l'adresse que l'on voit. Un `Text` touchable garde les touchers pour lui : lui redonner l'appui long de la bulle.
- Ne pas écrire « Double Ratchet » dans l'app : « Chiffré de bout en bout » suffit.
- La recherche dans tous les messages est cachée au-dessus de la liste, découverte en tirant : voulu. `contentOffset` seul ne suffit pas sur iOS, la position est redonnée après la mesure (bug 44). Contact et groupe s'ajoutent par le seul bouton ＋, en bas à droite (demande de l'utilisateur).
- Message trouvé (`openAt`, `goingTo` dans `Conversation.tsx`) : il reste à l'écran quoi qu'il arrive autour, jusqu'au premier défilement, au clavier ou à un envoi.
- `components/Conversation.tsx` sert aux conversations à deux **et** aux groupes : ce qui est propre à l'un reste dans `ChatScreen` ou `GroupScreen`. La liste est mémoïsée (`messageList`), taper ne la redessine pas. Tout nouvel état lu par `renderMessage` va dans ses dépendances.

**Git** : commits en français, sans `Co-Authored-By`.

## Carte des fichiers

**Backend (`backend/src/`)** : `app.js` (Express, limites), `index.js` (démarrage), `config/env.js` (refus de démarrer si config dangereuse), `models/db.js` (schéma), `middleware/auth.js` (jeton, session fermée, compte suspendu)
- `controllers/authController.js` : OTP, comptes de revue, refresh · `messagesController.js` : envoi, lecture, suppression, push
- `routes/contacts.js` : `find` (crée la conversation), `match` (synchronisation), `conversations` · `account.js` : suppression, export, nom · `keys.js` : bundles et inits X3DH · `moderation.js` : signalements, blocages · `media.js` : photos et vocaux chiffrés · `groups.js` : groupes, membres, messages · `push.js`
- `services/` : `session` (jetons, fermeture), `clientKey` (session ou adresse pour les limites, bloc IPv6), `groups` (règles et SQL des groupes), `groupEvents` (temps réel), `keyBundles` (clés publiques remises), `messageLimits`, `notify` (qui prévenir), `delivery` (qui peut écrire à qui), `media`, `websocket`, `push`, `unread` (non lus), `quota` et `redis`, `validate` (formats, `UserError`), `sms` (SMSBOX ou Infobip), `cron` (purges), `suspension`, `moderationAlerts`, `logger`
- `__tests__/bugsConnus.test.js` : bugs trouvés, tous corrigés. Un nouveau bug s'y écrit en `test.failing` (rouge = corrigé, passer en `test`)

**Mobile (`mobile/`)** : `App.tsx` (écrans `conversations | profile | chat | newGroup | group`, question du nom, notification touchée)
- `src/screens/` : `AuthScreen`, `ConversationListScreen`, `ChatScreen`, `NewGroupScreen`, `GroupScreen`, `GroupInfoScreen`, `ProfileScreen` · `src/components/` : `Conversation` (liste, saisie, feuilles), `Page`, `ContactPicker`, `ReportReasons`, `useGroups`, `Sheet`, `SwipeRow`, `Stars`, `OfflineBanner`, `MessageSearch`, `SearchEverywhere`, `Photo`, `VoiceRecorder`, `VoiceBubble`, `Waveform`, `QuoteView`, `LinkedText`, `useKeyboardOpen`
- Messages : `crypto.ts`, `aes.ts`, `session.ts` (établissement, reset), `messageStore.ts` (texte local chiffré), `messageList.ts` (fusion), `catchUp.ts` (rattrapage), `inbox.ts` (déchiffrement partagé, aperçus de la liste), `outbox.ts` (file d'envoi, renvois), `connection.ts` (en ligne ou non), `composer.ts` (correction automatique à l'envoi), `search.ts` (recherche locale), `searchAll.ts` (tous les messages du téléphone), `socket.ts`
- Groupes : `groups.ts` (actions, réception), `groupStore.ts` (membres, nom, descriptions ; n'importe ni `outbox` ni `groups`, sinon boucle), `groupCrypto.ts` (enveloppes)
- Contenu : `content.ts` (texte, photo, vocal, citation, caché), `links.ts` (adresses web reconnues à l'affichage, ouverture), `photos.ts` (galerie, appareil photo, réduction), `voice.ts` et `levels.ts` (micro, lecture), `mediaFiles.ts` (chiffrement, fichiers), `media.ts` (aller-retour serveur, cache)
- Contacts : `contact.ts` (nom affiché : surnom > carnet > profil > numéro), `contactBook.ts` (surnoms, carnet), `phonebook.ts` (synchronisation), `phone.ts` (format E.164), `region.ts` (pays du téléphone), `affinity.ts` (étoiles)
- Socle : `api.ts`, `authContext.tsx`, `login.ts` (connexion, compte d'un autre, app réinstallée), `config.ts`, `secureFiles.ts`, `prefs.ts`, `theme.ts`, `dates.ts` (liste, séparateurs de jour), `legal.ts`, `dataExport.ts`, `conversationCache.ts` (liste : serveur, copie hors ligne, pastille, marques « non lue »), `unread.ts` (pastille, textes), `upkeep.ts` (jeton et clés renouvelés, une fois par jour)

**Étoiles** (`affinity.ts`) : calcul local. Chaque message pèse moitié moins tous les 30 jours, 20 par jour et par sens au plus. Score = 2 × le plus petit des deux sens + 0,25 × l'écart : un échange compte plus qu'un monologue. 1 à 5 étoiles sur une échelle logarithmique, par rapport au contact le plus proche.

## À faire : bugs ouverts

Aucun bug grave connu. Corrigés du 24 au 26/12 : [HISTORIQUE.md](docs/HISTORIQUE.md), bugs 27 à 53.

| Priorité | Bug | Piste |
|---|---|---|
| 🟠 1 | Android : clavier, marges, bouton retour, galerie, appareil photo, micro, glissements jamais vérifiés sur un appareil | Essai avec un APK `preview` |
| 🟡 2 | Beaucoup de messages manqués d'un coup : lent (150 messages : 15 à 20 s au simulateur), rien ne s'affiche avant la fin | `setPlaintext` réécrit tout le fichier de la conversation à chaque message. Afficher au fur et à mesure est sans danger ; écrire par lots demande de ne perdre aucun texte si l'app est fermée au milieu (clé à usage unique) |
| 🟡 2 bis | **Avant avril 2027**, prévu en janvier : Apple refusera les builds faits avec le SDK iOS 26 (avertissement ITMS-90725 reçu le 26/12 sur le build n° 2, sans effet d'ici là) | Expo SDK 54 compile avec Xcode 26. Passer au SDK 58 au moins (stable depuis octobre 2026, fait pour iOS 27 ; images EAS Xcode 27 disponibles). Quatre versions d'écart : seul dans son commit, `expo-doctor`, tests, puis simulateur, avant de dépenser un build |
| ⚪ 3 | Pagination : deux messages à la même milliseconde, un peut manquer | Curseur `(sent_at, id)` |
| ⚪ 4 | Écran de démarrage blanc en mode nuit | D'abord une image claire : le logo de `assets/splash-icon.png` est bleu foncé, illisible sur noir. Puis variante sombre dans `app.json`, nouveau build |
| ⚪ 5 | `conversations` renvoie un texte chiffré inutile (`last_ciphertext` : les apps installées le testent, garder une valeur non vide) ; dépendances mobiles inutilisées (navigation, `@react-native-clipboard/clipboard`, screens ; `expo-clipboard` et gesture-handler servent, les garder) | Nettoyage |

## À faire : fonctionnalités

Taille : S = un écran ou un fichier, M = app et serveur, L = nouvelle architecture.

| Priorité | Fonctionnalité | Taille | Pourquoi, et points à trancher |
|---|---|---|---|
| **1. Avant l'ouverture** | | | |
| 1 | État du message : reçu, lu | M | « En attente » et « Non envoyé » existent (`outbox`) ; manque ce qui se passe chez le contact. `delivered_at` veut dire aujourd'hui « conversation ouverte », pas « arrivé sur le téléphone » : à séparer sans fausser les non lus |
| **2. Juste après** | | | |
| 1 bis | Réactions à un message (👍 ❤️) | M | Décidé le 26/12 pour la version de janvier. À deux, le serveur doit savoir qu'un message est silencieux (ni notification, ni non lu), comme `silent` dans les groupes |
| 1 ter | **App en anglais** | M | À faire avant d'ouvrir les 16 pays de l'UE qui manquent. Prépare toutes les autres langues. Voir « Traductions » ci-dessous |
| 2 | **Avis vocal à l'équipe de développement** | M | Voir ci-dessous |
| 3 | **Aperçu d'un lien** (titre, image de la page) | M | Les adresses sont déjà cliquables (`links.ts`). Voir ci-dessous |
| 4 | Vérification d'un contact (code de sécurité ou QR) | S | Le changement de clé est détecté, mais pas vérifiable |
| 5 | Verrouillage Face ID, aperçu masqué dans le sélecteur d'apps | S | Cohérent avec la promesse de confidentialité |
| 6 | Couper le son d'une conversation à deux ; accusés de lecture désactivables | S | Existe pour les groupes (`muted`) |
| 7 | Photos, suite : enregistrer une photo reçue, vidéos et documents | M | Galerie et appareil photo existent. Vidéos : 5 Mo par fichier ne suffisent pas, passer à UpCloud Object Storage (UE) |
| **3. Plus tard** | | | |
| 8 | Transfert vers un nouveau téléphone, puis multi-appareils | L | Refonte `device_keys` en `(user_id, device_id)`. Transférer aussi les fichiers `media/` |
| 9 | Version ordinateur | L | Voir ci-dessous ; après le n° 8 |
| 10 | App en néerlandais, puis allemand, espagnol, italien | S par langue | Une fois le n° 1 ter fait. Néerlandais d'abord, pour la Belgique. Voir « Traductions » ci-dessous |
| 11 | Déploiement automatique, audit de sécurité externe | M | Audit avant une grande ouverture |

**Avis vocal (n° 2), proposition** : « Donner mon avis » dans « Profil et réglages », enregistrement de 60 s au plus, réécoute avant l'envoi, ou texte. Ce message va à l'équipe, pas à un contact : le dire à l'écran, et le chiffrer sur le téléphone avec une clé publique de l'équipe pour que le serveur ne puisse pas l'écouter. Micro demandé au premier usage. Quota par compte, suppression après 90 jours et avec le compte, lecture par un script `deploy/` comme les signalements. L'enregistreur existe (`VoiceRecorder`). À prévoir : politique de confidentialité, déclarations des stores. À trancher : qui écoute, et la durée de conservation.

**Aperçu d'un lien (n° 3), proposition** : titre, site et petite image, préparés par le téléphone de **l'expéditeur** et envoyés dans le message chiffré. Jamais par le serveur (il verrait l'adresse), ni par le téléphone qui reçoit (le site aurait son adresse IP sans qu'il ait rien touché). Champ facultatif du contenu `text` (`content.ts`) : une app d'avant l'ignore et montre le texte. L'aperçu vient du téléphone d'un autre, il peut mentir : toujours afficher le vrai domaine, tiré du lien. Pas de page lisible (hors ligne, délai, connexion exigée) : lien simple, l'envoi n'attend pas. Rien dans la liste ni dans les citations. À trancher : actif d'office ou à activer dans les réglages (conseillé : le site visité voit l'adresse IP de l'expéditeur), et image dans le message ou par `media`. À prévoir : politique de confidentialité, déclarations des stores, `docs/RGPD.md`.

**Traductions (n° 1 ter et 10), proposition** : langue du téléphone d'office, choix possible dans « Profil et réglages », anglais si la langue n'existe pas. Aujourd'hui tout est en français, écrit directement dans les écrans.
- **App** : environ 290 lignes de texte à sortir vers un fichier par langue, avec un test qui refuse une langue incomplète. Dates : `fr-BE` est en dur dans `dates.ts` et `Conversation.tsx`. Demandes d'accès (contacts, photos, micro) : clé `locales` d'`app.json`, donc nouveau build.
- **Serveur** : une centaine de messages d'erreur en français. Ajouter un code à côté du texte, que l'app traduit ; garder le texte, les apps installées l'affichent. Notification (« Nouveau message ») : le serveur ne connaît pas la langue. À trancher : la garder avec le jeton de notification (donnée de plus à déclarer) ou un texte neutre.
- **Déjà prêts en anglais** : SMS de connexion, site, pages légales, fiche des stores. À traduire pour chaque autre langue. Pages légales : relues par quelqu'un qui parle la langue.
- **Signalements et support** : ils arriveront aussi dans ces langues.

### Version ordinateur : évaluation (24/12/2026)

**Difficile**, si l'on veut le même compte sur le téléphone et sur l'ordinateur. L'interface n'est pas l'obstacle : un compte ROPE ne connaît qu'un seul appareil.

| Voie | Difficulté | Résultat |
|---|---|---|
| App iPhone telle quelle, sur un Mac à puce Apple (non essayé) | Facile (S) | Peu utile : il faut un **autre** numéro. Avec le même, le Mac prend la place du téléphone |
| Même compte sur les deux | **Difficile (L)** | Multi-appareils d'abord (n° 8), qui sert aussi au changement de téléphone |
| App ordinateur (Electron ou Tauri), une fois le n° 8 fait | Compliqué (M) | Interface large, stockage protégé, installation et mises à jour sur Mac et Windows |
| Page web | À éviter | Le serveur fournirait le code qui chiffre : la promesse de bout en bout ne tiendrait plus |

Ce qui bloque, à refaire avec le n° 8 :
- **Clés** : `device_keys` a `user_id` pour clé primaire. Se connecter ailleurs remplace les clés, et le premier appareil ne lit plus rien.
- **Envoi** : un message est chiffré une fois, pour une session. Il faudrait une copie par appareil du contact, et une par autre appareil à soi.
- **États** : `delivered_at` et `read_at` sont par message, « en ligne » est par compte. Un ordinateur connecté priverait le téléphone de notifications et de pastille.
- **Historique** : il n'existe que sur le téléphone. Il faut une liaison par QR et un transfert chiffré.
- **Stockage** : `expo-secure-store` (9 fichiers), `expo-file-system` (3) et `expo-contacts` n'ont pas de version ordinateur. À remplacer par le trousseau du système et des fichiers chiffrés.

Atout : chiffrement, sessions, file d'envoi et fusion des messages tournent déjà dans Node (les tests) et se réutilisent tels quels.
