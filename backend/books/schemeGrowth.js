'use strict';
// ─── Books: Grow the scheme (2026-12-08; claude/BOOKS_CATALOG_V2.md) ───
// One list, one row per term, of what could become part of the scheme: the terms the classifier asked for (Suggested
// terms) and the additional tags on at least MIN books or series within one subject or genre (promotion). A series is
// counted once (its books share one answer); a term shows each subject or genre it stands in. Similar spellings are
// paired for a merge; hidden tags are listed apart. No AI; reads only.
const ET = require('./extraTags');
const SH = require('./shelving');

const MIN = 5;
const parse = (v, d) => { try { const x = v ? JSON.parse(v) : d; return x ?? d; } catch { return d; } };
// Spellings that are the same tag: case, "&" for "and", punctuation, a plural s, little words.
const norm = t => String(t).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]/g, ' ')
  .replace(/\b(the|of|and|a|an|in)\b/g, ' ').replace(/(\w{3,})s\b/g, '$1').replace(/\s+/g, ' ').trim();

function growList(db, { suggested = [], min = MIN } = {}) {
  const hidden = ET.hiddenSet(db), taken = ET.schemeNames();
  let classKind = new Map();
  try { classKind = new Map(db.prepare('SELECT book_id, kind FROM book_class').all().map(r => [r.book_id, r.kind])); } catch { /* not classified yet */ }
  const series = new Map(db.prepare('SELECT book_id, series_id FROM book_series_entries WHERE main = 1').all().map(r => [r.book_id, r.series_id]));
  const placed = new Map();
  for (const b of db.prepare('SELECT id, kind, genres, tags, locked FROM books').all()) {
    const kind = b.kind === 'fiction' || b.kind === 'nonfiction' ? b.kind : classKind.get(b.id) || null;
    placed.set(b.id, { kind, subjects: SH.shelve({ kind, genres: b.genres, tags: b.tags, locked: b.locked }).subjects, item: kind === 'fiction' && series.has(b.id) ? `series:${series.get(b.id)}` : b.id });
  }
  // Books or series standing in each subject or genre, for a tag's share of it.
  const totals = new Map();
  for (const p of placed.values()) for (const sub of p.subjects) (totals.get(sub) || totals.set(sub, new Set()).get(sub)).add(p.item);
  const terms = new Map();
  const entry = (term, k) => terms.get(k) || terms.set(k, { term, items: new Set(), books: 0, where: new Map() }).get(k);
  for (const r of db.prepare('SELECT book_id, term FROM book_extra_tags').iterate()) {
    const k = r.term.toLowerCase(), p = placed.get(r.book_id);
    if (!p || hidden.has(k) || taken.has(k)) continue;
    const e = entry(r.term, k);
    e.items.add(p.item); e.books++;
    for (const s of p.subjects) {
      const w = e.where.get(s) || e.where.set(s, { name: s, kind: p.kind, items: new Set() }).get(s);
      w.items.add(p.item);
    }
  }
  // share: of the books or series in that subject or genre; common: on 40% or more of 10 or more (too broad to tell
  // books apart).
  const whereOf = e => [...e.where.values()].map(w => {
    const total = totals.get(w.name)?.size || 0, share = total ? w.items.size / total : 0;
    return { name: w.name, kind: w.kind, n: w.items.size, total, share: Math.round(share * 100), eligible: w.items.size >= min, common: total >= 10 && share >= 0.4 };
  })
    .filter(w => w.n >= 2).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  const rows = new Map();
  for (const [k, e] of terms) {
    const where = whereOf(e);
    if (!where.some(w => w.eligible)) continue;
    rows.set(k, { term: e.term, items: e.items.size, books: e.books, where, eligible: true, common: where.some(w => w.common), asked: null });
  }
  // The terms the classifier asked for, on the same rows: where the books that asked stand.
  for (const t of suggested) {
    const k = t.term.toLowerCase();
    if (hidden.has(k)) continue;
    const row = rows.get(k) || { term: t.term, items: terms.get(k)?.items.size || 0, books: terms.get(k)?.books || 0, where: terms.get(k) ? whereOf(terms.get(k)) : [], eligible: false, common: false, asked: null };
    if (!row.where.length) {
      const counts = new Map();
      for (const b of t.books || []) for (const s of placed.get(b.id)?.subjects || []) counts.set(s, (counts.get(s) || 0) + 1);
      row.where = [...counts].map(([name, n]) => ({ name, kind: null, n, total: totals.get(name)?.size || 0, share: 0, eligible: false, common: false })).sort((a, b) => b.n - a.n);
    }
    row.asked = { count: t.count, why: t.why, items: t.items, books: t.books };
    rows.set(k, row);
  }
  const list = [...rows.values()].sort((a, b) => (b.asked ? 1 : 0) - (a.asked ? 1 : 0) || Math.max(0, ...b.where.map(w => w.n)) - Math.max(0, ...a.where.map(w => w.n)) || a.term.localeCompare(b.term));
  // Similar spellings among the tags in use, each pair once.
  const groups = new Map();
  for (const e of terms.values()) { const n = norm(e.term); (groups.get(n) || groups.set(n, []).get(n)).push(e); }
  const similar = [];
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    g.sort((a, b) => b.items.size - a.items.size || a.term.localeCompare(b.term));
    for (const e of g.slice(1)) similar.push({ keep: g[0].term, keepItems: g[0].items.size, other: e.term, otherItems: e.items.size });
  }
  // Each row's broader tag; the broader tags with the tags under them (2026-12-08).
  const pm = ET.parentsMap(db);
  for (const r of list) r.parent = pm.get(r.term.toLowerCase()) || null;
  // Every tag in use, the most used first, for choosing what to group (names only).
  const names = [...terms.values()].sort((a, b) => b.items.size - a.items.size || a.term.localeCompare(b.term)).map(e => e.term);
  return { min, rows: list, similar: similar.slice(0, 100), hidden: ET.hiddenList(db), broader: ET.broaderList(db), names };
}

module.exports = { growList, norm, MIN };
