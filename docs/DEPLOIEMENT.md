# Déploiement, sauvegardes, stores

Production : serveur UpCloud à Francfort, API `https://api.ropeapp.eu`, site `https://ropeapp.eu`. Résumé et règles : [CLAUDE.md](../CLAUDE.md).

## Infrastructure dans l'Union européenne

| Tâche | Service EU | Notes |
|---|---|---|
| VPS backend | **UpCloud** (Francfort : DE-FRA1) | 1 vCPU / 1 Go suffit pour les tests (1 Go de swap ajouté par `cloud-init.yml`), 2 vCPU / 4 Go à l'ouverture au public. Ubuntu Server 26.04 ou 24.04 LTS (script testé sur les deux). Entreprise finlandaise, ISO 27001 |
| Base de données | Self-hosted sur le même VPS (choix actuel, `docker-compose.prod.yml`) | Réseau Docker interne, aucun port publié |
| Redis | Self-hosted sur le VPS (container Docker) | Quotas seulement (codes SMS, synchronisation des contacts), rien à persister |
| Reverse proxy + TLS | **Caddy** (Let's Encrypt auto) | Remplace Nginx, zéro config SSL |
| Domaine | **Infomaniak** (Suisse, pays reconnu adéquat par l'UE) | Registrar et DNS ; le MX pointe vers la messagerie Infomaniak (adresses `support@`, `privacy@`) |
| SMS OTP | **SMSBOX** (JAAN bv, Belgique), choisi le 25/12. Infobip, abandonné, reste dans le code | SMSBOX : serveurs en Belgique, numéro court 8xxx partagé inclus, crédits prépayés, numéros et textes gardés 13 mois. Infobip : contrat avec Infobip Ltd (Royaume-Uni, pays adéquat). Données dans ses centres de données de l'UE par défaut (DPA, art. 6.2), mais support possible depuis hors UE : demander par écrit la région UE verrouillée |
| Push notifications | **Expo Push Service** (intermédiaire US) | Jeton de l'appareil, texte générique, identifiant de conversation et nombre de non lus : pas de contenu |
| Object storage (futures pièces jointes) | **UpCloud Managed Object Storage** (région EU) | Compatible S3 |
| Monitoring | **Grafana Cloud EU** (région Frankfurt) ou self-hosted | Stack Grafana+Prometheus sur le VPS |
| Backups | Exports PostgreSQL chiffrés sur le serveur (`deploy/backup.sh`) + copie sur le Mac ; **UpCloud Simple Backup** (disque entier) en option | Chiffrement **age** (X25519 + ChaCha20-Poly1305) avant écriture, clé privée jamais sur le serveur |

## Fichiers de production (prêts, testés en local le 20/12/2026)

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

Test local de la pile complète (sans toucher la pile de dev) : `API_DOMAIN=api.localhost`, `SITE_DOMAIN=localhost`, `SITE_DIR=$HOME/Twake/dossier-soumission/site` (le dossier n'est plus dans le projet), `LOG_DRIVER=json-file` (journald n'existe pas sous Docker Desktop), projet `-p rope-smoke`.

## Mise en ligne, pas à pas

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

## Test fermé (en place depuis le 21/12, en attendant les SMS)

Le backend refuse de démarrer sans fournisseur de SMS. Pour tester à quelques personnes sans SMS :

```
INFOBIP_BASE_URL=https://sms-desactive.invalid   # .invalid ne se résout jamais : aucun numéro ne sort du serveur
INFOBIP_API_KEY=test-ferme
REVIEW_ACCOUNTS=+32470000000:CODE1,+32480000000:CODE2   # un code à 6 chiffres par personne : shuf -i 100000-999999 -n 2
```

- Les numéros listés se connectent avec leur code fixe ; tout autre numéro reçoit une erreur (l'envoi du SMS échoue) : personne d'autre ne peut créer de compte.
- Les codes servent de mot de passe pendant le test : à transmettre en privé. Après quelques essais faux, le serveur exige un nouveau code.
- **Passage à SMSBOX** : à faire à l'ouverture, pas avant. Dès que la clé est là, **tout numéro d'un pays de `SMS_SENDERS` peut créer un compte**.
  1. ✅ Site publié le 26/12 : la politique de confidentialité (FR et EN) cite SMSBOX, la Belgique et les 13 mois.
  2. Clé dans *Settings → API* chez SMSBOX : service **SMS** seulement, adresse IP du serveur.
  3. Dans `.env.production` : `SMSBOX_API_KEY=…`, `SMS_SENDERS` avec les pays ouverts (ci-dessous ; en Belgique le nom n'est pas utilisé, SMSBOX met son 8xxx), `SMS_MAX_PER_DAY=50` tant que le crédit est petit (250 crédits = environ 156 SMS). Les lignes `INFOBIP_*` ne servent plus. Pays choisis le 25/12 (1,6 crédit, plus Israël à 3,8), les mêmes que sur l'App Store :
     ```
     SMS_SENDERS=+32:ROPE,+33:ROPE,+973:ROPE,+673:ROPE,+238:ROPE,+372:ROPE,+30:ROPE,+91:ROPE,+972:ROPE,+39:ROPE,+371:ROPE,+370:ROPE,+853:ROPE,+356:ROPE,+691:ROPE,+680:ROPE,+48:ROPE,+351:ROPE,+239:ROPE,+677:ROPE,+46:ROPE,+41:ROPE,+992:ROPE,+676:ROPE
     ```
     **Objectif : toute l'UE** (demande du 26/12). 11 pays sur 27 sont dans la ligne ci-dessus. Les 16 autres, à ajouter **seulement** quand SMSBOX aura confirmé l'expéditeur « ROPE » pour chacun, et à cocher le même jour dans App Store Connect. Tarif relevé le 26/12 : 1,6 crédit comme la Belgique, sauf Allemagne, Croatie, Pays-Bas (1,7), Slovénie (3) et Bulgarie (3,2) :
     ```
     ,+49:ROPE,+43:ROPE,+359:ROPE,+357:ROPE,+385:ROPE,+45:ROPE,+34:ROPE,+358:ROPE,+36:ROPE,+353:ROPE,+352:ROPE,+31:ROPE,+40:ROPE,+421:ROPE,+386:ROPE,+420:ROPE
     ```
  4. Même commande `up -d`, puis un essai avec un numéro absent de `REVIEW_ACCOUNTS`. En cas d'échec : `logs backend | grep "SMS refusé"`, le `code` est expliqué dans la [documentation](https://www.smsbox.be/en/api-documentation/reference) (10 = plus de crédit, 4 = clé refusée).
- Passage à Infobip, à défaut (pas à pas : `00-MISE-EN-LIGNE.md` du dossier de soumission) : vraie URL et vraie clé, `SMS_SENDERS`, retirer les numéros de `REVIEW_ACCOUNTS` (les comptes restent, ils se connecteront par SMS), puis `docker compose --env-file .env.production -f docker-compose.prod.yml up -d`. L'essai Infobip n'envoie qu'aux numéros vérifiés sur le compte ; avant l'offre payante, limiter les pays de destination (fraude aux SMS surtaxés) et demander la région UE verrouillée (checklist sécurité, ligne DPA).

### Ajouter un testeur

Deux choses sans lien entre elles : le numéro sur le serveur (droit de se connecter), et l'iPhone chez Apple (droit d'installer l'app).

1. **iPhone** : `cd mobile && npx eas-cli device:create` → « Website » → ouvrir le lien dans Safari **sur cet iPhone**, installer le profil. À faire **avant** le build : la liste des appareils est figée dedans.
2. **Build**, dans un terminal, sans `--non-interactive` : `npx eas-cli build --profile preview --platform ios`. Se connecter à Apple et cocher **tous** les iPhone : c'est ce qui refait le profil d'installation. 3 à 5 minutes, attente comprise (`eas build:list` affiche des heures de fin fausses, `--json` donne les vraies). Offre gratuite : 15 builds iPhone par mois, le reste se lit avec `eas account:usage`.
3. **Serveur** : ajouter `,+numéro:code` à la fin de `REVIEW_ACCOUNTS` dans `.env.production` (sans espace, 6 chiffres au hasard), puis `docker compose --env-file .env.production -f docker-compose.prod.yml up -d`. Modifier le fichier ne suffit pas : il n'est lu qu'au démarrage.

## Sauvegardes

Chaque nuit, `deploy/backup.sh` exporte la base et `.env.production` (sans `SERVER_PEPPER`, une base restaurée ne retrouve aucun compte), les chiffre avec **age** vers une clé publique, et garde 14 jours de sauvegardes dans `~/backups`. La clé privée reste sur le Mac : qui prend le serveur ne peut pas lire les sauvegardes. Rien n'est écrit en clair sur le disque. La politique de confidentialité annonce ces 14 jours (section 6). Les photos et vocaux en attente (`media`, `media_waiting`) n'y sont pas : ces tables sont restaurées vides, et un fichier pas encore reçu est perdu pour son destinataire.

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

## Étapes mobile (Expo / App Stores)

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

## Checklist sécurité avant mise en ligne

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

## Variables d'environnement

| Variable | Dev | Prod | Rôle |
|---|---|---|---|
| `JWT_SECRET` | `dev_jwt_secret_...` | secret 64 chars aléatoires | Signer les tokens |
| `SERVER_PEPPER` | `dev_pepper_...` | secret 64 chars aléatoires | HMAC du numéro de téléphone |
| `OTP_BYPASS_ENABLED` | `true` | `false` | Pas de SMS : le code revient dans la réponse |
| `OTP_BYPASS_CODE` | `123456` | *(non applicable)* | Code OTP fixe dev |
| `DATABASE_URL` | `postgres://rope_user:...@localhost` | construite par `docker-compose.prod.yml` | PostgreSQL |
| `DATABASE_SSL` | *(vide → pas de SSL)* | `disable` (base sur la même machine) ou `require` (base managée) | SSL PostgreSQL ; vide en prod = SSL vérifié |
| `REDIS_URL` | `redis://localhost:6379` | `redis://redis:6379` (interne) | Quotas : codes SMS, synchronisation des contacts |
| `SMSBOX_API_KEY` | *(vide)* | clé API SMSBOX | SMS OTP. Renseignée, elle l'emporte sur Infobip |
| `INFOBIP_BASE_URL` | *(vide)* | URL personnelle Infobip, en `https://` (inutile avec SMSBOX) | SMS OTP |
| `INFOBIP_API_KEY` | *(vide)* | clé API Infobip | SMS OTP |
| `SMS_SENDERS` | *(vide)* | `+32:<numéro acheté>,+352:ROPE` | Expéditeur par pays, et liste des pays ouverts (aucun SMS ailleurs). Belgique : `+32:ROPE` avec SMSBOX (il met son 8xxx), un numéro avec Infobip. Vide = « ROPE » partout, refusé au démarrage avec SMSBOX |
| `SMS_MAX_PER_DAY` | *(vide → 500)* | *(vide → 500)* | SMS par jour, tous numéros confondus : borne la facture. Atteint : connexions par SMS refusées jusqu'au lendemain, le journal dit « plafond du jour atteint » |
| `ALLOWED_ORIGINS` | *(vide → `*`)* | `https://ropeapp.eu` | CORS de l'API et de socket.io (navigateurs seulement) |
| `TRUST_PROXY` | *(vide)* | `1` (Caddy) | `req.ip` = IP du client ; sans lui, rate-limit partagé par tous |
| `REVIEW_ACCOUNTS` | *(vide)* | `+numéro:code,...` le temps de la revue, puis vide | Code fixe pour les comptes de revue Apple/Google, sans SMS |
| `MODERATION_ALERT_PHONES` | *(vide)* | `+numéro,...` (compte ROPE avec notifications) | Notification à chaque signalement et à 9 h s'il en reste ; vide = avertissement au démarrage |
| `BACKUP_RECIPIENT` | *(vide)* | `age1...` (clé publique) | Lu par `deploy/backup.sh` seulement, pas par le backend |
| `MEDIA_TOTAL_MAX_MB` | *(vide → 512)* | *(vide → 512)* | Place totale des photos et vocaux en attente, dans PostgreSQL. Compter le double sur le disque (journal WAL). Pleine : envois refusés (507), l'app réessaie ; le journal dit « media : espace plein » |
| `PORT` | `3000` | `3000` (derrière Caddy) | Port HTTP |
| `NODE_ENV` | `development` | `production` | Vérification de la config au démarrage, SSL DB, rate-limits stricts |

En production, le backend **refuse de démarrer** si la configuration est dangereuse ou incomplète (bypass OTP, secret absent/court/de dev, aucun fournisseur de SMS, `ALLOWED_ORIGINS`, `TRUST_PROXY`, code de revue trivial) : voir `backend/src/config/env.js` et `docker compose ... logs backend`. Modèle complet : `.env.production.example`.
