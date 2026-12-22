#!/usr/bin/env bash
#
# Installation de VoxNote sur un VPS Ubuntu non managé.
# Cible : voxnote.clixite.cloud
#
# Idempotent : relancer ce script ne casse rien et ne régénère aucun secret.
#
#   sudo bash vps-install.sh
#
# Avant de lancer, vérifier que voxnote.clixite.cloud pointe bien vers ce
# serveur et que les ports 80 et 443 sont ouverts : sans cela Caddy ne peut
# pas obtenir de certificat, et sans HTTPS le micro ne fonctionne pas.

set -euo pipefail

DOMAIN="${VOXNOTE_DOMAIN:-voxnote.clixite.cloud}"
REPO="${VOXNOTE_REPO:-git@github.com:clixite/voxnote.git}"
BRANCH="${VOXNOTE_BRANCH:-claude/voxnote-kit-setup-3eujge}"
APP_DIR="/opt/voxnote"
DATA_DIR="/var/lib/voxnote"
ENV_FILE="/etc/voxnote/voxnote.env"
APP_USER="voxnote"
PORT="3000"

log() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

[[ $EUID -eq 0 ]] || { echo "À lancer en root (sudo)." >&2; exit 1; }

log "Paquets système"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates gnupg git postgresql postgresql-contrib debian-keyring debian-archive-keyring apt-transport-https

log "Node.js 22"
if ! command -v node >/dev/null || [[ "$(node -v)" != v22* ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -qq nodejs
fi
corepack enable
corepack prepare pnpm@10 --activate

log "Caddy"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
    | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
    | tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  apt-get update -qq
  apt-get install -y -qq caddy
fi

log "Utilisateur et dossiers"
id -u "$APP_USER" >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"
mkdir -p "$APP_DIR" "$DATA_DIR/audio" /etc/voxnote
chown -R "$APP_USER:$APP_USER" "$APP_DIR" "$DATA_DIR"
chmod 750 "$DATA_DIR" "$DATA_DIR/audio"

log "Clé de déploiement GitHub"
# Le dépôt est privé : le serveur a besoin d'une clé en lecture seule.
SSH_DIR="$APP_DIR/.ssh"
mkdir -p "$SSH_DIR"; chmod 700 "$SSH_DIR"
if [[ ! -f "$SSH_DIR/id_ed25519" ]]; then
  ssh-keygen -t ed25519 -N '' -C "voxnote-deploy@$DOMAIN" -f "$SSH_DIR/id_ed25519" >/dev/null
fi
ssh-keyscan -t ed25519 github.com > "$SSH_DIR/known_hosts" 2>/dev/null
chown -R "$APP_USER:$APP_USER" "$SSH_DIR"

log "PostgreSQL"
# Base et rôle dédiés, accessibles uniquement depuis le serveur lui-même.
DB_PASS_FILE="/etc/voxnote/.dbpass"
if [[ ! -f "$DB_PASS_FILE" ]]; then
  openssl rand -base64 24 | tr -d '\n' > "$DB_PASS_FILE"
  chmod 600 "$DB_PASS_FILE"
fi
DB_PASS="$(cat "$DB_PASS_FILE")"
sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='voxnote'" | grep -q 1 \
  || sudo -u postgres psql -qc "CREATE ROLE voxnote LOGIN PASSWORD '$DB_PASS'"
sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='voxnote'" | grep -q 1 \
  || sudo -u postgres createdb -O voxnote voxnote

log "Variables d'environnement"
# Les secrets ne sont jamais dans le dépôt. Générés ici une seule fois.
if [[ ! -f "$ENV_FILE" ]]; then
  cat > "$ENV_FILE" <<EOF
# Généré à l'installation. Ne jamais committer ce fichier.
NODE_ENV=production
PORT=$PORT
AUTH_SECRET=$(openssl rand -base64 32)
CRON_SECRET=$(openssl rand -base64 32)
DATABASE_URL=postgresql://voxnote:$DB_PASS@127.0.0.1:5432/voxnote
AUDIO_STORAGE=local
AUDIO_DIR=$DATA_DIR/audio
TRANSCRIBE_PROVIDER=groq

# À compléter à la main :
APP_PASSWORD_HASH=
GROQ_API_KEY=
EOF
  chmod 600 "$ENV_FILE"
  chown root:"$APP_USER" "$ENV_FILE"
  chmod 640 "$ENV_FILE"
fi

log "Service systemd"
cat > /etc/systemd/system/voxnote.service <<EOF
[Unit]
Description=VoxNote
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
Type=simple
User=$APP_USER
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=/usr/bin/pnpm start
Restart=always
RestartSec=5
# Durcissement : le service ne voit du disque que ce dont il a besoin.
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DATA_DIR $APP_DIR/.next

[Install]
WantedBy=multi-user.target
EOF

log "Purge quotidienne des audios de plus de 7 jours"
cat > /etc/systemd/system/voxnote-purge.service <<EOF
[Unit]
Description=VoxNote — purge des audios de plus de 7 jours

[Service]
Type=oneshot
User=$APP_USER
ExecStart=/usr/bin/find $DATA_DIR/audio -type f -mtime +7 -delete
EOF
cat > /etc/systemd/system/voxnote-purge.timer <<EOF
[Unit]
Description=VoxNote — purge quotidienne

[Timer]
OnCalendar=daily
Persistent=true

[Install]
WantedBy=timers.target
EOF

log "Caddy"
cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
	encode zstd gzip
	reverse_proxy 127.0.0.1:$PORT
}
EOF

systemctl daemon-reload
systemctl enable --now voxnote-purge.timer
systemctl reload caddy || systemctl restart caddy

cat <<EOF

================================================================
Installation terminée. Trois choses restent à faire à la main :

1. Ajoute cette clé de déploiement dans GitHub
   (dépôt clixite/voxnote → Settings → Deploy keys → Add,
    accès en lecture seule suffit) :

$(cat "$SSH_DIR/id_ed25519.pub")

2. Complète les deux valeurs manquantes dans $ENV_FILE :
   APP_PASSWORD_HASH=  (mot de passe d'accès, haché — voir README)
   GROQ_API_KEY=       (clé de transcription)

3. Lance le premier déploiement :
   sudo bash $APP_DIR/scripts/vps-deploy.sh
   (ou, si le code n'est pas encore là, clone-le d'abord :
    sudo -u $APP_USER git clone -b $BRANCH $REPO $APP_DIR)

Le service ne démarrera pas tant que APP_PASSWORD_HASH et
AUTH_SECRET ne sont pas renseignés : c'est voulu, aucun secret
n'a de valeur par défaut.
================================================================
EOF
