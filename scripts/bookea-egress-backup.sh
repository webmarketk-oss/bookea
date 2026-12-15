#!/bin/sh
# Sauvegarde des conversations, du mode de lecture et des réglages de centres.
# Ne pas lancer tant que la sauvegarde de production n'est pas demandée.
# Ne pas afficher DATABASE_URL, et ne pas écrire le fichier dans le dépôt.
set -eu

if [ -z "${DATABASE_URL:-}" ]; then
  echo "DATABASE_URL manquant. Ne collez pas la chaîne dans le dépôt." >&2
  exit 1
fi

dest=${1:-}
if [ -z "$dest" ]; then
  echo "Indiquez un dossier de sauvegarde hors du dépôt." >&2
  exit 1
fi

repo=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
case "$dest" in
  "$repo"|"$repo"/*)
    echo "Le dossier de sauvegarde doit être hors du dépôt." >&2
    exit 1
    ;;
esac

mkdir -p "$dest"
stamp=$(date -u +%Y%m%dT%H%M%SZ)
file="$dest/bookea-seya-$stamp.dump"

pg_dump --data-only --format=custom \
  --table=public.seya_conversations \
  --table=public.seya_conversation_backfills \
  --table=public.centers \
  --file="$file" \
  --dbname="$DATABASE_URL"

echo "Sauvegarde écrite hors du dépôt."
