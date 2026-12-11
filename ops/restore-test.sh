#!/usr/bin/env bash
# Restore drill: proves a backup actually restores. Run monthly, and after any change to backup.sh.
#
#   ops/restore-test.sh /var/backups/qrmenu/qrmenu-20261211T031500Z-nightly.dump.age
#
# Decrypts (age: AGE_IDENTITY=path to the private key, kept OFF the VPS; gpg: your keyring),
# restores into a throwaway postgres:16 container, and compares every table's row count with the
# manifest written at backup time. Never touches the live database.
set -euo pipefail
umask 077

DUMP="${1:?usage: restore-test.sh <file.dump.age|file.dump.gpg>}"
MANIFEST="${DUMP%.dump.*}.counts.tsv"
[[ -f "$DUMP" ]] || { echo "no such file: $DUMP" >&2; exit 1; }
[[ -f "$MANIFEST" ]] || { echo "manifest missing: $MANIFEST" >&2; exit 1; }

NAME="qrmenu-restore-test-$$"
WORK="$(mktemp -d)"
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

case "$DUMP" in
  *.age) age -d -i "${AGE_IDENTITY:?set AGE_IDENTITY to the age private key file}" < "$DUMP" > "$WORK/db.dump" ;;
  *.gpg) gpg --batch --quiet --decrypt < "$DUMP" > "$WORK/db.dump" ;;
  *) echo "unknown extension: $DUMP" >&2; exit 1 ;;
esac

docker run -d --name "$NAME" -e POSTGRES_PASSWORD=scratch -e POSTGRES_DB=restore postgres:16 >/dev/null
# Wait on TCP, not the socket: the image's init phase runs a temporary socket-only server that reports
# "ready" and is then restarted; connecting to it races the restart.
READY=0
for _ in $(seq 1 90); do
  if docker exec "$NAME" pg_isready -h 127.0.0.1 -U postgres -d restore >/dev/null 2>&1; then READY=1; break; fi
  sleep 1
done
[[ "$READY" == 1 ]] || { echo "scratch postgres did not start" >&2; exit 1; }
PSQL=(docker exec -i "$NAME" psql -h 127.0.0.1 -U postgres -d restore -v ON_ERROR_STOP=1)
"${PSQL[@]}" -qc "CREATE ROLE qrmenu_app NOLOGIN" >/dev/null

docker exec -i "$NAME" pg_restore -h 127.0.0.1 -U postgres -d restore --no-owner --exit-on-error < "$WORK/db.dump"

"${PSQL[@]}" -At -F $'\t' -c "
  SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1]::text
  FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1" > "$WORK/restored.tsv"

if diff -u "$MANIFEST" "$WORK/restored.tsv"; then
  echo "restore ok: $(wc -l < "$MANIFEST" | tr -d ' ') tables, counts match ($(basename "$DUMP"))"
else
  echo "RESTORE MISMATCH: row counts differ from the manifest" >&2
  exit 1
fi
