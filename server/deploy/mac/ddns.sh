#!/bin/zsh
# Points the store's address at this house. The home IP changes without
# warning, and until December 2026 a container on the old server followed it.
# install.sh only schedules this when DDNS_ZONE_ID is set in .env.
#
# Needs the AWS command line (brew install awscli) and an access key allowed
# route53:ListResourceRecordSets and route53:ChangeResourceRecordSets on that
# one zone and nothing else.
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
SERVER="$(cd "$(dirname "$0")/../.." && pwd)"
set -a
source "$SERVER/.env"
set +a
ZONE="${DDNS_ZONE_ID:?set DDNS_ZONE_ID in .env}"
NAME="${${PUBLIC_BASE_URL:-https://market.basedsecurity.net}#https://}"
NAME="${NAME%%[:/]*}"

ip="$(curl -fsS4 --max-time 15 https://checkip.amazonaws.com)"
[[ "$ip" =~ '^[0-9]{1,3}(\.[0-9]{1,3}){3}$' ]] || { echo "$(date) not an address: $ip"; exit 1; }
now="$(aws route53 list-resource-record-sets --hosted-zone-id "$ZONE" --output text \
  --query "ResourceRecordSets[?Name=='$NAME.' && Type=='A'].ResourceRecords[0].Value")"
[[ "$now" == "$ip" ]] && exit 0

aws route53 change-resource-record-sets --hosted-zone-id "$ZONE" --output text --change-batch \
  "{\"Changes\":[{\"Action\":\"UPSERT\",\"ResourceRecordSet\":{\"Name\":\"$NAME\",\"Type\":\"A\",\"TTL\":300,\"ResourceRecords\":[{\"Value\":\"$ip\"}]}}]}"
echo "$(date) $NAME: ${now:-nothing} -> $ip"
