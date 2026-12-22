# Hub Marketplace Server

The marketplace backend for Second-Monitor Hub: author accounts, bundle submissions (presets / visualizers / tiles), an AI-assisted human review queue, and an ed25519-signed index the app verifies before trusting anything.

## Run it locally

```sh
cd server
cargo run -- init    # once: creates the signing key and an empty database in ./data
ADMIN_TOKEN=pick-something DEV_EMAIL=1 cargo run
# → hub-marketplace listening on http://127.0.0.1:8787
# → index signing pubkey: <hex>   ← paste this into the app's Settings later
```

That's a fully working marketplace: registration returns verification links in the response (dev mode), submissions queue, and `http://localhost:8787/admin` is your review UI.

## Environment variables

| Var | Required | Effect when unset |
|---|---|---|
| `PORT` | no (8787) | — |
| `BIND_ADDR` | no (`127.0.0.1`) | Only this machine can connect. Set `0.0.0.0` in a container, or the bridge address (`172.17.0.1`) when the reverse proxy is a container and this is not |
| `TRUSTED_PROXIES` | behind a proxy that is not on loopback (`127.0.0.0/8,::1`) | Comma-separated addresses or ranges whose `X-Forwarded-For` is believed. **If your proxy is missing from it, all visitors share one rate limit** (the log says so once) |
| `SERVER_DATA_DIR` | no (`./data`) | Holds `marketplace.db` + `signing.key`. If either is missing the server **refuses to start** instead of making a new one; only `hub-marketplace init` creates them |
| `EXPECTED_PUBKEY` | in production | A readable but wrong `signing.key` is not noticed. Set it to the key the app pins and the server refuses to start with any other |
| `ADMIN_TOKEN` | for reviewing | Admin endpoints return 403 — nothing can be approved |
| `ANTHROPIC_API_KEY` | no | AI review skipped; queue is human-only |
| `SMTP_URL` | for open sign-up | Registering without an invite, and password reset, answer 503 |
| `SMTP_FROM` | with `SMTP_URL` | Mail is sent as `no-reply@basedsecurity.net` |
| `PUBLIC_BASE_URL` | with `SMTP_URL` | Links in mail point at `https://market.basedsecurity.net` |
| `DEV_EMAIL` | never in production | `1` returns verify/reset tokens in responses and logs them |

## Endpoints

- **Health**: `GET /health` (the process is up), `GET /ready` (the database answers and the index can be built; 503 otherwise. Reports how many versions are listed and the public key). Point monitoring at `/ready`
- **Public**: `GET /index.json` (signed), `GET /bundle/{id}/{version}` (zip, counts downloads)
- **Accounts**: `POST /auth/register|login|logout|logout-all|request-reset|resend-verification|reset`, `GET /auth/verify`, `GET /auth/reset` (the form the email links to), `GET /auth/whoami`, `GET /account/export`, `DELETE /account` with `{password, unpublish?}`
- **Authors**: `POST /submissions`, `GET /submissions/mine`
- **Admin** (Bearer `ADMIN_TOKEN`): `GET /admin` (review UI), `GET /admin/queue`, `POST /admin/decide`
- **Moderators** (their own session, or `ADMIN_TOKEN`): `POST /admin/moderate`. Take a published bundle down with `{"action":"hide-bundle","id":"...","version"?:"...","reason"?:"..."}` and back with `unhide-bundle`; the id's next version then waits for approval

Submission body: `{kind: "preset"|"visualizer"|"tile", manifest: "<json string>", code?: "<main.js>", preset_json?: "<preset>"}`. Presets auto-approve after validation; visualizers and tiles wait for you. Static gates: manifest schema, 256 KB code cap, no `eval`/`new Function`, permission grammar (`net:<bare-host>`, `tauri:<command>`, tiles only), name up to 80 plain characters, version dotted numeric, manifest up to 32 KB.

Publishing allowance: 10 an hour and 50 a day per account, and at most an eighth of the index each. Moderators and admins are exempt, which is what makes publishing the first-party catalogue possible, **so that account needs a role**. Publishing stops for everybody when the index reaches 90% of the 1 MiB the app will load; the log warns from 60%.

## Logs

One line of JSON per request (time, id, method, path, status, milliseconds; never the query string). The id is also in the response as `x-request-id`. SQLite's own errors appear as `[sqlite]`, a bundle that cannot be read as `[index]`.

## Deploying

1. **Run it as a service.** Everything is in [`deploy/`](deploy/):

   - **The Mac mini** (where this is meant to live): [`deploy/mac/`](deploy/mac/README.md) has an installer, nightly backups, HTTPS and the order to do things in.
   - **Docker**: `cd deploy && cp .env.example .env`, fill it in, `./deploy.sh --first-run` (afterwards just `./deploy.sh`). It builds, starts, waits for `/ready`, and puts the previous version back if the new one never gets there. The port is published on loopback only.
   - **Linux without Docker**: `cargo build --release`, then `deploy/hub-marketplace.service`. If your reverse proxy runs in a container, uncomment its two `Environment=` lines, or it cannot connect.

   **Upgrading an existing install from before December 2026:** the server used to listen on every address and now listens on loopback, so set `BIND_ADDR` and `TRUSTED_PROXIES` first (see the table above). On first start it hashes the stored sign-in tokens; nobody is signed out, but going back to an older binary afterwards signs everybody out. Back up the database first.

2. **HTTPS without exposing your home IP — Cloudflare Tunnel**:

   ```sh
   cloudflared tunnel login
   cloudflared tunnel create hub-market
   # ~/.cloudflared/config.yml:
   #   tunnel: <tunnel-id>
   #   credentials-file: /home/you/.cloudflared/<tunnel-id>.json
   #   ingress:
   #     - hostname: market.yourdomain.com
   #       service: http://localhost:8787
   #     - service: http_status:404
   cloudflared tunnel route dns hub-market market.yourdomain.com
   cloudflared tunnel run hub-market   # (or install as a service)
   ```

   Alternative: a Caddy reverse proxy + port forward (`market.yourdomain.com { reverse_proxy localhost:8787 }`) — Caddy handles certificates automatically, but your IP is public.

3. **Email (when you want real signups)**: home IPs can't deliver SMTP directly. Use a transactional relay (Resend, Postmark, Mailgun free tiers). Until then, use invite codes. (`DEV_EMAIL=1` returns verification links in the response instead of mailing them; only for local work.)

4. **Back up two things**, separately:

   - `SERVER_DATA_DIR/signing.key`, once, in a password manager. The app pins the matching public key: lose it and nobody can use the store until they have updated the app. It never changes, and it is not in the database backups.
   - The database, every night: `hub-marketplace backup /somewhere/safe`. It writes a checked, dated copy while the server runs. Do not copy `marketplace.db` yourself: recent changes live in a second file next to it. Keep a copy on another machine. It holds email addresses and password hashes.

   **To restore**, stop the server, put `signing.key` and the newest `marketplace-*.db` (renamed to `marketplace.db`) into an empty `SERVER_DATA_DIR`, start it, and check that `/ready` reports the count and public key you expect. `tests/ops.rs` runs the same drill.

5. **Wire the app**: in Second-Monitor Hub → Settings → Marketplace, set the server URL (`https://market.yourdomain.com`) and paste the pubkey the server printed at startup. The app refuses any index whose signature doesn't verify, and any bundle whose SHA-256 doesn't match the signed index.

## Trust model (what protects users)

- **Curated**: nothing but validated presets publishes without a human clicking Approve in `/admin`.
- **AI review is advisory**: with `ANTHROPIC_API_KEY` set, each submission gets a Claude report — "do the permissions match the code, anything obfuscated?" — shown in the queue. It never approves anything.
- **Diff on updates**: version updates show the previously approved code as a diff base (the benign-v1 / malicious-v1.1 pattern is the classic attack).
- **Supply-chain**: the index is ed25519-signed and carries per-bundle SHA-256; the app verifies both, so a compromised server or CDN can't silently swap payloads.
- **Runtime**: tiles run in the app's sandboxed iframe; the broker grants exactly the manifest's `net:`/`tauri:` permissions, displayed to the user at install time.
