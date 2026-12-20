# Install without cloning

The guided installer downloads only the Compose file and Caddy config for the
latest stable GitHub release, writes `.env`, and starts the published images.
It never runs a checkout from `main`.

```bash
curl -fsSL https://raw.githubusercontent.com/SchlangeGoto/open-print-dashboard/main/install.sh | bash
```

The interactive prompts cover:

- the dashboard domain,
- whether OpenPrintDash should run Caddy and obtain TLS, or you already have a
  reverse proxy,
- the app ports when you already have a proxy,
- the first admin email and password.

The install directory (`--dir`, default `/opt/openprintdashboard`), project
name (`--project-name`, default: derived from the install directory) and release tag
(`--tag vX.Y.Z`, default: latest GitHub release) are optional flags. Adding
`--force` reuses the existing secrets and admin values when updating an install
in place. It also keeps every setting it does not manage, so SMTP, the Bambu
Cloud MQTT host, token lifetimes, `COMPOSE_PROFILES`, and bind overrides survive
a re-run. Only the installer's own keys (`IMAGE_TAG`, `APP_VERSION`, `DOMAIN`,
the proxy mode and binds) are rewritten. Changing `FIRST_SUPERUSER_PASSWORD` only affects the initial account
creation; an account that already exists is changed in the app's account
settings, not by the env file.

## Bundled Caddy

Choose option 1. Caddy listens on 80/443 and obtains a certificate for the
domain. Forward TCP 80 and 443 from the router/firewall to the host and point
the DNS record at the server.

## Existing reverse proxy

Choose option 2. The installer binds the frontend to `127.0.0.1:3000` and the
backend to `127.0.0.1:8000`, then prints Caddy and Nginx examples. The proxy
must route:

- `/api/*` to `127.0.0.1:8000`
- everything else to `127.0.0.1:3000`

If the proxy runs on another machine, the installer can bind the two ports to
the network instead; restrict them with a firewall so only the proxy reaches
them.

## Updates

The installer enables the `updater` sidecar. A superuser sees an **Updates**
card in Settings. It checks the latest stable GitHub release, shows the current
and available version, and after confirmation updates only the backend and
frontend containers to that release tag. The database and uploads stay in the
named volumes.

If the new backend does not become healthy before a database migration, the
updater restores the previous tag automatically. If the new image already
migrated the database, automatic rollback is skipped and the card shows the
database backup path; restore that backup before downgrading.

An update also refreshes `compose.ghcr.yml` from the release tag it is
installing, and validates it with `docker compose config` before anything is
replaced. Without that, a release that changed environment variables, volumes or
container settings on `backend`/`frontend` could not be applied from the
dashboard: the images would move while the Compose file stayed frozen at install
time. The updater sidecar itself is not recreated during a dashboard update and
refreshes on the next manual `docker compose up -d`. The previous file is kept
in `updater_private` and restored with the `.env` snapshot whenever an update
rolls back. Set `UPDATER_REFRESH_CONFIG=0` in `.env` to keep the installed file
untouched.

If the sidecar is restarted while an update is running, it recovers on start:
it restores the previous tag when the database revision did not move, and stops
with the backup path when a migration already committed. The recovery journal
and `.env` snapshot live in the root-only `updater_private` volume, so the
application container cannot rewrite them.

If the updated stack never becomes healthy, the card retries ten times and then
marks the update as blocked and asks for manual intervention. While the journal
is stuck the updater rejects new requests, so a queued update cannot start on
its own once the journal is cleared. To clear the journal without touching the
data volumes (default project name):

```bash
docker run --rm -v openprintdashboard_updater_private:/p alpine \
  rm -f /p/journal /p/env.backup /p/compose.backup
```

The dump lives in the `updater_data` volume. Each attempt gets its own file, and
the card shows the exact path. With the default project name, restore into a
fresh database so a failed migration cannot leave objects behind:

```bash
(
  set -e
  RESTORE_SQL=$(mktemp /tmp/opd-restore.XXXXXX)
  trap 'rm -f "$RESTORE_SQL"' EXIT

  # 1. Verify and extract the exact dump shown in the update status.
  BACKUP=pre-update-X.Y.Z-YYYYMMDDTHHMMSSZ-PID.sql.gz
  docker run --rm -v openprintdashboard_updater_data:/d alpine \
    sh -c "gunzip -t /d/$BACKUP"
  docker run --rm -v openprintdashboard_updater_data:/d alpine \
    sh -c "gunzip -c /d/$BACKUP" > "$RESTORE_SQL"

  # 2. Read and validate the database names from .env. Strip one layer of
  # matching quotes only, the way Compose does, so a value such as
  # POSTGRES_DB='"prod"' is rejected instead of silently becoming "prod".
  DB_USER=$(sed -n 's/^POSTGRES_USER=//p' .env | head -n1 | \
    sed -e 's/^"\([^"]*\)"$/\1/' -e 't' -e "s/^'\([^']*\)'$/\1/")
  DB_NAME=$(sed -n 's/^POSTGRES_DB=//p' .env | head -n1 | \
    sed -e 's/^"\([^"]*\)"$/\1/' -e 't' -e "s/^'\([^']*\)'$/\1/")
  DB_USER=${DB_USER:-opd}
  DB_NAME=${DB_NAME:-openprintdashboard}
  printf '%s' "$DB_USER" | grep -Eq '^[A-Za-z0-9_]+$' || \
    { echo "POSTGRES_USER must contain only letters, digits and underscores" >&2; exit 1; }
  printf '%s' "$DB_NAME" | grep -Eq '^[A-Za-z0-9_]+$' || \
    { echo "POSTGRES_DB must contain only letters, digits and underscores" >&2; exit 1; }

  # 3. Stop everything that writes to the database and recreate it empty.
  docker compose -f compose.ghcr.yml stop backend updater
  docker compose -f compose.ghcr.yml exec -T db psql -U "$DB_USER" -d postgres \
    -c "DROP DATABASE IF EXISTS \"$DB_NAME\""
  docker compose -f compose.ghcr.yml exec -T db psql -U "$DB_USER" -d postgres \
    -c "CREATE DATABASE \"$DB_NAME\" TEMPLATE template0"

  # 4. Restore and stop on the first error.
  docker compose -f compose.ghcr.yml exec -T db psql -X -v ON_ERROR_STOP=1 \
    -U "$DB_USER" -d "$DB_NAME" < "$RESTORE_SQL"
)

# 5. Set IMAGE_TAG and APP_VERSION in .env back to the previous release.
docker compose -f compose.ghcr.yml up -d
```

With an existing reverse proxy, add `-f compose.override.yml` to the Compose
commands. The volume name follows the Compose project name; use
`docker volume ls` if you changed it. Use the exact backup filename from the
status, not a wildcard: a retry for the same release keeps the previous dump
too.

The updater needs `/var/run/docker.sock`. That is root-equivalent on the host;
only the fixed updater image has it. The image accepts a single `X.Y.Z` tag and
cannot run arbitrary commands.

Releases before the updater image existed are installed without the sidecar. In
that case the installer comments `COMPOSE_PROFILES=updater` out with an
auto-disabled marker (so a later `--force` upgrade to a release with the image
can re-enable it; delete that marker line to keep the sidecar off permanently)
and prints the manual update commands instead.

### Manual fallback

To disable dashboard updates, stop the sidecar before removing the profile, then
change `IMAGE_TAG` and `APP_VERSION` in the install directory's `.env` and pull
and recreate:

```bash
docker compose -f compose.ghcr.yml stop updater
docker compose -f compose.ghcr.yml rm -f updater
# then remove COMPOSE_PROFILES=updater from .env

# bundled Caddy
docker compose -f compose.ghcr.yml pull
docker compose -f compose.ghcr.yml up -d

# existing proxy
docker compose -f compose.ghcr.yml -f compose.override.yml pull db backend frontend
docker compose -f compose.ghcr.yml -f compose.override.yml up -d db backend frontend
```

The named volumes `postgres_data` and `backend_data` are never removed by these
commands. Back up `.env` separately: it contains the admin password and the
keys for stored Bambu credentials. Updates always use an explicit release tag,
never a build from `main`.
