# Advent calendar

A small, self-hosted, date-gated advent calendar. In a private admin panel you add a set of photos
and a short story for each of the 24 days. Visitors open one public link and see an illustrated
calendar with 24 doors; door N opens on N December and not a moment before. Locked days are never
sent to the browser at all: no title, no story, no photo, so there is nothing to peek at in the
developer tools.

The visitor page is a winter scene with 24 numbered doors; open doors show that day's photos and
story, locked ones a padlock. The admin has a day editor (title, story, photos, status), a door
layout editor and a "preview as a visitor on date X" mode. Node 22, Express, SQLite and sharp.

## Quick start (Docker Compose)

```sh
git clone <this repository> advent-calendar && cd advent-calendar
docker build -t advent-calendar .

# 1. Admin password hash: type the password (it IS echoed in the terminal), press Enter,
#    then Ctrl-D (Ctrl-Z, Enter on Windows). This keeps it out of your shell history.
docker run --rm -i advent-calendar node scripts/hash-password.js
# 2. Session secret (signs admin sessions): either of these, no Node needed on the host.
openssl rand -hex 32
docker run --rm advent-calendar node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# 3. Write .env. KEEP THE SINGLE QUOTES around the hash: it contains $ characters.
cat > .env <<'EOF'
ADVENT_ADMIN_PASSWORD_HASH='scrypt$...paste the hash...'
ADVENT_SESSION_SECRET=...paste the secret...
ADVENT_YEAR=2026
# Doors open at local midnight in this zone; choose yours (default Europe/Copenhagen).
#ADVENT_TIMEZONE=Europe/Copenhagen
EOF
chmod 0600 .env

docker compose up -d
```

Open the calendar at `http://localhost:8100` and the admin at `http://localhost:8101/admin/`.
A published image may be available from the repository's Packages page; if you use one, set
`ADVENT_IMAGE` to it instead of building. If you publish your own with the included workflow,
GitHub makes the package private by default: change its visibility in the package settings if
others should pull it. See `.env.example` for every variable.

## Configuration

Set these in `.env` (Compose also reads them from the shell environment). Bad values make the
server exit with a message naming the variable.

| Variable | Default | Meaning |
| --- | --- | --- |
| `ADVENT_ADMIN_PASSWORD_HASH` | required | scrypt hash from `scripts/hash-password.js` |
| `ADVENT_SESSION_SECRET` | required | At least 32 characters |
| `ADVENT_YEAR` | `2026` | Calendar year |
| `ADVENT_TITLE` | `Advent Calendar` | Page heading, tab title, admin header (1-60 characters) |
| `ADVENT_TIMEZONE` | `Europe/Copenhagen` | IANA zone; doors open at local midnight in it |
| `ADVENT_DATA_DIR` | `./data` (`/data` in the image) | SQLite file and `photos/` |
| `ADVENT_PUBLIC_PORT`, `ADVENT_ADMIN_PORT` | `8100`, `8101` | Listeners; fixed in the Docker image |
| `ADVENT_PUBLIC_BIND` | `0.0.0.0` | Compose only: host address the public port is published on |
| `ADVENT_ADMIN_BIND` | `127.0.0.1` | Compose only: host address the admin port is published on |
| `ADVENT_IMAGE` | `advent-calendar:latest` | Compose only: image to run |

Compose reads the three Compose-only variables from the shell or the `.env` in the project
directory: add e.g. `ADVENT_PUBLIC_BIND=127.0.0.1` there (or prefix the command) and run
`docker compose up -d` again.
December 1-24 is fixed. The UI is English; to translate it or change the colours, edit
`web/shared/calendar.css` and the strings in `web/shared/calendar.js` and `web/admin/admin.js`.

## Look of the page

In the admin panel, the **Scene and doors** tab controls the picture and the extras:

- **Background:** upload a JPEG, PNG or WebP (up to 30 MB). It is cropped to the calendar's 16:10 shape and
  resized, and the previous upload is deleted. "Use the built-in scene" goes back to the drawing.
- **Snow, Santa and the star** each have an on/off switch. The star can be dragged anywhere and
  resized (40-500 px), so it can sit in the right part of whatever picture you upload.
- Open pages pick up a change within a few minutes, or on the next visit. Visitors can still add
  `?snow=off` or `?santa=off` to the address to hide those two for themselves.

## Without Docker

```sh
npm ci --omit=dev
export ADVENT_ADMIN_PASSWORD_HASH='scrypt$...' ADVENT_SESSION_SECRET=... ADVENT_YEAR=2026
node src/server.js
```

This listens on all interfaces (8100, 8101); there is no bind setting outside Compose, so use a
host firewall to keep 8101 private.

## How the gating works

Every request is judged on the server using the real clock and `ADVENT_TIMEZONE`. A day is
visitable only if its status is `ready` and today (in that zone) is its date or later. Before that
the API answers 404 with an empty body for the day and its photos, and the calendar response
contains only door positions and a locked/open state. After 24 December everything ready stays open.
Preview mode in the admin shows the public calendar as visitors would see it on any date you pick
(evaluated at noon in the same zone), using the same gating code; it needs the admin session.

## Security model

- Public (port 8100): the calendar, open days and their photos, `/healthz`. Every admin and API
  path that is not public answers 404 there.
- Admin only (port 8101): everything that edits, plus locked days. It needs the password and a
  session cookie (HttpOnly, SameSite=Strict, 12 hours), and writes only accept same-origin requests.
- Login limits: 5 failed attempts per client address in 15 minutes lock that address out. On top of
  that a global ceiling: more than 30 failures from all clients in 15 minutes make every login
  answer 429, even with the right password, until the window ends (restarting resets it).
- The admin trusts exactly one proxy hop for `X-Forwarded-For`. A reverse proxy that believes a
  client-supplied `X-Real-IP` lets that client choose its own address and dodge the per-address
  limit. With NO proxy (for example the SSH-tunnel setup) clients can simply send their own
  `X-Forwarded-For` header, so the per-address limit can be dodged there too. The global ceiling is
  the real protection in both cases. The cost: someone who can reach the admin can lock you out for
  15 minutes.
- Uploads (JPEG, PNG, WebP, 10 MB, at most 12 per day) are decoded and re-encoded to WebP with
  metadata (GPS, camera data) removed; the original bytes are never stored or served.
- No viewer data is collected: no cookies, analytics or accounts on the public side.
- **Keep the admin private.** The compose file publishes it on `127.0.0.1` only. Reach it through
  an SSH tunnel (`ssh -L 8101:127.0.0.1:8101 yourserver`, then browse to `localhost:8101/admin/`) or
  a reverse proxy on the same machine. To go public, expose only port 8100 (a reverse proxy or
  tunnel), never 8101.
- Docker-published ports bypass `ufw` and `firewalld` INPUT rules. If you set `ADVENT_ADMIN_BIND`
  to a LAN address, restrict who can reach it with a rule in the `DOCKER-USER` chain; otherwise
  keep the loopback default and use a tunnel or a reverse proxy on the same machine.

## Backups

State is the `advent_data` volume (Compose names it `<project>_advent_data`, the project being the
directory name unless you set one): `advent.db` and `photos/`. The database runs in WAL mode, so
never copy `advent.db` while the app is running. Use SQLite's online backup, then copy the results
OUTSIDE the project directory. Backups contain your private photos: never commit them.

```sh
mkdir -p ../advent-backup
docker compose exec advent node -e "require('better-sqlite3')('/data/advent.db').backup('/data/backup.db').then(()=>console.log('ok'))"
docker compose cp advent:/data/backup.db ../advent-backup/backup.db
docker compose cp advent:/data/photos ../advent-backup/photos
docker compose exec advent rm /data/backup.db
```

To restore: stop the app first, delete the stale `advent.db-wal` and `advent.db-shm` (a leftover
WAL would be replayed onto the restored file), then copy the files in (use your real volume name):

```sh
docker compose down
docker run --rm -v <project>_advent_data:/data -v "$(pwd)/../advent-backup:/backup:ro" advent-calendar sh -c \
  'rm -f /data/advent.db /data/advent.db-wal /data/advent.db-shm && cp /backup/backup.db /data/advent.db && rm -rf /data/photos && cp -r /backup/photos /data/photos'
docker compose up -d
```

## Development

```sh
npm ci
npm test                      # node --test "tests/**/*.test.js"
node scripts/dev-public.js    # public calendar on 127.0.0.1:8100 with sample data
node scripts/dev-admin.js     # admin on 127.0.0.1:8101 with sample data
```

The dev scripts use an in-memory database and a fixed clock (`DEV_NOW` overrides it). Their admin
password is fake and public: for local development only.

## Licence

MIT, see `LICENSE`.

Deploys: pushing to `main` builds the image and dispatches a deploy to the homelab.
