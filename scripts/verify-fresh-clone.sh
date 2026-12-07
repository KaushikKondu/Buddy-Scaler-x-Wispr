#!/usr/bin/env bash
# Simulates the judges: fresh clone, no .env, one command, port 3000 must show Buddy.
set -euo pipefail
REPO="${1:-$(git rev-parse --show-toplevel)}"
WORK="$(mktemp -d)"
trap 'cd "$WORK/buddy" 2>/dev/null && docker compose down -v >/dev/null 2>&1; rm -rf "$WORK"' EXIT
git clone --quiet "$REPO" "$WORK/buddy"
cd "$WORK/buddy"
test ! -f .env || { echo "FAIL: .env is committed"; exit 1; }
docker compose up -d --build
for i in $(seq 1 60); do
  if curl -fsS http://localhost:3000/api/health >/dev/null 2>&1; then break; fi
  sleep 2
done
curl -fsS http://localhost:3000/ | grep -q "Buddy" || { echo "FAIL: port 3000 does not show Buddy"; exit 1; }
curl -fsS http://localhost:3000/api/health | tee /dev/stderr | grep -q '"server":"ok"'
REPLY=$(curl -fsS -X POST http://localhost:3000/api/command -H 'content-type: application/json' -d '{"text":"buy 1 lot nifty 24000 CE"}')
echo "$REPLY" | grep -qi "risk limits\|bought" || { echo "FAIL: unexpected reply $REPLY"; exit 1; }
echo "PASS: fresh clone starts with no keys and shows Buddy on port 3000"
