#!/usr/bin/env bash
# Backup do banco (pg_dump) e, opcionalmente, dos vídeos.
# Uso: bash deploy/backup.sh [--with-media]
# Sugestão de cron diário:  0 3 * * * cd /opt/playplus && bash deploy/backup.sh >> backups/backup.log 2>&1
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; [ -f .env ] && . ./.env; set +a

DEST="backups"
STAMP=$(date +%Y%m%d-%H%M%S)
mkdir -p "$DEST"

docker compose exec -T db pg_dump -U "${POSTGRES_USER:-playplus}" -d "${POSTGRES_DB:-playplus}" --format=custom \
  > "$DEST/db-$STAMP.dump"
echo "Banco salvo em $DEST/db-$STAMP.dump"

if [ "${1:-}" = "--with-media" ]; then
  docker run --rm -v playplus_appdata:/data:ro -v "$(pwd)/$DEST":/backup alpine \
    tar czf "/backup/media-$STAMP.tar.gz" -C /data media thumbs apk
  echo "Vídeos salvos em $DEST/media-$STAMP.tar.gz"
fi

# Mantém os 14 backups de banco mais recentes
ls -1t "$DEST"/db-*.dump 2>/dev/null | tail -n +15 | xargs -r rm -f
