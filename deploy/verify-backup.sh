#!/bin/bash
# ROPE — exercice de restauration, sans toucher à la production.
#
# À lancer sur le Mac (Docker Desktop et age installés : brew install age) :
#   deploy/verify-backup.sh ~/ROPE-sauvegardes/rope-AAAAMMJJ-HHMMSS.dump.age
#
# Déchiffre la sauvegarde avec la clé privée, la restaure dans une base
# PostgreSQL jetable (conteneur Docker supprimé à la fin), affiche le nombre de
# lignes par table, et vérifie que le fichier de secrets qui l'accompagne
# (.env.age) contient bien SERVER_PEPPER. Rien n'est affiché en clair.
set -euo pipefail

file="${1:?usage : deploy/verify-backup.sh <rope-AAAAMMJJ-HHMMSS.dump.age>}"
key="${ROPE_BACKUP_KEY:-$HOME/.config/rope/sauvegarde-age.txt}"
name="rope-verif-$$"

die() { echo "Vérification : $*" >&2; exit 1; }

command -v age >/dev/null || die "age manquant (brew install age)"
[ -r "$file" ] || die "$file introuvable"
[ -r "$key" ] || die "clé privée $key introuvable (ROPE_BACKUP_KEY pour un autre chemin)"

docker run -d --rm --name "$name" -e POSTGRES_USER=rope_user -e POSTGRES_DB=rope_db \
  -e POSTGRES_PASSWORD="verif-$$" postgres:15-alpine >/dev/null
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT

# Pendant son initialisation, l'image PostgreSQL démarre un serveur provisoire
# sans TCP, puis redémarre : attendre l'écoute TCP pour viser le serveur final.
for _ in $(seq 60); do
  docker exec "$name" pg_isready -q -h 127.0.0.1 -U rope_user -d rope_db && break
  sleep 1
done
docker exec "$name" pg_isready -q -h 127.0.0.1 -U rope_user -d rope_db || die "la base jetable n'a pas démarré"

age -d -i "$key" "$file" \
  | docker exec -i "$name" pg_restore -U rope_user -d rope_db --no-owner --exit-on-error

echo "Sauvegarde restaurée dans une base jetable. Lignes par table :"
docker exec -i "$name" psql -U rope_user -d rope_db -At -F ' : ' <<'SQL'
SELECT format('SELECT %L, count(*) FROM %I', tablename, tablename)
FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename
\gexec
SQL

envfile="${file%.dump.age}.env.age"
if [ -r "$envfile" ]; then
  if age -d -i "$key" "$envfile" | grep -q '^SERVER_PEPPER=.'; then
    echo "Secrets ($(basename "$envfile")) : déchiffrés, SERVER_PEPPER présent."
  else
    die "$(basename "$envfile") ne contient pas SERVER_PEPPER"
  fi
else
  echo "ATTENTION : $(basename "$envfile") absent. Sans SERVER_PEPPER, cette base ne retrouve aucun compte." >&2
fi
