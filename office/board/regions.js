/**
 * US states and counties for the Regions board, from the boundary packs gev
 * already bundles (US Census counties, Natural Earth states; both public
 * domain). Loaded only when someone opens the panel.
 *
 * Region references are the ones the mapboard service stores:
 * `us-county:<5-digit FIPS>` and `us-state:<USPS code>`.
 */
import {
  decodeRing,
  normalizeAdminName,
  polygonsContain,
} from '../../src/data/adminBoundaries.js';

const COUNTIES_URL = new URL(
  '../../src/data/local_data/us_census_counties/counties.json',
  import.meta.url,
);
const STATES_URL = new URL(
  '../../src/data/local_data/natural_earth/states_provinces.json',
  import.meta.url,
);

export const countyRef = (geoid) => `us-county:${geoid}`;
export const stateRef = (st) => `us-state:${st}`;

/** Bounding box of rings of [lon, lat]. */
function bboxOf(polygons) {
  let w = 180;
  let s = 90;
  let e = -180;
  let n = -90;
  for (const [outer] of polygons)
    for (const [lon, lat] of outer) {
      if (lon < w) w = lon;
      if (lon > e) e = lon;
      if (lat < s) s = lat;
      if (lat > n) n = lat;
    }
  return [w, s, e, n];
}

const inBox = ([w, s, e, n], lon, lat) =>
  lon >= w && lon <= e && lat >= s && lat <= n;

/** Area of polygons in km² (equal-area sphere approximation, holes subtracted). */
function areaKm2(polygons) {
  const R = 6371.0088;
  const rad = Math.PI / 180;
  const ring = (pts) => {
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const [lon1, lat1] = pts[i];
      const [lon2, lat2] = pts[(i + 1) % pts.length];
      sum +=
        (lon2 - lon1) * rad * (2 + Math.sin(lat1 * rad) + Math.sin(lat2 * rad));
    }
    return Math.abs((sum * R * R) / 2);
  };
  let total = 0;
  for (const [outer, ...holes] of polygons) {
    total += ring(outer);
    for (const hole of holes) total -= ring(hole);
  }
  return total;
}

function centerOf(bbox) {
  return [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2];
}

/** Pole of inaccessibility is overkill here: the bbox centre if inside, else the first vertex's ring centroid. */
function labelPoint(polygons, bbox) {
  const [lon, lat] = centerOf(bbox);
  if (polygonsContain(polygons, lat, lon)) return [lon, lat];
  // Largest part's vertex average, which lands inside for most shapes.
  const outer = polygons
    .map(([o]) => o)
    .sort((a, b) => b.length - a.length)[0];
  let x = 0;
  let y = 0;
  for (const [a, b] of outer) {
    x += a;
    y += b;
  }
  return [x / outer.length, y / outer.length];
}

function decodePolygons(feature, decimals) {
  const d = feature.d ?? decimals;
  return feature.polygons.map((rings) =>
    rings.map((ring) => decodeRing(ring, d)),
  );
}

let loading = null;

/** @returns {Promise<Regions>} */
export function loadRegions() {
  loading ??= Promise.all([
    fetch(COUNTIES_URL).then((r) => {
      if (!r.ok) throw new Error(`county data: HTTP ${r.status}`);
      return r.json();
    }),
    fetch(STATES_URL).then((r) => {
      if (!r.ok) throw new Error(`state data: HTTP ${r.status}`);
      return r.json();
    }),
  ]).then(([countyPack, statePack]) => new Regions(countyPack, statePack));
  loading.catch(() => {
    loading = null;
  });
  return loading;
}

export class Regions {
  constructor(countyPack, statePack) {
    /** @type {Map<string, object>} geoid → county */
    this.counties = new Map();
    /** @type {Map<string, object>} USPS code → state */
    this.states = new Map();

    for (const f of statePack.features) {
      if (f.iso2 !== 'US' || !f.postal) continue;
      const polygons = decodePolygons(f, statePack.meta.decimals);
      const bbox = bboxOf(polygons);
      this.states.set(f.postal, {
        st: f.postal,
        name: f.name,
        polygons,
        bbox,
        label: f.label ?? labelPoint(polygons, bbox),
        counties: [],
        fips: '',
      });
    }
    for (const f of countyPack.features) {
      const polygons = decodePolygons(f, countyPack.meta.decimals);
      const bbox = bboxOf(polygons);
      const county = {
        geoid: f.geoid,
        ref: countyRef(f.geoid),
        name: f.name,
        full: f.full || f.name,
        lsad: f.lsad || '',
        state: f.state,
        st: f.st,
        polygons,
        bbox,
        areaKm2: areaKm2(polygons),
        label: labelPoint(polygons, bbox),
        key: normalizeAdminName(f.full || f.name),
        shortKey: normalizeAdminName(f.name),
      };
      this.counties.set(f.geoid, county);
      let state = this.states.get(f.st);
      if (!state) {
        // Territories (PR, GU, VI, AS, MP) have no Natural Earth admin-1 row
        // under the US: their counties' outline stands in for the state.
        state = {
          st: f.st,
          name: f.state,
          polygons: null,
          bbox: [...bbox],
          label: null,
          counties: [],
          fips: '',
        };
        this.states.set(f.st, state);
      }
      state.counties.push(county);
      state.fips = f.geoid.slice(0, 2);
      if (!state.polygons) {
        state.bbox = [
          Math.min(state.bbox[0], bbox[0]),
          Math.min(state.bbox[1], bbox[1]),
          Math.max(state.bbox[2], bbox[2]),
          Math.max(state.bbox[3], bbox[3]),
        ];
      }
    }
    for (const state of this.states.values()) {
      state.counties.sort((a, b) => a.name.localeCompare(b.name));
      state.key = normalizeAdminName(state.name);
      state.ref = stateRef(state.st);
      state.areaKm2 = state.counties.reduce((sum, c) => sum + c.areaKm2, 0);
      state.label ??= centerOf(state.bbox);
      // Alaska and the Aleutians cross the antimeridian: keep the box on the
      // American side so a fly-to does not circle the globe.
      if (state.bbox[2] - state.bbox[0] > 180) state.bbox = [-179.9, state.bbox[1], -129, state.bbox[3]];
    }
    this.stateList = [...this.states.values()].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
  }

  /** The county under a point, or null. */
  countyAt(lon, lat) {
    for (const county of this.counties.values())
      if (inBox(county.bbox, lon, lat) && polygonsContain(county.polygons, lat, lon))
        return county;
    return null;
  }

  /** The state under a point, or null. */
  stateAt(lon, lat) {
    for (const state of this.states.values())
      if (
        state.polygons &&
        inBox(state.bbox, lon, lat) &&
        polygonsContain(state.polygons, lat, lon)
      )
        return state;
    const county = this.countyAt(lon, lat);
    return county ? this.states.get(county.st) : null;
  }

  /** A county inside one state, cheaper than countyAt. */
  countyIn(st, lon, lat) {
    for (const county of this.states.get(st)?.counties ?? [])
      if (inBox(county.bbox, lon, lat) && polygonsContain(county.polygons, lat, lon))
        return county;
    return null;
  }

  fromRef(ref) {
    const [scheme, code] = String(ref).split(':');
    if (scheme === 'us-county') return this.counties.get(code) ?? null;
    if (scheme === 'us-state') return this.states.get(code) ?? null;
    return null;
  }

  /** States whose name or code matches a word, by USPS code or name. */
  stateNamed(text) {
    const raw = String(text || '').trim();
    if (/^[A-Za-z]{2}$/.test(raw)) return this.states.get(raw.toUpperCase()) ?? null;
    const key = normalizeAdminName(raw);
    return this.stateList.find((s) => s.key === key) ?? null;
  }

  /**
   * Type-ahead over counties and states. Understands "travis", "travis tx",
   * "travis county, texas", a FIPS code, and state names or codes.
   * @returns {Array<{type: 'county'|'state', item: object, score: number}>}
   */
  search(query, limit = 8) {
    const raw = String(query || '').trim();
    if (!raw) return [];
    if (/^\d{5}$/.test(raw)) {
      const county = this.counties.get(raw);
      return county ? [{ type: 'county', item: county, score: 0 }] : [];
    }
    let words = raw;
    let st = null;
    const tail = raw.match(/^(.*?)[,\s]+([A-Za-z .]+)$/);
    if (tail) {
      const state = this.stateNamed(tail[2]);
      if (state && tail[1].trim()) {
        st = state.st;
        words = tail[1];
      }
    }
    const key = normalizeAdminName(words);
    if (!key) return [];
    const out = [];
    if (!st)
      for (const state of this.stateList) {
        const score =
          state.key === key || state.st.toLowerCase() === key
            ? 0
            : state.key.startsWith(key)
              ? 1
              : state.key.includes(key)
                ? 3
                : -1;
        if (score >= 0) out.push({ type: 'state', item: state, score: score - 0.5 });
      }
    for (const county of this.counties.values()) {
      if (st && county.st !== st) continue;
      const score =
        county.key === key || county.shortKey === key
          ? 0
          : county.shortKey.startsWith(key) || county.key.startsWith(key)
            ? 1
            : county.key.includes(key)
              ? 2
              : -1;
      if (score >= 0) out.push({ type: 'county', item: county, score });
    }
    return out
      .sort(
        (a, b) =>
          a.score - b.score ||
          (a.item.full ?? a.item.name).localeCompare(b.item.full ?? b.item.name),
      )
      .slice(0, limit);
  }

  /**
   * Read a pasted list: FIPS codes, "Travis County, TX", "Travis, Texas",
   * one per line or separated by semicolons.
   * @returns {{found: object[], missed: string[]}}
   */
  parseList(text) {
    const found = new Map();
    const missed = [];
    const lines = String(text || '')
      .split(/[\n;]+/)
      .map((l) => l.replace(/^﻿/, '').trim())
      .filter(Boolean);
    for (const line of lines) {
      const fips = line.match(/\b(\d{5})\b/);
      if (fips && this.counties.has(fips[1])) {
        found.set(fips[1], this.counties.get(fips[1]));
        continue;
      }
      const cells = line.split(/\t|,/).map((c) => c.trim()).filter(Boolean);
      let hit = null;
      if (cells.length >= 2) {
        const state = this.stateNamed(cells[cells.length - 1]);
        const key = normalizeAdminName(cells[0]);
        if (state)
          hit = state.counties.find((c) => c.key === key || c.shortKey === key) ?? null;
      }
      if (!hit) {
        const best = this.search(line, 2).filter((r) => r.type === 'county');
        if (best.length && best[0].score === 0 && (best.length === 1 || best[1].score > 0))
          hit = best[0].item;
      }
      if (hit) found.set(hit.geoid, hit);
      else missed.push(line);
    }
    return { found: [...found.values()], missed };
  }
}
