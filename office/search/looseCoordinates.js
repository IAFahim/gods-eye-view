/**
 * Coordinates out of whatever was pasted (office add-on).
 *
 * gev's own parser (src/search/coordinateParser.js) reads a coordinate only
 * when the query is nothing else. People paste from spreadsheets, chats, maps
 * and web pages, so the office build asks this module when that parser says
 * no. It finds a latitude and longitude inside surrounding text:
 *
 * - map links: Google (`!3d…!4d…`, `@lat,lon`, `q=`), OpenStreetMap
 *   (`#map=z/lat/lon`, `mlat=`/`mlon=`), Apple and Bing (`ll=`, `cp=lat~lon`)
 * - labelled values: `Lat: 30.27  Long: -97.74`, `latitude=…&longitude=…`
 * - degrees, minutes and seconds with hemisphere letters, as Google and
 *   Wikipedia write them: `30°16'02.0"N 97°44'35.2"W`
 * - GeoJSON points, which put longitude first
 * - two decimal numbers next to each other: `(30.2672, -97.7431)`,
 *   `30.2672 / -97.7431`, `N 30.2672 W 97.7431`, decimal commas
 *   (`30,2672; -97,7431`)
 *
 * It still declines rather than guess: whole numbers alone are never taken
 * from text (a street number is not a latitude), the two numbers must sit
 * side by side unless labels say which is which, and both must be in range.
 * Longitude first is accepted only when the numbers can only be read that
 * way (`-97.74, 30.27`) or the text says so (GeoJSON).
 *
 * @param {string} query
 * @returns {{lat: number, lon: number} | null}
 */
export function looseCoordinates(query) {
  if (typeof query !== 'string') return null;
  const text = normalize(query);
  if (!/\d/.test(text) || text.length > 2000) return null;
  return fromMapLink(text) ?? fromLabels(text) ?? fromDms(text) ?? fromGeoJson(text) ?? fromPair(text);
}

const NUM = '[-+]?(?:\\d{1,3}(?:\\.\\d+)?)';
const DEC = '[-+]?\\d{1,3}\\.\\d+';

function normalize(query) {
  return (
    query
      // Minus signs and dashes that mean minus (Wikipedia uses U+2212).
      .replace(/[−‒–—﹣－]/g, '-')
      .replace(/[º˚]/g, '°')
      .replace(/[′’´`]/g, "'")
      .replace(/[″”“]|''/g, '"')
      .replace(/ /g, ' ')
  );
}

function valid(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat: lat + 0, lon: lon + 0 };
}

// ---------- map links ----------

function fromMapLink(text) {
  const tries = [
    // Google: the place's own position beats the camera's.
    new RegExp(`!3d(${NUM})!4d(${NUM})`),
    new RegExp(`[?&](?:q|query|ll|sll|daddr|destination|center|coordinates)=(?:loc:)?(${NUM})(?:,|%2C)\\s*(${NUM})`, 'i'),
    new RegExp(`/@(${NUM}),(${NUM})(?:,|$|/|\\?)`),
    // OpenStreetMap: #map=zoom/lat/lon.
    new RegExp(`map=\\d{1,2}(?:\\.\\d+)?/(${NUM})/(${NUM})`),
    // Bing: cp=lat~lon.
    new RegExp(`[?&]cp=(${NUM})(?:~|%7E)(${NUM})`, 'i'),
    new RegExp(`geo:(${NUM}),(${NUM})`, 'i'),
  ];
  for (const pattern of tries) {
    const m = pattern.exec(text);
    if (m) {
      const point = valid(Number(m[1]), Number(m[2]));
      if (point) return point;
    }
  }
  return null;
}

// ---------- labelled values ----------

// `lat: 30.2`, `"lat": 30.2`, `latitude=30.2`, `Lat 30.2 N`.
const LAT_LABEL = /\b(?:lat(?:itude)?|mlat)\b\s*"?\s*[:=]?\s*"?\s*([-+]?\d{1,3}(?:\.\d+)?)\s*°?\s*(?:([NS])(?![A-Za-z]))?/i;
const LON_LABEL = /\b(?:lon(?:gitude)?|lng|long|mlon)\b\s*"?\s*[:=]?\s*"?\s*([-+]?\d{1,3}(?:\.\d+)?)\s*°?\s*(?:([EW])(?![A-Za-z]))?/i;

function fromLabels(text) {
  const la = LAT_LABEL.exec(text);
  const lo = LON_LABEL.exec(text);
  if (!la || !lo) return null;
  const sign = (value, letter) => (letter && /[SW]/i.test(letter) ? -Math.abs(value) : value);
  return valid(sign(Number(la[1]), la[2]), sign(Number(lo[1]), lo[2]));
}

// ---------- degrees, minutes, seconds ----------

// A hemisphere letter counts only on its own ("N 30°", "30°N"), never the
// last letter of a word ("Austin 30°").
const DMS =
  /(?:\b([NSEW])\s*)?([-+])?(?<![\d.])(\d{1,3})\s*°\s*(?:(\d{1,2}(?:\.\d+)?)\s*'\s*(?:(\d{1,2}(?:\.\d+)?)\s*")?)?\s*(?:([NSEW])(?![A-Za-z]))?/gi;

function fromDms(text) {
  if (!text.includes('°')) return null;
  const found = [];
  for (const m of text.matchAll(DMS)) {
    const [, before, sign, d, min, sec, after] = m;
    const letter = (after || before || '').toUpperCase();
    if (Number(min ?? 0) >= 60 || Number(sec ?? 0) >= 60) continue;
    let value = Number(d) + Number(min ?? 0) / 60 + Number(sec ?? 0) / 3600;
    if (sign === '-' || letter === 'S' || letter === 'W') value = -value;
    found.push({ value, axis: letter ? (/[NS]/.test(letter) ? 'lat' : 'lon') : null });
    if (found.length === 2) break;
  }
  if (found.length < 2) return null;
  const [a, b] = found;
  if (a.axis && a.axis === b.axis) return null;
  return a.axis === 'lon' || b.axis === 'lat' ? valid(b.value, a.value) : valid(a.value, b.value);
}

// ---------- GeoJSON ----------

function fromGeoJson(text) {
  const m = new RegExp(`"coordinates"\\s*:\\s*\\[\\s*(${NUM})\\s*,\\s*(${NUM})`).exec(text);
  return m ? valid(Number(m[2]), Number(m[1])) : null;
}

// ---------- two numbers side by side ----------

// Between the two numbers: separators, degree signs, hemisphere letters and
// "and" only. Anything else (a word, a unit) means they are not one pair.
const BETWEEN = /^\s*°?\s*(?:[NSEW](?![A-Za-z]))?\s*(?:[,;/|~:]|\band\b)?\s*(?:[NSEW](?![A-Za-z]))?\s*$/i;
const LETTER_BEFORE = /(?:^|[^A-Za-z])([NSEW])\s*$/i;
const LETTER_AFTER = /^\s*°?\s*([NSEW])(?![A-Za-z])/i;
// A letter or digit glued on ("v1.25", "12.5kg") means it is not a coordinate;
// a hemisphere letter may be glued ("N30.27", "30.27N").
const GLUE = /[A-DF-MO-RT-VX-Za-df-mo-rt-vx-z0-9.]/;

const axisOf = (letter) => (letter ? (/[NS]/i.test(letter) ? 'lat' : 'lon') : null);
const signed = (value, letter) => (letter && /[SW]/i.test(letter) ? -Math.abs(value) : value);

function fromPair(text) {
  // Decimal commas: "30,2672; -97,7431" (only with a semicolon between).
  const euro = /([-+]?\d{1,3}),(\d+)\s*;\s*([-+]?\d{1,3}),(\d+)/.exec(text);
  if (euro) {
    const point = valid(Number(`${euro[1]}.${euro[2]}`), Number(`${euro[3]}.${euro[4]}`));
    if (point) return point;
  }
  const nums = [];
  for (const m of text.matchAll(new RegExp(`${DEC}(?![\\d.])`, 'g'))) {
    const start = m.index;
    const end = start + m[0].length;
    if (GLUE.test(text[start - 1] ?? ' ') || GLUE.test(text[end] ?? ' ')) continue;
    nums.push({
      value: Number(m[0]),
      start,
      end,
      before: LETTER_BEFORE.exec(text.slice(Math.max(0, start - 4), start))?.[1] ?? '',
      after: LETTER_AFTER.exec(text.slice(end, end + 4))?.[1] ?? '',
    });
  }
  for (let i = 0; i + 1 < nums.length; i++) {
    const a = nums[i];
    const b = nums[i + 1];
    if (!BETWEEN.test(text.slice(a.end, b.start))) continue;
    // The letter between them names the second number when letters come
    // first ("N 30.27 W 97.74"), the first when they follow ("30.27 N 97.74 W").
    const lettersFirst = Boolean(a.before) || (!a.after && Boolean(b.before) && !b.after);
    const la = lettersFirst ? a.before : a.after;
    const lb = lettersFirst ? b.before : b.after;
    const first = { value: signed(a.value, la), axis: axisOf(la) };
    const second = { value: signed(b.value, lb), axis: axisOf(lb) };
    if (first.axis && first.axis === second.axis) continue;
    let point;
    if (first.axis === 'lon' || second.axis === 'lat') point = valid(second.value, first.value);
    else if (!first.axis && !second.axis && Math.abs(first.value) > 90 && Math.abs(second.value) <= 90)
      point = valid(second.value, first.value); // only readable longitude first
    else point = valid(first.value, second.value);
    if (point) return point;
  }
  return null;
}
