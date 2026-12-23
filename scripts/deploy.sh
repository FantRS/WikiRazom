#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
docker compose config --quiet
docker compose build server web
# Containers of services the compose file no longer has go first, the single app of older versions among them: it holds
# the site's port and would keep writing to the database the setup is about to update. The volumes stay.
docker compose up -d --wait --remove-orphans postgres
# The first deploy creates the administrator; later ones only update, so they ask for nothing.
status=0
docker compose run --rm --no-deps -T server node --import tsx server/src/setup.ts --needed || status=$?
if [[ $status -eq 10 ]]; then
  echo 'Already set up: updating'
elif [[ $status -ne 0 ]]; then
  exit "$status"
else
  if [[ -z ${WIKIRAZOM_ADMIN_EMAIL:-} ]]; then read -rp 'Admin email: ' WIKIRAZOM_ADMIN_EMAIL; fi
  if [[ -z ${WIKIRAZOM_ADMIN_NAME:-} ]]; then read -rp 'Admin name: ' WIKIRAZOM_ADMIN_NAME; fi
  if [[ -z ${WIKIRAZOM_ADMIN_PASSWORD:-} ]]; then
    read -rsp 'Admin password (at least 16 characters): ' WIKIRAZOM_ADMIN_PASSWORD
    echo
    read -rsp 'Repeat password: ' confirmation
    echo
    [[ "$confirmation" == "$WIKIRAZOM_ADMIN_PASSWORD" ]] || { echo 'Passwords differ' >&2; exit 1; }
  fi
  export WIKIRAZOM_ADMIN_EMAIL WIKIRAZOM_ADMIN_NAME WIKIRAZOM_ADMIN_PASSWORD
  docker compose run --rm --no-deps -T -e WIKIRAZOM_ADMIN_EMAIL -e WIKIRAZOM_ADMIN_NAME -e WIKIRAZOM_ADMIN_PASSWORD server node --import tsx server/src/setup.ts
fi
docker compose up -d --wait server web
docker compose ps
