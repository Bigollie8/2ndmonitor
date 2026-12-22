#!/bin/zsh
# Builds the marketplace server on the Mac mini and installs its LaunchAgents.
# No sudo needed. Run it again to update.
#   zsh deploy/mac/install.sh               existing signing.key and database
#   zsh deploy/mac/install.sh --new-store   first run with nothing to restore:
#                                           makes a new key and an empty store
set -euo pipefail
umask 077

SERVER="$(cd "$(dirname "$0")/../.." && pwd)"
LABEL="net.basedsecurity.marketplace"
AGENTS="$HOME/Library/LaunchAgents"
LOGS="$HOME/Library/Logs/marketplace"
BIN="$SERVER/bin/hub-marketplace"
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

command -v cargo >/dev/null || { echo "cargo not found (install rustup first)"; exit 1; }
mkdir -p "$AGENTS" "$LOGS" "$SERVER/bin"

if [[ ! -f "$SERVER/.env" ]]; then
  cat > "$SERVER/.env" <<ENV
# Read by zsh: put quotes around anything with a \$, & or space in it.
PORT=8787
BIND_ADDR=127.0.0.1
PUBLIC_BASE_URL=https://market.basedsecurity.net
ADMIN_TOKEN=$(openssl rand -hex 32)
# The public key the app pins. Filled in on the first run.
EXPECTED_PUBKEY=
# Without these two, people need an invite code to register.
SMTP_URL=
#SMTP_FROM=no-reply@basedsecurity.net
ANTHROPIC_API_KEY=
# Where the nightly backup is copied as well, e.g. user@machine:marketplace
BACKUP_RSYNC_TO=
# Set to keep the public address pointed at this house. See ddns.sh.
DDNS_ZONE_ID=
ENV
  echo "Created $SERVER/.env with a new admin token"
fi
chmod 600 "$SERVER/.env"
set -a
source "$SERVER/.env"
set +a
export SERVER_DATA_DIR="${SERVER_DATA_DIR:-$SERVER/data}"
URL="http://127.0.0.1:${PORT:-8787}"

echo "==> Building (the first build takes a few minutes)"
(cd "$SERVER" && cargo build --release --locked)
NEW="$SERVER/target/release/hub-marketplace"

if [[ "${1:-}" == --new-store ]]; then
  "$NEW" init
elif [[ ! -f "$SERVER_DATA_DIR/signing.key" || ! -f "$SERVER_DATA_DIR/marketplace.db" ]]; then
  echo "No signing.key and marketplace.db in $SERVER_DATA_DIR."
  echo "Restore them there, or run this again with --new-store to start from nothing."
  exit 1
fi
chmod 700 "$SERVER_DATA_DIR"
if [[ -z "${EXPECTED_PUBKEY:-}" ]]; then
  key="$("$NEW" pubkey)"
  sed -i '' "s/^EXPECTED_PUBKEY=.*/EXPECTED_PUBKEY=$key/" "$SERVER/.env"
  echo "Public key: $key"
  echo "The app only accepts this store once that key is in DEFAULT_PUBKEYS."
fi

if [[ -x "$BIN" ]]; then
  echo "==> Backing up before the update"
  # The local copy is what an update needs. A sleeping backup machine must not
  # stop it, least of all half way through a restore.
  BACKUP_LOCAL_ONLY=1 zsh "$SERVER/deploy/mac/backup.sh"
  cp -f "$BIN" "$BIN.previous"
fi

# A new file each time: overwriting a running, signed binary in place gets the
# next start killed by macOS.
put() { rm -f "$BIN"; cp "$1" "$BIN"; }

load() { # label
  sed -e "s|__SERVER__|$SERVER|g" -e "s|__LOGS__|$LOGS|g" "$SERVER/deploy/mac/$1.plist" > "$AGENTS/$1.plist"
  if launchctl bootout "gui/$(id -u)/$1" 2>/dev/null; then
    # bootout returns before the old process has exited; bootstrap fails until it has.
    for i in {1..90}; do launchctl print "gui/$(id -u)/$1" >/dev/null 2>&1 || break; sleep 0.5; done
  fi
  launchctl bootstrap "gui/$(id -u)" "$AGENTS/$1.plist"
  echo "Loaded $1"
}

ready() {
  for i in {1..30}; do
    curl -fsS -o /dev/null "$URL/ready" 2>/dev/null && return 0
    sleep 1
  done
  return 1
}

put "$NEW"
load "$LABEL"
load "$LABEL.backup"
if [[ -n "${DDNS_ZONE_ID:-}" ]]; then load "$LABEL.ddns"; fi

if ready; then
  echo "The store is answering: $(curl -fsS "$URL/ready")"
  exit 0
fi
echo "The new version did not become ready. The end of $LOGS/server.log:"
tail -20 "$LOGS/server.log"
if [[ -x "$BIN.previous" ]]; then
  echo "Putting the previous version back."
  put "$BIN.previous"
  load "$LABEL"
  if ready; then echo "The previous version is running again."; fi
fi
exit 1
