#!/usr/bin/env bash
# Starts the office server from a production build: a few dozen files instead
# of the dev server's 250 modules, so a slow or far link (a phone on mobile
# data) loads the app in seconds instead of most of a minute.
#
# It builds only when the code, package-lock.json or an .env file changed
# (the map keys are baked into the build), so a plain restart is instant and a
# rebuild takes about a minute. If the build fails, the dev server starts
# instead, so the site stays up. GEV_PORT changes the port (default 4173).
set -uo pipefail
cd "$(dirname "$(readlink -f "$0")")/.." || exit 1
umask 077

CONFIG=office/vite.office.config.js
VITE=node_modules/vite/bin/vite.js
OUT=.gev-cache/office-dist
STAMP_FILE=.gev-cache/office-dist.stamp
PORT="${GEV_PORT:-4173}"
LISTEN=(--host 0.0.0.0 --port "$PORT" --strictPort)

say() { printf '[office] %s\n' "$*"; }

stamp() {
  {
    git rev-parse HEAD
    git diff HEAD
    cat package-lock.json .env .env.local .env.production .env.production.local 2>/dev/null
  } | sha256sum | cut -d' ' -f1
}

dev_server() {
  say "$1; starting the dev server instead"
  exec node "$VITE" --config "$CONFIG" "${LISTEN[@]}"
}

mkdir -p .gev-cache
want="$(stamp)"
if [ ! -f "$OUT/index.html" ] || [ "$(cat "$STAMP_FILE" 2>/dev/null)" != "$want" ]; then
  say "building (code or keys changed; about a minute)"
  started=$SECONDS
  rm -rf "$OUT.new"
  if ! nice -n 19 ionice -c 3 node "$VITE" build --config "$CONFIG" --outDir "$OUT.new" \
      --emptyOutDir --logLevel warn; then
    rm -rf "$OUT.new"
    dev_server "build failed"
  fi
  rm -rf "$OUT.old"
  [ -d "$OUT" ] && mv "$OUT" "$OUT.old"
  mv "$OUT.new" "$OUT"
  rm -rf "$OUT.old"
  printf '%s\n' "$want" > "$STAMP_FILE"
  say "built in $((SECONDS - started)) s"
fi

exec node "$VITE" preview --config "$CONFIG" --outDir "$OUT" "${LISTEN[@]}"
