#!/usr/bin/env bash
# Sign in to Origin on this PC and send the session straight to the hosted server, keeping no copy here.
#   scripts/relogin-server.sh [ssh-host] [remote-dir]      (defaults: server, ~/origin-mcp)
# The server re-reads data/session.json on its next request; no restart is needed.
set -euo pipefail
HOST="${1:-server}"
DIR="${2:-origin-mcp}"
cd "$(dirname "$0")/.."
[ -f dist/cli.js ] || npm run build >/dev/null
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
WIN_TMP="$TMP"; command -v cygpath >/dev/null && WIN_TMP="$(cygpath -w "$TMP")"
SEP=/; [ "$WIN_TMP" != "$TMP" ] && SEP='\'
ORIGIN_MCP_SESSION_FILE="${WIN_TMP}${SEP}session.json" ORIGIN_MCP_JOURNAL_FILE="${WIN_TMP}${SEP}changes.jsonl" node dist/cli.js login
[ -s "$TMP/session.json" ] || { echo "Sign-in did not produce a session; nothing was sent." >&2; exit 1; }
ssh "$HOST" "umask 077; cat > ~/$DIR/data/session.json.new && mv ~/$DIR/data/session.json.new ~/$DIR/data/session.json"  < "$TMP/session.json"
echo "Session sent to $HOST. Checking..."
sleep 1
ssh "$HOST" "docker exec origin-mcp wget -qO- http://127.0.0.1:8080/healthz" || true
echo
echo "(The status above refreshes within 6 hours; the next tool call uses the new session right away.)"
