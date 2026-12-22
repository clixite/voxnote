#!/usr/bin/env bash
#
# Mise à jour de VoxNote sur le VPS.
#
#   sudo bash /opt/voxnote/scripts/vps-deploy.sh
#
# Récupère la branche, installe, construit, redémarre. Quelques secondes
# d'indisponibilité, ce qui est acceptable pour cet usage.

set -euo pipefail

APP_DIR="/opt/voxnote"
APP_USER="voxnote"
BRANCH="${VOXNOTE_BRANCH:-claude/voxnote-kit-setup-3eujge}"

log() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

[[ $EUID -eq 0 ]] || { echo "À lancer en root (sudo)." >&2; exit 1; }
[[ -d "$APP_DIR/.git" ]] || { echo "Dépôt absent dans $APP_DIR. Lance d'abord vps-install.sh puis clone le dépôt." >&2; exit 1; }

log "Récupération de $BRANCH"
sudo -u "$APP_USER" env GIT_SSH=/etc/voxnote/gitssh git -C "$APP_DIR" fetch --depth 1 origin "$BRANCH"
sudo -u "$APP_USER" git -C "$APP_DIR" reset --hard "origin/$BRANCH"

log "Dépendances"
sudo -u "$APP_USER" env -C "$APP_DIR" pnpm install --frozen-lockfile --prod=false

log "Construction"
# Les variables sont nécessaires au build comme à l'exécution.
sudo -u "$APP_USER" env -C "$APP_DIR" bash -c 'set -a; . /etc/voxnote/voxnote.env; set +a; pnpm build'

log "Redémarrage"
systemctl restart voxnote
sleep 3
systemctl --no-pager --lines=15 status voxnote || true

log "Vérification"
# On interroge le service directement : si Caddy est mal configuré, on veut
# le savoir séparément plutôt que de confondre les deux pannes.
if curl -fsS -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:${PORT:-3000}/login"; then
  echo "Le service répond en local."
else
  echo "Le service ne répond pas. Regarde : journalctl -u voxnote -n 50 --no-pager" >&2
  exit 1
fi
