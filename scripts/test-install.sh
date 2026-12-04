#!/usr/bin/env bash
# Regression tests for the guided installer. They stub docker and curl so no
# daemon, registry or network is needed, then re-run --force against prepared
# install directories and assert what lands in .env and compose.override.yml.
set -euo pipefail

REPO_DIR=$(cd "$(dirname "$0")/.." && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

FIXTURES="$WORK/fixtures"
STUBS="$WORK/stubs"
mkdir -p "$FIXTURES" "$STUBS"

printf 'services: {}\n' > "$FIXTURES/compose.ghcr.yml"
printf ':80 { respond "ok" }\n' > "$FIXTURES/Caddyfile"

cat > "$STUBS/curl" <<'EOF'
#!/usr/bin/env bash
url="${@: -3:1}"
out="${@: -1}"
cp "$CURL_FIXTURES/$(basename "$url")" "$out"
EOF
cat > "$STUBS/docker" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
chmod +x "$STUBS/curl" "$STUBS/docker"

fail() {
  echo "FAIL: $*" >&2
  if [ -n "${CASE_DIR:-}" ] && [ -f "$CASE_DIR/out.log" ]; then
    cat "$CASE_DIR/out.log" >&2
  fi
  exit 1
}

assert_line() {
  grep -qx "$1" "$CASE_DIR/.env" || fail "expected .env line: $1"
}

run_installer() {
  name="$1"
  shift
  CASE_DIR="$WORK/$name"
  mkdir -p "$CASE_DIR/deploy"
  cp "$FIXTURES/compose.ghcr.yml" "$CASE_DIR/compose.ghcr.yml"
  cp "$FIXTURES/Caddyfile" "$CASE_DIR/deploy/Caddyfile"
  if [ "${LEGACY_OVERRIDE:-0}" = 1 ]; then
    touch "$CASE_DIR/compose.override.yml"
  fi
  cat > "$CASE_DIR/.env"
  (
    # Run from a different directory: the installer must read the existing
    # .env by its absolute path, not from the caller's working directory.
    cd "$WORK"
    PATH="$STUBS:$PATH" CURL_FIXTURES="$FIXTURES" \
      bash "$REPO_DIR/install.sh" --dir "$CASE_DIR" --force \
      --non-interactive --tag v0.1.2 "$@" > "$CASE_DIR/out.log" 2>&1
  ) || fail "installer exited for $name"
}

# An external-proxy install must keep its mode, bind and ports, and keep the
# settings the installer does not manage.
run_installer proxy <<'ENV'
COMPOSE_PROJECT_NAME='openprintdashboard'
DOMAIN='print.example.com'
IMAGE_TAG=0.1.1
APP_VERSION=0.1.1
OPD_PROXY_MODE=existing
COMPOSE_PROFILES=updater
POSTGRES_USER='opd'
POSTGRES_PASSWORD='pgsecret'
POSTGRES_DB='openprintdashboard'
SECRET_KEY='secretkey'
BAMBU_CREDENTIALS_KEY='bambukey'
FIRST_SUPERUSER='admin@example.com'
FIRST_SUPERUSER_PASSWORD='adminpassword'
APP_BIND='0.0.0.0'
APP_PORT=8080
API_BIND='0.0.0.0'
API_PORT=8081
SMTP_HOST='mail.example.com'
SMTP_PORT=587
UPDATE_GITHUB_TOKEN='ghp_token'
ENV

assert_line 'OPD_PROXY_MODE=existing'
assert_line "APP_BIND='0.0.0.0'"
assert_line 'APP_PORT=8080'
assert_line 'API_PORT=8081'
assert_line "SMTP_HOST='mail.example.com'"
assert_line 'SMTP_PORT=587'
assert_line "UPDATE_GITHUB_TOKEN='ghp_token'"
assert_line 'IMAGE_TAG=0.1.2'
[ -f "$CASE_DIR/compose.override.yml" ] || fail "external proxy lost its override"
[ "$(grep -c '^APP_PORT=' "$CASE_DIR/.env")" = 1 ] || fail "APP_PORT duplicated"

# A bundled install must reuse its domain, so --force works without --domain.
run_installer bundled <<'ENV'
COMPOSE_PROJECT_NAME='openprintdashboard'
DOMAIN='print.example.com'
IMAGE_TAG=0.1.1
APP_VERSION=0.1.1
OPD_PROXY_MODE=bundled
COMPOSE_PROFILES=updater
POSTGRES_USER='opd'
POSTGRES_PASSWORD='pgsecret'
POSTGRES_DB='openprintdashboard'
SECRET_KEY='secretkey'
BAMBU_CREDENTIALS_KEY='bambukey'
FIRST_SUPERUSER='admin@example.com'
FIRST_SUPERUSER_PASSWORD='adminpassword'
ENV

assert_line "DOMAIN='print.example.com'"
assert_line 'OPD_PROXY_MODE=bundled'
[ ! -f "$CASE_DIR/compose.override.yml" ] || fail "bundled install kept an override"

# Installs from before OPD_PROXY_MODE used an override file instead.
LEGACY_OVERRIDE=1 run_installer legacy <<'ENV'
COMPOSE_PROJECT_NAME='openprintdashboard'
DOMAIN='print.example.com'
APP_PORT=8080
API_PORT=8081
APP_BIND='127.0.0.1'
API_BIND='127.0.0.1'
POSTGRES_USER='opd'
POSTGRES_PASSWORD='pgsecret'
POSTGRES_DB='openprintdashboard'
SECRET_KEY='secretkey'
BAMBU_CREDENTIALS_KEY='bambukey'
FIRST_SUPERUSER='admin@example.com'
FIRST_SUPERUSER_PASSWORD='adminpassword'
ENV

assert_line 'OPD_PROXY_MODE=existing'
assert_line 'APP_PORT=8080'

# Switching an existing proxy install to bundled drops the old port keys.
run_installer switched --proxy bundled --domain new.example.com <<'ENV'
COMPOSE_PROJECT_NAME='openprintdashboard'
DOMAIN='print.example.com'
APP_VERSION=0.1.1
OPD_PROXY_MODE=existing
COMPOSE_PROFILES=updater
POSTGRES_USER='opd'
POSTGRES_PASSWORD='pgsecret'
POSTGRES_DB='openprintdashboard'
SECRET_KEY='secretkey'
BAMBU_CREDENTIALS_KEY='bambukey'
FIRST_SUPERUSER='admin@example.com'
FIRST_SUPERUSER_PASSWORD='adminpassword'
APP_BIND='0.0.0.0'
APP_PORT=8080
API_BIND='0.0.0.0'
API_PORT=8081
ENV

assert_line 'OPD_PROXY_MODE=bundled'
assert_line "DOMAIN='new.example.com'"
[ "$(grep -c '^APP_PORT=' "$CASE_DIR/.env")" = 0 ] || fail "stale APP_PORT kept"
[ "$(grep -c '^API_PORT=' "$CASE_DIR/.env")" = 0 ] || fail "stale API_PORT kept"
[ ! -f "$CASE_DIR/compose.override.yml" ] || fail "switched install kept an override"

echo "install.sh checks passed"
