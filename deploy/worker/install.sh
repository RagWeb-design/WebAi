#!/usr/bin/env bash
# Installation du worker WebAI (Chromium) sur un serveur Ubuntu 22.04 / 24.04 ou Debian 12, en x86_64 OU arm64.
# À lancer UNE fois, en root, sur le serveur :   sudo bash deploy/worker/install.sh
#   --no-secret   prépare tout sans demander DATABASE_URL (premier démarrage automatique, cloud-init) ; le worker démarre quand worker.env existe.
# Le secret DATABASE_URL est saisi sans écho, écrit dans deploy/worker/worker.env (droits 600), jamais affiché ni envoyé ailleurs.
set -euo pipefail

REPO_URL="https://github.com/RagWeb-design/WebAi.git"
BRANCH="deployment/vercel-production"
DIR="/opt/webai"
COMPOSE="$DIR/deploy/worker/docker-compose.yml"
ENV_FILE="$DIR/deploy/worker/worker.env"
ASK_SECRET=1
[[ "${1:-}" == "--no-secret" ]] && ASK_SECRET=0

log() { printf '\n== %s\n' "$*"; }
die() { printf 'ERREUR : %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "à lancer en root (sudo)."
. /etc/os-release
case "${ID}:${VERSION_ID}" in
  ubuntu:22.04|ubuntu:24.04|debian:12) ;;
  *) die "système non pris en charge (${ID} ${VERSION_ID}) : Ubuntu 22.04/24.04 ou Debian 12." ;;
esac
case "$(uname -m)" in
  x86_64|aarch64) ;;
  *) die "architecture non prise en charge : $(uname -m) (x86_64 ou arm64 attendu)." ;;
esac
log "Système ${PRETTY_NAME}, architecture $(uname -m), $(awk '/MemTotal/ {printf "%.1f", $2/1048576}' /proc/meminfo) Go de mémoire"
MEM_KB=$(awk '/MemTotal/ {print $2}' /proc/meminfo)
(( MEM_KB >= 3500000 )) || echo "ATTENTION : moins de 4 Go de mémoire ; Chromium peut être tué. Un fichier d'échange sera ajouté."

log "Paquets de base"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ca-certificates curl gnupg git ufw unattended-upgrades

log "Docker (dépôt officiel)"
if ! command -v docker >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL "https://download.docker.com/linux/${ID}/gpg" -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/${ID} ${VERSION_CODENAME} stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -y
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
systemctl enable --now docker

log "Pare-feu : aucune connexion entrante sauf SSH (la sonde du worker n'est pas publiée)"
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw --force enable

log "Fichier d'échange (Chromium consomme par rafales)"
if [[ $(swapon --show --noheadings | wc -l) -eq 0 ]]; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

log "Mises à jour de sécurité automatiques"
dpkg-reconfigure -f noninteractive unattended-upgrades || true

log "Code du worker (branche ${BRANCH})"
if [[ -d "$DIR/.git" ]]; then
  git -C "$DIR" fetch --depth 1 origin "$BRANCH" && git -C "$DIR" checkout -q "$BRANCH" && git -C "$DIR" reset -q --hard "origin/$BRANCH"
else
  git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$DIR"
fi

if [[ ! -f "$ENV_FILE" && $ASK_SECRET -eq 1 ]]; then
  log "Configuration (saisie sans écho ; rien n'est affiché)"
  read -rsp "DATABASE_URL (chaîne du pooler Supabase pour app_web) : " DB_URL; echo
  [[ "$DB_URL" =~ ^postgres(ql)?://app_web\.[^:@/]+:[^@]+@[^/]+:6543/postgres$ ]] || die "format attendu : postgresql://app_web.<réf>:<mot de passe>@<hôte du pooler>:6543/postgres (jamais le rôle postgres)."
  read -rp "HEARTBEAT_URL (https, facultatif, Entrée pour ignorer) : " HB_URL
  umask 077
  { printf 'DATABASE_URL=%s\n' "$DB_URL"; [[ -n "$HB_URL" ]] && printf 'HEARTBEAT_URL=%s\n' "$HB_URL"; true; } > "$ENV_FILE"
  chmod 600 "$ENV_FILE"; unset DB_URL HB_URL
fi

log "Démarrage automatique au boot"
cat > /etc/systemd/system/webai-worker.service <<UNIT
[Unit]
Description=WebAI worker (Chromium)
Requires=docker.service
After=docker.service network-online.target
ConditionPathExists=$ENV_FILE

[Service]
Type=oneshot
RemainAfterExit=yes
WorkingDirectory=$DIR
ExecStart=/usr/bin/docker compose -f $COMPOSE up -d --build
ExecStop=/usr/bin/docker compose -f $COMPOSE stop

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable webai-worker.service

if [[ -f "$ENV_FILE" ]]; then
  log "Construction et démarrage (quelques minutes la première fois)"
  systemctl start webai-worker.service
  for i in $(seq 1 60); do
    state=$(docker inspect --format '{{.State.Health.Status}}' "$(docker compose -f "$COMPOSE" ps -q worker)" 2>/dev/null || echo starting)
    [[ "$state" == "healthy" ]] && break
    sleep 5
  done
  echo "État du worker : ${state:-inconnu}"
else
  echo "worker.env absent : créez-le (DATABASE_URL=…, droits 600) puis : sudo systemctl start webai-worker"
fi

cat <<EOT

Terminé. Commandes utiles :
  journaux : docker compose -f $COMPOSE logs -f
  état     : docker compose -f $COMPOSE ps
  file     : docker compose -f $COMPOSE exec worker npx tsx scripts/worker-status.ts
  mise à jour : sudo bash $DIR/deploy/worker/update.sh
EOT
