#!/usr/bin/env bash
# Restore drill: proves a backup actually restores. Run monthly, and after any change to backup.sh.
#
#   ops/restore-test.sh /var/backups/qrmenu/qrmenu-20261211T031500Z-nightly.dump.age
#
# Works on files from ops/backup.sh and ops/backup-neon.sh.
#
# Decrypts (age: AGE_IDENTITY=path to the private key, kept OFF the VPS; gpg: your keyring),
# restores into a throwaway Postgres container (the version in the file name, "-pg17", else 16;
# override with RESTORE_IMAGE), and compares every table's row count with the
# manifest written at backup time. Never touches the live database.
#
# Without Docker: RESTORE_PG_BIN=<folder with initdb and pg_ctl> uses a throwaway local server instead,
# in a temporary folder, on this computer only. Its version must be at least the one in the file name.
set -euo pipefail
umask 077

DUMP="${1:?usage: restore-test.sh <file.dump.age|file.dump.gpg>}"
MANIFEST="${DUMP%.dump.*}.counts.tsv"
[[ -f "$DUMP" ]] || { echo "no such file: $DUMP" >&2; exit 1; }
[[ -f "$MANIFEST" ]] || { echo "manifest missing: $MANIFEST" >&2; exit 1; }

PG_MAJOR=16
if [[ "$(basename "$DUMP")" =~ -pg([0-9]+)\.dump\. ]]; then PG_MAJOR="${BASH_REMATCH[1]}"; fi
IMAGE="${RESTORE_IMAGE:-postgres:$PG_MAJOR}"

NAME="qrmenu-restore-test-$$"
WORK="$(mktemp -d)"
LOCAL="${RESTORE_PG_BIN:-}"
cleanup() {
  if [[ -n "$LOCAL" ]]; then "$LOCAL/pg_ctl" -D "$WORK/pg" -m immediate -w stop >/dev/null 2>&1 || true
  else docker rm -f "$NAME" >/dev/null 2>&1 || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT

case "$DUMP" in
  *.age) age -d -i "${AGE_IDENTITY:?set AGE_IDENTITY to the age private key file}" < "$DUMP" > "$WORK/db.dump" ;;
  *.gpg) gpg --batch --quiet --decrypt < "$DUMP" > "$WORK/db.dump" ;;
  *) echo "unknown extension: $DUMP" >&2; exit 1 ;;
esac

if [[ -n "$LOCAL" ]]; then
  PORT="${RESTORE_PORT:-5599}"
  printf scratch > "$WORK/pw"
  "$LOCAL/initdb" -D "$WORK/pg" -U postgres -A scram-sha-256 --pwfile="$WORK/pw" -E UTF8 --locale=C >/dev/null
  "$LOCAL/pg_ctl" -D "$WORK/pg" -o "-p $PORT -c listen_addresses=127.0.0.1" -l "$WORK/pg.log" -w start >/dev/null
  export PGPASSWORD=scratch PGCLIENTENCODING=UTF8
  CONN=(-X -h 127.0.0.1 -p "$PORT" -U postgres)
  "$LOCAL/psql" "${CONN[@]}" -d postgres -qc "CREATE DATABASE restore"
  PSQL=("$LOCAL/psql" "${CONN[@]}" -d restore -v ON_ERROR_STOP=1)
  RESTORE=("$LOCAL/pg_restore" "${CONN[@]:1}" -d restore)
else
  docker run -d --name "$NAME" -e POSTGRES_PASSWORD=scratch -e POSTGRES_DB=restore "$IMAGE" >/dev/null
  # Wait on TCP, not the socket: the image's init phase runs a temporary socket-only server that reports
  # "ready" and is then restarted; connecting to it races the restart.
  READY=0
  for _ in $(seq 1 90); do
    if docker exec "$NAME" pg_isready -h 127.0.0.1 -U postgres -d restore >/dev/null 2>&1; then READY=1; break; fi
    sleep 1
  done
  [[ "$READY" == 1 ]] || { echo "scratch postgres did not start" >&2; exit 1; }
  PSQL=(docker exec -i "$NAME" psql -h 127.0.0.1 -U postgres -d restore -v ON_ERROR_STOP=1)
  RESTORE=(docker exec -i "$NAME" pg_restore -h 127.0.0.1 -U postgres -d restore)
fi
# Roles a dump may name. All but the first exist on a Neon server (neon_auth only with Neon Auth switched on).
for r in qrmenu_app neondb_owner neon_auth neon_superuser cloud_admin; do "${PSQL[@]}" -qc "CREATE ROLE $r NOLOGIN" >/dev/null; done

"${RESTORE[@]}" --no-owner --exit-on-error < "$WORK/db.dump"

"${PSQL[@]}" -At -F $'\t' -c "
  SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1]::text
  FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name COLLATE \"C\"" | tr -d '\r' > "$WORK/restored.tsv"

LC_ALL=C sort "$MANIFEST" > "$WORK/expected.tsv"
LC_ALL=C sort -o "$WORK/restored.tsv" "$WORK/restored.tsv"
if diff -u "$WORK/expected.tsv" "$WORK/restored.tsv"; then
  echo "restore ok: $(wc -l < "$MANIFEST" | tr -d ' ') tables, counts match ($(basename "$DUMP"))"
else
  echo "RESTORE MISMATCH: row counts differ from the manifest" >&2
  exit 1
fi
