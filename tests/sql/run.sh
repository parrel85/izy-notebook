#!/usr/bin/env bash
# Esegue i test SQL di Quaderno su un cluster Postgres 16 temporaneo (porta 54329).
# Uso: bash tests/sql/run.sh
set -u
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PGBIN=/usr/lib/postgresql/16/bin
PORT=54329
TMP="$(mktemp -d)"
DATA="$TMP/data"
SOCK="$TMP/sock"
mkdir -p "$SOCK"

# initdb rifiuta di girare come root: in quel caso si passa all'utente postgres.
if [ "$(id -u)" = 0 ]; then
  chown postgres "$TMP" "$SOCK"
  chmod 755 "$TMP"
  as_pg() { runuser -u postgres -- "$@"; }
else
  as_pg() { "$@"; }
fi

cleanup() {
  as_pg "$PGBIN/pg_ctl" -D "$DATA" -m immediate stop >/dev/null 2>&1
  rm -rf "$TMP"
}
trap cleanup EXIT

as_pg "$PGBIN/initdb" -D "$DATA" -A trust -U postgres >/dev/null || exit 1
as_pg "$PGBIN/pg_ctl" -D "$DATA" -w -l "$TMP/log" \
  -o "-p $PORT -k $SOCK -c listen_addresses=''" start >/dev/null || { cat "$TMP/log"; exit 1; }

export PGOPTIONS="-c client_min_messages=warning"
PSQL=(psql -X -q -v ON_ERROR_STOP=1 -h "$SOCK" -p "$PORT" -U postgres -d postgres)
"${PSQL[@]}" -f "$ROOT/tests/sql/stubs.sql" || exit $?
"${PSQL[@]}" -f "$ROOT/supabase/quaderno.sql" || exit $?
"${PSQL[@]}" -f "$ROOT/tests/sql/quaderno.test.sql"
RC=$?
[ "$RC" = 0 ] && echo "Test SQL: OK"
exit $RC
