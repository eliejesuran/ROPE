#!/bin/bash
# ROPE — sauvegarde chiffrée de la base de production.
#
# Lancé chaque nuit sur le serveur par rope-backup.timer (systemd), ou à la main :
#   ~/ROPE/deploy/backup.sh
#
# Chiffrement : age, vers une clé PUBLIQUE (BACKUP_RECIPIENT dans .env.production).
# La clé privée n'est jamais sur le serveur : qui prend le serveur ne peut pas
# lire les sauvegardes. Le contenu en clair ne touche jamais le disque.
#
# Produit dans ~/backups, pour chaque sauvegarde :
#   rope-AAAAMMJJ-HHMMSS.dump.age  la base (pg_dump, format custom)
#   rope-AAAAMMJJ-HHMMSS.env.age   .env.production : sans SERVER_PEPPER, une base
#                                   restaurée ne retrouve aucun compte
# puis supprime les sauvegardes de plus de BACKUP_KEEP_DAYS jours (14 par défaut,
# la durée annoncée dans la politique de confidentialité).
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${ROPE_ENV_FILE:-$ROOT/.env.production}"
DEST="${BACKUP_DIR:-$HOME/backups}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"

die() { echo "Sauvegarde ROPE : $*" >&2; exit 1; }

command -v age >/dev/null || die "age manquant (sudo apt install age)"
[ -r "$ENV_FILE" ] || die "$ENV_FILE introuvable"
[[ "$KEEP_DAYS" =~ ^[1-9][0-9]*$ ]] || die "BACKUP_KEEP_DAYS invalide : $KEEP_DAYS"
recipient=$(sed -n 's/^BACKUP_RECIPIENT=//p' "$ENV_FILE" | tail -1)
[[ "$recipient" =~ ^age1[0-9a-z]+$ ]] \
  || die "BACKUP_RECIPIENT manquant ou invalide dans $ENV_FILE (clé publique age1..., donnée par age-keygen)"

compose() { docker compose --env-file "$ENV_FILE" -f "$ROOT/docker-compose.prod.yml" "$@"; }

mkdir -p "$DEST"
base="$DEST/rope-$(date -u +%Y%m%d-%H%M%S)"
# En cas d'échec, aucun fichier partiel ne reste : seul un .age complet compte.
trap 'rm -f "$base.dump.age.part" "$base.env.age.part"' EXIT

# Sans le contenu de « media » : photos et vocaux en transit, déjà sur le
# téléphone de l'expéditeur, et lourds. Ni de « media_waiting », qui y renvoie :
# la restauration échouerait
compose exec -T postgres pg_dump -U rope_user -d rope_db --format=custom --exclude-table-data=media \
  --exclude-table-data=media_waiting \
  | age -r "$recipient" > "$base.dump.age.part"
age -r "$recipient" -o "$base.env.age.part" "$ENV_FILE"

mv "$base.dump.age.part" "$base.dump.age"
mv "$base.env.age.part" "$base.env.age"

find "$DEST" -maxdepth 1 -name 'rope-*.age' -mmin +$((KEEP_DAYS * 1440)) -delete

echo "Sauvegarde ROPE : $base.dump.age ($(du -h "$base.dump.age" | cut -f1)), conservation $KEEP_DAYS jours"
