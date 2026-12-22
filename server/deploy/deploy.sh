#!/usr/bin/env bash
# Build, start, and check the new version. If it does not become ready, put
# the previous one back.
#   ./deploy.sh --first-run    the same, after creating the signing key and an
#                              empty database. Once, on a new machine only: the
#                              server refuses to start without them, so that an
#                              unmounted volume is noticed.
set -euo pipefail
cd "$(dirname "$0")"

ready() {
  for _ in $(seq 30); do
    curl -fsS -o /dev/null http://127.0.0.1:8787/ready && return 0
    sleep 1
  done
  return 1
}

[ -f .env ] || { echo "No .env here. Start from .env.example." >&2; exit 1; }

had_previous=no
if docker image inspect hub-marketplace:current >/dev/null 2>&1; then
  docker tag hub-marketplace:current hub-marketplace:previous
  had_previous=yes
fi

docker compose build
if [ "${1:-}" = --first-run ]; then
  docker compose run --rm server hub-marketplace init
fi
docker compose up -d

if ready; then
  echo "Deployed. $(curl -fsS http://127.0.0.1:8787/ready)"
  exit 0
fi

echo "The new version did not become ready. Its last log lines:" >&2
docker compose logs --tail 40 server >&2
if [ "$had_previous" = yes ]; then
  echo "Putting the previous version back." >&2
  docker tag hub-marketplace:previous hub-marketplace:current
  docker compose up -d --no-build --force-recreate
  ready && echo "The previous version is running again." >&2
fi
exit 1
