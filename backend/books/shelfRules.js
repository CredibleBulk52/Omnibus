'use strict';
// ─── Books: rule shelves and the bookstore order (2026-12-01; claude/BOOKS_SHELVES_PLAN.md, stage 3) ───
// A rule shelf fills itself, like the comics' Smart Box (user: "a shelf creation from rules like the automatic comic
// box"). Its rules are a group: all (and) or any (or) of its rules and of up to one level of groups inside it.
// Fields (user, 2026-12-01: core book facts and the reader's own state): title, author, series, genre, tag,
// publisher, line, year, kind (fiction / nonfiction) and status (unread / reading / finished: the viewer's own, so
// each reader sees their own matches on the same shelf). A rule with no value is left out; a shelf whose rules are all
// empty matches nothing.
//
// The bookstore order (user's browsing brief, 2026-12-01; the Fiction Library is to use it too): by author surname
// (the author's sort name); a series stands together under its lead author (the one with most books in it: Pern is
// Anne McCaffrey's), its books in reading order (books without a number after the numbered ones, by year, then
// title); an author's series and stand-alone books are alphabetised together, leading articles ignored.

const FIELDS = {
  title:     { ops: ['contains', 'starts_with', 'is'] },
  author:    { ops: ['is', 'contains', 'is_not'] },
  series:    { ops: ['is', 'contains', 'is_not'] },
  genre:     { ops: ['is', 'is_not'] },
  tag:       { ops: ['is', 'is_not'] },
  publisher: { ops: ['is', 'contains', 'is_not'] },
  line:      { ops: ['is', 'contains'] },
  year:      { ops: ['is', 'after', 'before', 'between'] },
  kind:      { ops: ['is'], values: ['fiction', 'nonfiction'] },
  status:    { ops: ['is', 'is_not'], values: ['unread', 'reading', 'finished'] },
};
const SORTS = ['author', 'title', 'added', 'year'];
const MAX_RULES = 30;
const fail = message => Object.assign(new Error(message), { status: 400 });
const clean = v => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
const low = v => clean(v).toLowerCase();

// Tidy what the page sent: known fields and operators only, values trimmed, one level of groups. → group or null.
function normalizeRules(input, depth = 0) {
  if (!input || typeof input !== 'object') return null;
  const op = input.op === 'or' ? 'or' : 'and';
  const out = [];
  for (const r of Array.isArray(input.rules) ? input.rules : []) {
    if (out.length >= MAX_RULES) break;
    if (r && Array.isArray(r.rules)) { if (depth === 0) { const g = normalizeRules(r, 1); if (g) out.push(g); } continue; }
    const f = FIELDS[r?.field];
    if (!f) continue;
    const operator = f.ops.includes(r.operator) ? r.operator : f.ops[0];
    let value = clean(r.value), value2 = clean(r.value2);
    if (f.values) value = f.values.includes(low(value)) ? low(value) : '';
    if (r.field === 'year') { value = (value.match(/\d{3,4}/) || [''])[0]; value2 = operator === 'between' ? (value2.match(/\d{3,4}/) || [''])[0] : ''; }
    else value2 = '';
    out.push({ field: r.field, operator, value, ...(value2 ? { value2 } : {}) });
  }
  return out.length ? { op, rules: out } : null;
}
// Does the group say anything? (A shelf of empty rules matches nothing, rather than everything.)
const hasRule = g => !!g && g.rules.some(r => (r.rules ? hasRule(r) : r.value !== ''));

// facts: { title, authors: [names], series: [names], genres, tags, publisher, line, year (number), kind, status }
function testRule(b, r) {
  if (r.value === '') return null;   // left out
  const v = low(r.value);
  const any = (list, op) => {
    const xs = list.map(low).filter(Boolean);
    if (op === 'is') return xs.includes(v);
    if (op === 'contains') return xs.some(x => x.includes(v));
    if (op === 'starts_with') return xs.some(x => x.startsWith(v));
    if (op === 'is_not') return !xs.includes(v);
    return false;
  };
  switch (r.field) {
    case 'title': return any([b.title], r.operator);
    case 'author': return any(b.authors, r.operator);
    case 'series': return any(b.series, r.operator);
    case 'genre': return any(b.genres, r.operator);
    case 'tag': return any(b.tags, r.operator);
    case 'publisher': return any([b.publisher], r.operator);
    case 'line': return any([b.line], r.operator);
    case 'kind': return low(b.kind) === v;
    case 'status': return r.operator === 'is_not' ? b.status !== v : b.status === v;
    case 'year': {
      const y = Number(b.year), a = Number(r.value), z = Number(r.value2);
      if (!Number.isFinite(y) || !y) return false;
      if (r.operator === 'after') return y > a;
      if (r.operator === 'before') return y < a;
      if (r.operator === 'between') return Number.isFinite(z) && z ? y >= Math.min(a, z) && y <= Math.max(a, z) : y >= a;
      return y === a;
    }
    default: return null;
  }
}
function matches(b, g) {
  const results = g.rules.map(r => (r.rules ? (hasRule(r) ? matches(b, r) : null) : testRule(b, r))).filter(x => x !== null);
  if (!results.length) return false;
  return g.op === 'or' ? results.some(Boolean) : results.every(Boolean);
}

// ── The bookstore order ──
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const ARTICLE = /^(?:the|a|an)\s+/i;
const sortTitle = t => clean(t).replace(ARTICLE, '');
// "Corey, James S. A." from the sort name; else the name turned round ("James S. A. Corey" → "Corey James S. A.").
const surnameKey = a => {
  if (!a) return '';
  if (a.sortName) return clean(a.sortName);
  const parts = clean(a.name).split(' ');
  return parts.length > 1 ? `${parts.pop()}, ${parts.join(' ')}` : clean(a.name);
};
const num = p => { const n = parseFloat(p); return Number.isFinite(n) ? n : null; };
const yearOf = b => { const y = parseInt(String(b.year ?? '').slice(0, 4), 10); return Number.isFinite(y) ? y : null; };
const letterOf = key => { const c = key.normalize('NFKD').replace(/\p{M}/gu, '').charAt(0).toUpperCase(); return /[A-Z]/.test(c) ? c : '#'; };

// cards: book cards (authors [{ name, sortName }], series { id, name, position }, title, year). opts.leads: Map of series
// id → that series' lead author ({ name, sortName }); opts.added: Map of book id → when it joined the library.
// → the cards in order, each with letter (the first letter of its author key, for markers) when sorted by author.
function orderBooks(cards, sort = 'author', { leads = new Map(), added = new Map() } = {}) {
  const list = [...cards];
  const byTitle = (a, b) => collator.compare(sortTitle(a.title), sortTitle(b.title));
  if (sort === 'title') return list.sort((a, b) => byTitle(a, b) || collator.compare(a.id, b.id));
  if (sort === 'added') return list.sort((a, b) => String(added.get(b.id) || '').localeCompare(String(added.get(a.id) || '')) || byTitle(a, b));
  if (sort === 'year') return list.sort((a, b) => (yearOf(a) ?? 1e5) - (yearOf(b) ?? 1e5) || byTitle(a, b));
  const keyed = list.map(b => {
    const lead = b.series?.id ? leads.get(b.series.id) : null;
    const author = surnameKey(lead || b.authors?.[0]);
    return { b, author, group: sortTitle(b.series?.name || b.title), inSeries: !!b.series?.id, pos: num(b.series?.position), year: yearOf(b) };
  });
  keyed.sort((x, y) => (!x.author - !y.author) || collator.compare(x.author, y.author) || collator.compare(x.group, y.group)
    || (x.inSeries && y.inSeries && x.b.series.id === y.b.series.id
      ? ((x.pos === null) - (y.pos === null)) || ((x.pos ?? 0) - (y.pos ?? 0)) || ((x.year ?? 1e5) - (y.year ?? 1e5)) || byTitle(x.b, y.b)
      : (x.inSeries - y.inSeries) || collator.compare(String(x.b.series?.id || ''), String(y.b.series?.id || '')) || byTitle(x.b, y.b))
    || collator.compare(x.b.id, y.b.id));
  return keyed.map(k => ({ ...k.b, letter: k.author ? letterOf(k.author) : '#' }));
}

// Each series' lead author (the one with most books in it, then the one of its first book): Map series id → { name, sortName }.
function seriesLeads(db) {
  const leads = new Map();
  for (const r of db.prepare(`SELECT e.series_id, p.name, p.sort_name, COUNT(*) AS n, MIN(COALESCE(e.sort, 1e9)) AS first FROM book_series_entries e
    JOIN book_credits c ON c.book_id = e.book_id AND c.role = 'author' AND c.position = 0 JOIN book_people p ON p.id = c.person_id
    GROUP BY e.series_id, p.id ORDER BY e.series_id, n DESC, first`).iterate()) if (!leads.has(r.series_id)) leads.set(r.series_id, { name: r.name, sortName: r.sort_name });
  return leads;
}

module.exports = { FIELDS, SORTS, normalizeRules, hasRule, matches, orderBooks, surnameKey, sortTitle, seriesLeads };
