# The marketplace on the Mac mini

A user LaunchAgent on `127.0.0.1:8787`, with Caddy in front of it for HTTPS. The Mac's firewall is off, so the server must stay on loopback. Files live in `~/server/marketplace` (this repo's `server/` folder), logs in `~/Library/Logs/marketplace/`.

| Agent | Does |
|---|---|
| `net.basedsecurity.marketplace` | runs the server, restarts it if it dies |
| `net.basedsecurity.marketplace.backup` | 03:40: a checked copy in `~/server/backups/marketplace`, 30 days kept |
| `net.basedsecurity.marketplace.ddns` | every 5 minutes, only if `DDNS_ZONE_ID` is set: follows the home IP |

## Setting it up

Do these in order. **[owner]** needs an account or a decision only the owner has.

1. **[owner]** Look for the old `signing.key` and `marketplace.db` on the old server's disk. With both, everything comes back and no app update is needed. With only the key, the catalogue is rebuilt but installed apps still accept it. With neither, step 9 needs an app release first.
2. Put `server/` in `~/server/marketplace` on the Mac, without `target/` and `data/`. Check free disk space; the build needs about 2 GB.
3. If there is something to restore, put it in `~/server/marketplace/data`.
4. `zsh deploy/mac/install.sh`, or `zsh deploy/mac/install.sh --new-store` when the database, or both, are missing (a rescued key is kept). It writes `.env` with a fresh `ADMIN_TOKEN`.
5. **[owner]** Copy `data/signing.key` into a password manager. **Now**, before anything depends on it. It is not in the backups.
6. **[owner]** Choose where backups are copied to and set `BACKUP_RSYNC_TO`. They contain email addresses and password hashes, so pick a machine or an encrypted disk of your own.
7. **[owner]** On the router: reserve `192.168.1.118` for the Mac and forward ports 80 and 443 to it. The Mac is on Wi-Fi with a private MAC address; turn that off for the home network first, or the reservation will not hold.
8. **[owner]** The home IP changes. Create an AWS access key limited to the `basedsecurity.net` zone, run `aws configure`, set `DDNS_ZONE_ID`, run `install.sh` again. Then `brew install caddy`, copy `Caddyfile` to `/opt/homebrew/etc/Caddyfile`, `brew services start caddy`.
9. If the key is new: put its public half in `DEFAULT_PUBKEYS` in `app/src/state/marketplaceConfig.ts`, move the old one to `RETIRED_PUBKEYS`, and release the app.
10. If the database is new: refill the store with `scripts/rebuild-market.mjs` (see its header). No mail relay is needed, it registers with an invite.
11. Check from a phone on mobile data: `https://market.basedsecurity.net/ready` should give the count and public key you expect.

`SMTP_URL` and `SMTP_FROM` can wait. Until they are set, people need an invite code to register. Never set `DEV_EMAIL` here.

## A tile on Homeboard

In `~/server/homeboard/apps.json`, under `apps`, then restart Homeboard:

```json
{
  "id": "marketplace",
  "name": "Ficus marketplace",
  "about": "Bundles, accounts and the community",
  "health": { "url": "http://127.0.0.1:8787/ready" }
}
```

`/ready` and not `/health`: the second only says that the process is running.

## Restoring a backup

Practise this once. It takes a minute and does not touch the running store.

```sh
cd ~/server/marketplace
mkdir -m 700 /tmp/drill && cp data/signing.key /tmp/drill/
cp "$(ls -t ~/server/backups/marketplace/marketplace-*.db | head -1)" /tmp/drill/marketplace.db
SERVER_DATA_DIR=/tmp/drill PORT=8788 ./bin/hub-marketplace &
curl -s http://127.0.0.1:8788/ready     # same count and key as the real one
kill %1; rm -rf /tmp/drill
```

For real: `launchctl bootout gui/$(id -u)/net.basedsecurity.marketplace`, move `data/marketplace.db*` (all of them, the `-wal` file belongs to the old database) somewhere else, copy the backup to `data/marketplace.db`, and run `zsh deploy/mac/install.sh`.
