#!/usr/bin/env bash
# Release: build -> BACKUP -> migrate -> restart. The dump runs before every migration (forward-only
# migrations: the dump IS the rollback). First deploy on an empty server skips the dump.
#
#   ops/deploy.sh
set -euo pipefail
cd "$(dirname "$0")/.."
ENV_FILE="${ENV_FILE:-.env.production}"
[[ -f "$ENV_FILE" ]] || { echo "missing $ENV_FILE (copy .env.production.example)" >&2; exit 1; }
COMPOSE=(docker compose --env-file "$ENV_FILE" -f docker-compose.yml)

echo "== build"
"${COMPOSE[@]}" build app

echo "== database up"
"${COMPOSE[@]}" up -d --wait db

HAS_SCHEMA="$("${COMPOSE[@]}" exec -T db psql -U qrmenu -d qrmenu -Atc "SELECT to_regclass('public._prisma_migrations') IS NOT NULL")"
if [[ "$HAS_SCHEMA" == "t" ]]; then
  echo "== backup before migrating"
  ops/backup.sh pre-deploy
else
  echo "== empty database: first deploy, no backup needed"
fi

echo "== migrate"
"${COMPOSE[@]}" --profile ops run --rm migrate

echo "== start"
"${COMPOSE[@]}" up -d --wait app caddy
"${COMPOSE[@]}" ps
echo "deploy ok"
