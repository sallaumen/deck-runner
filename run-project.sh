#!/bin/sh
set -eu
export MIX_ENV=test AGENT_BOARD_ENV_FILE=/nonexistent-deck-runner-env
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0="$PWD"
case "$DECK_PROFILE" in
  mix)
    if [ "${1-}" = mix ] && [ "${2-}" = dialyzer ]; then
      # Keep the same dev environment as a normal mix dialyzer. Reuse core PLTs
      # along with the image/lock/lane-specific _build cache, never across lanes.
      export MIX_ENV=dev
      dialyzer_home="$PWD/_build/.deck-runner-dialyzer"
      if [ ! -f "$dialyzer_home/.seeded" ]; then
        runuser -u runner -- mkdir -p "$dialyzer_home"
        runuser -u runner -- cp -a "$MIX_HOME/." "$dialyzer_home/"
        runuser -u runner -- touch "$dialyzer_home/.seeded"
      fi
      export MIX_HOME="$dialyzer_home"
      runuser -u runner -- mix deps.get
      exec runuser -u runner -- "$@"
    fi
    boot_start=$(date +%s)
    for cluster in /etc/postgresql/*/main; do
      [ -d "$cluster" ] || { echo "Missing PostgreSQL cluster" >&2; exit 1; }
      version=$(basename "$(dirname "$cluster")"); break
    done
    pg_conftool "$version" main set port "$DECK_DB_PORT"
    pg_ctlcluster "$version" main start
    if [ "$DECK_DB_USER" = postgres ]; then
      role_sql="ALTER ROLE postgres PASSWORD 'postgres';"
    else
      role_sql="CREATE ROLE $DECK_DB_USER WITH LOGIN CREATEDB PASSWORD '$DECK_DB_USER';"
    fi
    (cd /tmp && runuser -u postgres -- psql -v ON_ERROR_STOP=1 -c "$role_sql")
    deps_start=$(date +%s)
    runuser -u runner -- mix deps.get
    command_start=$(date +%s)
    printf 'Deck Runner · PostgreSQL %ss · mix deps.get %ss · início do comando %s UTC\n' \
        "$((deps_start-boot_start))" "$((command_start-deps_start))" "$(date -u +%T)"
    exec runuser -u runner -- "$@"
    ;;
  python) exec runuser -u runner -- "$@" ;;
  node)
    if [ "${DECK_MIX_ASSETS_GATE:-0}" = 1 ] &&
        [ "$#" -eq 4 ] && [ "$1" = npm ] && [ "$2" = test ] &&
        [ "$3" = --prefix ] && [ "$4" = assets ]; then
      # A Mix repository's frontend gate uses the same lock as local npm ci.
      test -f assets/package.json && test -f assets/package-lock.json || {
        echo "Missing assets/package.json or assets/package-lock.json" >&2
        exit 2
      }
      npm ci --prefix assets --no-audit --no-fund
    elif [ -f package-lock.json ]; then npm ci --no-audit --no-fund;
    elif [ -f package.json ]; then npm install --no-audit --no-fund; fi
    exec "$@"
    ;;
esac
exit 2
