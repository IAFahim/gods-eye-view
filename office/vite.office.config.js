import { readFileSync } from 'node:fs';
import { mergeConfig } from 'vite';
import upstream from '../vite.config.js';

const ROOT = new URL('../', import.meta.url);
const TILE_CACHE = process.env.GEV_TILE_CACHE_URL || 'http://127.0.0.1:4180';

const ESRI = ["'https://services.arcgisonline.com/", "globalThis.location.origin + '/_tiles/esri/"];
const REEARTH = ["'https://terrain.reearth.land/", "globalThis.location.origin + '/_tiles/reearth/"];
const REWRITES = [
  ['src/maps/attribution.js', ESRI, 2],
  ['src/maps/globeEngine.js', ESRI, 1],
  ['src/render/cesium/mapImagery.js', ESRI, 1],
  ['src/maps/keylessTerrain.js', REEARTH, 1],
];

const count = (text, needle) => text.split(needle).length - 1;
function checkRewrites() {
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

function officeTileCache() {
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

export default async (env) => {
  checkRewrites();
  const base = typeof upstream === 'function' ? await upstream(env) : upstream;
  return mergeConfig(base, {
    plugins: [officeTileCache()],
    server: { proxy: { '/_tiles': { target: TILE_CACHE, changeOrigin: false } } },
  });
};
