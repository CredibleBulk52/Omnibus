'use strict';
// ─── Books: the audiobook player's server side (2026-12-06; claude/BOOKS_AUDIOBOOKS_PLAN.md stage 2) ───
// User: a player with chapters, speed, back 15 / forward 30, a sleep timer, lock-screen controls and a mini player that
// keeps playing on both sides; listening and reading kept apart, the further of the two counting (book_progress,
// schema.js). Everything here is per signed-in user; a listener only sees and changes their own place.
//   GET /api/bookshelf/books/:id/listening   what the player opens with: the book, its audio copy (length, chapters,
//                                            the parts' lengths), the place, the reader's place, the listener's speed
//   PUT /api/bookshelf/books/:id/listening   the place: { copyId, position, duration, chapter, finished }
//   DELETE /api/bookshelf/books/:id/listening   start again: the listener's place forgotten (2026-12-06)
//   PUT /api/bookshelf/books/:id/notes       the listener's notepad for the book: { text } (2026-12-06, user: "notes
//                                            field for audiobook player", one notepad per book)
//   GET /api/bookshelf/audio/:copyId/:part   one part of an audiobook, inside the audiobooks folder only. Range requests
//                                            work (sendFile), so the player seeks without downloading the file. The
//                                            <audio> element cannot send a header: the reader cookie signs it in
//                                            (readerSecurity.js READER_AUDIO, the /api gate in auth.js).
const fs = require('fs');
const path = require('path');

const TYPES = { mp3: 'audio/mpeg', m4b: 'audio/mp4', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg',
  opus: 'audio/ogg', flac: 'audio/flac', wav: 'audio/wav', wma: 'audio/x-ms-wma' };
const READABLE = new Set(['epub', 'azw3', 'mobi', 'pdf']);
const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const text = (v, max) => (v == null ? null : String(v).slice(0, max));

function registerListenRoutes({ app, db, requireAuth, getAudioRoot, logger = null }) {
  const userOf = req => String(req.user?.sub || req.user?.id || '');
  const mine = req => { const u = userOf(req); if (!u) throw Object.assign(Error('Sign in again.'), { status: 401 }); return u; };
  const fail = (message, status = 400) => Object.assign(Error(message), { status });
  const send = fn => (req, res) => {
    try { const out = fn(req, res); if (out !== undefined) res.json(out); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'Something went wrong' }); if (!e.status) logger?.warn?.('books-listen', e.message); }
  };
  const bookRow = id => db.prepare('SELECT id, title, subtitle, cover_copy_id, cover_file FROM books WHERE id = ?').get(String(id));
  const authorsOf = db.prepare(`SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? AND c.role IN ('author', 'editor') ORDER BY c.role = 'editor', c.position`);
  // (narrators: the copy's own, else the catalog's for the book, 2026-12-06)
  const audioCopies = id => db.prepare(`SELECT c.id, c.format, a.duration, a.chapters, a.parts, CASE WHEN a.narrators IS NULL OR a.narrators = '[]' THEN
    (SELECT b.narrators FROM books b WHERE b.id = c.book_id) ELSE a.narrators END AS narrators FROM book_copies c JOIN book_audio a ON a.copy_id = c.id
    WHERE c.book_id = ? AND c.kind = 'audio' ORDER BY c.id`).all(String(id));
  const placeOf = (user, book) => {
    const r = db.prepare('SELECT copy_id AS copyId, position, duration, fraction, chapter, finished, updated_at AS updatedAt FROM book_listening WHERE user_id = ? AND book_id = ?').get(user, book);
    return r ? { ...r, finished: !!r.finished } : null;
  };
  const prefsOf = user => { try { return JSON.parse(db.prepare('SELECT prefs FROM book_reader_prefs WHERE user_id = ?').get(user)?.prefs || '{}'); } catch { return {}; } };
  const speedOf = user => { const n = Number(prefsOf(user).listenSpeed); return n >= 0.5 && n <= 3 ? n : 1; };
  db.exec(`CREATE TABLE IF NOT EXISTS book_listen_notes (user_id TEXT NOT NULL, book_id TEXT NOT NULL, text TEXT NOT NULL DEFAULT '',
    updated_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (user_id, book_id))`);
  const notesOf = (user, book) => db.prepare('SELECT text, updated_at AS updatedAt FROM book_listen_notes WHERE user_id = ? AND book_id = ?').get(user, book) || { text: '', updatedAt: null };
  const seriesOf = id => { const e = db.prepare('SELECT s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? ORDER BY e.main DESC LIMIT 1').get(id); return e ? { name: e.name, position: e.position } : null; };
  // An audio copy for the player: its parts' lengths and starts (never their paths), its chapters and length.
  const copyView = c => {
    const parts = parse(c.parts, []).map((p, i) => ({ index: i, start: Number(p.start) || 0, duration: Number(p.duration) || 0 }));
    const duration = Number(c.duration) || parts.reduce((n, p) => n + p.duration, 0);
    return { id: c.id, format: String(c.format || '').toLowerCase(), duration, parts, chapters: parse(c.chapters, []), narrators: parse(c.narrators, []) };
  };

  app.get('/api/bookshelf/books/:id/listening', requireAuth, send(req => {
    const user = mine(req), b = bookRow(req.params.id);
    if (!b) throw fail('Book not found', 404);
    const copies = audioCopies(b.id);
    if (!copies.length) throw fail('This book has no audiobook.', 404);
    const place = placeOf(user, b.id);
    const copy = copies.find(c => c.id === place?.copyId) || copies[0];
    // The reader's place too, with where it is in the chapters (sync, readerRoutes.js), for Listen from your page (2026-12-07).
    const r = db.prepare('SELECT * FROM book_reading WHERE user_id = ? AND book_id = ?').get(user, b.id);
    let sync = null;
    try { sync = r?.sync ? JSON.parse(r.sync) : null; } catch { sync = null; }
    const readable = db.prepare('SELECT lower(format) AS f FROM book_copies WHERE book_id = ?').all(b.id).some(x => READABLE.has(x.f));
    return {
      book: { id: b.id, title: b.title, subtitle: b.subtitle, authors: authorsOf.all(b.id).map(a => a.name), hasCover: !!(b.cover_copy_id || b.cover_file), series: seriesOf(b.id) },
      copy: copyView(copy), copies: copies.map(c => ({ id: c.id, format: String(c.format || '').toLowerCase() })),
      place, reading: r ? { fraction: r.fraction, finished: !!r.finished, chapter: r.chapter || null, sync, updatedAt: r.updated_at } : null, readable, speed: speedOf(user),
      sleep: typeof prefsOf(user).listenSleep === 'string' ? prefsOf(user).listenSleep : '', notes: notesOf(user, b.id),
    };
  }));

  // Where the listener is. Going back to the first half minute of a finished book starts it again (as the reader does).
  app.put('/api/bookshelf/books/:id/listening', requireAuth, send(req => {
    const user = mine(req), b = bookRow(req.params.id), body = req.body || {};
    if (!b) throw fail('Book not found', 404);
    const copies = audioCopies(b.id);
    if (!copies.length) throw fail('This book has no audiobook.', 404);
    const copy = copies.find(c => c.id === body.copyId) || copies[0];
    const length = Number(body.duration) > 0 ? Number(body.duration) : copyView(copy).duration;
    const position = Math.max(0, Math.min(length || Infinity, Number(body.position) || 0));
    const finished = body.finished === true ? 1 : body.finished === false ? 0 : null;
    const fraction = finished === 1 ? 1 : length > 0 ? Math.min(1, position / length) : 0;
    const before = placeOf(user, b.id);
    const restart = finished === null && before?.finished && position < 30 ? 0 : finished;
    db.prepare(`INSERT INTO book_listening (user_id, book_id, copy_id, position, duration, fraction, chapter, finished, finished_at)
      VALUES (@user, @book, @copy, @position, @length, @fraction, @chapter, COALESCE(@finished, 0), CASE WHEN @finished = 1 THEN datetime('now') END)
      ON CONFLICT(user_id, book_id) DO UPDATE SET copy_id = excluded.copy_id, position = excluded.position, duration = excluded.duration,
        fraction = CASE WHEN @finished IS NULL AND finished = 1 THEN MAX(fraction, excluded.fraction) ELSE excluded.fraction END,
        chapter = excluded.chapter, updated_at = datetime('now'), finished = COALESCE(@finished, finished),
        finished_at = CASE WHEN @finished = 1 THEN COALESCE(finished_at, datetime('now')) WHEN @finished = 0 THEN NULL ELSE finished_at END`)
      .run({ user, book: b.id, copy: copy.id, position, length: length || null, fraction, chapter: text(body.chapter, 300), finished: restart });
    return { ok: true, place: placeOf(user, b.id) };
  }));

  // Start again: the place goes (notes stay). The book page's and the player's "Start over" (2026-12-06).
  app.delete('/api/bookshelf/books/:id/listening', requireAuth, send(req => {
    const user = mine(req);
    if (!bookRow(req.params.id)) throw fail('Book not found', 404);
    db.prepare('DELETE FROM book_listening WHERE user_id = ? AND book_id = ?').run(user, String(req.params.id));
    return { ok: true, place: null };
  }));
  app.put('/api/bookshelf/books/:id/notes', requireAuth, send(req => {
    const user = mine(req), b = bookRow(req.params.id);
    if (!b) throw fail('Book not found', 404);
    const t = String(req.body?.text ?? '').slice(0, 20000);
    db.prepare(`INSERT INTO book_listen_notes (user_id, book_id, text) VALUES (?, ?, ?)
      ON CONFLICT(user_id, book_id) DO UPDATE SET text = excluded.text, updated_at = datetime('now')`).run(user, b.id, t);
    return { ok: true, notes: notesOf(user, b.id) };
  }));

  // One part of an audiobook. Only a catalogued part inside the audiobooks folder, its real path checked.
  app.get('/api/bookshelf/audio/:copyId/:part', (req, res) => {
    const c = db.prepare(`SELECT a.parts FROM book_copies c JOIN book_audio a ON a.copy_id = c.id WHERE c.id = ? AND c.kind = 'audio'`).get(String(req.params.copyId));
    const n = Number(req.params.part);
    const part = c && Number.isInteger(n) && n >= 0 ? parse(c.parts, [])[n] : null;
    if (!part?.path) return res.status(404).json({ error: 'Not found' });
    let real, realRoot = path.resolve(getAudioRoot());
    try { real = fs.realpathSync(path.resolve(part.path)); } catch { return res.status(404).json({ error: 'The file is not in the audiobooks folder any more. Read the audiobook folder again.' }); }
    try { realRoot = fs.realpathSync(realRoot); } catch { /* as is */ }
    if (!real.startsWith(realRoot + path.sep)) return res.status(403).json({ error: 'Access denied' });
    res.set('Content-Type', TYPES[path.extname(real).slice(1).toLowerCase()] || 'application/octet-stream');
    res.set('Cache-Control', 'private, max-age=3600');
    res.sendFile(real, { dotfiles: 'allow', headers: { 'X-Content-Type-Options': 'nosniff' }, acceptRanges: true }, err => {
      if (err && !res.headersSent) res.status(err.statusCode || 500).json({ error: 'Could not read the file' });
    });
  });
}

module.exports = { registerListenRoutes, TYPES };
