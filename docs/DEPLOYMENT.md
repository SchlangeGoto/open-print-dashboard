# Deployment

See [`RELEASING.md`](RELEASING.md) for the complete release checklist: version
prep, PR, tag push, workflows, and verification.

## Compose files

| File | Use |
| --- | --- |
| `compose.yml` | Local development. Mounts source, runs `fastapi dev` and `next dev`, exposes PostgreSQL and Mailpit |
| `compose.prod.yml` | Production built from source. `fastapi run`, standalone `node server.js`, no source mounts, no database port, no Mailpit |
| `compose.ghcr.yml` | Production using published GHCR images. Caddy serves the frontend and proxies `/api` to the backend |
| `compose.public.yml` | Public marketing site and demo from GHCR images, publishing on loopback behind the host proxy |

Do not use `compose.yml` for a public deployment: it runs development servers
and exposes the database.

## Source build (compose.prod.yml)

```bash
git clone https://github.com/SchlangeGoto/open-print-dashboard.git
cd open-print-dashboard
cp .env.example .env
```

Edit `.env` and set at least:

```dotenv
SECRET_KEY=<openssl rand -hex 32>   # or leave empty to auto-generate
POSTGRES_PASSWORD=<a long random password>
NEXT_PUBLIC_API_URL=https://api.example.com
FRONTEND_HOST=https://dashboard.example.com
```

Then:

```bash
docker compose -f compose.prod.yml up -d --build
```

The frontend and API are exposed separately on `:3000` and `:8000`. Put a
reverse proxy in front for TLS.

## Prebuilt images (compose.ghcr.yml)

`Release Containers` publishes multi-arch images to GHCR on every `v*` tag:

- `ghcr.io/schlangegoto/open-print-dashboard/backend`
- `ghcr.io/schlangegoto/open-print-dashboard/frontend`
- `ghcr.io/schlangegoto/open-print-dashboard/site`
- `ghcr.io/schlangegoto/open-print-dashboard/demo`

After the first `Release Containers` run, open each package under the
repository's **Packages** tab and set its visibility to **Public**, or run
`docker login ghcr.io` on the server with a token that can read packages.
Otherwise `docker compose pull` cannot fetch the images.

The frontend image is built with an empty `NEXT_PUBLIC_API_URL`, so the browser
calls `/api/v1` on the same origin. Caddy proxies `/api/*` to the backend; no
separate API hostname is needed.

```bash
cp .env.example .env
```

Edit `.env` and set:

```dotenv
SECRET_KEY=<openssl rand -hex 32>       # or leave empty to auto-generate
POSTGRES_PASSWORD=<openssl rand -hex 32> # URL-safe; it is embedded in DATABASE_URL
DOMAIN=dashboard.example.com
FRONTEND_HOST=https://dashboard.example.com
IMAGE_PREFIX=ghcr.io/schlangegoto/open-print-dashboard
IMAGE_TAG=0.2.0
```

The `:latest` tag moves only when all three release gates pass: the tag is a
plain `vX.Y.Z` semver tag (no pre-release suffix), it is the newest semver tag
merged into `main`, and it was the `main` tip when the guard ran. Pin
`IMAGE_TAG` in production so a skipped promotion cannot leave the server on an
older build.

Use a URL-safe password (hex or base64url) because `DATABASE_URL` embeds it
without URL encoding. If you copied `.env.example`, change `FRONTEND_HOST` from
`http://localhost:3000` to the public URL; otherwise CORS and password-reset
links point at localhost.

Then:

```bash
docker compose -f compose.ghcr.yml pull
docker compose -f compose.ghcr.yml up -d
```

`SECRET_KEY` is generated once and kept. If it is unset (or still the example
placeholder) outside development, the backend generates a random key on first
start and stores it in the `backend_data` volume. Either way, keep it: the
backend derives its credential-encryption key from it, so replacing it makes
existing printer credentials unreadable. Back up that volume, or set the key
explicitly in `.env`.

Point `dashboard.example.com` at the server and open ports 80/443. Caddy obtains
TLS certificates automatically.

Set `FRONTEND_HOST` only if you change the public hostname; `compose.ghcr.yml`
derives it from `DOMAIN`.

## Configuration

| Variable | Notes |
| --- | --- |
| `SECRET_KEY` | Recommended (`openssl rand -hex 32`). If empty, a key is generated into the `backend_data` volume on first start |
| `POSTGRES_PASSWORD` | Required for anything public; change the default |
| `DOMAIN` | Public dashboard hostname for `compose.ghcr.yml` |
| `IMAGE_PREFIX`, `IMAGE_TAG` | GHCR image prefix and release tag |
| `APP_VERSION` | Running release shown in Settings → Updates; the installer sets it |
| `COMPOSE_PROFILES=updater` | Enables the optional updater sidecar in `compose.ghcr.yml` |
| `UPDATER_REFRESH_CONFIG` | Default `1`. A dashboard update refreshes and validates `compose.ghcr.yml` from the target tag; set `0` to keep the installed file |
| `NEXT_PUBLIC_API_URL` | Source-build only. **Build-time** value; rebuild after changing it |
| `FRONTEND_HOST` | Backend CORS allowlist. Set it to the public frontend URL; `.env.example` defaults to localhost |
| `DEMO_MODE` | Demo only. Seeds the demo account/dataset, serves synthetic printer state and disables outbound Bambu Cloud/updater actions. Never enable on a real instance |
| `DEMO_USER_EMAIL`, `DEMO_USER_PASSWORD` | Demo login credentials advertised on the login screen when `DEMO_MODE=true` |
| `SMTP_*`, `EMAILS_FROM_EMAIL` | Optional. If you are not using SMTP, set `EMAILS_FROM_EMAIL=` and `SMTP_HOST=` empty to skip email |

The backend uses a single process because printer connections and the pending
Bambu login are kept in memory. Do not scale the backend to multiple replicas
without moving that state out of process.

## Backend worker

Run exactly **one** backend worker. The printer connection registry and the
pending Bambu login live in process memory; a second worker would open its own
MQTT sessions and see only its own state. `backend/scripts/start.sh` uses
`fastapi run` with the default single worker and refuses to start when
`WEB_CONCURRENCY` is greater than 1.

## Rolling back

Back up the database before downgrading. Several migrations are lossy in
`downgrade()`: printer LAN fields, NFC identifiers, and the one-active-spool
ordering. A downgrade does not restore credentials or tags.

## Updating

Source build:

```bash
git pull
docker compose -f compose.prod.yml up -d --build
```

Prebuilt images:

```bash
# Set IMAGE_TAG=0.3.0 in .env, then pull and restart. Do not export it in the
# shell: Compose reads shell variables before .env, so a leftover export would
# override the pin on later runs.
docker compose -f compose.ghcr.yml pull
docker compose -f compose.ghcr.yml up -d
```

The database lives in the `postgres_data` Docker volume and survives rebuilds.
Migrations run automatically in `backend/scripts/start.sh`.

### Dashboard updates

The guided installer enables the `updater` profile. A superuser sees
Settings → Updates, which checks the latest stable GitHub release and updates
backend/frontend after confirmation. The sidecar takes a `pg_dump` first. If a
new image migrated the database, automatic rollback is skipped and the status
points at the backup; restore it before downgrading. If the sidecar restarts
mid-update, it restores the previous tag when the database revision did not
move, and otherwise stops with the backup path. The updater mounts
`/var/run/docker.sock` (host-root trust boundary). To disable it, stop the
sidecar before removing the profile:

```bash
docker compose -f compose.ghcr.yml stop updater
docker compose -f compose.ghcr.yml rm -f updater
# then remove COMPOSE_PROFILES=updater from .env
```

## Automatic deployment on tags (optional)

`Deploy` (`.github/workflows/deploy.yml`) is a reusable workflow that
`Release Containers` calls as its final job for a plain `vX.Y.Z` tag, after the
version images and the `latest` promotion. It SSHes to the server, checks out
the tag, pulls the matching images, restarts the stack, and calls an optional
health URL.

Both targets are disabled until their `DEPLOY_*` variable is `true`. This keeps
tag releases working before a server is configured.

Automatic deployment shares the `latest` promotion gate: only the newest plain
`vX.Y.Z` tag, created at the then-current `main` tip, deploys. Re-running an
older `Release Containers` run rebuilds its images but does not deploy them, so
a stale rerun cannot silently downgrade production. Rolling back is the manual
dispatch below.

### Server prerequisites

- The repository is cloned on the server at the configured path.
- `.env` is configured and the stack has been started once manually.
- The deploy user can run `docker compose` (normally the `docker` group) and has
  `git` and `curl`.
- The clone has no tracked local changes; untracked files such as `.env` are
  fine.

### Persistent settings on the server

The SSH session starts a fresh shell, so anything you only `export`ed in an
interactive login is gone. The deploy workflow exports `IMAGE_PREFIX` and
`IMAGE_TAG` for the pull and rewrites both lines in the server `.env` (creating
the file for the site stack if it does not exist yet). A later plain
`docker compose ... up -d` therefore uses the same images instead of falling
back to `latest` or to the default prefix, which is what makes a manual
rollback stick. Do not edit those lines by
hand. The dashboard clone needs its normal `.env` from `.env.example`;
deployment fails if it is missing.

### Secrets

| Name | Purpose |
| --- | --- |
| `DEPLOY_SSH_KEY` | Private key for the deploy user |
| `DEPLOY_KNOWN_HOSTS` | `ssh-keyscan` output for every deploy host |

### Variables

| Name | Example | Purpose |
| --- | --- | --- |
| `DEPLOY_DASHBOARD` | `true` | Enable `compose.ghcr.yml` deployment |
| `DASHBOARD_HOST` | `dashboard.example.com` | SSH host |
| `DASHBOARD_USER` | `deploy` | SSH user |
| `DASHBOARD_PATH` | `/opt/open-print-dashboard` | Clone on the server |
| `DASHBOARD_URL` | `https://dashboard.example.com` | Link on the deployment |
| `DASHBOARD_HEALTH_URL` | `https://dashboard.example.com/api/v1/utils/health-check/` | Checked after restart |
| `DEPLOY_SITE` | `true` | Enable `compose.public.yml` deployment |
| `SITE_HOST` | `openprintdash.app` | SSH host |
| `SITE_USER` | `deploy` | SSH user |
| `SITE_PATH` | `/opt/openprint-public` | Clone on the server |
| `SITE_URL` | `https://openprintdash.app` | Link on the deployment |
| `SITE_HEALTH_URL` | `https://openprintdash.app/` | Checked after restart |

### One-time setup

```bash
# Create the key outside the repository clone so it can never be staged.
ssh-keygen -t ed25519 -C "github-actions-deploy" -f ~/.ssh/openprint-deploy -N ""

# Verify the fingerprints, add ~/.ssh/openprint-deploy.pub to
# ~/.ssh/authorized_keys on each server, then:
gh secret set DEPLOY_SSH_KEY -R SchlangeGoto/open-print-dashboard < ~/.ssh/openprint-deploy
ssh-keyscan -H dashboard.example.com openprintdash.app > ~/.ssh/openprint-known-hosts

# ssh-keyscan trusts whatever the network returns. Compare every fingerprint
# with the server's own key read over a trusted channel (for example console
# access) before storing the secret:
#   ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub   # on the server
ssh-keygen -lf ~/.ssh/openprint-known-hosts
gh secret set DEPLOY_KNOWN_HOSTS -R SchlangeGoto/open-print-dashboard < ~/.ssh/openprint-known-hosts

# The private key and host list are only needed for the two `gh secret set`
# commands above.
rm -f ~/.ssh/openprint-deploy ~/.ssh/openprint-known-hosts

gh variable set DEPLOY_DASHBOARD -R SchlangeGoto/open-print-dashboard --body true
gh variable set DASHBOARD_HOST -R SchlangeGoto/open-print-dashboard --body dashboard.example.com
gh variable set DASHBOARD_USER -R SchlangeGoto/open-print-dashboard --body deploy
gh variable set DASHBOARD_PATH -R SchlangeGoto/open-print-dashboard --body /opt/open-print-dashboard
gh variable set DASHBOARD_URL -R SchlangeGoto/open-print-dashboard --body https://dashboard.example.com
gh variable set DASHBOARD_HEALTH_URL -R SchlangeGoto/open-print-dashboard --body https://dashboard.example.com/api/v1/utils/health-check/

gh variable set DEPLOY_SITE -R SchlangeGoto/open-print-dashboard --body true
gh variable set SITE_HOST -R SchlangeGoto/open-print-dashboard --body openprintdash.app
gh variable set SITE_USER -R SchlangeGoto/open-print-dashboard --body deploy
gh variable set SITE_PATH -R SchlangeGoto/open-print-dashboard --body /opt/openprint-public
gh variable set SITE_URL -R SchlangeGoto/open-print-dashboard --body https://openprintdash.app
gh variable set SITE_HEALTH_URL -R SchlangeGoto/open-print-dashboard --body https://openprintdash.app/
```

### Manual deploy and rollback

```bash
gh workflow run deploy.yml -f tag=v0.1.0
```

Use the same command with an older tag to roll back. Back up the database first:
several migrations have lossy downgrades, and redeploying an older image does not
undo a migration.


## Backup

```bash
docker compose -f compose.ghcr.yml exec -T db \
  pg_dump -U opd openprintdashboard > backup.sql
```

Restore:

```bash
cat backup.sql | docker compose -f compose.ghcr.yml exec -T db \
  psql -U opd -d openprintdashboard
```

Use `compose.prod.yml` instead of `compose.ghcr.yml` if that is the stack you
run.

## Public site and demo

`site/` is a static Next.js export. `frontend/` can run as a standalone demo
with `NEXT_PUBLIC_DEMO_MODE=true` (instant in-browser mock for web visitors).
`Release Containers` publishes both as images, and `compose.public.yml` runs
them alongside a real seeded FastAPI demo backend so the native app can connect
through its normal server URL flow:

| Service | Container port | Host binding |
| --- | --- | --- |
| `site` | 8080 | `${SITE_BIND:-127.0.0.1}:${SITE_PORT:-8080}` |
| `demo` | 3000 | `${DEMO_BIND:-127.0.0.1}:${DEMO_PORT:-3000}` |
| `demo-backend` | 8000 | none — internal Compose network only |
| `demo-db` | 5432 | none — internal Compose network only |

`demo-backend` runs the published backend image with `DEMO_MODE=true`. On every
start it idempotently seeds the demo superuser, three synthetic printers
(`DEMO-X1C-0001`, `DEMO-P1S-0002`, `DEMO-A1M-0003`), filaments, spools with
barcodes/RFID tags, recent prints and filament-usage rows. Printer status and
AMS trays are synthetic; outbound Bambu Cloud auth/connections, updater
requests, demo-account changes and setup completion are blocked with HTTP 403.
`demo-db` is PostgreSQL 16 and `demo-backend` has no host port.

The demo image bakes `NEXT_PUBLIC_DEMO_MODE=true`, while `compose.public.yml`
sets `BACKEND_INTERNAL_URL=http://demo-backend:8000` at runtime. Its Next.js
server keeps the in-browser sandbox for web visitors and proxies `/api/*` at
runtime via `app/api/[...path]/route.ts` to the real backend on the same
origin, so no extra reverse-proxy rule is needed for
`https://demo.openprintdash.app/api/v1/...`.

To connect the mobile app to the public demo, use the normal **My own server**
flow and enter `https://demo.openprintdash.app` (no extra demo button). The
login screen calls `/api/v1/setup/status`, sees `demo_mode: true`, and shows
the demo email/password with a **Fill demo credentials** button. The defaults
are `DEMO_USER_EMAIL=demo@openprintdash.app` and
`DEMO_USER_PASSWORD=demo-openprintdash`; override them in the `.env` next to
`compose.public.yml` if needed. `DEMO_SECRET_KEY` is optional; when empty, the
backend generates and persists one in the `demo_backend_data` volume. The
internal database password defaults to `DEMO_POSTGRES_PASSWORD` (or a
demo-only default) and is not reachable from the host.

No reverse proxy is bundled. The proxy already running on the host terminates
TLS and forwards each hostname to its port.

```bash
export IMAGE_PREFIX=ghcr.io/schlangegoto/open-print-dashboard
export IMAGE_TAG=0.2.0

docker compose -f compose.public.yml pull
docker compose -f compose.public.yml up -d --remove-orphans
```

If this host previously ran the bundled Caddy from an older release, remove the
old container once so it cannot keep ports 80/443:

```bash
docker compose -f compose.public.yml down --remove-orphans
```

Point both DNS records at the proxy host and open ports 80/443 there. The
containers bind to loopback by default, so with a proxy on this host route
`openprintdash.app` to `127.0.0.1:8080` and `demo.openprintdash.app` to
`127.0.0.1:3000`.

If the proxy runs on another machine, set both bind addresses to this server's
LAN IP in the `.env` file next to `compose.public.yml`, then start the stack
again so Compose recreates the containers with the new bindings:

```dotenv
SITE_BIND=192.168.0.21
DEMO_BIND=192.168.0.21
```

```bash
docker compose -f compose.public.yml up -d
```

Compose applies port bindings when it creates a container, so a `.env` written
after the first `up` has no effect until the containers are recreated. Then
point the proxy at `192.168.0.21:8080` and `192.168.0.21:3000`, and allow those
ports from the proxy host in the firewall.

If your proxy runs in a container, `127.0.0.1` inside it is the proxy container,
not the host. Either run that proxy with host networking (then `127.0.0.1` is
the host), or attach it to the `openprint-public` network and use `site:8080`
and `demo:3000` as upstreams. The Docker bridge-gateway address does not work
with loopback-only port mappings.

The site image bakes `NEXT_PUBLIC_DEMO_URL` at build time (default
`https://demo.openprintdash.app`). If the demo hostname differs, rebuild the
site image with the matching `--build-arg NEXT_PUBLIC_DEMO_URL=...`.

For local testing, `docker compose -f compose.public.yml up -d` serves the site
at `http://127.0.0.1:8080` and the demo at `http://127.0.0.1:3000`. The seeded
API is reachable on the same origin at `http://127.0.0.1:3000/api/v1/` (for
example `GET /api/v1/utils/health-check/` returns `true` and
`GET /api/v1/setup/status` advertises `demo_mode: true`).

There is no Vercel or Cloudflare dependency. The site and demo are self-hosted.

## Mobile releases (EAS)

The mobile app is not part of the dashboard deployment. Releases use
[EAS Build](https://docs.expo.dev/build/introduction/), which compiles and signs
the artifact in the cloud and stores the signing credentials.

### Push notifications

The mobile app registers an Expo push token after login and unregisters it on
logout or when the server URL changes. The dashboard sends print-finished,
print-failed and spool-loaded notifications through the Expo Push API.

- The token requires the EAS project id in `mobile/app.json`
  (`extra.eas.projectId`); `eas init` sets it.
- Remote push needs a development or release build. Expo Go cannot receive
  remote notifications, and the app silently stays unregistered there.
- Android 13 asks for the notification permission at runtime; the app only
  registers after it is granted.
- The backend needs outbound HTTPS to `exp.host`. No server-side Expo token is
  required for the default public push service.
- Tokens that Expo reports as `DeviceNotRegistered` are deleted automatically.
- Android also needs Firebase: add the Firebase Android app for
  `com.openprintdashboard.app`, download `google-services.json` into `mobile/`,
  commit it (it contains no secrets), and point
  `expo.android.googleServicesFile` at it. The tag workflow builds the
  committed tree, so an ignored or uncommitted file never reaches the build.
- Upload an FCM V1 service account key to EAS (`eas credentials -p android`).
  The Android signing keystore is not an FCM credential and cannot replace it.
- iOS needs an APNs key uploaded to EAS. The signing certificate alone does not
  enable remote push.
- Re-test after changing the bundle id, package name or EAS project: the old
  tokens belong to the old app identity.

A quick check: build two devices, sign in, finish a short print, and confirm
both receive exactly one notification. Then sign out on one device and confirm
it no longer receives the next one.

### Distribution model

**Android ships as a signed APK. There is no Play Store step.** Sideloading an
APK is allowed, so no Play Console account, no AAB, and no store review. Android
may show a Play Protect warning on first install; the user confirms once.

The `production` profile in `mobile/eas.json` still produces an AAB if the app
is ever submitted to Play.

**iOS cannot avoid Apple's signing rules.** There is no unsigned equivalent of
"just install the APK":

| Route | Cost | Limits |
| --- | --- | --- |
| Free Apple ID + AltStore/SideStore | $0 | 7-day expiry, 3 apps, re-sign weekly, needs a Windows/macOS helper |
| Paid Apple Developer Program + ad hoc | $99/year | 100 devices, 12-month validity, install from a link |
| TestFlight / App Store | $99/year + review | Public distribution |

EAS signs iOS device builds with ad hoc provisioning, which requires the paid
program. A free Apple ID cannot be used for cloud builds — that route signs
locally with Xcode or a sideloading helper. Simulation builds need no Apple
account, but need a Mac to run them.

iOS is therefore **not** part of the tag workflow. Set it up separately once a
paid Apple Developer account exists.

### One-time setup

```bash
npm install -g eas-cli   # or: pnpm add -g eas-cli, if npm's prefix is /usr
eas login
cd mobile
eas init                 # writes the Expo project ID into app.json
eas build:configure      # creates/updates eas.json
git add app.json eas.json
git commit -m "chore: configure EAS project"
git push
```

`eas init` changes `mobile/app.json`; commit and push it **before** creating a
release tag. The release workflow checks out the tagged commit, so an
uncommitted project ID cannot work.

Android signing:

```bash
eas credentials -p android   # choose the production profile, let EAS generate
```

Back up the keystore. It is the Play upload key; losing it needs a Google
support request to reset, not a lost app.

Then create an Expo access token and add it as the `EXPO_TOKEN` repository
secret:

```bash
gh secret set EXPO_TOKEN
```

iOS, only if a paid Apple Developer account exists:

```bash
eas credentials -p ios
eas device:create            # register a device UDID, then rebuild
eas build --platform ios --profile preview
```

### Release

Set `expo.version` in `mobile/app.json` to the release version (for example
`0.2.0`), commit it, and push before tagging. EAS `autoIncrement` changes build
numbers, not the user-facing version. See [`RELEASING.md`](RELEASING.md) for
the full release checklist.

```bash
# Add docs/release-notes/v0.2.0.md and push it to main first. Both release
# workflows refuse a tag without it; Release Android uses it verbatim.
git tag v0.2.0
git push origin v0.2.0
```

`Release Android` builds a signed APK with the `preview` profile and attaches
`openprint-dashboard-v0.2.0.apk` to the GitHub Release.

Manual run:

```bash
gh workflow run release-android.yml
```

Locally:

```bash
cd mobile
eas build --platform android --profile preview
```

The separate `Build Mobile APK` workflow produces an unsigned debug APK for
testing. It is not a distribution artifact.

The first EAS build fails until `eas init`, the Android keystore, and
`EXPO_TOKEN` are configured. That is expected.


## Health checks

- Backend: `GET /api/v1/utils/health-check/`
- Frontend: `GET /`
- Database: `pg_isready`

If the frontend loads but API calls fail, check `NEXT_PUBLIC_API_URL` (source
build) or the Caddy `/api` proxy (GHCR stack). If the browser gets CORS errors,
check `FRONTEND_HOST`.
