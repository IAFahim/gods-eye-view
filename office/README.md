# Office mode

One server runs God's Eye View for a whole office, so slow PCs and a slow
internet link share one copy of the map instead of each downloading it.

This folder is an add-on. It changes no upstream file, so merging upstream
`main` into this branch never conflicts.

## What it does

- **One app server.** The office opens `http://<server>:4173`. Data feeds
  (satellites, aircraft details, launches, terrain heights, places) were
  already fetched and cached on the server by upstream (`.gev-cache/`).
- **A built app.** `serve.sh` serves a production build: a few dozen files
  instead of about 250 dev modules, so a far or slow link loads the app in
  seconds. On a phone on mobile data, through a relay: about 8 s for the first
  visit and 2 s after that, against 45 s from the dev server. It rebuilds only
  when the code, `package-lock.json` or an `.env` file changed (the map keys
  are baked into the build), and starts the dev server if a build fails.
- **A quiet start.** On a browser's first visit, Smart Layers (the feeds that
  switch themselves on as you zoom), the first-launch window and the Stories
  card start off, so the globe opens without thousands of live contacts.
  Whatever the visitor turns on afterwards is kept. `GEV_QUIET_START=0` turns
  this off.
- **One map cache.** The browser normally downloads the default map straight
  from Esri (World Imagery) and Re:Earth (terrain). `vite.office.config.js`
  points those URLs at the same-origin path `/_tiles/...`, and the app server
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
- **Pins & lists board** (`board/`). A **PINS & LISTS** panel (pin icon) on the left rail (on a
  phone, a map button and a bottom sheet):
  - **County lists.** Click a state, then click counties to add or remove
    them. Search by name or FIPS, paste a list ("Travis County, TX", one per
    line), and copy it or save it as CSV or JSON. Each list has its own
    colour on the map.
  - **Pins & notes, in gev's own UI.** Drop a pin and write in one box:
    the first line is the title, the rest is the note in markdown (bold,
    italic, lists, checkboxes, code, links), with a live preview. Pin
    colours are gev's Draw colours. Clicking a shared pin (on the globe or
    in the list) opens gev's own place card for it (map, weather, daylight,
    Fly to, Pin, Ask GEV), and any place card standing on a shared pin shows
    its note under the buttons with who wrote it, Edit note and Delete (with
    Undo) (`board/cardNote.js`). Notes render through `board/markdown.js`,
    which escapes everything first and keeps only http, https and mailto
    links (`node office/board/markdown.check.mjs`).
  - **Office pins in LAYERS** (`board/pinsLayer.js`): a runtime layer
    under Library, as Data Library entries join, with its count; switching
    it off hides the shared pins (remembered per browser), and gev's turn-off-
    all-layers includes it.
  - **gev's 📌** (on "This view" in Context, or on a place's card) also
    saves a shared pin at the ground height there, so it no longer stays in
    one tab. The same spot again does not add a second one, and unpinning
    in gev leaves the shared pin.
  - **Shared.** Lists and pins are shared with everyone and survive restarts.
    Deleting can be undone. They live in a separate small service, which
    the app server forwards `/_board` to (`GEV_BOARD_URL`, default
    `http://127.0.0.1:4190`). That service keeps a SQLite database with full
    history and timed backups, and other map tools can use it too.
  - The 3,235 county shapes (about 1.5 MB) load only when someone opens
    County lists. `GEV_OFFICE_BOARD=0` turns the panel off.
- **Live pointers** (`board/presence.js`). Like Figma: everyone's pointer
  shows on the globe in their colour with their name, at the place on the
  Earth they point at, so it lines up whatever each person's camera does.
  Pointers glide; one that rests fades a little; one off screen becomes a
  chip on the edge pointing its way (click it to go there). Faces in the top
  bar show who is here; click one to see what that person sees. Click your
  own face to set your name and colour, stop sharing your pointer or hide
  everyone else's. On a phone a finger on the map is the pointer: it follows the finger and stays where it lifted (others see it as a dot). The
  same connection says when a pin or list changed, so everyone sees edits
  within a moment. Pointers are never stored. They travel over a WebSocket
  the app server forwards at `/_live` to the board service.
  `GEV_OFFICE_LIVE=0` turns this off.
- **Coordinates in any shape** (`search/`). gev's search reads a coordinate
  only when the query is nothing else. The office build also finds one inside
  whatever is pasted: `Store 12 - 30.2672, -97.7431 (verified)`, map links
  (Google, OpenStreetMap, Apple, Bing), `Lat: … Long: …`, degrees and
  minutes (`30°16'02"N 97°44'35"W`), GeoJSON, decimal commas. It still
  declines whole numbers inside text, numbers glued to words and pairs out of
  range. gev's own reading goes first; `GEV_OFFICE_LOOSE_COORDS=0` keeps
  search strict. Tests: `node --test office/search/looseCoordinates.check.mjs`.
- **No logo block.** The big logo and "YOUR WINDOW TO THE WORLD" in the
  top-left corner are gone (`board/board.css`); the readout under them moves
  up into their place and the left panels follow. On a phone the live-pointer
  faces take the logo's corner when they fit beside the globe buttons.
- **Fast on phones.** On a touch-only device gev's Auto quality picks an
  office "phone" level (screen resolution, no edge smoothing) and the camera
  stops checking for collisions with 3D buildings, which read their shapes
  back from the graphics chip every frame, and the glow around the Earth is
  drawn only below 100 km (`perf/phoneSky.js`). Measured on a Snapdragon 680
  phone while the camera moves: over a city 16 frames a second before, 53
  after; over the whole globe 10 before, 63 after. The Display panel can
  still pick Balanced or High.
  `GEV_OFFICE_PHONE_FAST=0` leaves gev as it is.
- **Stories off.** gev's Stories (guided tours) is switched off with gev's
  own "not offered here" setting: no Stories button, no SAVE TO STORIES in
  AUTHORING, and Stories links open the plain globe. `GEV_OFFICE_STORIES=1`
  brings it back.

## Run it

Node 24 (see the main README) and nginx.

```bash
npm ci
mkdir -p /var/lib/gev-tiles/{logs,tmp,cache}
sed 's/@RESOLVER@/127.0.0.1/' office/nginx.conf > /var/lib/gev-tiles/nginx.conf   # your DNS server
nginx -p /var/lib/gev-tiles/ -c /var/lib/gev-tiles/nginx.conf -e stderr &
office/serve.sh       # builds when needed (about a minute), then serves on :4173
```

The build is kept in `.gev-cache/office-dist/`. Unknown paths, such as
`/.env`, get the app's own page (the single-page fallback), never a file from
the repository. For development, `npm run dev -- --config office/vite.office.config.js`
still runs the dev server.

`GEV_TILE_CACHE_URL` changes where the cache is (default `http://127.0.0.1:4180`).
A hostname other than an IP must be listed in `GEV_ALLOWED_HOSTS` in `.env`.

On a server, run both as services named `gev` and `gev-tiles`. Then
`office/gev` manages it with one-letter commands:

| Command | Does |
|---|---|
| `gev s` | status: services, map cache size and hits, configured keys |
| `gev k NAME` | set a key in `.env` from a hidden prompt or stdin, restart, show status |
| `gev k` | list the key names `.env.example` documents |
| `gev r` | restart the app (rebuilds first if the code or a key changed) |
| `gev u` | pull this branch, `npm ci`, build, restart |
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
