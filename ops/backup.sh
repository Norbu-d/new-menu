#!/usr/bin/env bash
# Nightly encrypted, off-box Postgres backup.  Cron:  15 3 * * *  /srv/qrmenu/ops/backup.sh
#
#  1. pg_dump -Fc inside the db container, streamed straight into age/gpg: plaintext never touches disk.
#  2. A row-count manifest is written next to it (used by restore-test.sh to prove the dump is whole).
#  3. Both are pushed OFF the VPS with rclone. A backup that only lives on the server it protects is
#     not a backup: the script FAILS unless BACKUP_REMOTE is set (override: BACKUP_ALLOW_LOCAL_ONLY=1).
#  4. Local copies older than RETENTION_DAYS are deleted (remote retention: use the bucket's lifecycle).
set -euo pipefail
umask 077

cd "$(dirname "$0")/.."
ENV_FILE="${ENV_FILE:-.env.production}"
if [[ -f "$ENV_FILE" ]]; then set -a; . "$ENV_FILE"; set +a; fi

BACKUP_DIR="${BACKUP_DIR:-/var/backups/qrmenu}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
COMPOSE=(docker compose --env-file "$ENV_FILE" -f docker-compose.yml)
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
LABEL="${1:-nightly}"
BASE="$BACKUP_DIR/qrmenu-$STAMP-$LABEL"

ping() { [[ -n "${BACKUP_PING_URL:-}" ]] && curl -fsS -m 10 "$BACKUP_PING_URL$1" >/dev/null || true; }
fail() { echo "backup: $*" >&2; rm -f "${DUMP:-/nonexistent}.part"; ping /fail; exit 1; }
trap 'fail "aborted at line $LINENO"' ERR

if [[ -n "${AGE_RECIPIENT:-}" ]]; then
  command -v age >/dev/null || fail "age not installed"
  ENCRYPT=(age -r "$AGE_RECIPIENT"); EXT=age
elif [[ -n "${GPG_RECIPIENT:-}" ]]; then
  ENCRYPT=(gpg --batch --yes --trust-model always --encrypt -r "$GPG_RECIPIENT"); EXT=gpg
else
  fail "set AGE_RECIPIENT or GPG_RECIPIENT: backups are never written unencrypted"
fi
if [[ -z "${BACKUP_REMOTE:-}" && "${BACKUP_ALLOW_LOCAL_ONLY:-0}" != "1" ]]; then
  fail "BACKUP_REMOTE is not set: refusing to keep backups only on this server"
fi

mkdir -p "$BACKUP_DIR"
DUMP="$BASE.dump.$EXT"
MANIFEST="$BASE.counts.tsv"

# 1. Dump -> encrypt (stream). pipefail makes a pg_dump failure fail the whole pipeline.
"${COMPOSE[@]}" exec -T db pg_dump -U qrmenu -d qrmenu -Fc --no-owner | "${ENCRYPT[@]}" > "$DUMP.part"
mv "$DUMP.part" "$DUMP"
[[ -s "$DUMP" ]] || fail "empty dump"

# 2. Manifest: exact row count per table in the public schema (not secret: counts only).
"${COMPOSE[@]}" exec -T db psql -U qrmenu -d qrmenu -At -F $'\t' -c "
  SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1]::text
  FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1" > "$MANIFEST"
[[ -s "$MANIFEST" ]] || fail "empty manifest"

# 3. Off-box.
if [[ -n "${BACKUP_REMOTE:-}" ]]; then
  command -v rclone >/dev/null || fail "rclone not installed"
  rclone copy --no-traverse "$DUMP" "$BACKUP_REMOTE/"
  rclone copy --no-traverse "$MANIFEST" "$BACKUP_REMOTE/"
fi

# 4. Local retention.
find "$BACKUP_DIR" -maxdepth 1 -name 'qrmenu-*' -type f -mtime +"$RETENTION_DAYS" -delete

trap - ERR
ping ""
echo "backup ok: $(basename "$DUMP") ($(du -h "$DUMP" | cut -f1))"
