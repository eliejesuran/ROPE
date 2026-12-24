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
- **Messages hors-ordre** : cache des clés sautées jusqu'à 50 par chaîne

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

## Session et clés renouvelées (`upkeep.ts`)

- Au lancement et au retour dans l'app, une fois par jour au plus : le jeton de 30 jours est échangé contre un neuf, et les clés publiées sont entretenues. La session ne s'arrête qu'après 30 jours sans ouvrir l'app, une déconnexion, une suspension ou une suppression.
- Clé signée (SPK) changée après 7 jours, clés à usage unique (OPK) recomplétées sous 5. Rien n'est publié si le serveur porte l'identité d'un autre téléphone.
- **Clés d'un contact** (`GET /api/keys/bundle`) : il faut une conversation avec lui (403 sinon). 5 OPK par jour et par paire ; au-delà la session s'établit sans, comme le prévoit X3DH.

## Protocole de reset de session (fix complet du bug 8 — modèle Signal)

Un ratchet est par nature fragile à la désynchronisation : si un participant réinstalle l'app (nouvelle IK, nouveau ratchet), l'autre ne pourra plus jamais s'engrener dessus. Le reset fonctionne par **épinglage d'identité** (TOFU — *trust on first use*) :

1. **Épinglage** : au X3DH, chaque côté stocke l'IK publique du contact (`peer_ik_<convId>`, SecureStore).
2. **Détection à l'ouverture** : `establishSession` appelle `GET /api/keys/identity/:userId` (renvoie l'IK **sans consommer d'OPK**, contrairement à `GET /bundle`) et compare. Différente → `wipeConversationCrypto()` (conv_key + état DR + peer_ik, **l'historique déchiffré est conservé**) → bandeau 🔑 → X3DH neuf.
3. **Détection en pleine conversation** : un échec de `drDecrypt` sur un message jamais vu déclenche une re-vérification d'identité (une fois par montage). Si l'identité a changé : reset + re-handshake + re-fetch — le message déclencheur devient déchiffrable (il est en tête de la nouvelle chaîne d'envoi, n=0).
4. **Côté serveur** : changement d'IK dans `PUT /bundle` → purge des OPKs et inits en attente (jamais de consommation d'init périmé).

**Tout le tableau est corrigé — la crypto est prête pour le déploiement** (reste la checklist sécurité du Sprint 4 au moment de la mise en ligne).

## RGPD

- Numéro hashé HMAC-SHA256 + pepper (jamais stocké en clair)
- `DELETE /api/account` : `phone_hash` → `DELETED_<id>`, ciphertext effacé
- Suppression côté contact : le serveur efface tout, mais les messages **déjà reçus restent sur le téléphone du contact** (annoncé sur `supprimer-mon-compte.html`). Il voit la conversation « Compte supprimé », en lecture seule, et peut la supprimer (menu ⋯). `GET /api/contacts/conversations` la rend avec `contact_deleted: true`, sans nom ni numéro
- Export (art. 20) : un **fichier JSON** (compte, conversations, nombre de messages). Le texte des messages n'y est pas : le serveur ne peut pas le lire
- Logs : UUID seulement, jamais de PII
- Hébergement : UpCloud Oy (entreprise finlandaise, ISO 27001), serveur à Francfort (Allemagne, UE, zone DE-FRA1)

## Contacts, noms, étoiles

- **Restent sur le téléphone** : surnoms donnés aux contacts, noms du carnet d'adresses, étoiles, ordre de tri. Fichiers chiffrés (`secureFiles.ts`), effacés par `wipeAllCryptoState()` et au changement de compte. Le serveur ne reçoit ni nom du carnet ni score.
- **Nom de profil** (facultatif, 30 caractères) : envoyé au serveur (`PATCH /api/account/display-name`), visible des contacts. Ce nom n'est pas chiffré de bout en bout. Ordre d'affichage : surnom > carnet > nom de profil > numéro masqué (`contact.ts`).
- **Synchronisation du carnet** : jamais sans action de l'utilisateur (interrupteur dans « Profil et réglages », puis accord du système). Les numéros partent en HTTPS vers `POST /api/contacts/match`, y sont hachés, comparés, puis oubliés : rien n'est stocké ni journalisé. Seuls les numéros trouvés reviennent. Arrêter la synchronisation efface les noms du carnet du téléphone.
- **Contre l'énumération des numéros** (quotas par compte et par jour, Redis) : carnet 5 000 numéros, 250 par requête ; ajout par numéro 100. Redis en panne = refus (503).
- **Être ajouté ne se voit pas** : tant qu'aucun message n'est envoyé, la conversation n'existe que chez celui qui l'a créée (`conversations.created_by`).
