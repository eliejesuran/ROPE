# Tests manuels

À faire sur de vrais iPhone, avec un build EAS (voir [DEPLOIEMENT.md](DEPLOIEMENT.md), « Étapes mobile »).

## Push notifications (nécessite un **dev build EAS** — pas Expo Go)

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
3. Tapper la notif → l'app s'ouvre sur la bonne conversation (⚠ bug ouvert n° 1 : l'app s'ouvre, mais sur la liste)
4. Vérifier côté backend : `SELECT * FROM device_tokens;` doit contenir le token Expo
5. Au logout iPhone A → token supprimé de `device_tokens`

## Messages éphémères
1. Ouvrir une conversation → appuyer sur le bouton `∞` à gauche de l'input → passer à `🔥1h`
2. Envoyer un message → vérifier que la bulle affiche `🔥 59min`
3. Vérifier en DB : `SELECT expires_at FROM messages ORDER BY sent_at DESC LIMIT 1;`
4. Tester le cron : `UPDATE messages SET expires_at = NOW() - INTERVAL '1 second' WHERE id = '...';` → attendre 1 min → le message doit avoir `deleted_at` et `ciphertext = ''`
5. Recharger la conversation → le message expiré n'apparaît plus

## Export RGPD
1. Ouvrir le menu `⋯` → « Exporter mes données (RGPD) »
2. La feuille de partage s'ouvre avec `rope-export-AAAA-MM-JJ.json` → « Enregistrer dans Fichiers » → l'ouvrir : compte, conversations, nombre de messages
3. Vérifier que le ciphertext n'apparaît jamais dans la réponse : `GET /api/account/export` avec un token valide

## Rattrapage après une coupure
1. iPhone B, conversation ouverte → mode avion
2. iPhone A envoie 3 messages
3. iPhone B : couper le mode avion → les 3 messages arrivent en quelques secondes, dans l'ordre, sans rien toucher
4. **Écrire** depuis l'iPhone B en mode avion → bandeau « Pas de connexion », bulles marquées 🕓. Fermer l'app, couper le mode avion, rouvrir : les messages partent seuls, dans l'ordre, une seule fois chacun

## Suppression de compte, vue du contact
1. A et B échangent quelques messages → B supprime son compte
2. A : la conversation devient « Compte supprimé », l'historique reste lisible, le champ de saisie disparaît
3. A : menu `⋯` de la conversation → « Supprimer la conversation » → elle quitte la liste

## Rotation SPK / replenishment OPKs
1. Après login, vérifier : `GET /api/keys/status` → `{ opkCount: 10, spkId: 1, spkCreatedAt: "..." }`
2. Simuler OPKs bas : `DELETE FROM one_time_prekeys WHERE user_id = '...' AND key_id > 3;` → se déconnecter / reconnecter → `opkCount` doit remonter à 13 (10 nouveaux ajoutés)
3. Simuler SPK ancien : `UPDATE device_keys SET spk_created_at = NOW() - INTERVAL '8 days' WHERE user_id = '...';` → reconnecter → `spk_id` doit passer à 2

## Nom, contacts, étoiles, apparence

1. **Première connexion** : « Comment vous appelez-vous ? » s'affiche une seule fois. « Plus tard » fonctionne. Le contact voit le nom choisi
2. **Renommer un contact** : conversation → `⋯` → « Modifier le nom ». Le nouveau nom apparaît dans la conversation et la liste, sur ce téléphone seulement. Laissé vide : retour au nom d'origine
3. **Synchroniser** : menu `⋯` → interrupteur « Synchroniser mes contacts » → accord d'iOS → les contacts déjà sur ROPE apparaissent sous « Vos contacts sur ROPE ». Interrupteur coupé : la section disparaît
4. **Refus de l'accès** : iOS → Réglages → ROPE → Contacts désactivé → l'app l'explique, sans planter
5. **Étoiles et tri** : échanger des messages dans les deux sens → les étoiles jaunes apparaissent (1 à 5) au retour sur la liste. « ★ Proches » trie par étoiles, « Récents » par date
6. **Jour et nuit** : changer l'apparence du téléphone, app ouverte → les couleurs suivent aussitôt
7. **Champ de saisie** : taper un mot mal orthographié et envoyer sans espace, pendant qu'iOS propose la correction → le mot corrigé part, une seule fois, et le champ est vide. Le message envoyé est entièrement visible, clavier ouvert ou fermé
8. **Clavier** : ouvrir le clavier dans une conversation pleine → le dernier message reste visible
9. **Dates** : une conversation de plusieurs jours montre « Hier », « Aujourd'hui » ou la date au-dessus du premier message de chaque jour
10. **Copier** : appui long sur un message → « Copier » → coller dans une autre app. Un appui court ferme seulement le clavier
11. **Rechercher** : conversation → `⋯` → « Rechercher un message ». « ete » trouve « Été ». Toucher un résultat ramène au message, encadré. Marche aussi en mode avion
