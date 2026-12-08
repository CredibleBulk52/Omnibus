'use strict';
// ─── Books: the shelves under a book on its page (2026-12-08, tagging v2 step 6 part 2; claude/BOOKS_MORE_LIKE_THIS.md) ───
// lineBooks         a standalone book's publishing line, in volume order
// authorBooks       "More from <author>": the author's other books (not this series) when there are more than four;
//                   with four or fewer they lead More like this instead (user, 2026-12-08)
// recommendations   "More like this": the books most like this one, scored by what they share:
//                     a shelf (a non-fiction subject's named shelf 3, the subject alone 1; a fiction genre 2),
//                     the other labels (sub-genres, periods, form 1.5; a country or region 1),
//                     additional tags by weight and rarity (rarer and stronger tags count more; a broader tag half),
//                   less (×0.7) for a book of the other kind (fiction against non-fiction); a series counts once (its
//                   first book in the library stands for it); the same series and line are left out (their own shelves).
const { position } = require('./standard');
const L = require('./libScope');
const SH = require('./shelving');
const ET = require('./extraTags');
const S = require('./scheme');

const MIN_SCORE = 3, MAX_RECS = 12, AUTHOR_SHELF = 4;
const list = raw => { try { const v = typeof raw === 'string' ? JSON.parse(raw) : raw; return Array.isArray(v) ? v.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()) : []; } catch { return []; } };
const low = s => String(s).toLowerCase();

function createDetailShelves(db, authorsOf) {
  const candidates = db.prepare(`SELECT id, title, kind, tags, genres, locked, line, line_index, cover_copy_id, cover_file, library_id, first_published, year FROM books
    WHERE id <> @id AND (@library IS NULL OR library_id = @library)
    ORDER BY COALESCE(NULLIF(sort_title, ''), title) COLLATE NOCASE, id`);
  const byAuthor = db.prepare(`SELECT DISTINCT other.book_id FROM book_credits source JOIN book_credits other
    ON other.person_id = source.person_id WHERE source.book_id = ? AND source.role = 'author' AND other.role = 'author'`).pluck();
  const firstAuthor = db.prepare(`SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? AND c.role = 'author' ORDER BY c.position LIMIT 1`).pluck();
  const inSeries = db.prepare(`SELECT DISTINCT other.book_id FROM book_series_entries source JOIN book_series_entries other
    ON other.series_id = source.series_id WHERE source.book_id = ?`).pluck();
  const mainSeries = db.prepare('SELECT book_id, series_id, sort FROM book_series_entries WHERE main = 1');
  const card = b => ({ id: b.id, title: b.title, authors: authorsOf.all(b.id), hasCover: !!(b.cover_copy_id || b.cover_file) });
  const numberInLine = b => Number(position(b.line_index) ?? Infinity);
  const yearOf = b => parseInt(String(b.first_published || b.year || '').slice(0, 4), 10) || 9999;
  // Every book's additional tags with their broader tags (half weight), and how many books carry each.
  function extraTags() {
    const by = new Map(), df = new Map();
    let rows = [];
    try { rows = db.prepare('SELECT book_id, term, weight FROM book_extra_tags').all(); } catch { return { by, df }; }
    const pm = ET.parentsMap(db);
    const add = (id, term, w) => {
      const m = by.get(id) || by.set(id, new Map()).get(id), k = low(term);
      if ((m.get(k)?.w || 0) < w) m.set(k, { term, w });
    };
    for (const r of rows) { add(r.book_id, r.term, r.weight || 2); const p = pm.get(low(r.term)); if (p) add(r.book_id, p, (r.weight || 2) / 2); }
    for (const m of by.values()) for (const k of m.keys()) df.set(k, (df.get(k) || 0) + 1);
    return { by, df };
  }
  // Where a book stands and its other labels, by code from its labels.
  function profile(b) {
    const placed = SH.shelve({ kind: b.kind, genres: b.genres, tags: b.tags, locked: b.locked });
    const shelfNames = new Set(placed.shelves.map(x => low(x.shelf || '')).filter(Boolean));
    const labels = list(b.tags).filter(t => !shelfNames.has(low(t)));
    return { kind: b.kind, shelves: placed.shelves, subjects: new Set(placed.subjects), labels: new Map(labels.map(t => [low(t), t])) };
  }

  return function detailShelves(book, hasSeries, library) {
    const line = book.line?.trim().toLowerCase();
    const authorIds = new Set(byAuthor.all(book.id));
    const seriesBooks = hasSeries ? new Set(inSeries.all(book.id)) : new Set();
    const series = new Map(mainSeries.all().map(r => [r.book_id, r]));
    const { by: extra, df } = extraTags();
    const n = Math.max(2, extra.size);
    const me = profile(book), myExtra = extra.get(book.id) || new Map();
    const lineBooks = [], authorBooks = [], scored = [], firstOf = new Map();   // firstOf: each series' first book here
    for (const c of candidates.iterate({ id: book.id, library: L.one(library) })) {
      if (Array.isArray(library) && !L.has(library, c.library_id)) continue;
      if (line && line === c.line?.trim().toLowerCase()) {
        if (!hasSeries) lineBooks.push(c);
        continue;
      }
      if (seriesBooks.has(c.id)) continue;
      if (authorIds.has(c.id)) { authorBooks.push(c); continue; }
      const sr = series.get(c.id);
      if (sr && (!firstOf.has(sr.series_id) || (sr.sort ?? 1e9) < (series.get(firstOf.get(sr.series_id).id)?.sort ?? 1e9))) firstOf.set(sr.series_id, c);
      // What the two share, each with what it adds.
      const them = profile(c), why = [];
      let score = 0;
      const sharedIn = new Set();
      for (const x of them.shelves) {
        if (!me.shelves.some(y => y.subject === x.subject && (y.shelf || null) === (x.shelf || null))) continue;
        const s = x.shelf ? 3 : me.kind === 'fiction' ? 2 : 1;
        score += s; why.push([s, x.shelf || x.subject]); sharedIn.add(x.subject);   // the shelf's own name, short on a cover
      }
      // The same subject on different shelves: 1, once.
      for (const sub of them.subjects) if (me.subjects.has(sub) && !sharedIn.has(sub)) { score += 1; why.push([1, sub]); }
      for (const [k, t] of them.labels) if (me.labels.has(k)) { const s = S.regionOf(t) ? 1 : 1.5; score += s; why.push([s, t]); }
      const theirs = extra.get(c.id);
      if (theirs) for (const [k, a] of myExtra) {
        const b = theirs.get(k); if (!b) continue;
        const s = ((a.w + b.w) / 6) * Math.log((n + 1) / ((df.get(k) || 1) + 1)) * 1.2;
        score += s; why.push([s, a.term]);
      }
      if (me.kind && c.kind && me.kind !== c.kind) score *= 0.7;
      if (score >= MIN_SCORE) scored.push({ c, score, why: why.sort((p, q) => q[0] - p[0]).map(w => w[1]) });
    }
    // A series counts once: its first book in the library stands for it, with the best score among its books.
    const bySeries = new Map(), recs = [];
    for (const s of scored) {
      const sid = series.get(s.c.id)?.series_id;
      if (!sid) { recs.push(s); continue; }
      const g = bySeries.get(sid) || bySeries.set(sid, []).get(sid); g.push(s);
    }
    for (const [sid, g] of bySeries) {
      const best = g.reduce((a, b) => (b.score > a.score ? b : a));
      recs.push({ ...best, c: firstOf.get(sid) || best.c });
    }
    recs.sort((a, b) => b.score - a.score);
    // The author's other books: their own shelf when there are more than four; else first in More like this.
    authorBooks.sort((a, b) => yearOf(a) - yearOf(b));
    const ownShelf = authorBooks.length > AUTHOR_SHELF;
    lineBooks.sort((a, b) => numberInLine(a) - numberInLine(b));
    const rec = ({ c, why }) => ({ ...card(c), matchReason: why.slice(0, 2).join(' · ') || 'Similar', matchLabels: why.slice(0, 6) });
    return {
      lineBooks: lineBooks.map(b => ({ ...card(b), position: b.line_index })),
      authorBooks: ownShelf ? authorBooks.map(card) : [],
      authorName: ownShelf ? firstAuthor.get(book.id) || null : null,
      recommendations: [...(ownShelf ? [] : authorBooks.map(c => ({ ...card(c), matchReason: 'Same author', matchLabels: [] }))), ...recs.map(rec)].slice(0, MAX_RECS),
    };
  };
}

module.exports = { createDetailShelves, MIN_SCORE, AUTHOR_SHELF };
