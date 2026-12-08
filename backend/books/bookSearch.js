'use strict';
// ─── Books: search suggestions for the top bar (2026-12-01, like the comics' search) ───
// Forgiving matching from the comics search (search.js scoreName: exact, without spaces, starts with, a whole word,
// inside, every word): "wheel of time", "wheeloftime", "sanderson", "Herbert, Frank" and "dune herbert" all find their
// books. Books, series, authors, genres and tags (with additional tags, 2026-12-08); an ISBN finds its book; "<series> 3" jumps to that book of the series.
// No AI. Results: { type, id, label, sub, url, thumb, score }, best first.
const { scoreName, norm } = require('../search');
const G = require('./genres');
const ET = require('./extraTags');

const json = v => { try { return JSON.parse(v || '[]'); } catch { return []; } };
const cover = id => `/api/bookshelf/covers/${encodeURIComponent(id)}`;
const enc = encodeURIComponent;
// Every query word starts a word somewhere in the text ("dune herb" in "dune frank herbert").
function allWords(text, q) {
  const words = norm(text).split(' ');
  const want = norm(q).split(' ').filter(Boolean);
  return want.length > 1 && want.every(w => words.some(x => x === w || (w.length >= 2 && x.startsWith(w))));
}

// Every hit for a query, unsorted: { q, out, books }. out: { type, id, label, sub, url, thumb, score } (tags add ids:
// the books carrying them, and label: true for a scheme label). Shared by the suggestions and the results page.
function collect(db, raw, { library = null, tagScore = 65, tagMin = 2 } = {}) {
  const q = norm(raw);
  if (q.length < 2) return { q, out: [], books: [] };
  // library: one id, or a limited user's ids (libScope.js, 2026-12-05).
  const lw = require('./libScope').where(library, 'b.library_id');
  let n = 0;
  const inLib = lw.sql.replace(/\?/g, () => `@l${n++}`), libArgs = Object.fromEntries(lw.args.map((v, i) => [`l${i}`, v]));
  const books = db.prepare(`SELECT b.id, b.title, b.subtitle, b.year, b.first_published, b.isbn, b.genres, b.tags, b.cover_copy_id, b.cover_file,
      (SELECT group_concat(p.name, ', ') FROM (SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id
        WHERE c.book_id = b.id AND c.role IN ('author', 'editor') ORDER BY c.role = 'editor', c.position) p) AS authors,
      (SELECT s.name FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = b.id ORDER BY e.main DESC LIMIT 1) AS series,
      (SELECT e.position FROM book_series_entries e WHERE e.book_id = b.id ORDER BY e.main DESC LIMIT 1) AS position
    FROM books b WHERE 1 = 1${inLib}`).all(libArgs);
  const out = [];
  const bookHit = (b, score) => {
    const by = b.authors ? b.authors : '';
    const year = b.first_published || b.year;
    const sub = [by, b.series ? `${b.series}${b.position ? ` #${b.position}` : ''}` : '', year].filter(Boolean).join(' · ');
    out.push({ type: 'book', id: b.id, label: b.title, sub, url: `/books/book/${enc(b.id)}`, thumb: b.cover_copy_id || b.cover_file ? cover(b.id) : null, score });
  };

  // An ISBN (with or without dashes): its book, first.
  const digits = String(raw).replace(/[\s-]/g, '');
  if (/^(97[89])?\d{9}[\dXx]$/.test(digits)) {
    const ids = new Set(db.prepare("SELECT book_id FROM book_identifiers WHERE scheme = 'isbn' AND replace(value, '-', '') = ?").all(digits).map(r => r.book_id));
    for (const b of books) if (ids.has(b.id) || String(b.isbn || '').replace(/-/g, '') === digits) bookHit(b, 120);
  }

  for (const b of books) {
    if (out.some(x => x.id === b.id)) continue;
    let s = Math.max(scoreName(b.title, q), b.subtitle ? scoreName(`${b.title} ${b.subtitle}`, q) - 3 : 0);
    // Title and author, or title and series, in one query ("dune herbert", "mistborn final empire").
    if (s < 42 && allWords(`${b.title} ${b.subtitle || ''} ${b.authors || ''} ${b.series || ''}`, q)) s = 44;
    if (s) bookHit(b, s);
  }

  // Series, and "<series> <number>" for one of its books.
  const series = db.prepare(`SELECT s.id, s.name, COUNT(*) AS n, MIN(CASE WHEN b.cover_copy_id IS NOT NULL OR b.cover_file IS NOT NULL THEN b.id END) AS coverBook,
      (SELECT p.name FROM book_series_entries e2 JOIN book_credits c ON c.book_id = e2.book_id AND c.role = 'author' AND c.position = 0
        JOIN book_people p ON p.id = c.person_id WHERE e2.series_id = s.id LIMIT 1) AS author
    FROM book_series s JOIN book_series_entries e ON e.series_id = s.id JOIN books b ON b.id = e.book_id WHERE 1 = 1${inLib} GROUP BY s.id`).all(libArgs);
  const numbered = q.match(/^(.*\S)\s+#?(\d+(?:\.\d+)?)$/);
  for (const s of series) {
    const score = scoreName(s.name, q);
    if (score) out.push({ type: 'series', id: s.id, label: s.name, sub: [`${s.n} book${s.n === 1 ? '' : 's'}`, s.author].filter(Boolean).join(' · '),
      url: `/books/series/${enc(s.id)}`, thumb: s.coverBook ? cover(s.coverBook) : null, score: score + (score < 95 ? Math.min(4, s.n / 3) : -1) });
    if (numbered && scoreName(s.name, numbered[1]) >= 75) {
      const pos = Number(numbered[2]);
      const hit = books.find(b => b.series === s.name && Number(b.position) === pos);
      if (hit && !out.some(x => x.type === 'book' && x.id === hit.id && x.score >= 96)) {
        const i = out.findIndex(x => x.type === 'book' && x.id === hit.id);
        if (i >= 0) out.splice(i, 1);
        bookHit(hit, 96);
      }
    }
  }

  // Authors: by name, by sort name ("Herbert, Frank") or by last name.
  const authors = db.prepare(`SELECT p.id, p.name, p.sort_name, COUNT(DISTINCT c.book_id) AS n,
      MIN(CASE WHEN b.cover_copy_id IS NOT NULL OR b.cover_file IS NOT NULL THEN b.id END) AS coverBook
    FROM book_people p JOIN book_credits c ON c.person_id = p.id JOIN books b ON b.id = c.book_id WHERE 1 = 1${inLib} GROUP BY p.id`).all(libArgs);
  for (const a of authors) {
    const score = Math.max(scoreName(a.name, q), a.sort_name ? scoreName(a.sort_name, q) : 0);
    if (score) out.push({ type: 'author', id: a.id, label: a.name, sub: `${a.n} book${a.n === 1 ? '' : 's'}`, url: `/books/author/${enc(a.id)}`,
      thumb: a.coverBook ? cover(a.coverBook) : null, score: score + (score < 95 ? 1 + Math.min(4, a.n / 3) : -2) });
  }

  // Genres and tags the books carry.
  const counts = new Map();
  for (const b of books) for (const g of json(b.genres)) counts.set(g, (counts.get(g) || 0) + 1);
  for (const [g, n] of counts) {
    const score = scoreName(g, q);
    if (score >= 65) out.push({ type: 'genre', id: g, label: g, sub: `${n} book${n === 1 ? '' : 's'}${G.taxonomy().genreOf.get(g.toLowerCase())?.kind === 'nonfiction' ? ' · Non-fiction' : ''}`,
      url: `/books/genre/${enc(g)}`, thumb: null, score: score - 6 });
  }

  // Tags: the scheme's labels and the additional tags (tagging v2 step 6, 2026-12-08), to their pages; a word of the
  // tag is enough ("Rome" finds Imperial Rome, 2026-12-08). A broader tag counts the books of every tag under it.
  const tagCounts = new Map();
  const countTag = (t, id, label) => { const k = String(t).toLowerCase(); const e = tagCounts.get(k) || tagCounts.set(k, { name: t, ids: new Set(), label: false }).get(k); e.ids.add(id); if (label) e.label = true; };
  for (const b of books) for (const t of json(b.tags)) countTag(t, b.id, true);
  const inBooks = new Set(books.map(b => b.id)), pm = ET.parentsMap(db);
  try {
    for (const r of db.prepare('SELECT book_id, term FROM book_extra_tags').iterate()) {
      if (!inBooks.has(r.book_id)) continue;
      countTag(r.term, r.book_id, false);
      const p = pm.get(r.term.toLowerCase());
      if (p) countTag(p, r.book_id, false);
    }
  } catch { /* no additional tags yet */ }
  const broader = new Set([...pm.values()].map(p => p.toLowerCase()));
  for (const { name, ids, label } of tagCounts.values()) {
    if (ids.size < tagMin || counts.has(name)) continue;
    const score = scoreName(name, q);
    if (score >= tagScore) out.push({ type: 'tag', id: name, label: name, sub: `${ids.size} book${ids.size === 1 ? '' : 's'} · ${broader.has(name.toLowerCase()) ? 'Broader tag' : 'Tag'}`,
      url: `/books/tag/${enc(name)}`, thumb: null, score: score - 8, ids: [...ids], schemeLabel: label, broader: broader.has(name.toLowerCase()) });
  }
  return { q, out, books };
}

function suggestBooks(db, raw, { library = null, limit = 8 } = {}) {
  const { out } = collect(db, raw, { library });
  // Best first (a book before a series or an author of the same name); at most five books so series and authors still show.
  const order = { book: 0, series: 1, author: 2, genre: 3, tag: 4 };
  out.sort((a, b) => b.score - a.score || order[a.type] - order[b.type] || a.label.localeCompare(b.label));
  const picked = [];
  let nBooks = 0;
  for (const x of out) {
    if (x.type === 'book' && nBooks >= 5) continue;
    if (x.type === 'book') nBooks++;
    const { ids, schemeLabel, broader, ...hit } = x;   // eslint-disable-line no-unused-vars
    picked.push({ ...hit, score: Math.round(x.score) });
    if (picked.length >= limit) break;
  }
  return picked;
}

// ── The results page (2026-12-08, user: "a search results page similar to comics") ──
// Every match, by kind: books (by title, author, series, ISBN), series, authors, genres and labels (subjects, shelves,
// sub-genres, places), tags (additional and broader; a word of the tag is enough), and every book carrying a matching
// tag (those found by title too).
function searchAll(db, raw, { library = null } = {}) {
  const { q, out } = collect(db, raw, { library, tagScore: 42, tagMin: 1 });
  const of = type => out.filter(x => x.type === type).sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
  const books = of('book').slice(0, 60);
  const tags = of('tag');
  const labels = [...of('genre').map(g => ({ name: g.label, sub: g.sub, url: g.url, kind: 'genre' })),
    ...tags.filter(t => t.schemeLabel).map(t => ({ name: t.label, sub: t.sub.replace(' · Tag', ''), url: t.url, kind: 'label' }))];
  const extra = tags.filter(t => !t.schemeLabel);
  // Every book with a matching tag, also those already among the books by title (user, 2026-12-08).
  const have = new Set(), tagged = [];
  for (const t of [...tags].sort((a, b) => b.score - a.score)) for (const id of t.ids) if (!have.has(id)) { have.add(id); tagged.push(id); }
  const plain = x => ({ id: x.id, label: x.label, sub: x.sub, url: x.url, thumb: x.thumb });
  return { q, books: books.map(b => b.id), series: of('series').slice(0, 40).map(plain), authors: of('author').slice(0, 40).map(plain), labels,
    tags: extra.map(t => ({ name: t.label, books: t.ids.length, url: t.url, broader: t.broader })).sort((a, b) => b.books - a.books || a.name.localeCompare(b.name)),
    tagged: tagged.slice(0, 120) };
}

module.exports = { suggestBooks, searchAll };
