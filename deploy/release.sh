#!/usr/bin/env bash
# Runs on the server, from the shipped app (/opt/invokedb/app/deploy): build the images, run the
# migrations, publish the site, then (re)start everything. Used by `deploy.sh up` and by
# ci-deploy.sh. Caddy (web) keeps running through it (#454): the new site and Caddyfile go on the
# `site` volume and Caddy reloads its config, so it's only recreated when its image or settings
# change.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
compose() { docker compose --env-file /opt/invokedb/prod.env "$@"; }

# A new stamp each time, so the site image fetches the published changelog again (#259)
CHANGELOG_STAMP=$(date +%s)
export CHANGELOG_STAMP
# --profile tools: also the site service's image (the migrate service only reuses the api's)
compose --profile tools build
compose run --rm migrate
compose run --rm site
compose up -d --remove-orphans

# Load the published Caddyfile into the running Caddy (a graceful reload: open connections are
# kept, and a config that fails to load leaves the old one running). If `up` just (re)created
# the container, Caddy already read it; wait for its admin API to answer either way.
for try in $(seq 1 30); do
  if compose exec -T web caddy reload --config /srv/Caddyfile --adapter caddyfile; then
    break
  fi
  [ "$try" -lt 30 ] || { echo "Caddy didn't take the new config" >&2; exit 1; }
  sleep 1
done
compose ps
