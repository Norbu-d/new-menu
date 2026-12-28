#!/usr/bin/env bash
# Encrypted, off-site backup of a hosted Postgres (Neon). Run it every night from anywhere except the
# web service itself: .github/workflows/backup-neon.yml does it, or cron on any Linux box / Git Bash.
#
#   ENV_FILE=.env.backup ops/backup-neon.sh [label]
#
#  1. pg_dump -Fc streamed straight into age/gpg: plaintext never touches the disk.
#  2. A row-count manifest is taken from the SAME database snapshot as the dump, so orders arriving
#     during the backup cannot make the two disagree (ops/restore-test.sh compares them).
#  3. Both are copied off this machine with rclone. Fails unless BACKUP_REMOTE is set
#     (override: BACKUP_ALLOW_LOCAL_ONLY=1).
#  4. Local copies older than RETENTION_DAYS are deleted (remote retention: the bucket's lifecycle).
#
# Needs DIRECT_DATABASE_URL: the owner role, "pooled" switched OFF in Neon. The password goes to the
# Postgres tools through the environment, never on a command line or in the output.
# pg_dump must be at least the server's version; point PG_BIN at a newer one if needed.
set -euo pipefail
umask 077

cd "$(dirname "$0")/.."
ENV_FILE="${ENV_FILE:-.env.backup}"
if [[ -f "$ENV_FILE" ]]; then set -a; . "$ENV_FILE"; set +a; fi

BACKUP_DIR="${BACKUP_DIR:-$HOME/qrmenu-backups}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
LABEL="${1:-nightly}"
PG_DUMP="${PG_BIN:+$PG_BIN/}pg_dump"
PSQL="${PG_BIN:+$PG_BIN/}psql"

PART=""
ping() { [[ -n "${BACKUP_PING_URL:-}" ]] && curl -fsS -m 10 "$BACKUP_PING_URL$1" >/dev/null || true; }
fail() { trap - ERR; echo "backup: $*" >&2; [[ -n "$PART" ]] && rm -f "$PART"; ping /fail; exit 1; }
trap 'fail "aborted at line $LINENO"' ERR

[[ "$LABEL" =~ ^[A-Za-z0-9_-]+$ ]] || fail "label may only hold letters, digits, - and _"
if [[ -n "${AGE_RECIPIENT:-}" ]]; then
  command -v age >/dev/null || fail "age not installed"
  ENCRYPT=(age -r "$AGE_RECIPIENT"); EXT=age
elif [[ -n "${GPG_RECIPIENT:-}" ]]; then
  ENCRYPT=(gpg --batch --yes --trust-model always --encrypt -r "$GPG_RECIPIENT"); EXT=gpg
else
  fail "set AGE_RECIPIENT or GPG_RECIPIENT: backups are never written unencrypted"
fi
if [[ -n "${BACKUP_REMOTE:-}" ]]; then
  command -v rclone >/dev/null || fail "rclone not installed"
elif [[ "${BACKUP_ALLOW_LOCAL_ONLY:-0}" != "1" ]]; then
  fail "BACKUP_REMOTE is not set: refusing to keep backups only on this machine"
fi
command -v "$PG_DUMP" >/dev/null || fail "pg_dump not found: install the Postgres client tools or set PG_BIN"

# Connection string -> PG* variables. Prisma's own options (schema, connection_limit...) are dropped:
# the Postgres tools do not know them.
URL="${DIRECT_DATABASE_URL:-}"
[[ "$URL" =~ ^postgres(ql)?://([^:/@]+):([^@]*)@([^:/?@]+)(:([0-9]+))?/([^?]+)(\?(.*))?$ ]] || fail "DIRECT_DATABASE_URL is missing or is not a postgresql:// address"
decode() { printf '%b' "${1//%/\\x}"; }
PGUSER="$(decode "${BASH_REMATCH[2]}")"; PGPASSWORD="$(decode "${BASH_REMATCH[3]}")"
PGHOST="${BASH_REMATCH[4]}"; PGPORT="${BASH_REMATCH[6]:-5432}"; PGDATABASE="$(decode "${BASH_REMATCH[7]}")"
QUERY="&${BASH_REMATCH[9]:-}"
[[ "$PGHOST" == *-pooler* ]] && fail "that is Neon's pooled address: switch \"pooled\" OFF and copy the direct one"
if [[ "$QUERY" =~ \&sslmode=([a-z-]+) ]]; then PGSSLMODE="${BASH_REMATCH[1]}"
elif [[ "$PGHOST" == localhost || "$PGHOST" == 127.0.0.1 ]]; then PGSSLMODE=prefer
else PGSSLMODE=require; fi
export PGUSER PGPASSWORD PGHOST PGPORT PGDATABASE PGSSLMODE PGCONNECT_TIMEOUT=60 PGCLIENTENCODING=UTF8
unset URL DIRECT_DATABASE_URL

# The dump tool's major version goes into the file name: restore-test.sh needs one at least as new.
DUMP_MAJOR="$("$PG_DUMP" --version | sed -E 's/^[^0-9]*([0-9]+).*/\1/')"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BASE="$BACKUP_DIR/qrmenu-$STAMP-neon-$LABEL-pg$DUMP_MAJOR"
DUMP="$BASE.dump.$EXT"
MANIFEST="$BASE.counts.tsv"
mkdir -p "$BACKUP_DIR"

# One transaction stays open for the whole backup and lends its snapshot to pg_dump. row_security=off
# makes a role that cannot see every shop fail loudly instead of counting (and dumping) zero rows.
coproc SNAP { "$PSQL" -X -qAt -F $'\t' -v ON_ERROR_STOP=1 2>&1; }
SNAP_JOB="$SNAP_PID"
exec 7<&"${SNAP[0]}" 8>&"${SNAP[1]}" # own copies: bash closes its pair the moment psql exits
cat >&8 <<'SQL'
SET idle_in_transaction_session_timeout = 0; SET statement_timeout = 0; SET row_security = off;
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT 'snapshot=' || pg_export_snapshot();
SQL
IFS= read -r -t 120 -u 7 LINE || fail "could not connect to the database"
LINE="${LINE%$'\r'}"
[[ "$LINE" == snapshot=* ]] || fail "database said: $LINE"

# 1. Dump -> encrypt (stream). pipefail makes a pg_dump failure fail the whole pipeline.
PART="$DUMP.part"
"$PG_DUMP" -Fc --no-owner --snapshot="${LINE#snapshot=}" | "${ENCRYPT[@]}" > "$PART"
[[ -s "$PART" ]] || fail "empty dump"

# 2. Manifest: exact row count per table in the public schema (not secret: counts only).
cat >&8 <<'SQL'
SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1]::text
  FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name COLLATE "C";
SELECT 'done';
\q
SQL
: > "$MANIFEST.part"
COMPLETE=0
while IFS= read -r -t 300 -u 7 LINE; do
  LINE="${LINE%$'\r'}"
  if [[ "$LINE" == done ]]; then COMPLETE=1; break; fi
  [[ "$LINE" =~ ^[^[:space:]]+$'\t'[0-9]+$ ]] || { rm -f "$MANIFEST.part"; fail "counting rows failed: $LINE"; }
  printf '%s\n' "$LINE" >> "$MANIFEST.part"
done
wait "$SNAP_JOB" 2>/dev/null || true
if [[ "$COMPLETE" != 1 || ! -s "$MANIFEST.part" ]]; then rm -f "$MANIFEST.part"; fail "the row counts are incomplete"; fi
mv "$MANIFEST.part" "$MANIFEST"
mv "$PART" "$DUMP"; PART=""

# 3. Off this machine.
if [[ -n "${BACKUP_REMOTE:-}" ]]; then
  rclone copy --no-traverse "$DUMP" "$BACKUP_REMOTE/"
  rclone copy --no-traverse "$MANIFEST" "$BACKUP_REMOTE/"
fi

# 4. Local retention.
find "$BACKUP_DIR" -maxdepth 1 -name 'qrmenu-*-neon-*' -type f -mtime +"$RETENTION_DAYS" -delete

trap - ERR
ping ""
echo "backup ok: $(basename "$DUMP") ($(du -h "$DUMP" | cut -f1), $(wc -l < "$MANIFEST" | tr -d ' ') tables)"
