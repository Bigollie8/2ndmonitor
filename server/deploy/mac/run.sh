#!/bin/zsh
# Started by the net.basedsecurity.marketplace LaunchAgent. The server reads
# its settings from the environment and launchd does not read .env files.
set -euo pipefail
SERVER="$(cd "$(dirname "$0")/../.." && pwd)"
set -a
source "$SERVER/.env"
set +a
export SERVER_DATA_DIR="${SERVER_DATA_DIR:-$SERVER/data}"
exec "$SERVER/bin/hub-marketplace"
