# Office mode

One server runs God's Eye View for a whole office, so slow PCs and a slow
internet link share one copy of the map instead of each downloading it.

This folder is an add-on. It changes no upstream file, so merging upstream
`main` into this branch never conflicts.

## What it does

- **One app server.** The office opens `http://<server>:4173`. Data feeds
  (satellites, aircraft details, launches, terrain heights, places) were
  already fetched and cached on the server by upstream (`.gev-cache/`).
- **One map cache.** The browser normally downloads the default map straight
  from Esri (World Imagery) and Re:Earth (terrain). `vite.office.config.js`
  points those URLs at the same-origin path `/_tiles/...`, and the dev server
  forwards that path to `nginx.conf`, a disk cache on `127.0.0.1:4180`.
  Each tile crosses the internet once and is then served from the server.
- **Same rules as upstream.** Same-origin paths keep the app's
  Content-Security-Policy unchanged. The cache honours each service's own
  cache headers (Esri 1 day, terrain up to 30 days). After that it asks the
  service whether the tile changed (a small 304 reply), and serves the
  stored copy while the internet is down. It never pre-downloads areas:
  Esri's terms do not allow bulk downloading.
- **A warning instead of a silent bypass.** If an upstream update moves one
  of those URLs, the server log says `[office] WARNING ...` at start-up.

## Run it

Node 24 (see the main README) and nginx.

```bash
npm ci
mkdir -p /var/lib/gev-tiles/{logs,tmp,cache}
sed 's/@RESOLVER@/127.0.0.1/' office/nginx.conf > /var/lib/gev-tiles/nginx.conf   # your DNS server
nginx -p /var/lib/gev-tiles/ -c /var/lib/gev-tiles/nginx.conf -e stderr &
npm run dev -- --config office/vite.office.config.js --host 0.0.0.0 --port 4173 --strictPort
```

`GEV_TILE_CACHE_URL` changes where the cache is (default `http://127.0.0.1:4180`).
A hostname other than an IP must be listed in `GEV_ALLOWED_HOSTS` in `.env`.

On a server, run both as services named `gev` and `gev-tiles`. Then
`office/gev` manages it with one-letter commands:

| Command | Does |
|---|---|
| `gev s` | status: services, map cache size and hits, configured keys |
| `gev k NAME` | set a key in `.env` from a hidden prompt or stdin, restart, show status |
| `gev k` | list the key names `.env.example` documents |
| `gev r` | restart the app |
| `gev u` | pull this branch, `npm ci`, restart |
| `gev l` | last 60 log lines |

`gev k` never prints a key or takes it as an argument. It shows an
8-character sha256 fingerprint for your key log. Restarting needs a sudo rule
for `systemctl restart gev.service`.

## Before you add keys

A server others can reach brokers your keys to all of them. Upstream's
per-IP rate limits are not billing caps. Give each key the narrowest
restriction its provider offers, and set a hard budget at the provider
(see the main README, "Sharing an instance", and `SECURITY.md`).

Voice needs a secure context (HTTPS). Over plain `http://<server>:4173`
the microphone stays off.

## Keeping up with upstream

```bash
git fetch upstream
git merge upstream/main   # no rebase: this branch is shared
git push
```

Then run `gev u` on the server.
