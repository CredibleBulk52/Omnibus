'use strict';
// ─── Books: one lookup lane for Open Library, Hardcover and Google Books (2026-11-26) ───
// Every request goes through here: one at a time per source, spaced to the source's limit, and every answer
// kept in book_lookup_cache so the same question is never asked twice within CACHE_DAYS. Limits (checked
// 2026-11-26; design doc "Metadata standard"):
//   Open Library  1 request a second, 3 when requests name the app and a contact; no bulk crawling.
//   Hardcover     60 requests a minute with the user's token.
//   Google Books  a daily quota per key; spaced at 1 a second here.
// A 429 waits (Retry-After, else 60 s) and tries once more. No AI is involved.
// A source that keeps refusing rests (2026-12-05, user's log: Google Books answered 429 dozens of times a day, each
// lookup waiting a minute first): a spent daily quota rests until it resets (midnight Pacific time, Google's day), a
// second 429 in a row for 15 minutes. While it rests, its requests answer 429 at once and lookups go on with the other
// sources.
//
// Hardcover refused all day (2026-12-05, user's log; claude/BOOKS_NEXT_UP.md): Discover's first cover fill asked about
// 15 books a minute for nine hours (up to three Hardcover requests each), beside imports, cover searches and follows,
// near Hardcover's 60 a minute; once it refused, Omnibus waited at most 5 minutes and rested 15, earlier than Hardcover
// asked, so the block went on. Now:
//   - Retry-After is respected in full: a wait over two minutes rests the source that long (up to a day); a second
//     refusal in a row rests 15 minutes, then 30, 1 hour, 2, 4, 6 (a request that succeeds starts the count again).
//   - Background work goes behind the reader's own (searches, Downloads, covers, imports): work run inside
//     background(fn) waits while foreground requests are queued, and is spaced to BG_SPACING (Hardcover: 15 a minute).
const { AsyncLocalStorage } = require('node:async_hooks');
const bgStore = new AsyncLocalStorage();
// Run fn (and every request it makes) as background work.
const background = fn => bgStore.run(true, fn);
const isBackground = () => bgStore.getStore() === true;
const BG_SPACING = { hardcover: 4000, google: 4000, openlibrary: 2200 };
const MAX_REST_MS = 24 * 3600 * 1000, MAX_BACKOFF_MS = 6 * 3600 * 1000;
// Retry-After: seconds, or an HTTP date. → seconds or null.
function retryAfterOf(v, nowMs) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (Number.isFinite(n) && n >= 0) return n;
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, Math.round((at - nowMs) / 1000)) : null;
}
const CACHE_DAYS = 30;
const SPACING = { openlibrary: 1100, openlibrary_contact: 350, hardcover: 1100, google: 1000 };
const NAMES = { openlibrary: 'Open Library', hardcover: 'Hardcover', google: 'Google Books' };
const REST_MS = 15 * 60 * 1000;
// A daily quota's answer (Google: "Quota exceeded for quota metric 'Queries' and limit 'Queries per day'", reason dailyLimitExceeded).
const dailyQuota = body => /per day|daily ?limit|dailyLimitExceeded/i.test(JSON.stringify(body || ''));
// ms until the next midnight in Los Angeles, plus five minutes.
function untilPacificMidnight(at) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(at)).filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]));
  const since = ((parts.hour % 24) * 3600 + parts.minute * 60 + parts.second) * 1000;
  return 24 * 3600 * 1000 - since + 5 * 60 * 1000;
}

function createLookupLane({ db, logger = null, fetchImpl = (...a) => fetch(...a), now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms)), version = '' }) {
  const last = {}, queues = {}, resting = {}, strikes = {};
  const getCache = db.prepare(`SELECT status, body, fetched_at FROM book_lookup_cache WHERE source = ? AND query = ? AND fetched_at > datetime('now', ?)`);
  const putCache = db.prepare(`INSERT INTO book_lookup_cache (source, query, status, body, fetched_at) VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(source, query) DO UPDATE SET status = excluded.status, body = excluded.body, fetched_at = excluded.fetched_at`);
  const stats = { requests: 0, cached: 0, errors: 0, bySource: {} };   // since the server started (Settings › Connections)
  const of = source => (stats.bySource[source] ||= { requests: 0, cached: 0, errors: 0, slowDowns: 0, lastError: null, restingUntil: null });
  function rest(source, ms, why) {
    resting[source] = now() + ms;
    of(source).restingUntil = new Date(resting[source]).toISOString();
    logger?.warn?.('books-lookup', `${NAMES[source] || source} ${why}; lookups go on without it until ${new Date(resting[source]).toLocaleString()}`);
  }
  const failed = (source, message) => { stats.errors++; const s = of(source); s.errors++; s.lastError = { at: new Date(now()).toISOString(), message: String(message).slice(0, 200) }; };

  // Run fn in turn: one request at a time per source, spaced by `gap` ms. Foreground requests go first; background
  // ones wait while any are queued, and are spaced to BG_SPACING.
  function inTurn(source, gap, fn, bg = false) {
    const q = queues[source] ||= { fg: [], bg: [], running: false, lastBg: 0, wake: null };
    return new Promise((resolve, reject) => {
      (bg ? q.bg : q.fg).push({ fn, gap, resolve, reject });
      if (!bg && q.wake) q.wake();
      pump(source);
    });
  }
  async function pump(source) {
    const q = queues[source];
    if (q.running) return;
    q.running = true;
    try {
      while (q.fg.length || q.bg.length) {
        const fromFg = q.fg.length > 0, job = fromFg ? q.fg[0] : q.bg[0];
        let wait = (last[source] || 0) + job.gap - now();
        if (!fromFg) wait = Math.max(wait, (q.lastBg || 0) + Math.max(job.gap * 2, BG_SPACING[source] || 0) - now());
        if (wait > 0) {
          if (fromFg) await sleep(wait);
          else { await Promise.race([sleep(wait), new Promise(r => { q.wake = r; })]); q.wake = null; }
        }
        if (!fromFg && q.fg.length) continue;   // the reader's request arrived meanwhile: it goes first
        (fromFg ? q.fg : q.bg).shift();
        try { job.resolve(await job.fn()); } catch (e) { job.reject(e); } finally { last[source] = now(); if (!fromFg) q.lastBg = now(); }
      }
    } finally { q.running = false; }
  }
  const isResting = source => (resting[source] || 0) > now();

  // → { status, body (parsed JSON or null), cached }. `key` is what the cache remembers (the URL or the query).
  // keep(body): false for an answer that only looks found — Hardcover answers a failed search with 200 and
  // { search: { error } } (2026-12-04: one such answer, kept, failed the same book for 30 days). Not kept, and a kept
  // one is asked again.
  async function request(source, { url, method = 'GET', headers = {}, body = null, key = url, gap, userAgentContact = '', noCache = false, keep = null }) {
    let hit = noCache ? null : getCache.get(source, key, `-${CACHE_DAYS} days`);
    if (hit && keep && hit.body) { try { if (!keep(JSON.parse(hit.body))) hit = null; } catch { hit = null; } }
    if (hit) { stats.cached++; of(source).cached++; return { status: hit.status, body: hit.body ? JSON.parse(hit.body) : null, cached: true }; }
    // Resting after repeated refusals: no request, no wait.
    if (resting[source] > now()) return { status: 429, body: null, cached: false, resting: true };
    const ua = `Omnibus/${version || 'dev'} (+https://github.com/CredibleBulk52/Omnibus${userAgentContact ? `; ${userAgentContact}` : ''})`;
    const bg = isBackground();
    const once = () => inTurn(source, gap ?? SPACING[source] ?? 1000, async () => {
      stats.requests++; of(source).requests++;
      let r;
      try { r = await fetchImpl(url, { method, headers: { 'User-Agent': ua, Accept: 'application/json', ...headers }, body, signal: AbortSignal.timeout(30000) }); }
      catch (e) { failed(source, e.cause?.code || e.message); throw new Error(`Could not reach ${NAMES[source] || source} (${e.cause?.code || e.name === 'TimeoutError' ? e.cause?.code || 'timed out' : e.message})`); }
      const text = await r.text();
      let json = null; try { json = text ? JSON.parse(text) : null; } catch { json = null; }
      return { status: r.status, body: json, retryAfter: retryAfterOf(r.headers.get('retry-after'), now()) };
    }, bg);
    let res = await once();
    if (res.status === 429 && dailyQuota(res.body)) { of(source).slowDowns++; rest(source, untilPacificMidnight(now()), 'has used its quota for today'); return { status: 429, body: res.body, cached: false, resting: true }; }
    if (res.status === 429) {
      of(source).slowDowns++;
      // A long wait asked for: rest that long (no request until then).
      if (res.retryAfter > 120) { rest(source, Math.min(MAX_REST_MS, res.retryAfter * 1000), `asked Omnibus to wait ${Math.round(res.retryAfter / 60)} minutes`); return { status: 429, body: res.body, cached: false, resting: true }; }
      const wait = (res.retryAfter || 60) * 1000;
      logger?.warn?.('books-lookup', `${source} asked Omnibus to slow down; waiting ${Math.round(wait / 1000)} s`);
      await sleep(wait);
      if (isResting(source)) return { status: 429, body: null, cached: false, resting: true };   // another request found it refusing meanwhile
      res = await once();
      if (res.status === 429) {
        if (dailyQuota(res.body)) rest(source, untilPacificMidnight(now()), 'has used its quota for today');
        else {
          const n = strikes[source] = (strikes[source] || 0) + 1;
          const asked = res.retryAfter ? res.retryAfter * 1000 : 0;
          rest(source, Math.min(MAX_REST_MS, Math.max(asked, Math.min(MAX_BACKOFF_MS, REST_MS * 2 ** (n - 1)))), n > 1 ? `refused again (${n} times in a row)` : 'refused again');
        }
        return { status: 429, body: res.body, cached: false, resting: true };
      }
    }
    if (res.status === 200) strikes[source] = 0;
    // Answers worth keeping: found (200) and not found (404). Errors are asked again next time.
    if (res.status === 200 || res.status === 404) { if (!noCache && (!keep || res.status !== 200 || keep(res.body))) putCache.run(source, key, res.status, res.body == null ? null : JSON.stringify(res.body)); }
    else { failed(source, `answered ${res.status}`); logger?.warn?.('books-lookup', `${source} answered ${res.status}`, { key: String(key).slice(0, 200) }); }
    return { status: res.status, body: res.body, cached: false };
  }
  return { request, stats, SPACING, NAMES, isResting };
}

module.exports = { createLookupLane, CACHE_DAYS, SPACING, BG_SPACING, untilPacificMidnight, background, isBackground };
