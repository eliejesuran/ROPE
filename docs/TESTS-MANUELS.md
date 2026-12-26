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
3. Toucher la notification → l'app s'ouvre sur la bonne conversation, qu'elle ait été en arrière-plan ou fermée
4. Vérifier côté backend : `SELECT * FROM device_tokens;` doit contenir le token Expo
5. Au logout iPhone A → token supprimé de `device_tokens`

Au simulateur, qui ne reçoit pas de vraie notification : `xcrun simctl push <udid> be.eliejesuran.rope push.json`, avec
```json
{"aps":{"alert":{"title":"Nouveau message","body":"Vous avez reçu un message chiffré."},"badge":3,"sound":"default"},"body":{"conversationId":"<uuid>"}}
```

## Messages non lus
1. iPhone A verrouillé ou sur l'écran d'accueil → B envoie 3 messages → pastille rouge « 3 » sur l'icône de A, dès la première seconde (notifications autorisées)
2. A ouvre l'app → la ligne de B est légèrement bleutée, le nom en gras, « 3 » en gris à droite
3. A ouvre la conversation, revient à la liste, puis à l'écran d'accueil → plus de compteur ni de pastille
4. A lit la conversation de B pendant que C écrit → au retour, seule la ligne de C est mise en évidence
5. Déconnexion → la pastille disparaît
6. B envoie un texte, A reste sur la liste → le début du texte apparaît en gris sous le nom, et la ligne **reste non lue**. B reçoit la même chose de A : « Vous : … »
7. Glisser une conversation lue, à gauche ou à droite → « Non lue », point gris, pastille + 1. La glisser encore, ou l'ouvrir → la marque part. Une conversation qui a de vrais non lus ne se glisse pas

## Messages éphémères
1. Ouvrir une conversation → appuyer sur le bouton `∞` à gauche de l'input → passer à `🔥1h`
2. Envoyer un message → vérifier que la bulle affiche `🔥 59min`
3. Vérifier en DB : `SELECT expires_at FROM messages ORDER BY sent_at DESC LIMIT 1;`
4. Tester le cron : `UPDATE messages SET expires_at = NOW() - INTERVAL '1 second' WHERE id = '...';` → attendre 1 min → le message doit avoir `deleted_at` et `ciphertext = ''`
5. Recharger la conversation → le message expiré n'apparaît plus

## Messages cachés
Les **deux** iPhone doivent avoir la nouvelle version : l'ancienne demande une mise à jour à la place du message.
1. Bouton `∞` → « 🙈 Cacher le message » → 🙈 apparaît dans le bouton. Envoyer un texte, puis une photo
2. Chez le contact : « 🙈 Message caché, toucher pour lire ». Toucher → le contenu s'affiche. Quitter la conversation, ou passer à une autre app, puis revenir → caché de nouveau, même si la photo était en plein écran
3. Dans la liste des conversations, chez les deux : « 🙈 Message caché », jamais le contenu
4. Appui long sur un message encore caché → pas de « Copier le texte » ; y répondre → la citation dit « 🙈 Message caché »
5. Avec 🔥 1 h en plus → les deux indications se suivent, le message disparaît à l'heure dite
6. Le réglage revient à « non caché » à chaque ouverture de la conversation : voulu

## Photos, vocaux, réponses
Les **deux** iPhone doivent avoir la nouvelle version : l'ancienne affiche un texte illisible à la place.
1. 📷 → choisir trois photos, en retirer une (✕), écrire une légende, ↑ → deux messages, la légende sous le dernier. Toucher une photo : plein écran, pincer pour agrandir
2. 🎤 → iOS demande le micro la première fois. Attendre le point **rouge** avant de parler ; la forme d'onde bouge. ↑ envoie, « Annuler » efface. Même essai avec des écouteurs Bluetooth
3. Écouter un vocal reçu, le mettre en pause, en lancer un autre (le premier s'arrête). Téléphone en mode silencieux : on l'entend quand même
4. Glisser un message de côté, ou appui long → « Répondre ». Toucher la citation, dans la bulle, ramène au message, encadré jusqu'au prochain défilement
5. Mode avion : envoyer une photo et un vocal → 🕓. Fermer l'app, couper le mode avion, rouvrir → ils partent seuls, une fois
6. En base, après réception : `SELECT count(*) FROM media;` → 0
7. Refuser le micro (Réglages → ROPE) → l'app l'explique et propose d'ouvrir les réglages
8. Appel téléphonique pendant un enregistrement → l'app ne plante pas
9. 📷 → « Prendre une photo » → iOS demande l'appareil photo la première fois → prendre, valider → la photo est prête à partir, et absente de la galerie. Refuser → l'app propose d'ouvrir les réglages. **Impossible au simulateur**, qui n'a pas d'appareil photo
10. Toucher le champ de texte → 📷 et 🎤 restent. Première lettre → ils disparaissent, ↑ arrive. Tout effacer, ou envoyer → ils reviennent. Toucher ↑ deux fois très vite → un seul message, pas d'enregistrement
11. Envoyer « Voir https://ropeapp.eu/cgu.html, et www.ropeapp.eu. » → deux adresses soulignées, sans la virgule ni le point. Toucher → la page s'ouvre dans le navigateur. Appui long sur une adresse → menu du message ; glisser → réponse, sans ouvrir la page

Au simulateur : au premier enregistrement, macOS demande d'autoriser le micro du Mac. Tant qu'on n'a pas répondu, tous les modules Expo de l'app attendent (rien ne s'enregistre plus).

## Groupes
Les **deux** iPhone doivent avoir la nouvelle version, et l'avoir ouverte une fois après la mise à jour du serveur. Avec deux téléphones, un groupe de deux suffit ; à plusieurs, voir les robots plus bas.
1. Bouton **＋** en bas à droite → « Un groupe » → nom, description facultative, membres → « Créer le groupe ». L'autre iPhone le voit apparaître, avec son nom. Un contact dont l'app n'est pas à jour est ajouté quand même : il découvre le groupe et ses messages après sa mise à jour
2. Écrire, répondre, envoyer une photo et un vocal, un message caché, un éphémère → même comportement qu'à deux, avec le nom de l'auteur en couleur
3. ⋯ → « Votre description » → « Papa de Léo » : elle apparaît chez l'autre, en petit, à côté du nom. La vider l'enlève
4. ⋯ → « Groupe en silencieux » → l'autre écrit : pas de notification, pas de pastille sur l'icône, compteur **gris** dans la liste et 🔕
5. ⋯ → « Télécharger les photos » coupé → l'autre envoie une photo : « 📷 Toucher pour télécharger », avec sa taille
6. Toucher un membre → « Nommer administrateur » : lui aussi peut renommer, ajouter, retirer. Un simple membre ne voit pas ces choix
7. Retirer un membre → il garde ses anciens messages, en lecture seule, et ne reçoit rien de la suite. Le rajouter → il reçoit de nouveau, sans ce qui s'est écrit en son absence
8. Seul administrateur, quitter → le plus ancien membre le devient. « Quitter, garder l'historique », puis « Supprimer la conversation » dans ⋯
9. Mode avion : écrire dans le groupe → 🕓, puis part au retour du réseau
10. Notification d'un message de groupe, app fermée → la toucher ouvre le groupe

À plusieurs, avec le simulateur : un robot par membre, chacun son numéro, son nom et son dossier (`mobile/`, backend local lancé).
```bash
ROPE_BOT=1 ROPE_BOT_NAME=Paul ROPE_BOT_PHONE=+32499000101 ROPE_BOT_DIR=/tmp/bot-paul npx jest src/__tests__/devBot.test.ts --testTimeout=99999999
```
Dans le groupe : « Paul, bonjour » ou « bonjour tous » les fait répondre ; « Paul description Tonton », « Paul nomme Vacances », « Paul retire Léa », « Paul ajoute Léa », « Paul photo », « Paul quitte ».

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
2. Simuler OPKs bas : `DELETE FROM one_time_prekeys WHERE user_id = '...' AND key_id > 3;` → fermer l'app et la rouvrir → `opkCount` doit remonter à 13 (10 nouveaux ajoutés)
3. Simuler SPK ancien : `UPDATE device_keys SET spk_created_at = NOW() - INTERVAL '8 days' WHERE user_id = '...';` → fermer l'app et la rouvrir → `spk_id` doit passer à 2

## Nom, contacts, étoiles, apparence

1. **Première connexion** : « Comment vous appelez-vous ? » s'affiche une seule fois. « Plus tard » fonctionne. Le contact voit le nom choisi
2. **Renommer un contact** : conversation → `⋯` → « Modifier le nom ». Le nouveau nom apparaît dans la conversation et la liste, sur ce téléphone seulement. `⋯` → « Rétablir le nom d'origine » (présent seulement si le nom a été changé) : retour au nom d'avant
3. **Synchroniser** : menu `⋯` → interrupteur « Synchroniser mes contacts » → accord d'iOS → les contacts déjà sur ROPE apparaissent sous « Vos contacts sur ROPE ». Interrupteur coupé : la section disparaît
4. **Refus de l'accès** : iOS → Réglages → ROPE → Contacts désactivé → l'app l'explique, sans planter
5. **Étoiles et tri** : échanger des messages dans les deux sens → les étoiles apparaissent au retour sur la liste, toujours sur 5 : les jaunes sont obtenues, les pâles non. « ★ Proches » trie par étoiles, « Récents » par date
6. **Jour et nuit** : changer l'apparence du téléphone, app ouverte → les couleurs suivent aussitôt
7. **Champ de saisie** : taper un mot mal orthographié et envoyer sans espace, pendant qu'iOS propose la correction → le mot corrigé part, une seule fois, et le champ est vide. Le message envoyé est entièrement visible, clavier ouvert ou fermé
8. **Clavier** : ouvrir le clavier dans une conversation pleine → le dernier message reste visible
9. **Dates** : une conversation de plusieurs jours montre « Hier », « Aujourd'hui » ou la date au-dessus du premier message de chaque jour
10. **Copier** : appui long sur un message → « Copier le texte » → coller dans une autre app. Un appui court ferme seulement le clavier
11. **Connexion** : taper `0470 12 34 56` → « Numéro complet : +32470123456 » s'affiche avant l'envoi (téléphone réglé sur la Belgique)
12. **Ajouter un contact** : bouton **＋** en bas à droite → « Un contact, par son numéro » → sa conversation s'ouvre. Numéro faux ou inconnu : un message le dit, et le numéro tapé reste. La conversation n'apparaît chez lui qu'au premier message
13. **Rechercher** : tirer un peu la liste des conversations vers le bas découvre « Rechercher dans tous les messages » (tirer plus met aussi la liste à jour, remonter la cache). « ete » trouve « Été », groupes compris. Toucher un résultat ouvre la conversation sur ce message, encadré ; « Retour » ramène aux résultats. Marche aussi en mode avion
14. **Rechercher dans une seule conversation** : `⋯` → « Rechercher un message »
