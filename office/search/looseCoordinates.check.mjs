// Run: node --test office/search/looseCoordinates.check.mjs
// (Not named *.test.mjs: upstream's runner covers src/ and server/ only and
// fails on test files it does not run.)
import assert from 'node:assert/strict';
import test from 'node:test';
import { looseCoordinates } from './looseCoordinates.js';

const near = (got, lat, lon, label) => {
  assert.ok(got, `${label}: no coordinate`);
  assert.ok(Math.abs(got.lat - lat) < 1e-4 && Math.abs(got.lon - lon) < 1e-4, `${label}: got ${got.lat}, ${got.lon}`);
};

test('finds coordinates in pasted text of many shapes', () => {
  const austin = [
    ['(30.2672, -97.7431)', 'brackets'],
    ['Store #12 — 30.2672, -97.7431 (verified)', 'spreadsheet row with junk'],
    ['Lat: 30.2672  Long: -97.7431', 'labels'],
    ['latitude=30.2672&longitude=-97.7431', 'query labels'],
    ['{"lat": 30.2672, "lng": -97.7431, "accuracy": 12.5}', 'JSON'],
    ['Long -97.7431 / Lat 30.2672', 'labels, longitude first'],
    ['30.2672 / -97.7431', 'slash'],
    ['N 30.2672 W 97.7431', 'letters before'],
    ['pin 30.2672 N 97.7431 W now', 'letters after, spaced, in a sentence'],
    ['N30.2672 W97.7431', 'letters glued before'],
    ['Austin 30.2672 -97.7431', 'a word ending in n is not North'],
    ['30.2672N, 97.7431W copied from the CRM', 'letters after, junk'],
    ['pin at 30.2672° N, 97.7431° W please', 'degrees and letters inside a sentence'],
    ['-97.7431, 30.2672', 'longitude first, only readable that way'],
    ['30,2672; -97,7431', 'decimal commas'],
    ['30.2672 −97.7431', 'Unicode minus and no-break space'],
    ['Accuracy 5.0 m at 30.2672 -97.7431', 'a pair beats a lone number before it'],
    ['https://www.google.com/maps/place/Texas+Capitol/@30.2700,-97.7500,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d30.2672!4d-97.7431', 'Google place link'],
    ['https://www.google.com/maps/@30.2672,-97.7431,15z', 'Google camera link'],
    ['https://maps.google.com/?q=30.2672,-97.7431', 'Google q link'],
    ['https://www.openstreetmap.org/#map=15/30.2672/-97.7431', 'OSM link'],
    ['https://maps.apple.com/?ll=30.2672,-97.7431&q=Pin', 'Apple link'],
    ['https://www.bing.com/maps?cp=30.2672~-97.7431&lvl=15', 'Bing link'],
    ['{"type":"Point","coordinates":[-97.7431,30.2672]}', 'GeoJSON, longitude first'],
    ['geo:30.2672,-97.7431;u=35', 'geo URI with extras'],
  ];
  for (const [text, label] of austin) near(looseCoordinates(text), 30.2672, -97.7431, label);
});

test('reads degrees, minutes and seconds inside text', () => {
  near(looseCoordinates(`Capitol: 30°16'02.0"N 97°44'35.2"W (Google)`), 30.26722, -97.74311, 'Google DMS');
  near(
    looseCoordinates('Coordinates: 30°16′2″N 97°44′35″W / 30.26722°N 97.74306°W'),
    30.26722,
    -97.74306,
    'Wikipedia line',
  );
  near(looseCoordinates('Austin 30°16\'N 97°44\'W'), 30.26667, -97.73333, 'a word ending in n is not North');
});

test('declines text that only looks a little like numbers', () => {
  for (const text of [
    '12junk, 34oops',
    '1600 Pennsylvania Ave',
    'Route 66 and I-35',
    'Highway 290 and 71',
    'server 192.168.68.100',
    'meeting 16.12.2026',
    'version v1.25 2.5kg',
    'price 12.50 - 13.75',
    '95.5, 200.1',
    'Austin',
    '',
    'lat only: 30.2672',
  ])
    assert.equal(looseCoordinates(text), null, text);
});
