# Sécurité, chiffrement, RGPD

Fichiers : `mobile/src/services/crypto.ts` (X3DH, Double Ratchet), `session.ts`, `messageStore.ts`, `secureFiles.ts` ; `backend/src/routes/keys.js`, `controllers/messagesController.js`. Bugs crypto passés et leurs correctifs : [HISTORIQUE.md](HISTORIQUE.md).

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
- **Messages hors-ordre** : cache des clés sautées jusqu'à 50 par chaîne, 500 en tout
- **Secret partagé (SK)** : effacé une fois le ratchet lancé, il n'en reste qu'une empreinte (`session_mark_<convId>`)

Format ciphertext : `base64(cipher_bytes ‖ 16-byte GCM auth tag)` — compatible Web Crypto.

## Architecture du store local (fix bugs 1+2 — modèle Signal)

```
Réception (socket ou fetch) ──► drDecrypt UNE fois ──► messageStore (fichier chiffré)
Envoi                        ──► drEncrypt           ──► messageStore (plaintext local)
Affichage (toute ouverture)  ──► messageStore d'abord, sans réseau ; puis le serveur, pour les seuls messages jamais vus
```

- `mobile/src/services/messageStore.ts` — un fichier JSON par conversation dans `documentDirectory/msgstore/`, chiffré AES-256-GCM avec `msgstore_key` (SecureStore). Les entrées portent `expires_at` → les éphémères disparaissent aussi du store local, même hors-ligne.
- Ses propres messages sans cache (autre appareil) → placeholder `[Envoyé depuis un autre appareil]`, jamais de tentative de déchiffrement.
- Suppression de compte → `wipeAllCryptoState()` (IK, SPK, OPKs, états DR via le registre `conv_registry`) + `wipeMessageStore()` (RGPD).
- **Notifications** : texte générique, identifiant de conversation et nombre de messages non lus. Rien d'autre ne passe par Expo, Apple et Google.
- `expo-notifications` réaligné `^56.0.17` → `~0.32.17` (version SDK 54 — l'ancienne cassait les types et risquait des erreurs natives dans Expo Go).

## File d'envoi (`outbox.ts`)

- Un message écrit est gardé dans un fichier chiffré (`secureFiles`) jusqu'à la confirmation du serveur, puis rangé dans `messageStore`. Effacé avec le compte, ou si un autre compte se connecte.
- Il est chiffré **au moment de partir**, puis renvoyé tel quel : une clé Double Ratchet sert une fois. Il n'est rechiffré que si la session a été reconstruite entre-temps (l'`ekPub` a changé).
- `client_id` : UUID tiré par l'app, unique par expéditeur. Le serveur reconnaît un renvoi et rend la première réponse, sans seconde notification. Il n'est rendu qu'à l'expéditeur.
- Identité du contact changée depuis l'écriture : le message n'est pas envoyé tout seul, l'utilisateur décide. L'alerte 🔑 est gardée jusqu'à son affichage, même si le changement est découvert conversation fermée.

## Photos, messages vocaux, réponses (`content.ts`, `mediaFiles.ts`, `media.ts`)

- **Contenu** : un texte simple reste du texte simple. Photo, vocal et réponse sont du JSON derrière la marque `\u0001rope1:`, **dans** le texte chiffré par le Double Ratchet. Tout ce qui arrive est vérifié champ par champ ; un genre inconnu s'affiche « demande une version plus récente ». Une app d'avant cette version affiche le JSON brut, qui se lit bien une fois l'app à jour.
- **Fichier** : AES-256-GCM (`@noble/ciphers`, comme le reste du protocole), clé de 32 octets tirée au hasard pour chaque fichier, transmise dans le message. Disposition : IV 12 ‖ chiffré ‖ étiquette 16. La même copie chiffrée va au serveur et reste dans `documentDirectory/media/<conversation>/<id>`.
- **Serveur** (`routes/media.js`, table `media`) : `PUT` par l'expéditeur, `GET` et `DELETE` par les deux participants. Il ne sait pas s'il s'agit d'une photo ou d'une voix. 5 Mo par fichier, 150 Mo par jour et par compte, `MEDIA_TOTAL_MAX_MB` en tout.
- **Durée** : le destinataire vérifie le fichier (étiquette GCM), le range, puis demande son effacement. Sinon : 2 jours si le message n'est jamais parti, 30 jours au plus, ou l'expiration du message éphémère.
- **Ordre d'envoi** (`outbox`) : le fichier, puis le message avec `mediaId`. 410 si le fichier a été purgé entre-temps : l'app le renvoie une fois.
- **Rien de lisible sur le disque**, sauf le temps d'une étape : copie du sélecteur de photos, enregistrement, vocal en cours d'écoute (le lecteur du téléphone exige un fichier). Effacées aussitôt, et au démarrage si l'app a été fermée au milieu (`sweepClearFiles`).
- **Métadonnées** : la photo est reconstruite en JPEG (1 600 px au plus). Lieu, date et modèle d'appareil disparaissent (vérifié sur une photo géolocalisée).
- **Affichage** : une photo reçue n'est décodée que si c'est un JPEG de 4 096 px au plus. Une citation dont l'original n'est pas sur le téléphone est marquée « non vérifié ».
- **Réponse à un message éphémère** : l'extrait n'est pas recopié, il survivrait à l'expiration.
- **Appareil photo** : la photo prise dans l'app suit le même chemin (JPEG reconstruit, copie effacée) et n'est pas ajoutée à la galerie.

## Message caché (`content.ts`)

- Genre à part, `{kind: 'hidden', content: {…}}`, **dans** le texte chiffré : le serveur ne sait pas qu'un message est caché. Une app d'avant affiche « demande une version plus récente », jamais le contenu.
- Tant que le contact ne l'a pas touché, le contenu n'apparaît ni dans la conversation, ni dans la liste, ni dans une citation, et ne se copie pas. Il se recache quand on quitte la conversation ou l'app.
- C'est une discrétion d'affichage contre un regard par-dessus l'épaule, pas un verrou : le contact peut l'ouvrir, le relire et en faire une capture. Ne rien promettre de plus dans les textes.

## Groupes (`groupCrypto.ts`, `groupStore.ts`, `groups.ts` ; `backend/src/services/groups.js`)

- **Contenu chiffré une fois**, par une clé tirée au hasard, puis cette clé chiffrée pour **chaque** membre par une session à lui (X3DH, puis une chaîne à sens unique). Le serveur reçoit un texte illisible et une enveloppe par membre. L'enveloppe porte aussi l'empreinte du contenu, le groupe et le message : le serveur ne peut ni les mélanger ni les rejouer ailleurs.
- **Sessions d'envoi** refaites après 45 messages ou 7 jours, et quand un membre change de téléphone, ou part puis revient. À la réception, les 3 dernières de chaque membre sont gardées. Première session : environ 0,1 s par membre, l'écran reste utilisable.
- **Qui est dans le groupe : c'est le serveur qui le dit.** Il connaît les membres, les administrateurs et le réglage silencieux. **Limite connue** : un serveur malveillant pourrait ajouter un membre. Il ne peut pas le faire en cachette, chaque téléphone écrit « X a rejoint le groupe ». Il ne lirait que la suite, jamais les anciens messages.
- **Nom du groupe et descriptions** : messages comme les autres, chiffrés, marqués `silent` (ni bulle, ni notification, ni non lu). Le nom d'un membre qui n'est pas administrateur est ignoré. Le plus récent gagne, et une date en avance est ramenée à l'heure du serveur. Un nouveau venu reçoit le nom de celui qui l'ajoute ; à défaut, d'un autre administrateur.
- **`version`** augmente à chaque changement de membre et accompagne chaque envoi. Si elle n'est plus la bonne, le serveur refuse (409) : l'app relit la liste et rechiffre. Un exclu ne reçoit donc jamais un message écrit après son départ, et un nouveau venu n'en manque pas.
- **Un seul chemin de réception** : l'événement temps réel ne contient que `{groupId}`. L'app lit `GET /messages`, déchiffre, range, puis `POST /messages/read` efface ses enveloppes. Rien n'est perdu si elle est fermée au milieu.
- **Arrivé et parti** : un nouveau membre ne voit pas les anciens messages, un membre retiré garde ceux qu'il a déjà reçus, en lecture seule.
- **Durée** : contenu effacé dès que tous l'ont reçu, 90 jours au plus ; auteur et date, 30 jours. Photos et vocaux : dès que tous les ont reçus, 14 jours au plus. Au-delà de 100 Mo en attente, les plus anciens fichiers de groupe cèdent leur place.
- **Règles** (toutes vérifiées par le serveur) : 30 membres, 100 groupes par compte, 20 créations et 200 ajouts par jour. On n'ajoute que quelqu'un avec qui l'on a une conversation, sans blocage entre les deux. Une app d'avant les groupes (`users.groups_ready` faux) n'empêche pas l'ajout : les messages attendent sa mise à jour, sans notification ni pastille. Le dernier administrateur parti, le plus ancien membre à jour le devient. Un groupe vide est effacé.
- **Blocage** : la personne bloquée reste dans le groupe, celui qui a bloqué ne reçoit plus ses messages. Rien ne le lui dit.

## Aperçu dans la liste (`inbox.ts`)

- La liste affiche le début du dernier message : elle doit donc le déchiffrer. Elle lit les non lus par `GET /api/messages/:id/peek`, qui ne marque rien comme lu, et range les textes dans `messageStore`.
- **Une clé sert une fois** : liste et conversation passent toutes deux par `openReceived`, qui partage le déchiffrement en cours d'un même message.
- La liste ne crée ni ne refait **jamais** de session : si le déchiffrement échoue, elle affiche « Nouveau message », et c'est l'ouverture de la conversation qui répare.
- Les messages se lisent dans l'ordre, tous les non lus d'abord : prendre seulement le dernier userait la réserve de clés sautées.
- Marque « non lue » posée à la main : fichier chiffré du téléphone, effacé avec le compte. Le serveur n'en sait rien, la pastille d'une notification reçue app fermée ne la compte donc pas.

## Sessions du serveur (`services/session.js`)

- **Un compte, une session** : le jeton porte un numéro (`users.token_version`). Se connecter ailleurs, se déconnecter ou supprimer son compte ferme la précédente : API, connexion temps réel, notifications. Un compte suspendu perd sa connexion ouverte en une minute au plus (`cron.js`).
- **Code SMS** : 5 essais par code, comptés avant la comparaison ; 5 codes par 10 min et 10 par jour et par numéro (20 pour un compte de revue) ; `SMS_MAX_PER_DAY` tous numéros confondus. Redis en panne = aucun code envoyé.
- **Limites par adresse** : en IPv6, comptées par bloc /64 (`services/clientKey.js`). Le plafond général (1 000 demandes par quart d'heure) compte par **session** quand on est connecté : une famille en Wi-Fi partage une adresse.
- **Plafonds par compte** : messages 20 Mo par jour, fichiers en attente 100 Mo et 3 envois à la fois, 20 signalements par jour, 5 appareils notifiés, 100 groupes, 200 clés à usage unique, 5 connexions temps réel.
- **Sur le téléphone** (`login.ts`) : changer de compte n'efface les données du précédent qu'une fois le code accepté. Une app fraîchement installée demande toujours un code, même si le trousseau iOS a survécu à une suppression.

## Session et clés renouvelées (`upkeep.ts`)

- Au lancement et au retour dans l'app, une fois par jour au plus : le jeton de 30 jours est échangé contre un neuf, et les clés publiées sont entretenues. La session ne s'arrête qu'après 30 jours sans ouvrir l'app, une déconnexion, une suspension ou une suppression.
- Clé signée (SPK) changée après 7 jours, clés à usage unique (OPK) recomplétées sous 5. Rien n'est publié si le serveur porte l'identité d'un autre téléphone.
- **Clés d'un contact** (`GET /api/keys/bundle`) : il faut une conversation avec lui (403 sinon). 5 OPK par jour et par paire ; au-delà la session s'établit sans, comme le prévoit X3DH.

## Protocole de reset de session (fix complet du bug 8 — modèle Signal)

Un ratchet est par nature fragile à la désynchronisation : si un participant réinstalle l'app (nouvelle IK, nouveau ratchet), l'autre ne pourra plus jamais s'engrener dessus. Le reset fonctionne par **épinglage d'identité** (TOFU — *trust on first use*) :

1. **Épinglage** : au X3DH, chaque côté stocke l'IK publique du contact (`peer_ik_<convId>`, SecureStore). Elle survit à une reconstruction de session. Toute clé venue d'une autre identité (bundle ou init) déclenche l'alerte 🔑, quoi qu'annonce le serveur.
2. **Détection à l'ouverture** : `establishSession` appelle `GET /api/keys/identity/:userId` (renvoie l'IK **sans consommer d'OPK**, contrairement à `GET /bundle`) et compare. Différente → `wipeConversationCrypto()` (conv_key + état DR + peer_ik, **l'historique déchiffré est conservé**) → bandeau 🔑 → X3DH neuf.
3. **Détection en pleine conversation** : un échec de `drDecrypt` sur un message jamais vu déclenche une re-vérification d'identité (une fois par montage). Si l'identité a changé : reset + re-handshake + re-fetch — le message déclencheur devient déchiffrable (il est en tête de la nouvelle chaîne d'envoi, n=0).
4. **Côté serveur** : changement d'IK dans `PUT /bundle` → purge des OPKs et inits en attente (jamais de consommation d'init périmé).

**Tout le tableau est corrigé — la crypto est prête pour le déploiement** (reste la checklist sécurité du Sprint 4 au moment de la mise en ligne).

## RGPD

- Numéro hashé HMAC-SHA256 + pepper (jamais stocké en clair)
- `DELETE /api/account` : `phone_hash` → `DELETED_<id>`, ciphertext effacé
- Suppression côté contact : le serveur efface tout, mais les messages **déjà reçus restent sur le téléphone du contact** (annoncé sur `supprimer-mon-compte.html`). Il voit la conversation « Compte supprimé », en lecture seule, et peut la supprimer (menu ⋯). `GET /api/contacts/conversations` la rend avec `contact_deleted: true`, sans nom ni numéro
- Export (art. 20) : un **fichier JSON** (compte, conversations, groupes, nombre de messages). Le texte des messages n'y est pas : le serveur ne peut pas le lire
- Logs : UUID seulement, jamais de PII
- Hébergement : UpCloud Oy (entreprise finlandaise, ISO 27001), serveur à Francfort (Allemagne, UE, zone DE-FRA1)

## Contacts, noms, étoiles

- **Restent sur le téléphone** : surnoms donnés aux contacts, noms du carnet d'adresses, étoiles, ordre de tri. Fichiers chiffrés (`secureFiles.ts`), effacés par `wipeAllCryptoState()` et au changement de compte. Le serveur ne reçoit ni nom du carnet ni score.
- **Nom de profil** (facultatif, 30 caractères) : envoyé au serveur (`PATCH /api/account/display-name`), visible des contacts. Ce nom n'est pas chiffré de bout en bout. Ordre d'affichage : surnom > carnet > nom de profil > numéro masqué (`contact.ts`).
- **Synchronisation du carnet** : jamais sans action de l'utilisateur (interrupteur dans « Profil et réglages », puis accord du système). Les numéros partent en HTTPS vers `POST /api/contacts/match`, y sont hachés, comparés, puis oubliés : rien n'est stocké ni journalisé. Seuls les numéros trouvés reviennent. Arrêter la synchronisation efface les noms du carnet du téléphone.
- **Contre l'énumération des numéros** (quotas par compte et par jour, Redis) : carnet 5 000 numéros, 250 par requête ; ajout par numéro 100. Redis en panne = refus (503).
- **Être ajouté ne se voit pas** : tant qu'aucun message n'est envoyé, la conversation n'existe que chez celui qui l'a créée (`conversations.created_by`).
