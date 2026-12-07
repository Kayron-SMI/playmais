#!/usr/bin/env bash
# Instala o timer do systemd que verifica o GitHub a cada 2 minutos.
# Uso: sudo bash deploy/install-auto-update.sh [branch]
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BRANCH="${1:-main}"
RUN_USER="${SUDO_USER:-root}"

cat >/etc/systemd/system/playplus-update.service <<EOF
[Unit]
Description=Play+ - atualizar a partir do GitHub
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=oneshot
User=${RUN_USER}
Environment=REPO_DIR=${REPO_DIR}
Environment=BRANCH=${BRANCH}
EnvironmentFile=-${REPO_DIR}/.env
ExecStart=/usr/bin/env bash ${REPO_DIR}/deploy/auto-update.sh
EOF

cat >/etc/systemd/system/playplus-update.timer <<EOF
[Unit]
Description=Play+ - verificar atualizações no GitHub a cada 2 minutos

[Timer]
OnBootSec=2min
OnUnitActiveSec=2min
RandomizedDelaySec=20s
Persistent=true

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now playplus-update.timer
echo "Pronto. Acompanhe com:  journalctl -u playplus-update.service -f"
