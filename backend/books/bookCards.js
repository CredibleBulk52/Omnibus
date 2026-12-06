'use strict';
// ─── Books: what a hover card shows about a book (2026-12-04; claude/BOOKS_NEXT_UP.md) ───
// User: a card over a book on the library shelves (and Home, search, author and series pages, My Shelves) with its
// synopsis and series, awards and screen adaptations, its length and reading time, and Read / Nightstand / shelf
// actions. One request for a shelf's worth of books: GET /api/bookshelf/cards?ids=a,b,c (up to 60) →
// { cards: { [id]: card } }. A card:
//   { id, title, authors: [name], series: { id, name, position } | null, synopsis (the whole description as plain text, up to 4,000 characters; the card scrolls it: user, 2026-12-04),
//     pages, words, minutes (reading time at 250 words a minute; from pages × 275 words when the words are not
//     counted yet: estimate 'pages'), estimate: 'words' | 'pages' | null, readable (an EPUB, Kindle or PDF file),
//     progress: { fraction, finished, minutesLeft } | null (this reader's), awards: { total, won, list: [3] },
//     adaptations: { total, list: [3] } }
const { minutesFor, ensureColumns } = require('./wordCount');

const MAX = 60;
const WORDS_PER_PAGE = 275;
const READABLE = new Set(['epub', 'azw3', 'mobi', 'pdf']);
// Listen (2026-12-05): a book with an audio copy (the Audiobooks stream adds them).
const { AUDIO_FORMATS } = require('./names');
const plain = html => String(html || '').replace(/<br\s*\/?>|<\/p>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
// The first sentences, to about `max` characters, ending at a sentence when one ends late enough.
function synopsisOf(html, max = 4000) {
  const t = plain(html);
  if (t.length <= max) return t || null;
  const cut = t.slice(0, max), end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end > max * 0.55 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '') + '…';
}

function createBookCards({ db, topShelf = null }) {
  ensureColumns(db);
  const q = {
    book: db.prepare('SELECT id, title, description, pages, word_count FROM books WHERE id = ?'),
    authors: db.prepare(`SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? AND c.role IN ('author', 'editor') ORDER BY c.role = 'editor', c.position`),
    series: db.prepare('SELECT s.id, s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? ORDER BY e.main DESC, s.name LIMIT 1'),
    formats: db.prepare('SELECT DISTINCT lower(format) AS f FROM book_copies WHERE book_id = ?'),
  };
  const reading = (() => { try { return db.prepare('SELECT fraction, finished FROM book_progress WHERE user_id = ? AND book_id = ?'); } catch { return null; } })();

  function card(id, userId) {
    const b = q.book.get(id);
    if (!b) return null;
    const words = b.word_count > 0 ? b.word_count : null;
    const minutes = words ? minutesFor(words) : b.pages > 0 ? minutesFor(b.pages * WORDS_PER_PAGE) : null;
    const r = reading && userId ? reading.get(String(userId), id) : null;
    const fraction = r ? Math.max(0, Math.min(1, Number(r.fraction) || 0)) : 0;
    const progress = r && (r.finished || fraction > 0) ? { fraction, finished: !!r.finished, minutesLeft: minutes && !r.finished ? Math.max(1, Math.round(minutes * (1 - fraction))) : null } : null;
    let awards = [], adaptations = [];
    try { awards = topShelf?.bookAwards(id) || []; } catch { /* no table */ }
    try { adaptations = topShelf?.bookAdaptations(id) || []; } catch { /* no list */ }
    const s = q.series.get(id);
    return {
      id, title: b.title, authors: q.authors.all(id).map(a => a.name),
      series: s ? { id: s.id, name: s.name, position: s.position ?? null } : null,
      synopsis: synopsisOf(b.description), pages: b.pages || null, words, minutes, estimate: words ? 'words' : minutes ? 'pages' : null,
      readable: q.formats.all(id).some(f => READABLE.has(f.f)), listenable: q.formats.all(id).some(f => AUDIO_FORMATS.has(f.f)), progress,
      awards: { total: awards.length, won: awards.filter(a => a.result === 'won').length,
        list: awards.slice(0, 3).map(a => ({ short: a.short, name: a.name, year: a.year, result: a.result, ...(a.series ? { series: a.series.name } : {}) })) },
      adaptations: { total: adaptations.length, list: adaptations.slice(0, 3).map(a => ({ title: a.title, kind: a.kind, year: a.year })) },
    };
  }
  function cards(ids, userId) {
    const out = {};
    for (const id of [...new Set(ids)].slice(0, MAX)) { const c = card(id, userId); if (c) out[id] = c; }
    return out;
  }
  return { card, cards };
}

function registerBookCards({ app, db, requireAuth, topShelf = null }) {
  const C = createBookCards({ db, topShelf });
  app.get('/api/bookshelf/cards', requireAuth, (req, res) => {
    const ids = String(req.query.ids || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!ids.length) return res.status(400).json({ error: 'Name the books (ids=…).' });
    res.json({ cards: C.cards(ids, req.user?.sub || req.user?.id) });
  });
  return C;
}

module.exports = { registerBookCards, createBookCards, synopsisOf };
