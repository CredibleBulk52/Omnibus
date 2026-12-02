// What a display shelf shows (2026-12-02; user: the genre and subject shelves all opened on the same authors, and
// Outlander led both Historical Fiction and Romance). Each shelf gets its own mix of its books, new every day and
// steady within the day:
//   - a series stands once (its first book on that shelf), so a long series does not fill the shelf;
//   - the shelf's own books come before second copies (a book whose home is another genre or subject: book.also).
// The full bookcase behind a sign keeps its order (author A–Z with bookends).

export const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function seedOf(text) {
  let h = 2166136261;
  for (const ch of String(text)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function random(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const place = b => { const n = parseFloat(b.series?.position); return Number.isFinite(n) ? n : 1e9; };

export function displayMix(books, shelf, { day = dayKey(), limit = 40 } = {}) {
  const lead = new Map(), pool = [];
  for (const b of books) {
    const sid = b.series?.id;
    if (!sid) { pool.push(b); continue; }
    const had = lead.get(sid);
    if (!had || (!!had.also && !b.also) || (!!had.also === !!b.also && place(b) < place(had))) lead.set(sid, b);
  }
  pool.push(...lead.values());
  // The same books give the same mix whatever order they came in.
  pool.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const next = random(seedOf(`${day}|${shelf}`));
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  return [...pool.filter(b => !b.also), ...pool.filter(b => b.also)].slice(0, limit);
}

// The same things in a different order each day (the home page: today's series, today's subject, the feature panels'
// covers). idOf names an item; the order does not depend on how the list came in.
export function dailyOrder(items, key, { day = dayKey(), idOf = x => x.id ?? x.name ?? x } = {}) {
  const pool = [...items].sort((a, b) => String(idOf(a)).localeCompare(String(idOf(b))));
  const next = random(seedOf(`${day}|${key}`));
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  return pool;
}
