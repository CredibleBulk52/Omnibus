'use strict';
// ─── Books: one lookup lane for Open Library, Hardcover and Google Books (2026-11-26) ───
// Every request goes through here: one at a time per source, spaced to the source's limit, and every answer
// kept in book_lookup_cache so the same question is never asked twice within CACHE_DAYS. Limits (checked
// 2026-11-26; design doc "Metadata standard"):
//   Open Library  1 request a second, 3 when requests name the app and a contact; no bulk crawling.
//   Hardcover     60 requests a minute with the user's token.
//   Google Books  a daily quota per key; spaced at 1 a second here.
// A 429 waits (Retry-After, else 60 s) and tries once more. No AI is involved.
const CACHE_DAYS = 30;
const SPACING = { openlibrary: 1100, openlibrary_contact: 350, hardcover: 1100, google: 1000 };
const NAMES = { openlibrary: 'Open Library', hardcover: 'Hardcover', google: 'Google Books' };

function createLookupLane({ db, logger = null, fetchImpl = (...a) => fetch(...a), now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms)), version = '' }) {
  const last = {}, queues = {};
  const getCache = db.prepare(`SELECT status, body, fetched_at FROM book_lookup_cache WHERE source = ? AND query = ? AND fetched_at > datetime('now', ?)`);
  const putCache = db.prepare(`INSERT INTO book_lookup_cache (source, query, status, body, fetched_at) VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(source, query) DO UPDATE SET status = excluded.status, body = excluded.body, fetched_at = excluded.fetched_at`);
  const stats = { requests: 0, cached: 0, errors: 0, bySource: {} };   // since the server started (Settings › Connections)
  const of = source => (stats.bySource[source] ||= { requests: 0, cached: 0, errors: 0, slowDowns: 0, lastError: null });
  const failed = (source, message) => { stats.errors++; const s = of(source); s.errors++; s.lastError = { at: new Date(now()).toISOString(), message: String(message).slice(0, 200) }; };

  // Run fn after the previous request to this source, spaced by `gap` ms.
  function inTurn(source, gap, fn) {
    const prev = queues[source] || Promise.resolve();
    const next = prev.catch(() => {}).then(async () => {
      const wait = (last[source] || 0) + gap - now();
      if (wait > 0) await sleep(wait);
      try { return await fn(); } finally { last[source] = now(); }
    });
    queues[source] = next;
    return next;
  }

  // → { status, body (parsed JSON or null), cached }. `key` is what the cache remembers (the URL or the query).
  // keep(body): false for an answer that only looks found — Hardcover answers a failed search with 200 and
  // { search: { error } } (2026-12-04: one such answer, kept, failed the same book for 30 days). Not kept, and a kept
  // one is asked again.
  async function request(source, { url, method = 'GET', headers = {}, body = null, key = url, gap, userAgentContact = '', noCache = false, keep = null }) {
    let hit = noCache ? null : getCache.get(source, key, `-${CACHE_DAYS} days`);
    if (hit && keep && hit.body) { try { if (!keep(JSON.parse(hit.body))) hit = null; } catch { hit = null; } }
    if (hit) { stats.cached++; of(source).cached++; return { status: hit.status, body: hit.body ? JSON.parse(hit.body) : null, cached: true }; }
    const ua = `Omnibus/${version || 'dev'} (+https://github.com/CredibleBulk52/Omnibus${userAgentContact ? `; ${userAgentContact}` : ''})`;
    const once = () => inTurn(source, gap ?? SPACING[source] ?? 1000, async () => {
      stats.requests++; of(source).requests++;
      let r;
      try { r = await fetchImpl(url, { method, headers: { 'User-Agent': ua, Accept: 'application/json', ...headers }, body, signal: AbortSignal.timeout(30000) }); }
      catch (e) { failed(source, e.cause?.code || e.message); throw new Error(`Could not reach ${NAMES[source] || source} (${e.cause?.code || e.name === 'TimeoutError' ? e.cause?.code || 'timed out' : e.message})`); }
      const text = await r.text();
      let json = null; try { json = text ? JSON.parse(text) : null; } catch { json = null; }
      return { status: r.status, body: json, retryAfter: Number(r.headers.get('retry-after')) || null };
    });
    let res = await once();
    if (res.status === 429) {
      of(source).slowDowns++;
      const wait = Math.min(300, res.retryAfter || 60) * 1000;
      logger?.warn?.('books-lookup', `${source} asked Omnibus to slow down; waiting ${Math.round(wait / 1000)} s`);
      await sleep(wait);
      res = await once();
    }
    // Answers worth keeping: found (200) and not found (404). Errors are asked again next time.
    if (res.status === 200 || res.status === 404) { if (!noCache && (!keep || res.status !== 200 || keep(res.body))) putCache.run(source, key, res.status, res.body == null ? null : JSON.stringify(res.body)); }
    else { failed(source, `answered ${res.status}`); logger?.warn?.('books-lookup', `${source} answered ${res.status}`, { key: String(key).slice(0, 200) }); }
    return { status: res.status, body: res.body, cached: false };
  }
  return { request, stats, SPACING, NAMES };
}

module.exports = { createLookupLane, CACHE_DAYS, SPACING };
