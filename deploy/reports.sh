#!/bin/bash
# ROPE — lecture et suivi des signalements (modération).
#
# Apple demande de traiter les signalements rapidement (règle 1.2 de l'App
# Store). À lancer chaque jour, depuis le Mac :
#   ssh -i ~/.ssh/rope_upcloud rope@<IP> ROPE/deploy/reports.sh
#
#   reports.sh                  signalements à traiter, du plus ancien au plus récent
#   reports.sh tous             les 50 derniers, traités compris
#   reports.sh traiter <id>     marque un signalement comme traité (8 premiers caractères de l'id)
#
# Le serveur ne voit jamais le contenu des messages : un signalement donne le
# motif, les précisions écrites par son auteur et les comptes concernés
# (identifiant interne et 4 derniers chiffres du numéro).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${ROPE_ENV_FILE:-$ROOT/.env.production}"

die() { echo "Signalements : $*" >&2; exit 1; }
[ -r "$ENV_FILE" ] || die "$ENV_FILE introuvable"

psql_rope() {
  docker compose --env-file "$ENV_FILE" -f "$ROOT/docker-compose.prod.yml" \
    exec -T postgres psql -U rope_user -d rope_db -v ON_ERROR_STOP=1 -q "$@"
}

# $1 : filtre SQL fixe (jamais une saisie), $2 : ordre, $3 : limite
liste() {
  psql_rope -P pager=off -P footer=off -P expanded=on -P null=— <<SQL
SELECT left(r.id::text, 8) AS "signalement",
       to_char(r.created_at AT TIME ZONE 'Europe/Brussels', 'DD/MM/YYYY HH24:MI')
         || ' (il y a ' || CASE WHEN now() - r.created_at < interval '1 hour'
                                THEN extract(minute FROM now() - r.created_at)::int || ' min'
                                ELSE floor(extract(epoch FROM now() - r.created_at) / 3600)::int || ' h' END
         || ')' AS "reçu",
       CASE r.reason WHEN 'harassment' THEN 'harcèlement' WHEN 'spam' THEN 'spam'
                     WHEN 'illegal' THEN 'contenu illégal' ELSE 'autre' END AS "motif",
       r.details AS "précisions",
       CASE WHEN visé.id IS NULL OR visé.deleted_at IS NOT NULL THEN 'compte supprimé'
            ELSE '…' || visé.phone_last4 || '  (' || visé.id || ')' END AS "compte signalé",
       -- Un auteur qui a supprimé son compte devient anonyme (reporter_id NULL) :
       -- chacun de ses signalements compte alors pour un auteur.
       (SELECT count(*) || ' signalement(s), par ' ||
               (count(DISTINCT x.reporter_id) + count(*) FILTER (WHERE x.reporter_id IS NULL))
               || ' auteur(s)'
        FROM reports x WHERE x.reported_id = r.reported_id) AS "contre ce compte",
       CASE WHEN auteur.id IS NULL OR auteur.deleted_at IS NOT NULL THEN 'compte supprimé'
            ELSE '…' || auteur.phone_last4 END AS "auteur",
       CASE WHEN EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id = r.reporter_id AND b.blocked_id = r.reported_id)
            THEN 'oui' ELSE 'non' END AS "bloqué par l'auteur",
       to_char(r.handled_at AT TIME ZONE 'Europe/Brussels', 'DD/MM/YYYY HH24:MI') AS "traité le"
FROM reports r
LEFT JOIN users visé ON visé.id = r.reported_id
LEFT JOIN users auteur ON auteur.id = r.reporter_id
WHERE $1
ORDER BY r.created_at $2
LIMIT $3;
SQL
}

case "${1:-}" in
  "")
    resume=$(psql_rope -At -F ' ' -c "SELECT count(*),
      coalesce(floor(extract(epoch FROM now() - min(created_at)) / 60)::int, 0)
      FROM reports WHERE handled_at IS NULL")
    n=${resume% *}; minutes=${resume#* }
    if [ "$n" = 0 ]; then echo "Aucun signalement à traiter."; exit 0; fi
    if [ "$minutes" -lt 60 ]; then age="$minutes min"; else age="$((minutes / 60)) h"; fi
    echo "$n signalement(s) à traiter, le plus ancien reçu il y a $age."
    if [ "$minutes" -ge 1440 ]; then echo "ATTENTION : au moins un signalement attend depuis plus de 24 h."; fi
    echo
    liste "r.handled_at IS NULL" ASC 200
    echo
    echo "Une fois traité : reports.sh traiter <signalement>"
    ;;
  tous)
    liste "TRUE" DESC 50
    ;;
  traiter)
    id="${2:-}"
    motif='^[0-9a-f]{8}[0-9a-f-]{0,28}$'
    [[ "$id" =~ $motif ]] || die "usage : reports.sh traiter <les 8 premiers caractères du signalement>"
    trouves=$(psql_rope -At -v prefixe="$id" <<'SQL'
SELECT count(*) FROM reports WHERE id::text LIKE :'prefixe' || '%';
SQL
)
    [ "$trouves" = 0 ] && die "aucun signalement ne commence par $id"
    [ "$trouves" -gt 1 ] && die "$trouves signalements commencent par $id : donner plus de caractères"
    fait=$(psql_rope -At -v prefixe="$id" <<'SQL'
UPDATE reports SET handled_at = now()
WHERE id::text LIKE :'prefixe' || '%' AND handled_at IS NULL
RETURNING left(id::text, 8);
SQL
)
    if [ -n "$fait" ]; then echo "Signalement $fait marqué comme traité."; else echo "Signalement $id déjà traité."; fi
    ;;
  *)
    die "commande inconnue « $1 » (rien, tous, ou traiter <id>)"
    ;;
esac
