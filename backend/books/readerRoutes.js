'use strict';
// ─── Books: the reader's server side (2026-12-01; user: all four formats, paged, reading comfort, bookmarks and
// highlights, search and a dictionary, offline) ───
// The book file itself, each reader's place in each book, their bookmarks and highlights, their reading settings,
// Continue Reading, and word definitions (Wiktionary, cached). Everything is per signed-in user; a user only ever sees
// and changes their own rows.
//   GET  /api/bookshelf/books/:id/reading          what the reader needs: the copy to open, the place, notes, settings
//   GET  /api/bookshelf/copies/:id/file            the book file (inside the books folder only)
//   PUT  /api/bookshelf/books/:id/reading          the place: { cfi, fraction, format, chapter, finished }
//   POST /api/bookshelf/books/:id/annotations      a bookmark or highlight; PUT/DELETE /api/bookshelf/annotations/:id
//   GET/PUT /api/bookshelf/reader/prefs            theme, font, size, spacing, margins, layout
//   GET  /api/bookshelf/reading                    Continue Reading (started, not finished), newest first
//   GET  /api/bookshelf/define?word=               a word's meanings (English Wiktionary)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// The format a book opens in when it has several (the user's order for downloads, 2026-11-27).
const ORDER = ['epub', 'azw3', 'mobi', 'pdf'];
const TYPES = { epub: 'application/epub+zip', azw3: 'application/vnd.amazon.ebook', azw: 'application/vnd.amazon.ebook', mobi: 'application/x-mobipocket-ebook', pdf: 'application/pdf' };
const PREFS = {   // what a reader may save, and its allowed values
  theme: ['light', 'sepia', 'dark'], font: ['book', 'serif', 'sans'], size: [70, 200], spacing: [1, 2.4], margin: [0, 120],
  flow: ['paginated', 'scrolled'], columns: ['auto', '1', '2'], justify: [true, false],
  listenSpeed: [0.5, 3],   // the audiobook player's speed (listenRoutes.js, 2026-12-06)
  listenSleep: ['', '15', '20', '30', '45', '60', 'chapter'],   // its sleep timer, kept for every book ('' = none)
};
const COLORS = new Set(['yellow', 'green', 'blue', 'pink', 'underline']);
const WORD = /^[\p{L}][\p{L}'’-]{0,39}$/u;
const DAY = 86400000;

function cleanPrefs(input) {
  const out = {};
  for (const [k, rule] of Object.entries(PREFS)) {
    const v = input?.[k];
    if (v === undefined) continue;
    if (typeof rule[0] === 'number') { const n = Number(v); if (Number.isFinite(n)) out[k] = Math.min(rule[1], Math.max(rule[0], n)); }
    else if (rule.includes(v)) out[k] = v;
  }
  return out;
}
const text = (v, max) => (v == null ? null : String(v).slice(0, max));
// Where the reader is inside the book's chapters (2026-12-07, ebook ↔ audiobook places; claude/BOOKS_AUDIOBOOKS_PLAN.md):
// the contents entry on screen (index of count, its label), how far through it, and how far through the story with the
// front and back matter left out. The audiobook player turns it into a time (frontend pages/books/bookSync.js).
const frac = v => (Number.isFinite(Number(v)) ? Math.min(1, Math.max(0, Number(v))) : null);
const whole = v => (Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) < 100000 ? Number(v) : null);
function syncOf(v) {
  if (!v || typeof v !== 'object') return null;
  const out = { label: v.label == null ? null : String(v.label).slice(0, 300), within: frac(v.within), index: whole(v.index), count: whole(v.count), story: frac(v.story),
    storyIndex: whole(v.storyIndex), storyCount: whole(v.storyCount) };
  return Object.values(out).some(x => x != null) ? JSON.stringify(out) : null;
}
const parseSync = s => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
// Wiktionary's definitions carry HTML: plain text for the reader.
const plain = html => String(html || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/\s+/g, ' ').trim();

function registerReaderRoutes({ app, db, requireAuth, getRoot, http = null, logger = null }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS book_reading (
      user_id TEXT NOT NULL, book_id TEXT NOT NULL, format TEXT, cfi TEXT, fraction REAL NOT NULL DEFAULT 0, chapter TEXT,
      finished INTEGER NOT NULL DEFAULT 0, started_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')), finished_at TEXT,
      PRIMARY KEY (user_id, book_id)
    );
    CREATE INDEX IF NOT EXISTS book_reading_recent ON book_reading(user_id, finished, updated_at);
    CREATE TABLE IF NOT EXISTS book_annotations (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, book_id TEXT NOT NULL, format TEXT, kind TEXT NOT NULL, cfi TEXT NOT NULL,
      text TEXT, note TEXT, color TEXT, chapter TEXT, fraction REAL,
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS book_annotations_mine ON book_annotations(user_id, book_id);
    CREATE TABLE IF NOT EXISTS book_reader_prefs (user_id TEXT PRIMARY KEY, prefs TEXT NOT NULL, updated_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS book_define_cache (word TEXT PRIMARY KEY, body TEXT NOT NULL, fetched_at INTEGER NOT NULL);
  `);
  if (!db.prepare('PRAGMA table_info(book_reading)').all().some(c => c.name === 'sync')) db.exec('ALTER TABLE book_reading ADD COLUMN sync TEXT');
  const userOf = req => String(req.user?.sub || req.user?.id || '');
  const mine = req => { const u = userOf(req); if (!u) throw Object.assign(Error('Sign in again.'), { status: 401 }); return u; };
  const send = fn => (req, res) => {
    try { const out = fn(req, res); if (out !== undefined) res.json(out); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'Something went wrong' }); if (!e.status) logger?.warn?.('books-reader', e.message); }
  };
  const fail = (message, status = 400) => Object.assign(Error(message), { status });
  const bookRow = id => db.prepare('SELECT id, title, subtitle, cover_copy_id, cover_file FROM books WHERE id = ?').get(id);
  const copiesOf = id => db.prepare('SELECT id, format, size, path FROM book_copies WHERE book_id = ?').all(id)
    .filter(c => ORDER.includes(String(c.format).toLowerCase()))
    .sort((a, b) => ORDER.indexOf(a.format.toLowerCase()) - ORDER.indexOf(b.format.toLowerCase()));
  const authorsOf = db.prepare(`SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? AND c.role IN ('author', 'editor') ORDER BY c.role = 'editor', c.position`);
  const prefsOf = user => { try { return JSON.parse(db.prepare('SELECT prefs FROM book_reader_prefs WHERE user_id = ?').get(user)?.prefs || '{}'); } catch { return {}; } };
  const annotationsOf = (user, book) => db.prepare(`SELECT id, format, kind, cfi, text, note, color, chapter, fraction, created_at AS createdAt, updated_at AS updatedAt
    FROM book_annotations WHERE user_id = ? AND book_id = ? ORDER BY fraction IS NULL, fraction, created_at`).all(user, book);
  const placeOf = (user, book) => {
    const r = db.prepare('SELECT format, cfi, fraction, chapter, finished, sync, updated_at AS updatedAt FROM book_reading WHERE user_id = ? AND book_id = ?').get(user, book);
    return r ? { ...r, finished: !!r.finished, sync: parseSync(r.sync) } : null;
  };
  // The listener's place and the audiobook's chapters, so the reader can open at the listening place (2026-12-07).
  const listeningOf = (user, book) => {
    const l = db.prepare(`SELECT l.position, l.duration, l.fraction, l.chapter, l.finished, l.updated_at AS updatedAt, a.chapters, a.duration AS length
      FROM book_listening l LEFT JOIN book_audio a ON a.copy_id = l.copy_id WHERE l.user_id = ? AND l.book_id = ?`).get(user, book);
    if (!l) return null;
    let chapters = [];
    try { chapters = JSON.parse(l.chapters || '[]'); } catch { chapters = []; }
    return { position: l.position, duration: l.duration || l.length || null, fraction: l.fraction, chapter: l.chapter, finished: !!l.finished, updatedAt: l.updatedAt,
      chapters: Array.isArray(chapters) ? chapters.map(c => ({ title: String(c.title || ''), start: Number(c.start) || 0, end: c.end == null ? null : Number(c.end) })) : [] };
  };

  // The next book in the book's main series, for the reader's end card (2026-12-01, like the comics' next issue).
  // The book's main series and its number (2026-12-05: the bookseller offers a recap of the earlier books).
  const seriesOf = id => { const e = db.prepare('SELECT s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? ORDER BY e.main DESC LIMIT 1').get(id); return e ? { name: e.name, position: e.position ?? null } : null; };
  const nextInSeries = id => {
    const e = db.prepare('SELECT e.series_id, s.name FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? ORDER BY e.main DESC LIMIT 1').get(id);
    if (!e) return null;
    const list = db.prepare(`SELECT b.id, b.title, e.position, b.cover_copy_id, b.cover_file FROM book_series_entries e JOIN books b ON b.id = e.book_id
      WHERE e.series_id = ? ORDER BY e.sort IS NULL, e.sort, COALESCE(b.first_published, b.year) IS NULL, COALESCE(b.first_published, b.year), b.sort_title`).all(e.series_id);
    const n = list[list.findIndex(x => x.id === id) + 1];
    return n ? { id: n.id, title: n.title, position: n.position, series: e.name, hasCover: !!(n.cover_copy_id || n.cover_file),
      readable: copiesOf(n.id).length > 0 } : null;
  };
  // Everything the reader opens with. ?format= asks for a copy in that format (the reader's choice).
  app.get('/api/bookshelf/books/:id/reading', requireAuth, send(req => {
    const user = mine(req), b = bookRow(req.params.id);
    if (!b) throw fail('Book not found', 404);
    const copies = copiesOf(b.id);
    if (!copies.length) throw fail('This book has no file the reader can open (EPUB, AZW3, MOBI or PDF).', 404);
    const place = placeOf(user, b.id);
    const want = String(req.query.format || place?.format || '').toLowerCase();
    const copy = copies.find(c => c.format.toLowerCase() === want) || copies[0];
    return {
      book: { id: b.id, title: b.title, subtitle: b.subtitle, authors: authorsOf.all(b.id).map(a => a.name), hasCover: !!(b.cover_copy_id || b.cover_file), next: nextInSeries(b.id), series: seriesOf(b.id) },
      copy: { id: copy.id, format: copy.format.toLowerCase(), size: copy.size },
      copies: copies.map(c => ({ id: c.id, format: c.format.toLowerCase(), size: c.size })),
      place, annotations: annotationsOf(user, b.id), prefs: prefsOf(user),
      hasAudio: db.prepare("SELECT 1 FROM book_copies WHERE book_id = ? AND kind = 'audio' LIMIT 1").get(b.id) != null,
      listening: listeningOf(user, b.id),
    };
  }));

  // The file. Only a catalogued copy inside the books folder; Range requests work (sendFile), so large files stream.
  app.get('/api/bookshelf/copies/:id/file', requireAuth, (req, res) => {
    const c = db.prepare('SELECT path, format FROM book_copies WHERE id = ?').get(req.params.id);
    if (!c) return res.status(404).json({ error: 'File not found' });
    const root = path.resolve(getRoot()), file = path.resolve(c.path);
    let real;
    try { real = fs.realpathSync(file); } catch { return res.status(404).json({ error: 'The file is not in the books folder any more. Scan the library.' }); }
    let realRoot = root; try { realRoot = fs.realpathSync(root); } catch { /* as is */ }
    if (!real.startsWith(realRoot + path.sep)) return res.status(403).json({ error: 'Access denied' });
    const ext = String(c.format || path.extname(file).slice(1)).toLowerCase();
    res.set('Content-Type', TYPES[ext] || 'application/octet-stream');
    res.set('Cache-Control', 'private, no-cache');
    res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`);
    res.sendFile(real, { dotfiles: 'deny', headers: { 'X-Content-Type-Options': 'nosniff' } }, err => {
      if (err && !res.headersSent) res.status(err.statusCode || 500).json({ error: 'Could not read the file' });
    });
  });

  // Where the reader is. A move back to the start of a finished book starts it again.
  app.put('/api/bookshelf/books/:id/reading', requireAuth, send(req => {
    const user = mine(req);
    if (!bookRow(req.params.id)) throw fail('Book not found', 404);
    const body = req.body || {};
    const fraction = Math.min(1, Math.max(0, Number(body.fraction) || 0));
    const finished = body.finished === true ? 1 : body.finished === false ? 0 : null;
    db.prepare(`INSERT INTO book_reading (user_id, book_id, format, cfi, fraction, chapter, sync, finished, finished_at) VALUES (@user, @book, @format, @cfi, @fraction, @chapter, @sync, COALESCE(@finished, 0), CASE WHEN @finished = 1 THEN datetime('now') END)
      ON CONFLICT(user_id, book_id) DO UPDATE SET format = COALESCE(excluded.format, format), cfi = COALESCE(excluded.cfi, cfi), fraction = excluded.fraction,
        chapter = excluded.chapter, sync = CASE WHEN @finished IS NULL THEN excluded.sync ELSE sync END, updated_at = datetime('now'),
        finished = COALESCE(@finished, finished), finished_at = CASE WHEN @finished = 1 THEN COALESCE(finished_at, datetime('now')) WHEN @finished = 0 THEN NULL ELSE finished_at END`)
      .run({ user, book: req.params.id, format: text(body.format, 8), cfi: text(body.cfi, 2000), fraction, chapter: text(body.chapter, 300), sync: syncOf(body.sync), finished });
    return { ok: true, place: placeOf(user, req.params.id) };
  }));

  app.post('/api/bookshelf/books/:id/annotations', requireAuth, send(req => {
    const user = mine(req), body = req.body || {};
    if (!bookRow(req.params.id)) throw fail('Book not found', 404);
    if (!['bookmark', 'highlight'].includes(body.kind)) throw fail('A bookmark or a highlight.');
    if (!body.cfi || typeof body.cfi !== 'string') throw fail('No place in the book.');
    const color = body.kind === 'highlight' ? (COLORS.has(body.color) ? body.color : 'yellow') : null;
    // An offline reader names its notes itself, so a note made twice (a retried sync) is kept once.
    const id = /^an_[a-z0-9-]{8,40}$/.test(body.id || '') ? body.id : 'an_' + crypto.randomUUID();
    db.prepare(`INSERT OR IGNORE INTO book_annotations (id, user_id, book_id, format, kind, cfi, text, note, color, chapter, fraction)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, user, req.params.id, text(body.format, 8), body.kind, text(body.cfi, 2000), text(body.text, 2000),
      text(body.note, 5000), color, text(body.chapter, 300), Number.isFinite(Number(body.fraction)) ? Number(body.fraction) : null);
    const row = db.prepare('SELECT user_id FROM book_annotations WHERE id = ?').get(id);
    if (row?.user_id !== user) throw fail('Not your note.', 403);
    return { ok: true, id, annotations: annotationsOf(user, req.params.id) };
  }));
  const ownAnnotation = (req) => {
    const a = db.prepare('SELECT * FROM book_annotations WHERE id = ?').get(req.params.id);
    if (!a || a.user_id !== mine(req)) throw fail('Not found', 404);
    return a;
  };
  app.put('/api/bookshelf/annotations/:id', requireAuth, send(req => {
    const a = ownAnnotation(req), body = req.body || {};
    db.prepare("UPDATE book_annotations SET note = ?, color = ?, updated_at = datetime('now') WHERE id = ?")
      .run(body.note !== undefined ? text(body.note, 5000) : a.note, a.kind === 'highlight' && COLORS.has(body.color) ? body.color : a.color, a.id);
    return { ok: true };
  }));
  app.delete('/api/bookshelf/annotations/:id', requireAuth, send(req => {
    const a = ownAnnotation(req);
    db.prepare('DELETE FROM book_annotations WHERE id = ?').run(a.id);
    return { ok: true };
  }));

  app.get('/api/bookshelf/reader/prefs', requireAuth, send(req => ({ prefs: prefsOf(mine(req)) })));
  app.put('/api/bookshelf/reader/prefs', requireAuth, send(req => {
    const user = mine(req), prefs = { ...prefsOf(user), ...cleanPrefs(req.body || {}) };
    db.prepare("INSERT INTO book_reader_prefs (user_id, prefs) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET prefs = excluded.prefs, updated_at = datetime('now')").run(user, JSON.stringify(prefs));
    return { prefs };
  }));

  // Mark as read or unread from the book page or a list (2026-12-01, like comics' batch mark-read). Read: finished,
  // the place kept. Unread: the place cleared, so the book starts again; bookmarks and highlights stay.
  app.post('/api/bookshelf/batch/mark-read', requireAuth, send(req => {
    const user = mine(req), body = req.body || {};
    const ids = [...new Set((Array.isArray(body.bookIds) ? body.bookIds : []).map(String))].slice(0, 500);
    if (!ids.length || typeof body.read !== 'boolean') throw fail('Books and read (true or false) are needed.');
    const known = ids.filter(i => bookRow(i));
    const read = db.prepare(`INSERT INTO book_reading (user_id, book_id, fraction, finished, finished_at) VALUES (?, ?, 1, 1, datetime('now'))
      ON CONFLICT(user_id, book_id) DO UPDATE SET finished = 1, finished_at = COALESCE(finished_at, datetime('now')), fraction = 1, updated_at = datetime('now')`);
    const unread = db.prepare('DELETE FROM book_reading WHERE user_id = ? AND book_id = ?');
    // Unread starts the audiobook again too (listening, 2026-12-06); read needs only the reader's row (book_progress
    // takes the further of the two).
    const unheard = db.prepare('DELETE FROM book_listening WHERE user_id = ? AND book_id = ?');
    db.transaction(() => { for (const b of known) { (body.read ? read : unread).run(user, b); if (!body.read) unheard.run(user, b); } })();
    return { ok: true, updated: known.length };
  }));
  // This reader and one book, for the book page: place, dates, and how many bookmarks, highlights and notes.
  app.get('/api/bookshelf/books/:id/mine', requireAuth, send(req => {
    const user = mine(req);
    if (!bookRow(req.params.id)) throw fail('Book not found', 404);
    const r = db.prepare(`SELECT format, fraction, chapter, finished, started_at AS startedAt, updated_at AS updatedAt, finished_at AS finishedAt
      FROM book_reading WHERE user_id = ? AND book_id = ?`).get(user, req.params.id);
    const n = db.prepare(`SELECT SUM(kind = 'bookmark') AS bookmarks, SUM(kind = 'highlight') AS highlights, SUM(note IS NOT NULL AND note != '') AS notes
      FROM book_annotations WHERE user_id = ? AND book_id = ?`).get(user, req.params.id);
    // The listener's place too (2026-12-06), for Listen on the book page.
    const l = db.prepare(`SELECT position, duration, fraction, chapter, finished, updated_at AS updatedAt FROM book_listening WHERE user_id = ? AND book_id = ?`).get(user, req.params.id);
    return { place: r ? { ...r, finished: !!r.finished } : null, listening: l ? { ...l, finished: !!l.finished } : null,
      bookmarks: n.bookmarks || 0, highlights: n.highlights || 0, notes: n.notes || 0 };
  }));

  // Continue Reading: books started and not finished, most recent first. Listening counts (2026-12-06, user: separate,
  // the further counts): a book in both shows the further of the two; listening: true when that is the audiobook, with
  // the time left in it (at normal speed).
  app.get('/api/bookshelf/reading', requireAuth, send(req => {
    const user = mine(req);
    const rows = db.prepare(`SELECT p.book_id AS id, p.updated_at AS updatedAt, b.title, b.cover_copy_id, b.cover_file,
        r.fraction AS rf, r.chapter AS rc, r.updated_at AS ru, l.fraction AS lf, l.chapter AS lc, l.position AS lp, l.duration AS ld, l.updated_at AS lu
      FROM book_progress p JOIN books b ON b.id = p.book_id
      LEFT JOIN book_reading r ON r.user_id = p.user_id AND r.book_id = p.book_id
      LEFT JOIN book_listening l ON l.user_id = p.user_id AND l.book_id = p.book_id
      WHERE p.user_id = ? AND p.finished = 0 AND p.fraction > 0 ORDER BY p.updated_at DESC LIMIT 24`).all(user);
    return { books: rows.map(r => {
      // Opens the format used last (2026-12-07, user); the further of the two is still the progress shown.
      // Same second: the further of the two.
      const lu = String(r.lu || ''), ru = String(r.ru || '');
      const listening = r.lf != null && (r.rf == null || lu > ru || (lu === ru && r.lf >= r.rf));
      return { id: r.id, title: r.title, authors: authorsOf.all(r.id).map(a => a.name), fraction: Math.max(r.lf ?? 0, r.rf ?? 0), chapter: listening ? r.lc : r.rc,
        listening, minutesLeft: listening && r.ld ? Math.max(1, Math.round((r.ld - (r.lp || 0)) / 60)) : null,
        updatedAt: r.updatedAt, hasCover: !!(r.cover_copy_id || r.cover_file) };
    }) };
  }));

  // A word's meanings, from English Wiktionary (cached 30 days). Only the word is sent, never the book or the reader.
  app.get('/api/bookshelf/define', requireAuth, async (req, res) => {
    const word = String(req.query.word || '').trim().replace(/’/g, "'");
    if (!WORD.test(word)) return res.status(400).json({ error: 'Select a single word.' });
    const key = word.toLowerCase();
    const cached = db.prepare('SELECT body, fetched_at FROM book_define_cache WHERE word = ?').get(key);
    if (cached && Date.now() - cached.fetched_at < 30 * DAY) return res.json(JSON.parse(cached.body));
    const client = http || require('axios');
    const ask = async w => {
      try {
        const { data } = await client.get(`https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(w)}`,
          { timeout: 8000, headers: { 'User-Agent': 'Omnibus self-hosted reading app (https://github.com/CredibleBulk52/Omnibus)', Accept: 'application/json' } });
        return data;
      } catch (e) { if (e?.response?.status === 404) return null; throw e; }
    };
    try {
      const data = (await ask(word)) || (word !== key ? await ask(key) : null);
      const entries = (data?.en || []).slice(0, 4).map(e => ({ partOfSpeech: e.partOfSpeech,
        definitions: (e.definitions || []).map(d => plain(d.definition)).filter(Boolean).slice(0, 4) })).filter(e => e.definitions.length);
      const out = { word, entries, source: 'Wiktionary', link: `https://en.wiktionary.org/wiki/${encodeURIComponent(key)}` };
      db.prepare('INSERT OR REPLACE INTO book_define_cache (word, body, fetched_at) VALUES (?, ?, ?)').run(key, JSON.stringify(out), Date.now());
      res.json(out);
    } catch (e) {
      logger?.warn?.('books-reader', 'Dictionary lookup failed', { word, error: e.message });
      res.status(502).json({ error: 'The dictionary could not be reached.' });
    }
  });
}

module.exports = { registerReaderRoutes, cleanPrefs };
