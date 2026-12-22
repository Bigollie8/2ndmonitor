#!/bin/zsh
# Nightly database backup. Run by net.basedsecurity.marketplace.backup, and by
# install.sh before it replaces a running server. To restore: see README.md.
set -euo pipefail
umask 077
SERVER="$(cd "$(dirname "$0")/../.." && pwd)"
set -a
source "$SERVER/.env"
set +a
export SERVER_DATA_DIR="${SERVER_DATA_DIR:-$SERVER/data}"
DEST="${BACKUP_DIR:-$HOME/server/backups/marketplace}"

"$SERVER/bin/hub-marketplace" backup "$DEST"
# Only reached when tonight's copy is there and checked, so this can never
# clear out the last good one.
find "$DEST" -name 'marketplace-*.db' -mtime +"${BACKUP_KEEP_DAYS:-30}" -delete

# Backups on the machine they came from do not survive losing it.
if [[ -n "${BACKUP_LOCAL_ONLY:-}" ]]; then # set by install.sh
  echo "$(date) local copy only; the nightly run copies it to the other machine"
elif [[ -n "${BACKUP_RSYNC_TO:-}" ]]; then
  rsync -a "$DEST/" "$BACKUP_RSYNC_TO/"
  echo "$(date) copied to $BACKUP_RSYNC_TO"
else
  echo "$(date) BACKUP_RSYNC_TO is not set: this backup exists only on this machine"
fi
