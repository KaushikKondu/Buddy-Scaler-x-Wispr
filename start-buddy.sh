#!/usr/bin/env bash
# Start Buddy on this Mac with Docker Desktop. Usage:  bash start-buddy.sh
set -euo pipefail
cd "$(dirname "$0")"

# Restore git history (commits by kondu13) if this folder was copied without .git.
if [ ! -d .git ] && [ -f .buddy-history.bundle ] && command -v git >/dev/null 2>&1; then
  git init -q && git fetch -q .buddy-history.bundle main:main && git symbolic-ref HEAD refs/heads/main && git reset -q \
    && git checkout -- . && echo "Restored git history (and any files missing from the copy, e.g. .github/)."
fi

if ! docker info >/dev/null 2>&1; then
  echo "Starting Docker Desktop..."
  open -a Docker || true
  for _ in $(seq 1 90); do docker info >/dev/null 2>&1 && break; sleep 2; done
fi
docker info >/dev/null 2>&1 || { echo "Docker isn't running. Open Docker Desktop, wait for it to start, then run this again."; exit 1; }

echo "Free disk space here: $(df -h . | awk 'NR==2{print $4}') (the first build needs about 3-4 GB)."
echo "Building and starting Buddy. The first run compiles Whisper and downloads a ~190 MB speech model; this takes a few minutes."
docker compose up --build -d

echo "Waiting for Buddy to come up..."
for _ in $(seq 1 120); do curl -fsS http://localhost:3000/api/health >/dev/null 2>&1 && break; sleep 2; done
if curl -fsS http://localhost:3000/api/health >/dev/null 2>&1; then
  open http://localhost:3000
  echo "Buddy is running at http://localhost:3000"
  echo "Logs:  docker compose logs -f      Stop:  docker compose down"
else
  echo "Buddy didn't respond yet. Check: docker compose ps  and  docker compose logs"
  exit 1
fi
