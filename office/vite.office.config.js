import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import net from 'node:net';
import { mergeConfig } from 'vite';
import upstream from '../vite.config.js';

// Without working IPv6, Node drops an IPv4 connect after 250 ms and then times
// out on far servers (NASA FIRMS takes about 300 ms). curl does not.
net.setDefaultAutoSelectFamilyAttemptTimeout(3000);

const ROOT = new URL('../', import.meta.url);

const ESRI = ["'https://services.arcgisonline.com/", "globalThis.location.origin + '/_tiles/esri/"];
const REEARTH = ["'https://terrain.reearth.land/", "globalThis.location.origin + '/_tiles/reearth/"];

const REWRITES = [
  ['src/maps/attribution.js', ESRI, 2],
  ['src/maps/globeEngine.js', ESRI, 1],
  ['src/render/cesium/mapImagery.js', ESRI, 1],
  ['src/maps/keylessTerrain.js', REEARTH, 1],
];

const FIRST_SAFE_VITE_FOR_NETWORK_DEV_SERVER = {
  6: [6, 4, 6],
  7: [7, 3, 8],
  '8.1': [8, 1, 7],
  '8.2': [8, 2, 5],
  '8.3': [8, 3, 7],
};

function refuseVulnerableVite() {
  const installed = JSON.parse(readFileSync(new URL('node_modules/vite/package.json', ROOT), 'utf8')).version;
  const isStableRelease = /^[0-9]+\.[0-9]+\.[0-9]+$/.test(installed);
  const [major, minor, patch] = installed.split('.').map(Number);
  const firstSafe =
    FIRST_SAFE_VITE_FOR_NETWORK_DEV_SERVER[`${major}.${minor}`] ?? FIRST_SAFE_VITE_FOR_NETWORK_DEV_SERVER[major];
  const newerThanTable = major > 8 || (major === 8 && minor > 3);
  const isSafe =
    isStableRelease &&
    (newerThanTable ||
    (firstSafe !== undefined &&
      (minor > firstSafe[1] || (minor === firstSafe[1] && patch >= firstSafe[2]))));
  if (!isSafe)
    throw new Error(
      `[office] Vite ${installed} has GHSA-p4f5-76q4-ffq7 (dev server RCE) and GHSA-8g5g-mxqh-grgj. ` +
        'Refusing to serve the office network (prereleases are refused too). Update vite in package-lock.json.',
    );
}

const count = (text, needle) => text.split(needle).length - 1;

function warnWhenUpstreamMovedAMapUrl() {
  for (const [file, [from], expected] of REWRITES) {
    let found = 0;
    try {
      found = count(readFileSync(new URL(file, ROOT), 'utf8'), from);
    } catch {
      found = 0;
    }
    if (found !== expected)
      console.warn(
        `[office] WARNING ${file}: expected ${expected} x ${from}, found ${found}. ` +
          'Those tiles now bypass the office cache; update office/vite.office.config.js.',
      );
  }
}

function sameOriginMapUrls() {
  return {
    name: 'gev-office-tile-cache',
    enforce: 'pre',
    transform(code, id) {
      const path = id.split('?')[0];
      let out = code;
      for (const [file, [from, to]] of REWRITES)
        if (path.endsWith('/' + file)) out = out.split(from).join(to);
      return out === code ? null : { code: out, map: null };
    },
  };
}

// Browsers allow the microphone only over https. The app refuses key-spending
// requests that come through a reverse proxy, so it terminates TLS itself: a
// second listener beside the plain one, off until a certificate is configured.
function officeHttps() {
  // The same listener for the dev server and for `vite preview` (a build).
  const install = (server) => {
    const { GEV_TLS_CERT, GEV_TLS_KEY, GEV_TLS_PORT = '443' } = process.env;
    if (!GEV_TLS_CERT || !GEV_TLS_KEY || !server.httpServer) return;
    const off = (error) => console.warn(`[office] https is off: ${error.code ?? error.message}`);
    let secure;
    try {
      secure = createServer({ cert: readFileSync(GEV_TLS_CERT), key: readFileSync(GEV_TLS_KEY) }, server.middlewares);
    } catch (error) {
      off(error);
      return;
    }
    secure.on('error', off);
    secure.on('upgrade', (...args) => server.httpServer.emit('upgrade', ...args));
    server.httpServer.once('listening', () => secure.listen(Number(GEV_TLS_PORT), '0.0.0.0'));
    server.httpServer.once('close', () => secure.close());
  };
  return { name: 'gev-office-https', configureServer: install, configurePreviewServer: install };
}

// Office start is quiet. On a browser's first visit, Smart Layers (the feeds
// that switch themselves on as you zoom), the first-launch window and the
// Stories card start off, so the globe opens without thousands of live
// contacts and their downloads. Written once per browser: whatever the visitor
// turns back on afterwards is kept. GEV_QUIET_START=0 turns this off.
const QUIET_START = `try{var s=localStorage;if(s.getItem('gev:office-quiet-start:v1')!=='1'){s.setItem('gev:smart-layers:v1','0');s.setItem('gev:first-run-mission:v1','suppressed');s.setItem('gevStoriesPopSeen','1');s.setItem('gev:office-quiet-start:v1','1');}}catch(e){}`;

// Served as its own file: the app's Content-Security-Policy (script-src 'self')
// refuses inline scripts. A classic script in <head> runs before the app's module.
const QUIET_START_PATH = '/office-quiet-start.js';

function officeQuietStart() {
  const on = process.env.GEV_QUIET_START !== '0';
  // Returns nothing on purpose: a function returned from configureServer is
  // run by Vite as a post hook.
  const serve = ({ middlewares }) => {
    middlewares.use(QUIET_START_PATH, (req, res) => {
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.end(QUIET_START);
    });
  };
  return {
    name: 'gev-office-quiet-start',
    configureServer: on ? serve : undefined,
    configurePreviewServer: on ? serve : undefined,
    transformIndexHtml() {
      if (!on) return undefined;
      return [{ tag: 'script', attrs: { src: QUIET_START_PATH }, injectTo: 'head-prepend' }];
    },
  };
}

// The Regions board (office/board/): county lists and pins with notes, kept by
// the mapboard service and proxied below on this origin at /_board. Injected before Vite
// reads the page, so it is built with the app and shares the app's modules
// (Cesium, the pointer and the label host keep state per module).
// GEV_OFFICE_BOARD=0 leaves it out. Live pointers (everyone's cursor on the
// globe) ride a WebSocket proxied at /_live; GEV_OFFICE_LIVE=0 turns them off.
const BOARD_ENTRY = '/office/board/entry.js';

function officeBoard() {
  const on = process.env.GEV_OFFICE_BOARD !== '0';
  return {
    name: 'gev-office-board',
    transformIndexHtml: {
      order: 'pre',
      handler() {
        if (!on) return undefined;
        return [{ tag: 'script', attrs: { type: 'module', src: BOARD_ENTRY }, injectTo: 'body' }];
      },
    },
  };
}

/**
 * Change one spot in an upstream file as it is built, leaving the file itself
 * alone. If upstream moves that spot the change cannot apply, so the server
 * log says so at start-up instead of the feature silently going back.
 */
function patchUpstream({ name, file, from, to, on, what }) {
  if (on) {
    let found = 0;
    try {
      found = count(readFileSync(new URL(file, ROOT), 'utf8'), from);
    } catch {
      found = 0;
    }
    if (found !== 1)
      console.warn(
        `[office] WARNING ${file}: ${what} moved (found ${found}). ` +
          'The office change is not applied; update office/vite.office.config.js.',
      );
  }
  return {
    name,
    enforce: 'pre',
    transform(code, id) {
      if (!on || !id.split('?')[0].endsWith('/' + file)) return null;
      const out = typeof to === 'function' ? to(code) : code.replace(from, to);
      return out === code ? null : { code: out, map: null };
    },
  };
}

// Stories (guided tours on the globe) is off in the office until the team
// wants it: gev's own "not offered here" mode, the one an inline embed uses.
// The Stories button is gone, Stories links and the voice command do nothing.
// GEV_OFFICE_STORIES=1 brings it back.
const officeStoriesOff = () =>
  patchUpstream({
    name: 'gev-office-stories-off',
    file: 'src/app/tools.js',
    from: 'available: !isEmbeddedInline(),',
    to: 'available: false, // office: Stories off (GEV_OFFICE_STORIES=1 turns it on)',
    on: process.env.GEV_OFFICE_STORIES !== '1',
    what: 'the Stories switch',
  });

// Search finds coordinates inside pasted text ("Store 12 - 30.2672, -97.7431",
// map links, degrees and minutes; office/search/looseCoordinates.js). gev's
// strict parser still answers first; the office reader runs only when it says
// no. Every place that reads typed coordinates uses this one function.
// GEV_OFFICE_LOOSE_COORDS=0 keeps search strict.
const COORDS_EXPORT = 'export function parseCoordinateQuery(query) {';
const officeLooseCoordinates = () =>
  patchUpstream({
    name: 'gev-office-loose-coordinates',
    file: 'src/search/coordinateParser.js',
    from: COORDS_EXPORT,
    to: (code) =>
      code.includes(COORDS_EXPORT)
        ? code.replace(COORDS_EXPORT, 'function strictParseCoordinateQuery(query) {') +
          `
import { looseCoordinates as officeLooseCoordinates } from '../../office/search/looseCoordinates.js';
/** Office: the strict reading first, then coordinates found inside pasted text. */
export function parseCoordinateQuery(query) {
  const strict = strictParseCoordinateQuery(query);
  if (strict) return strict;
  const point = officeLooseCoordinates(query);
  return point && { ...point, label: formatCoordinateLabel(point.lat, point.lon) };
}
`
        : code,
    on: process.env.GEV_OFFICE_LOOSE_COORDS !== '0',
    what: 'the coordinate parser',
  });

export default async (env) => {
  refuseVulnerableVite();
  warnWhenUpstreamMovedAMapUrl();
  const base = typeof upstream === 'function' ? await upstream(env) : upstream;
  const tileCache = process.env.GEV_TILE_CACHE_URL || 'http://127.0.0.1:4180';
  const board = process.env.GEV_BOARD_URL || 'http://127.0.0.1:4190';
  return mergeConfig(base, {
    plugins: [
      sameOriginMapUrls(),
      officeStoriesOff(),
      officeLooseCoordinates(),
      officeHttps(),
      officeQuietStart(),
      officeBoard(),
    ],
    // `vite preview` uses server.proxy too.
    server: {
      proxy: {
        '/_tiles': { target: tileCache, changeOrigin: false },
        // Not under /api: gev answers unknown /api routes itself, before any proxy.
        '/_board': { target: board, changeOrigin: false, rewrite: (path) => path.replace(/^\/_board/, '/api/board') },
        '/_live': {
          target: board,
          ws: true,
          changeOrigin: false,
          rewrite: (path) => path.replace(/^\/_live/, '/api/board/live'),
        },
      },
    },
    define: {
      __OFFICE_LIVE__: JSON.stringify(process.env.GEV_OFFICE_LIVE !== '0'),
      __OFFICE_STORIES__: JSON.stringify(process.env.GEV_OFFICE_STORIES === '1'),
    },
  });
};
