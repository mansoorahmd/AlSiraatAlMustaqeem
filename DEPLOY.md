# Deploying the research server

The research server (`server/`) is the one piece that runs in the cloud: it serves the Qur'an
corpus to every reader's app and MCP, and holds **every reader's research** (private to each account,
by row-level security), accounts, roles, plans and the community. The same address also serves
the **web app**: opening `https://research-gate.mqadmin.site/` in a browser is the whole thing,
nothing to install. People sign in with the **MQ SSO** (`https://auth.mqadmin.site/realms/mq`,
client `mq-research-gate`); this server keeps no passwords.

This guide puts it on **one Linux VPS with Docker**: Postgres, the server, and Caddy in front for
automatic HTTPS, with the web app built into the Caddy image
([`deploy/web.Dockerfile`](deploy/web.Dockerfile)). Everything is in [`deploy/`](deploy/).

```
reader's machine                                  your VPS (docker compose)
┌──────────────────────┐   HTTPS (SSO token or     ┌────────── Caddy :443 ──────────┐
│ app  (browser)       │ ── API token) ──────────▶ │  ↓                              │
│ MCP (AI assistant)   │                           │  research server :8100          │
│                      │                           │  ↓                              │
│                      │                           │  Postgres: corpus · each        │
│                      │                           │  account's research · community │
└──────────────────────┘                           └─────────────────────────────────┘
```

## What you need

- A VPS with **2 GB RAM** or more (the corpus indexes live in memory) and ~5 GB disk — e.g. Hetzner
  CX22, DigitalOcean 2 GB, or your own server. Ubuntu 24.04 or Debian 12.
- The domain **`research-gate.mqadmin.site`**. It is fixed: the SSO only returns to the
  redirect URIs registered for the client, `https://research-gate.mqadmin.site/callback` and
  (after sign-out) `https://research-gate.mqadmin.site/`. The public demo, **`mqrg.duckdns.org`**,
  has its own (`https://mqrg.duckdns.org/callback`, `https://mqrg.duckdns.org/`, web origin
  `https://mqrg.duckdns.org`) on the same client. Another name needs new redirect URIs
  from the SSO's owner first.
- The corpus file **`quran.db`** (it isn't in git — it's 143 MB).

## 1. Prepare the server

```bash
# on the VPS, as a sudo user
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER && newgrp docker

# firewall: only SSH and the web
sudo ufw allow OpenSSH && sudo ufw allow 80 && sudo ufw allow 443 && sudo ufw enable

sudo mkdir -p /opt/mqrg && sudo chown $USER /opt/mqrg
git clone https://github.com/mansoorahmd/AlSiraatAlMustaqeem.git /opt/mqrg
```

Point the domain's DNS **A** record (and **AAAA** if the VPS has IPv6) at the VPS's address. Caddy
can only get a certificate once the name resolves to this machine.

## 2. Configure

```bash
cd /opt/mqrg/deploy
cp .env.example .env
openssl rand -base64 48   # → POSTGRES_PASSWORD
nano .env                 # DOMAIN, POSTGRES_PASSWORD
```

`deploy/.env` holds a secret — it's git-ignored; keep it that way. Sign-in needs no secret of its
own: the server checks the SSO's tokens against the SSO's public keys. `OIDC_ISSUER` and
`OIDC_CLIENT_ID` default to the production SSO and this app's client.

The server **refuses to start** if the environment is unsafe — plain `http://`, no issuer, a
development-only setting — and says exactly what to fix.

## 3. Start it

```bash
docker compose up -d --build
docker compose logs -f server      # "MQRG research server on port 8100", "sign-in: SSO access tokens from …"
curl https://research-gate.mqadmin.site/health     # {"status":"ok","service":"research-server"}
```

The server applies any pending database migrations every time it starts.

## 4. Load the corpus

Copy `quran.db` from your machine to the server, then load it:

```bash
# from your machine
scp quran.db you@your-vps:/opt/mqrg/deploy/corpus/quran.db

# on the VPS
cd /opt/mqrg/deploy
docker compose run --rm server corpus-migrate        # ~20 s; verifies every row
docker compose restart server                        # builds the search indexes (~1 min)
```

Optionally prove it answers exactly like the local copy (takes ~2 minutes):
`docker compose run --rm server corpus-parity --quick`.

## 5. The first maintainer

Open `https://research-gate.mqadmin.site/` and sign in with the MQ SSO. That makes your account
(a student, like every new account). Then promote it:

```bash
docker compose run --rm server bootstrap you@example.org
```

Reload the app: the **Admin** tab is there. Everything else — roles, tiers, what each plan may
use, people — is done in the app. Anyone else becomes staff the same way: they sign in once, and
a maintainer changes their role in Admin → People.

**Plans and staff:** reading the Qur'an and the other read-assist tools are free to any signed-in
account by default; the reader's own study (notes, indications, meanings, motifs) and research
(cases, publishing, the community, the AI assistant) default to the `pro` tier. Moderators and
maintainers pass every plan gate, so the first maintainer needs no plan. For everyone else, grant
plans in Admin → People, or relax a rule in Admin → What each plan may use.

## 6. The app

**The web app needs nothing.** `docker compose up -d --build` builds it for the domain (served
from `/`, signing in with the SSO and returning to `/callback`) and Caddy serves it at
`https://research-gate.mqadmin.site/`. Share that link. Paths that are the app's files (`/`,
`/assets/…`) and `/callback` are the app; everything else goes to the server. The server always
allows its own address (CORS), so `CORS_ORIGINS` can stay empty.

For the **MCP**, readers create a token in the app (Account → *Connect an AI assistant*); the
config it shows already carries the right address. A token pauses when its owner hasn't signed in
to the app for `SSO_RECHECK_DAYS` (7 by default), and works again after they do.

## Running it

| Task | Command (in `/opt/mqrg/deploy`) |
|---|---|
| Logs | `docker compose logs -f server` |
| Update to the latest code | `./update.sh` (pulls `main`, backs up, rebuilds, waits for health; `./update.sh <branch>` for another branch) |
| Restart | `docker compose restart server` |
| Status | `docker compose ps` |
| An access change from the shell | `docker compose run --rm server access show` |
| Grant a plan | `docker compose run --rm server set-plan them@example.org pro 30` |

### Backups

The one thing to protect is the Postgres volume: **every reader's research**, accounts, plans and
the community's readings (the corpus can be reloaded from `quran.db`). It is the only copy of the
readers' research. A nightly compressed dump, kept 14 days:

```bash
chmod +x /opt/mqrg/deploy/backup.sh
crontab -e
# add:  15 3 * * *  cd /opt/mqrg/deploy && ./backup.sh >> backups/backup.log 2>&1
```

**Copy `deploy/backups/` off the machine** (rsync, rclone, object storage) — a backup on the same
disk doesn't survive losing the disk. Restore into a fresh database:

```bash
gunzip -c backups/researchgate-<stamp>.sql.gz | docker compose exec -T db psql -U mqrg -d researchgate
```

## Security notes

- Only Caddy is exposed (80/443); Postgres and the server are on the private compose network.
- Sign-in is the SSO's: the server keeps no passwords and no sessions, and checks every request's
  token against the SSO's published keys.
- API tokens can read as their user but can't administer or mint tokens — a leaked one is contained
  by revoking it in the app, and stops by itself once its owner hasn't signed in for
  `SSO_RECHECK_DAYS`.
- The server runs as an unprivileged user inside its container.
- Keep the VPS patched (`sudo apt upgrade`, or enable unattended-upgrades) and update the images
  now and then: `docker compose pull && docker compose up -d --build`.
