#!/bin/bash
# ROPE — restauration de la base de production depuis une sauvegarde.
#
# ÉCRASE la base actuelle : tout ce qui a été écrit depuis la sauvegarde est
# perdu. Pour vérifier une sauvegarde sans rien toucher : deploy/verify-backup.sh.
#
# La clé privée age reste sur le Mac : on y déchiffre la sauvegarde et on envoie
# le flux, par SSH, à ce script qui tourne sur le serveur :
#
#   age -d -i ~/.config/rope/sauvegarde-age.txt rope-AAAAMMJJ-HHMMSS.dump.age \
#     | ssh -i ~/.ssh/rope_upcloud rope@<IP> ROPE/deploy/restore.sh --ecraser-la-base
#
# Le backend est arrêté pendant la restauration, puis relancé. La restauration
# se fait en une transaction : si elle échoue, la base reste telle qu'avant.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${ROPE_ENV_FILE:-$ROOT/.env.production}"

die() { echo "Restauration ROPE : $*" >&2; exit 1; }

[ "${1:-}" = "--ecraser-la-base" ] \
  || die "ce script écrase la base de production. Le relancer avec --ecraser-la-base (mode d'emploi en tête du fichier)."
[ -t 0 ] && die "rien en entrée : envoyer la sauvegarde déchiffrée sur l'entrée standard (mode d'emploi en tête du fichier)."
[ -r "$ENV_FILE" ] || die "$ENV_FILE introuvable"

compose() { docker compose --env-file "$ENV_FILE" -f "$ROOT/docker-compose.prod.yml" "$@"; }

compose stop backend
# Relancé dans tous les cas, même si la restauration échoue.
trap 'compose start backend >/dev/null' EXIT

compose exec -T postgres pg_restore -U rope_user -d rope_db \
  --clean --if-exists --no-owner --single-transaction --exit-on-error

echo "Restauration ROPE terminée, relance du backend."
