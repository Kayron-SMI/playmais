#!/usr/bin/env bash
# Play+ — atualização automática a partir do GitHub (para a VM Linux).
#
# Verifica se há commits novos no branch; se houver: baixa, reconstrói a imagem e
# reinicia o app. Se o build falhar ou o app não ficar saudável, volta para a versão anterior.
# O banco de dados e os vídeos ficam em volumes Docker e NÃO são afetados.
#
# Instalação (uma vez):  sudo bash deploy/install-auto-update.sh
# Execução manual:       bash deploy/auto-update.sh
set -euo pipefail

REPO_DIR="${REPO_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
BRANCH="${BRANCH:-main}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:${APP_PORT:-8080}/api/health}"
COMPOSE_ARGS="${COMPOSE_ARGS:-}"   # ex.: "--profile https"

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"; }

cd "$REPO_DIR"

# Evita duas execuções ao mesmo tempo
exec 9>"/tmp/playplus-update.lock"
flock -n 9 || { log "Outra atualização em andamento."; exit 0; }

git fetch --quiet origin "$BRANCH"
LOCAL=$(git rev-parse HEAD)
REMOTE=$(git rev-parse "origin/$BRANCH")
if [ "$LOCAL" = "$REMOTE" ]; then
  exit 0
fi

log "Nova versão encontrada: ${LOCAL:0:8} -> ${REMOTE:0:8}"
if ! git merge --ff-only --quiet "origin/$BRANCH"; then
  log "ERRO: há alterações locais no servidor que impedem a atualização (git status para ver)."
  exit 1
fi

rollback() {
  log "Revertendo para ${LOCAL:0:8}..."
  git reset --hard --quiet "$LOCAL"
  docker compose $COMPOSE_ARGS up -d --build --remove-orphans || true
}

# 1) Build da nova imagem. Se falhar, o container atual continua rodando intacto.
if ! docker compose $COMPOSE_ARGS build --pull app; then
  log "ERRO: build falhou. Mantendo a versão atual."
  git reset --hard --quiet "$LOCAL"
  exit 1
fi

# 2) Sobe a nova versão (migrações do banco rodam automaticamente na inicialização).
docker compose $COMPOSE_ARGS up -d --remove-orphans

# 3) Confere a saúde por até 2 minutos.
for i in $(seq 1 40); do
  if curl -fsS --max-time 3 "$HEALTH_URL" >/dev/null 2>&1; then
    log "Atualizado com sucesso para ${REMOTE:0:8} ($(git log -1 --pretty=%s))"
    docker image prune -f >/dev/null 2>&1 || true
    exit 0
  fi
  sleep 3
done

log "ERRO: a nova versão não respondeu ao health check."
rollback
exit 1
