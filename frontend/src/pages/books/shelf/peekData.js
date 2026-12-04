import { getJson } from '../booksApi';

// ─── Hover cards' data (2026-12-04): GET /api/bookshelf/cards?ids=…, gathered ───────────────────────────────────
// Books asked for within a few milliseconds of each other (a pointer sweeping along a shelf) share one request. A card
// is kept for two minutes; reading marks and shelves change it, so those events clear the cache.
const KEEP = 2 * 60 * 1000;
const cache = new Map();        // id → { at, card } | { at, promise }
let queue = new Map();          // id → [resolve, reject][]
let timer = null;

function flush() {
  timer = null;
  const batch = queue; queue = new Map();
  const ids = [...batch.keys()];
  for (let i = 0; i < ids.length; i += 60) {
    const part = ids.slice(i, i + 60);
    getJson(`/api/bookshelf/cards?ids=${part.map(encodeURIComponent).join(',')}`).then(d => {
      for (const id of part) {
        const card = d.cards?.[id] || null;
        cache.set(id, { at: Date.now(), card });
        for (const [ok] of batch.get(id)) ok(card);
      }
    }, e => { for (const id of part) { cache.delete(id); for (const [, no] of batch.get(id)) no(e); } });
  }
}

export function peekCard(id) {
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < KEEP) return hit.promise || Promise.resolve(hit.card);
  const promise = new Promise((ok, no) => {
    (queue.get(id) || queue.set(id, []).get(id)).push([ok, no]);
    if (!timer) timer = setTimeout(flush, 25);
  });
  cache.set(id, { at: Date.now(), promise });
  return promise;
}
// What is already known, without asking (to draw at once when the pointer comes back).
export function knownCard(id) {
  const hit = cache.get(id);
  return hit && !hit.promise && Date.now() - hit.at < KEEP ? hit.card : undefined;
}
export function forgetCards() { cache.clear(); }

// 752 → "12 h 32 min"; 45 → "45 min".
export function duration(minutes) {
  if (!minutes) return '';
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
}
