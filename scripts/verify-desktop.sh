#!/usr/bin/env bash
# Checks the Electron desktop app end to end, with no keys and a throwaway data folder:
#   1. the app starts its engine (utilityProcess) on 127.0.0.1:47321 and nowhere else
#   2. the engine serves the web UI and starts in PAPER mode with demo data
#   3. with demo risk limits, a typed command places a paper order
#   4. local speech-to-text (bundled whisper.cpp) runs on 127.0.0.1:47322 and a spoken command places a paper order
#   5. the desktop lock: only Buddy's window (per-launch secret cookie) can use /api and /ws; others get 401/403
#   6. quitting the app stops the engine and whisper: ports free, no process left
# It opens a Buddy window for a few seconds. Usage: scripts/verify-desktop.sh [--no-build]
# BUDDY_APP=<path to packaged Buddy binary> checks a packaged build instead (implies --no-build).
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
PORT=47321
WPORT=47322
BASE="http://127.0.0.1:$PORT"
DESKTOP="$ROOT/apps/desktop"
TMP=$(mktemp -d)
# The per-launch secret, supplied so this script can act as Buddy's window (a normal launch makes a random one).
export BUDDY_DESKTOP_TOKEN=$(openssl rand -hex 32)
AUTH=(-H "Cookie: buddy_desktop=$BUDDY_DESKTOP_TOKEN" -H "Origin: $BASE")
ELECTRON_PID=""

cleanup() {
  if [[ -n "$ELECTRON_PID" ]] && kill -0 "$ELECTRON_PID" 2>/dev/null; then kill "$ELECTRON_PID" 2>/dev/null || true; fi
  rm -rf "$TMP"
}
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; [[ -f "$TMP/app.log" ]] && tail -20 "$TMP/app.log" >&2; exit 1; }
pass() { echo "ok   $*"; }

for p in $PORT $WPORT; do if lsof -nP -iTCP:$p -sTCP:LISTEN >/dev/null 2>&1; then fail "port $p is already in use (is Buddy running?)"; fi; done

if [[ "${1:-}" != "--no-build" && -z "${BUDDY_APP:-}" ]]; then
  npm --prefix "$ROOT/apps/web" run build --silent >/dev/null
  node "$DESKTOP/scripts/build.mjs" >/dev/null 2>&1
fi
if [[ -n "${BUDDY_APP:-}" ]]; then
  [[ -x "$BUDDY_APP" ]] || fail "packaged app not found: $BUDDY_APP"
  pass "packaged app: $BUDDY_APP"
else
  [[ -f "$ROOT/apps/web/dist/index.html" && -f "$DESKTOP/dist/main.js" && -f "$DESKTOP/dist/engine.mjs" ]] || fail "build output missing"
  pass "web and desktop bundles built"
fi

# DEMO_RISK straight from the source, so this script never drifts from the real limits.
"$DESKTOP/node_modules/.bin/esbuild" "$ROOT/packages/risk/src/index.ts" --bundle --format=esm --platform=node --outfile="$TMP/risk.mjs" --log-level=error
RISK=$(node -e "import('$TMP/risk.mjs').then(m => console.log(JSON.stringify(m.DEMO_RISK)))")

# Electron keeps its data in a throwaway folder for this run (never the real Buddy data).
# exec: so $! is Electron itself and the quit signal below reaches it.
if [[ -n "${BUDDY_APP:-}" ]]; then
  (LOG_LEVEL=warn exec "$BUDDY_APP" --user-data-dir="$TMP/userdata" >"$TMP/app.log" 2>&1) &
else
  (cd "$DESKTOP" && LOG_LEVEL=warn exec "$DESKTOP/node_modules/.bin/electron" . --user-data-dir="$TMP/userdata" >"$TMP/app.log" 2>&1) &
fi
ELECTRON_PID=$!

for _ in $(seq 1 60); do curl -sf "${AUTH[@]}" "$BASE/api/health" >/dev/null 2>&1 && break; sleep 0.5; done
HEALTH=$(curl -sf "${AUTH[@]}" "$BASE/api/health") || fail "engine did not answer on $BASE"
[[ "$HEALTH" == *'"mode":"PAPER"'* && "$HEALTH" == *'"market":"demo"'* ]] || fail "unexpected health: $HEALTH"
pass "engine up in PAPER mode on demo data"
[[ "$HEALTH" == *'"whisper":"ok"'* ]] || fail "local speech-to-text not available: $HEALTH"
WLISTEN=$(lsof -nP -iTCP:$WPORT -sTCP:LISTEN | tail -n +2 | awk '{print $9}' | sort -u)
[[ "$WLISTEN" == "127.0.0.1:$WPORT" ]] || fail "whisper must listen on 127.0.0.1 only, got: $WLISTEN"
pass "local speech-to-text up on 127.0.0.1 only"

LISTEN=$(lsof -nP -iTCP:$PORT -sTCP:LISTEN | tail -n +2 | awk '{print $9}' | sort -u)
[[ "$LISTEN" == "127.0.0.1:$PORT" ]] || fail "engine must listen on 127.0.0.1 only, got: $LISTEN"
pass "listens on 127.0.0.1 only"

[[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/") == 200 ]] || fail "web UI not served"
pass "web UI served"

# The window itself (cookie set by main before the page loads) must have been let in: no refusals logged yet.
sleep 2
grep -q "request refused" "$TMP/app.log" && fail "the app's own window was refused by the desktop lock"
pass "Buddy's window is let in by the desktop lock"
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
[[ $(code "$BASE/api/state") == 401 ]] || fail "API answered without the secret"
[[ $(code -X POST -H 'content-type: application/json' -d '{"text":"buy 10 shares reliance"}' "$BASE/api/command") == 401 ]] || fail "order endpoint answered without the secret"
[[ $(code -H "Cookie: buddy_desktop=$(openssl rand -hex 32)" "$BASE/api/state") == 401 ]] || fail "API accepted a wrong secret"
[[ $(code "${AUTH[@]/$BASE/https://evil.example}" "$BASE/api/state") == 403 ]] || fail "API accepted another site's Origin"
[[ $(code -H "Host: evil.example:$PORT" "${AUTH[@]}" "$BASE/api/state") == 403 ]] || fail "API accepted a rebinding Host"
pass "others refused: no secret 401, wrong secret 401, other site 403, DNS rebinding 403"

curl -sf "${AUTH[@]}" -X POST -H 'content-type: application/json' -d "$RISK" "$BASE/api/risk" >/dev/null || fail "could not set demo risk limits"
REPLY=$(curl -sf "${AUTH[@]}" -X POST -H 'content-type: application/json' -d '{"text":"buy 10 shares reliance"}' "$BASE/api/command")
[[ "$REPLY" == *"Bought 10 RELIANCE"* ]] || fail "paper order not placed: $REPLY"
pass "paper order placed: $(echo "$REPLY" | sed 's/.*"replies":\["\([^"]*\).*/\1/')"

say -o "$TMP/voice.wav" --data-format=LEI16@16000 "Buy 10 shares of Reliance"
VOICE=$(node "$ROOT/scripts/voice-check.mjs" "$TMP/voice.wav") || fail "voice command failed: $VOICE"
[[ "$VOICE" == *"Bought 10 RELIANCE"* ]] || fail "spoken order not placed: $VOICE"
pass "spoken order placed: $(echo "$VOICE" | sed 's/.*"transcript":"\([^"]*\)".*"replies":\["\([^"]*\).*/heard "\1" -> \2/')"

[[ -d "$TMP/userdata" ]] && [[ -n "$(ls "$TMP/userdata")" ]] || fail "app did not use its own data folder"
pass "data kept in the app's own folder"

kill -TERM "$ELECTRON_PID"
# The app waits for the engine and whisper to exit before it quits (up to ~2 s), so give it 8 s.
for _ in $(seq 1 32); do kill -0 "$ELECTRON_PID" 2>/dev/null || break; sleep 0.25; done
kill -0 "$ELECTRON_PID" 2>/dev/null && fail "app did not quit"
sleep 0.5
lsof -nP -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1 && fail "engine still listening after quit"
pgrep -f "dist/engine.mjs" >/dev/null && fail "engine process left running after quit"
lsof -nP -iTCP:$WPORT -sTCP:LISTEN >/dev/null 2>&1 && fail "whisper still listening after quit"
pgrep -f "bin/whisper-server" >/dev/null && fail "whisper process left running after quit"
pass "quit stops the engine and whisper; ports free"

echo "Desktop app verified."
