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
apt-get install -y -qq curl ca-certificates gnupg git postgresql postgresql-contrib iproute2

log "Node.js 22"
if ! command -v node >/dev/null || [[ "$(node -v)" != v22* ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -qq nodejs
fi
corepack enable
corepack prepare pnpm@10 --activate

log "Vérification des ports 80 et 443"
# Ce serveur héberge déjà Nginx Proxy Manager. Installer un second serveur web
# sur les mêmes ports casserait les sites existants : on ne touche à rien et on
# se contente d'écouter en local, derrière le proxy déjà en place.
if ss -lntp 2>/dev/null | grep -qE ':(80|443)\b'; then
  echo "   Un service occupe déjà 80/443 (Nginx Proxy Manager, sans doute)."
  echo "   VoxNote écoutera uniquement sur 127.0.0.1:$PORT."
  echo "   Le routage se configure dans Nginx Proxy Manager (voir docs/DEPLOIEMENT-VPS.md)."
  REVERSE_PROXY="existant"
else
  echo "   Rien n'écoute sur 80/443 : il faudra un proxy inverse."
  echo "   Configure-le vers 127.0.0.1:$PORT, avec un certificat pour $DOMAIN."
  REVERSE_PROXY="absent"
fi

log "Utilisateur et dossiers"
id -u "$APP_USER" >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"
mkdir -p "$APP_DIR" "$DATA_DIR/audio" /etc/voxnote
chown -R "$APP_USER:$APP_USER" "$APP_DIR" "$DATA_DIR"
chmod 750 "$DATA_DIR" "$DATA_DIR/audio"

log "Clé de déploiement GitHub"
# Le dépôt est privé : le serveur a besoin d'une clé en lecture seule.
# Elle vit HORS de $APP_DIR : git refuse de cloner dans un dossier non vide,
# et la placer dans $APP_DIR rendait le tout premier clone impossible.
SSH_DIR="/etc/voxnote/ssh"
mkdir -p "$SSH_DIR"; chmod 700 "$SSH_DIR"
if [[ ! -f "$SSH_DIR/id_ed25519" ]]; then
  ssh-keygen -t ed25519 -N '' -C "voxnote-deploy@$DOMAIN" -f "$SSH_DIR/id_ed25519" >/dev/null
fi
ssh-keyscan -t ed25519 github.com > "$SSH_DIR/known_hosts" 2>/dev/null
chown -R "$APP_USER:$APP_USER" "$SSH_DIR"
# Pour que git trouve cette clé sans qu'elle soit dans le dossier du code.
cat > /etc/voxnote/gitssh <<EOF
#!/bin/sh
exec ssh -i $SSH_DIR/id_ed25519 -o UserKnownHostsFile=$SSH_DIR/known_hosts "\$@"
EOF
chmod 755 /etc/voxnote/gitssh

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
# Adresse d'écoute. 127.0.0.1 n'expose rien hors de la machine.
# SI Nginx Proxy Manager tourne dans Docker, il ne pourra PAS joindre
# 127.0.0.1, qui désigne alors son propre conteneur : mettre 172.17.0.1,
# adresse du VPS sur le réseau Docker, et garder le port 3000 fermé
# au pare-feu Infomaniak.
HOSTNAME=127.0.0.1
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
# -mtime +7 ne supprimerait qu'a partir de 8 jours pleins ; -mmin colle a la
# duree annoncee de 7 jours, celle qui figure sur la page de confidentialite.
ExecStart=/usr/bin/find $DATA_DIR/audio -type f -mmin +10080 -delete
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

systemctl daemon-reload
systemctl enable --now voxnote-purge.timer
# enable sans --now : le service ne peut pas démarrer avant le premier
# déploiement, mais il doit repartir au redémarrage du VPS.
systemctl enable voxnote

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

3. Dans Nginx Proxy Manager (https://83.228.219.33:81) :
   Proxy Hosts → Add Proxy Host
     Domain Names     : $DOMAIN
     Forward Hostname : 127.0.0.1
     Forward Port     : $PORT
     Websockets Support : activé
   Onglet SSL → Request a new SSL Certificate + Force SSL
   (sans HTTPS, le navigateur refuse l'accès au microphone)

   ATTENTION, deux points a verifier dans Nginx Proxy Manager :
   - S'il tourne dans Docker, « 127.0.0.1 » designe le conteneur, pas le VPS.
     Utilise alors l'IP du serveur sur le reseau Docker (souvent 172.17.0.1)
     ou host.docker.internal. Sinon le proxy ne joindra jamais l'application.
   - Sa limite de taille de requete doit accepter 25 Mo, sinon les segments
     audio seront refuses. Dans Advanced : client_max_body_size 26m;

4. Lance le premier déploiement :
   sudo bash $APP_DIR/scripts/vps-deploy.sh
   Si le code n'est pas encore là, clone d'abord — $APP_DIR doit être VIDE :
    sudo -u $APP_USER env GIT_SSH=/etc/voxnote/gitssh \\
      git clone -b $BRANCH $REPO $APP_DIR

Le service ne démarrera pas tant que APP_PASSWORD_HASH et
AUTH_SECRET ne sont pas renseignés : c'est voulu, aucun secret
n'a de valeur par défaut.
================================================================
EOF
