'use strict';
// A source that keeps refusing rests (lane.js, 2026-12-05): a spent daily quota until it resets, two 429s in a row for
// 15 minutes; meanwhile its requests answer at once.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { createLookupLane, untilPacificMidnight, background } = require('./sources/lane');

function lane(answers) {
  const db = new Database(':memory:'); initBooksSchema(db);
  let t = Date.parse('2026-12-05T13:00:00Z'), fetched = 0, slept = 0;
  const logs = [], order = [];
  const L = createLookupLane({ db, now: () => t, sleep: async ms => { slept += ms; t += ms; }, logger: { warn: (...a) => logs.push(a[1]) },
    fetchImpl: async url => { fetched++; order.push(url); const a = answers.shift(); return { status: a.status, headers: { get: h => (h === 'retry-after' ? a.retryAfter ?? null : null) }, text: async () => JSON.stringify(a.body || {}) }; } });
  return { L, logs, order, get fetched() { return fetched; }, get slept() { return slept; }, get now() { return t; }, advance: ms => { t += ms; } };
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

test('Hardcover asks for a long wait: Omnibus rests that long, with no second try (2026-12-05)', async () => {
  const x = lane([{ status: 429, retryAfter: '3600' }, { status: 200, body: { ok: 1 } }]);
  const r = await x.L.request('hardcover', { url: 'https://h/1' });
  assert.deepEqual([r.status, r.resting, x.fetched, x.slept], [429, true, 1, 0]);
  assert.match(x.logs.at(-1), /Hardcover asked Omnibus to wait 60 minutes/);
  x.advance(30 * 60 * 1000);
  assert.equal((await x.L.request('hardcover', { url: 'https://h/2' })).resting, true, 'still resting at 30 minutes');
  x.advance(31 * 60 * 1000);
  assert.equal((await x.L.request('hardcover', { url: 'https://h/3' })).status, 200);
});

test('refused again and again: the rest doubles (15, 30, 60 minutes); a success starts the count again', async () => {
  const x = lane([{ status: 429 }, { status: 429 }, { status: 429 }, { status: 429 }, { status: 429 }, { status: 429 }, { status: 200 }, { status: 429 }, { status: 429 }]);
  const rests = [];
  for (let i = 0; i < 3; i++) {
    const before = x.now;
    await x.L.request('hardcover', { url: `https://h/${i}` });
    rests.push(Math.round((Date.parse(x.L.stats.bySource.hardcover.restingUntil) - before) / 60000));
    x.advance(Date.parse(x.L.stats.bySource.hardcover.restingUntil) - x.now + 1);
  }
  assert.deepEqual(rests, [16, 31, 61], 'a minute\'s wait, then 15, 30, 60 minutes');
  assert.equal((await x.L.request('hardcover', { url: 'https://h/ok', noCache: true })).status, 200);
  const before = x.now;
  await x.L.request('hardcover', { url: 'https://h/again' });
  assert.equal(Math.round((Date.parse(x.L.stats.bySource.hardcover.restingUntil) - before) / 60000), 16, 'back to 15');
});

test('background work waits behind the reader\'s requests and is spaced to 15 a minute', async () => {
  const x = lane(Array.from({ length: 6 }, () => ({ status: 200, body: { ok: 1 } })));
  const bg = background(() => Promise.all([1, 2, 3].map(i => x.L.request('hardcover', { url: `https://h/bg${i}`, noCache: true }))));
  const fg = x.L.request('hardcover', { url: 'https://h/fg', noCache: true });
  await Promise.all([bg, fg]);
  assert.deepEqual(x.order, ['https://h/bg1', 'https://h/fg', 'https://h/bg2', 'https://h/bg3'], 'the reader before the background work still waiting');
  assert.ok(x.slept >= 2 * 4000, `background spaced (${x.slept} ms slept)`);
});

test('Hardcover\'s daily allowance: read from its headers; background work stops at the reserve; spent → rest until the reset', async () => {
  const { dailyOf, RESERVE } = require('./sources/lane');
  const now = Date.parse('2026-12-05T20:00:00Z');
  const h = o => k => o[k] ?? null;
  assert.deepEqual(dailyOf(h({ ratelimit: '"Free";r=8;t=0, "daily";r=4231;t=3600', 'ratelimit-policy': '"Free";q=60;w=60;burst=10, "daily";q=5000;w=86400' }), now),
    { limit: 5000, remaining: 4231, resetAt: now + 3600000 });
  assert.deepEqual(dailyOf(h({ 'x-ratelimit-daily-remaining': '12', 'x-ratelimit-daily-limit': '5000', 'x-ratelimit-daily-reset': String(Date.parse('2026-12-06T00:00:00Z') / 1000) }), now),
    { limit: 5000, remaining: 12, resetAt: Date.parse('2026-12-06T00:00:00Z') });
  assert.equal(dailyOf(h({}), now), null);

  const db = new Database(':memory:'); initBooksSchema(db);
  let t = now; const logs = [];
  let left = RESERVE.hardcover + 1;
  const L = createLookupLane({ db, now: () => t, sleep: async ms => { t += ms; }, logger: { warn: (...a) => logs.push(a[1]), info: (...a) => logs.push(a[1]) },
    fetchImpl: async () => { left--; const status = left < 0 ? 429 : 200; return { status, text: async () => '{}',
      headers: { get: k => ({ ratelimit: `"daily";r=${Math.max(0, left)};t=14400`, 'ratelimit-policy': '"daily";q=5000;w=86400' })[k] ?? null } }; } });
  assert.equal((await background(() => L.request('hardcover', { url: 'h/1', noCache: true }))).status, 200, `${RESERVE.hardcover} left after it`);
  const held = await background(() => L.request('hardcover', { url: 'h/2', noCache: true }));
  assert.deepEqual([held.status, held.reserved], [429, true], 'background work stops at the reserve');
  assert.match(logs.at(-1), /1000 requests left today, kept for your own lookups/);
  assert.equal((await L.request('hardcover', { url: 'h/3', noCache: true })).status, 200, 'the reader\'s own still go');
  assert.equal(L.stats.bySource.hardcover.daily.remaining, RESERVE.hardcover - 1);
  // Spent: the next answer is 429 with nothing left; rest until the reset, no minute-long retry.
  left = 0;
  const r = await L.request('hardcover', { url: 'h/4', noCache: true });
  assert.deepEqual([r.status, r.resting], [429, true]);
  assert.match(logs.at(-1), /Hardcover has used its 5,000 requests for today/);
  assert.equal(L.isResting('hardcover'), true);
  t += 4 * 3600000 + 61000;
  assert.equal(L.isResting('hardcover'), false, 'free again after the reset');
});
