'use strict';
// A source that keeps refusing rests (lane.js, 2026-12-05): a spent daily quota until it resets, two 429s in a row for
// 15 minutes; meanwhile its requests answer at once.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { createLookupLane, untilPacificMidnight } = require('./sources/lane');

function lane(answers) {
  const db = new Database(':memory:'); initBooksSchema(db);
  let t = Date.parse('2026-12-05T13:00:00Z'), fetched = 0, slept = 0;
  const logs = [];
  const L = createLookupLane({ db, now: () => t, sleep: async ms => { slept += ms; t += ms; }, logger: { warn: (...a) => logs.push(a[1]) },
    fetchImpl: async () => { fetched++; const a = answers.shift(); return { status: a.status, headers: { get: () => null }, text: async () => JSON.stringify(a.body || {}) }; } });
  return { L, logs, get fetched() { return fetched; }, get slept() { return slept; }, advance: ms => { t += ms; } };
}

test('a spent daily quota rests the source until midnight Pacific; no minute-long wait', async () => {
  const x = lane([{ status: 429, body: { error: { message: "Quota exceeded for quota metric 'Queries' and limit 'Queries per day'" } } }, { status: 200, body: { items: [] } }]);
  const r = await x.L.request('google', { url: 'https://g/1' });
  assert.deepEqual([r.status, r.resting, x.fetched, x.slept], [429, true, 1, 0]);
  assert.match(x.logs[0], /Google Books has used its quota for today; lookups go on without it until/);
  assert.equal((await x.L.request('google', { url: 'https://g/2' })).resting, true);
  assert.equal(x.fetched, 1, 'not asked while resting');
  assert.ok(x.L.stats.bySource.google.restingUntil);
  x.advance(untilPacificMidnight(Date.parse('2026-12-05T13:00:00Z')));
  assert.equal((await x.L.request('google', { url: 'https://g/3' })).status, 200, 'asked again after the reset');
});

test('a 429, a minute\'s wait, and another 429: 15 minutes\' rest; other sources go on', async () => {
  const x = lane([{ status: 429 }, { status: 429 }, { status: 200, body: { ok: 1 } }, { status: 200, body: { ok: 2 } }]);
  const r = await x.L.request('google', { url: 'https://g/1' });
  assert.deepEqual([r.status, r.resting, x.fetched, x.slept], [429, true, 2, 60000]);
  assert.match(x.logs.at(-1), /refused again/);
  assert.equal((await x.L.request('hardcover', { url: 'https://h/1' })).status, 200);
  x.advance(15 * 60 * 1000 + 1);
  assert.equal((await x.L.request('google', { url: 'https://g/2' })).status, 200, 'asked again after the rest');
});

test('midnight Pacific is ahead, within a day', () => {
  const ms = untilPacificMidnight(Date.parse('2026-12-05T13:00:00Z'));   // 05:00 in Los Angeles
  assert.equal(ms, 19 * 3600 * 1000 + 5 * 60 * 1000);
});
