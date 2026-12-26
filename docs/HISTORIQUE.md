# Historique : fonctionnalités livrées et bugs corrigés

Le travail à faire est dans [CLAUDE.md](../CLAUDE.md). Ce fichier garde ce qui est fini, avec la cause des bugs : à relire avant de toucher au même code.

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
| Batterie de tests automatisés | ✅ | `backend/src/__tests__/`, `mobile/src/__tests__/` |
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
| Test fermé : seuls les numéros de `REVIEW_ACCOUNTS` peuvent se connecter, aucun SMS envoyé (voir DEPLOIEMENT.md, « Test fermé ») | ✅ 21/12 | `.env.production` (serveur) |
| Dépendances mobiles alignées sur Expo SDK 54 avant le premier build natif (expo-doctor 18/18) | ✅ 21/12 | `mobile/package.json` |
| Apple Developer Program | ✅ | — |
| Distribution iOS interne sur 2 iPhone, sans TestFlight (voir DEPLOIEMENT.md, « Étapes mobile »). Test concluant le 23/12 ; trois écarts corrigés (bugs 15 à 17), ⚠ à revérifier avec un nouveau build : serveur à mettre à jour d'abord | ✅ 23/12 | `mobile/eas.json` (profil `preview`) |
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
| Chiffrement déclaré à Apple dans App Store Connect, à chaque build, et non dans `app.json` (bug 51) ; attestation de l'ANSSI obtenue le 26/12 ; iPad désactivé (`supportsTablet: false`) | ✅ 21/12 | `mobile/app.json`, `dossier-soumission/04`, section D |
| Pages légales dans l'app (Apple 5.1.1, Google Play) : liens « Confidentialité » et « Conditions d'utilisation » en pied de la liste des conversations. Acceptation des conditions obligatoire avant l'envoi du code, avec la tolérance zéro écrite à l'écran (Apple 1.2) | ✅ 22/12, ⚠ adresses à vérifier sur le site avant le build | `mobile/src/services/legal.ts`, `AuthScreen.tsx`, `ConversationListScreen.tsx` |

## Sprint 5 — Contacts et confort (24/12)

| Fonctionnalité | Fichiers clés |
|---|---|
| Mode jour et nuit, suit le téléphone ; contrastes AA (4,5:1) testés | `mobile/src/services/theme.ts`, `app.json` (`userInterfaceStyle`) |
| Zones tactiles : 48 pt au moins, 52 pour les boutons principaux (Apple 44 pt, Material 48 dp) | `theme.ts` (`TOUCH`, `TOUCH_PRIMARY`) |
| Profil léger : nom demandé une fois, modifiable, facultatif | `ProfileScreen.tsx`, `backend/src/routes/account.js` |
| Renommer un contact, pour soi seulement | `contactBook.ts`, `ChatScreen.tsx` |
| Synchronisation des contacts, sur demande | `phonebook.ts`, `phone.ts`, `backend/src/routes/contacts.js` (`/match`) |
| Étoiles de 1 à 5 et tri « Récents / ★ Proches » | `affinity.ts`, `components/Stars.tsx` |
| Ajout d'un contact au format national (`0470 …`) | `phone.ts` |
| Séparateurs de jour entre les messages (Aujourd'hui, Hier, Lundi, Jeudi 3 décembre) | `dates.ts` (`dayLabel`, `startsNewDay`), `ChatScreen.tsx` |
| Copier un message : appui long | `ChatScreen.tsx`, `expo-clipboard` |
| Recherche dans une conversation, sur le téléphone, sans accents ni majuscules ; toucher un résultat y ramène | `search.ts`, `components/MessageSearch.tsx` |
| Messages non lus : pastille rouge sur l'icône, ligne mise en évidence et compteur gris dans la liste. Compté par le serveur d'après `delivered_at` et `read_at`, donc juste aussi avec les apps plus anciennes | `backend/src/services/unread.js`, `push.js` (`badge`) ; `unread.ts`, `conversationCache.ts`, `ConversationListScreen.tsx` |
| Toucher une notification ouvre sa conversation, app ouverte ou fermée | `App.tsx` |
| Connexion avec un numéro national (`0470 …`) : le numéro complet est affiché avant l'envoi du code | `phone.ts` (`toE164In`), `region.ts`, `AuthScreen.tsx` |
| Ses messages à droite, ceux du contact à gauche (inversé le 24/12 à la demande de l'utilisateur) | `ChatScreen.tsx` |
| Photos de la galerie, dix à la fois, avec légende ; plein écran. Aucune autorisation demandée (sélecteur du système) | `photos.ts`, `components/Photo.tsx`, `mediaFiles.ts`, `media.ts`, `backend/src/routes/media.js` |
| Messages vocaux, 5 min au plus, forme d'onde, un seul à la fois | `voice.ts`, `levels.ts`, `components/VoiceRecorder.tsx`, `VoiceBubble.tsx`, `Waveform.tsx` |
| Répondre à un message précis ; toucher la citation y ramène | `content.ts`, `components/QuoteView.tsx` |
| « Rétablir le nom d'origine » d'un contact | `ChatScreen.tsx` |
| « Ajouter par numéro » caché au-dessus de la liste, découvert en tirant vers le bas (remplacé le 25/12 par la recherche, l'ajout est passé dans le bouton ＋) | `ConversationListScreen.tsx` |
| Évaluation d'une version ordinateur : difficile, après le multi-appareils | `CLAUDE.md` |

## Sprint 6 — Retours d'usage (25/12)

| Fonctionnalité | Fichiers clés |
|---|---|
| Étoiles obtenues seulement, plus d'étoiles vides (demande de l'utilisateur) | `components/Stars.tsx` |
| Prendre une photo dans l'app, en plus de la galerie | `photos.ts` (`takePhoto`), `Sheet.tsx` (`onClosed`), `app.json` |
| 📷 et 🎤 plus petits, effacés à la première lettre et de retour quand le champ est vide (d'abord au toucher du champ, changé le jour même). Zone tactile gardée à 48. Le micro reprend la place du bouton ↑ : un double toucher à l'envoi n'enregistre pas | `ChatScreen.tsx` |
| Adresses `https://`, `http://` et `www.` cliquables dans un message ou une légende, sans rien changer au message envoyé. Laissées en texte : adresse avec `@` avant le domaine (elle ouvrirait un autre site), autres schémas, domaine sans `www.` | `links.ts`, `LinkedText.tsx` |
| Répondre en glissant un message, à gauche ou à droite | `components/SwipeRow.tsx` |
| Début du dernier message, en gris, dans la liste des conversations, sans le marquer lu | `inbox.ts`, `backend` : `GET /api/messages/:id/peek` |
| Message caché : le contact le touche pour le lire, la liste dit seulement « 🙈 Message caché ». Se cumule avec l'éphémère | `content.ts`, `ChatScreen.tsx` |
| Glisser une conversation la marque non lue, ou lue | `conversationCache.ts` (`markUnread`), `ConversationListScreen.tsx` |

## Sprint 7 — Groupes (25/12)

| Fonctionnalité | Fichiers clés |
|---|---|
| Créer un groupe et le nommer ; ajouter, retirer des membres ; nommer d'autres administrateurs ; quitter en gardant ou non l'historique | `NewGroupScreen.tsx`, `GroupInfoScreen.tsx`, `ContactPicker.tsx`, `groups.ts`, `backend/src/services/groups.js` |
| Chacun se donne une courte description, en petit et en couleur à côté de son nom | `groups.ts` (`setMyTag`), `theme.ts` (`people`), `Conversation.tsx` |
| Groupe en silencieux : ni notification ni pastille, compteur gris dans la liste | `group_members.muted`, `unread.js`, `conversationCache.ts` |
| Ne pas télécharger les photos : elles viennent quand on les touche, dans les 14 jours | `Photo.tsx` (`auto`), `media.ts` |
| Signaler un groupe ou un membre, bloquer un membre | `ReportReasons.tsx`, `routes/moderation.js`, `deploy/reports.sh` |
| L'écran de conversation, commun aux deux genres | `components/Conversation.tsx`, extrait de `ChatScreen.tsx` |
| Un seul bouton ＋, en bas à droite par-dessus la liste : un contact par son numéro, ou un groupe (demande de l'utilisateur) | `ConversationListScreen.tsx`, `Sheet.tsx` (`useAfterSheet`) |
| Recherche dans toutes les conversations, à la place de « Ajouter par numéro » au-dessus de la liste. Un résultat ouvre la conversation sur le message, « Retour » ramène aux résultats | `searchAll.ts`, `components/SearchEverywhere.tsx`, `Conversation.tsx` (`openAt`), `App.tsx` (`picked`) |

## Bugs corrigés — audit crypto (12/06/2026) et suites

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
| 18 | 🟠 Élevé | ✅ Corrigé 24/12 | `composer.ts`, `ChatScreen.tsx` | Message envoyé, mais texte resté dans le champ. Reproduit au simulateur : iOS applique sa correction automatique **après** l'envoi et renvoie le texte corrigé dans le champ déjà vidé. Même symptôme possible quand la réponse du serveur se perd : le message est enregistré, l'app croit à un échec | `createEchoGuard` ignore ce retour (700 ms, texte proche de celui envoyé). Réponse perdue : l'app relit la conversation et ne remet le texte que si le message n'y est pas |
| 19 | 🟡 Moyen | ✅ Corrigé 24/12 | `ChatScreen.tsx` | Un message éphémère expiré restait à l'écran jusqu'à la réouverture | Retiré à l'échéance (contrôle toutes les 30 s) |
| 20 | 🟡 Moyen | ✅ Corrigé 24/12 | `ChatScreen.tsx` | Clavier ouvert : les derniers messages passaient dessous | Défilement par la vue native une fois le clavier affiché |
| 21 | 🟡 Moyen | ✅ Corrigé 24/12 | `ChatScreen.tsx`, `ProfileScreen.tsx`, `App.tsx` | Android : menus coupés à 3 choix (limite d'`Alert`), bouton retour qui quittait l'app | Feuille maison (`components/Sheet.tsx`), retour géré. ⚠ pas encore essayé sur un appareil Android |
| 22 | ⚪ Mineur | ✅ Corrigé 24/12 | `account.js`, `dates.ts`, `AuthScreen.tsx` | Nom impossible à effacer, et erreur non gérée ; heure sans date pour un ancien message ; titre sous l'encoche à la connexion | Corrigés |
| 23 | 🟠 Élevé | ✅ Corrigé 24/12 | `outbox.ts`, `session.ts`, `connection.ts`, `api.ts`, `authContext.tsx` | Réseau faible : envoi refusé (« Échec », texte remis dans le champ), saisie bloquée pendant l'établissement de la session, message « Demandez à votre contact de rouvrir l'app » alors que seul le réseau manquait, écran vide au démarrage | File d'envoi chiffrée : le message s'affiche tout de suite (🕓), part au retour du réseau, même app fermée entre-temps. `client_id` par message : un renvoi après une réponse perdue n'est pas enregistré deux fois. Refus définitif : « Non envoyé » sur la bulle, à renvoyer ou supprimer. Session et liste ouvertes hors ligne, bandeau après 2,5 s |
| 24 | 🟠 Élevé | ✅ Corrigé 24/12 | `composer.ts`, `ChatScreen.tsx` | Message envoyé deux fois quand le dernier mot était en cours de correction (suite du bug 18). La garde ne reconnaissait ni « parceque » → « parce que », ni « nonjour » → « bonjour », et c'était la version fautive qui partait | L'app attend 150 ms au plus la correction d'iOS et envoie le texte **corrigé**. Garde élargie (distance d'édition, 1,5 s). Contenu du champ lu dans une ref : un double appui n'envoie qu'une fois |
| 25 | 🟠 Élevé | ✅ Corrigé 24/12 | `ChatScreen.tsx` | Après un envoi, ou à l'ouverture, le dernier message restait coupé sous le champ. `FlatList.scrollToEnd` calcule la fin d'après ses propres mesures, en retard sur l'écran | Un seul `scrollToBottom`, par la vue native. En bas : on y reste. Remonté dans l'historique : seul un nouveau message ramène en bas |
| 26 | 🟠 Élevé | ✅ Corrigé 24/12 | `app.js`, `ChatScreen.tsx` | Message de plus de 7 500 caractères environ refusé avec une erreur 500 | 64 ko acceptés sur `/api/messages`, 10 000 caractères au plus dans le champ, 413 en clair au-delà |
| 27 | 🔴 Critique | ✅ Corrigé 24/12 | `websocket.js`, `unread.js` | Un événement `message:read` sans contenu arrêtait le serveur : l'argument était lu dans la signature, hors de tout `try`. Et n'importe quel compte pouvait marquer lu le message d'autrui | `payload` lu prudemment, identifiant vérifié, réservé au destinataire |
| 28 | 🔴 Critique | ✅ Corrigé 24/12 | `upkeep.ts`, `authController.js` | Déconnexion après 30 jours : jeton jamais renouvelé | Renouvelé au lancement et au retour dans l'app, une fois par jour. Refusé pour un compte supprimé |
| 29 | 🟠 Élevé | ✅ Corrigé 24/12 | `upkeep.ts` | Clés publiées renouvelées seulement à la connexion, donc presque jamais | Entretien quotidien ; rien n'est publié si un autre téléphone a pris le compte |
| 30 | 🟠 Élevé | ✅ Corrigé 24/12 | `socket.ts` | Pas de notification pendant 45 s au plus après avoir verrouillé le téléphone : iOS gèle l'app sans fermer la connexion, le serveur la croyait en ligne | Connexion fermée dès le passage en arrière-plan |
| 31 | 🟠 Élevé | ✅ Corrigé 24/12 | `contacts.js`, `quota.js` | `/contacts/find` sans quota : numéros testables en série, et chaque essai créait une conversation chez l'autre | 100 par jour ; la conversation n'apparaît chez l'autre qu'au premier message |
| 32 | 🟠 Élevé | ✅ Corrigé 24/12 | `keys.js` | Un inconnu pouvait vider les clés à usage unique d'un compte | Conversation exigée, 5 clés par jour et par paire |
| 33 | 🟠 Élevé | ✅ Corrigé 24/12 | `validate.js`, routes | Erreurs affichées en anglais, et message technique renvoyé tel quel en cas de panne | Textes français ; `UserError` pour ce qui est écrit pour l'utilisateur, texte générique sinon |
| 34 | 🟠 Élevé | ✅ Corrigé 24/12 | `App.tsx` | Toucher une notification ouvrait la liste, pas la conversation | `useLastNotificationResponse`, une seule fois par notification |
| 35 | 🟡 Moyen | ✅ Corrigé 24/12 | `validate.js`, routes | Entrées mal formées : erreur 500 au lieu de 400 (9 cas) | Formats vérifiés avant la requête SQL |
| 36 | 🟡 Moyen | ✅ Corrigé 24/12 | `AuthScreen.tsx` | Connexion : `0470…` refusé ; panne du serveur annoncée comme « Code invalide » | Indicatif tiré de la région du téléphone ; « Connexion impossible » en cas de panne |
| 37 | 🟠 Élevé | ✅ Corrigé 24/12, avant livraison | `VoiceRecorder.tsx` | « Annuler » un vocal aurait planté : à la fermeture, `useAudioRecorder` libère l'enregistreur **avant** notre nettoyage, qui le lisait encore. Et l'app se figeait tant que le micro se préparait, car l'état était interrogé toutes les 100 ms | Fichier gardé dans une ref, plus aucun accès à l'enregistreur au démontage ; interrogé seulement une fois l'enregistrement lancé |
| 38 | 🟠 Élevé | ✅ Corrigé 24/12, avant livraison | `package.json` | `npx expo install expo-audio` a amené `expo-asset` 58, pour une app en SDK 54 : l'app ne démarrait plus. Les tests et `tsc` ne le voient pas | `expo-asset` ~12.0.14 en dépendance directe. Lancer `expo-doctor` **et** ouvrir l'app après tout ajout |
| 39 | ⚪ Mineur | ✅ Corrigé 24/12 | `env.setup.js` (tests) | Un test du serveur, jamais le même, échouait de temps en temps. macOS laisse deux programmes écouter sur le même port (`127.0.0.1` et toutes les adresses) : une requête partait vers un autre programme du Mac | Les tests passent par `::1` sur macOS |
| 40 | 🔴 Critique | ✅ Corrigé 25/12 (audit) | `session.ts` | L'identité connue d'un contact était oubliée quand la session se reconstruisait : un changement de clé pouvait passer sans alerte | L'identité reste épinglée ; toute autre déclenche l'alerte 🔑. Tests : `identity.test.ts` |
| 41 | 🟠 Élevé | ✅ Corrigé 25/12 (audit) | `authController.js`, `session.js`, `auth.js` | Essais de code comptés trop tard ; session impossible à fermer avant ses 30 jours | Essai compté avant la comparaison ; un compte, une session (`users.token_version`). Tests : `session.test.js` |
| 42 | 🟠 Élevé | ✅ Corrigé 25/12 (audit) | `messagesController.js`, `media.js`, `websocket.js`, `keys.js`, `push.js`, `moderation.js` | Plusieurs actions sans plafond par compte | Plafonds partout, et `SMS_MAX_PER_DAY`. Tests : `limits.test.js` |
| 43 | 🟡 Moyen | ✅ Corrigé 25/12 (audit) | `login.ts` | Taper un autre numéro à la connexion effaçait les messages avant même la vérification du code ; une app réinstallée retrouvait la session sans code | Effacement après acceptation du code seulement ; app neuve : code demandé. Une mise à jour ne supprime rien. Tests : `login.test.ts` |
| 44 | 🟡 Moyen | ✅ Corrigé 25/12 | `ConversationListScreen.tsx` | « Ajouter par numéro » restait visible au retour sur la liste, 19 fois sur 24 au simulateur. iOS réutilise une ancienne liste : `contentOffset`, inchangé à ses yeux, n'est pas appliqué | Position redonnée par `scrollToOffset` une fois la liste mesurée, puis à chaque changement de taille du contenu, tant qu'on n'y a pas touché. 25 affichages sur 25 |
| 45 | 🟡 Moyen | ✅ Corrigé 25/12 | `inbox.ts`, `ConversationListScreen.tsx` | Étoiles à jour seulement après ouverture de la conversation : les messages reçus n'étaient déchiffrés qu'à ce moment | La liste déchiffre elle-même les non lus pour son aperçu, et les compte |
| 46 | ⚪ Mineur | ✅ Corrigé 25/12, avant livraison | `ChatScreen.tsx` | Micro resté pâle après un envoi : React réutilisait le bouton ↑ désactivé | Une `key` par bouton |
| 47 | 🟡 Moyen | ✅ Corrigé 25/12 | `catchUp.ts`, `ChatScreen.tsx` | Contact tout neuf qui avait écrit plus d'une centaine de messages avant la première ouverture : les plus récents illisibles. Sans historique local, une seule page était lue, et le Double Ratchet refuse de sauter plus de 50 clés | Nombre de non lus demandé avant la première lecture (elle le remet à zéro), pages lues jusqu'à le couvrir. Tests : `catchUp.test.ts` |
| 48 | 🟡 Moyen | ✅ Corrigés 25/12, avant livraison | `ConversationListScreen.tsx`, `ChatScreen.tsx` | Trouvés à la relecture : aperçu bloqué sur « Nouveau message » si la liste se rafraîchissait pendant la lecture ; calcul relancé deux fois par seconde après le départ d'une conversation éphémère ; photo cachée encore en plein écran au retour dans l'app, vocal caché qui continuait ; message en attente non relancé quand la liste recevait la réponse du contact ; 📷 et 🎤 parfois absents après un vocal | Aperçu relu après chaque passe et remplacé en bloc ; visionneuse et lecture fermées en quittant l'app ; `outbox.kick()` après réception |
| 49 | 🟠 Élevé | ✅ Corrigé 25/12 | `app.js`, `clientKey.js` | Plafond de 1 000 demandes par quart d'heure compté par adresse : une famille en Wi-Fi, ou les abonnés d'un même opérateur mobile, le partageaient. Un message de groupe coûte 2 à 4 demandes par membre : une soixantaine de messages à cinq aurait bloqué tout le monde. Vu avec trois robots | Compté par session (`sessionKey`), par adresse seulement sans session. Tests : `clientKey.unit.test.js` |
| 50 | 🟠 Élevé | ✅ Corrigés 25/12, avant livraison | `groups.js`, `groupCrypto.ts`, `ContactPicker.tsx`, `NewGroupScreen.tsx`, `GroupInfoScreen.tsx` | Trouvés par les tests et au simulateur : membre retiré puis réinvité pendant que les autres sont absents, leurs messages lui restaient illisibles ; contact ajouté à l'instant absent de la liste des membres possibles ; « Famille » corrigé en « Familie » par le clavier ; premier toucher perdu dans les infos du groupe, clavier ouvert | `version` du groupe jointe à chaque message et date d'arrivée gardée avec la session ; liste relue au serveur ; correction automatique coupée dans les champs de nom ; `keyboardShouldPersistTaps`. À la relecture : un membre lit pendant qu'un autre est retiré, le contenu chiffré restait 90 jours sur le serveur ; l'entretien de chaque minute l'efface (`purgeGroupMessages`) |
| 51 | 🟠 Élevé | ✅ Corrigé 26/12 | `app.json` | Premier build refusé par Apple (ITMS-90592). `ITSAppUsesNonExemptEncryption` à `true` annonce un code de conformité, qui manquait | Clé retirée : Apple pose ses questions à l'arrivée de chaque build. Ne pas la remettre sans `ITSEncryptionExportComplianceCode`, donné par Apple une fois l'attestation validée |
| 52 | 🟡 Moyen | ✅ Corrigé 26/12 | `services/groups.js` | Une seule personne dont l'app n'était pas à jour empêchait de créer le groupe | Elle est ajoutée quand même : ses messages l'attendent, sans notification ni pastille jusqu'à sa mise à jour, et elle ne devient administratrice qu'à défaut d'un autre |
| 53 | 🟡 Moyen | ✅ Corrigé 26/12, avant livraison | `content.ts`, `messageStore.ts`, `Conversation.tsx` | Les futures réactions auraient affiché « demande une version plus récente » à chaque pouce, chez qui n'a pas mis à jour | Un genre inconnu marqué `quiet: true` est rangé sans être affiché (`isQuiet`) |
