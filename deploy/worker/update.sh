#!/usr/bin/env bash
# Met à jour le worker (dernier commit de la branche de travail), reconstruit l'image et redémarre sans perdre les tâches.
set -euo pipefail
DIR="/opt/webai"; BRANCH="deployment/vercel-production"
[[ $EUID -eq 0 ]] || { echo "à lancer en root (sudo)." >&2; exit 1; }
git -C "$DIR" fetch --depth 1 origin "$BRANCH"
git -C "$DIR" reset --hard "origin/$BRANCH"
docker compose -f "$DIR/deploy/worker/docker-compose.yml" up -d --build
docker image prune -f
docker compose -f "$DIR/deploy/worker/docker-compose.yml" ps
