'use strict';
// ─── Books: requests for books the library does not have (2026-12-01; claude/BOOKS_SHELVES_PLAN.md) ───
// A reader who may not download asks for a missing book from a shelf's placeholder (like comics' ✉ Request). The
// admin sees them under Downloads › Requests: Get (when the book is in a followed series: it goes to Wanted), Done or
// Dismiss, with a note the reader sees. One open request per reader and book.
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const clip = (v, n) => (v == null ? null : String(v).trim().slice(0, n) || null);

function registerBookRequests({ app, db, requireAuth, requireAdmin, monitor = null, logger = null }) {
  db.exec(`CREATE TABLE IF NOT EXISTS book_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, title TEXT NOT NULL, author TEXT, series TEXT, position TEXT,
    follow_id TEXT, work TEXT, note TEXT, status TEXT NOT NULL DEFAULT 'open', admin_note TEXT,
    created_at TEXT DEFAULT (datetime('now')), handled_at TEXT)`);
  const userOf = req => { const u = String(req.user?.sub || req.user?.id || ''); if (!u) throw fail('Sign in again.', 401); return u; };
  const send = fn => async (req, res) => {
    try { res.set('Cache-Control', 'no-store').json(await fn(req)); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'The request could not be saved. Please try again.' }); if (!e.status) logger?.warn?.('books-requests', e.message); }
  };
  const nameOf = id => { try { return db.prepare('SELECT username FROM users WHERE id = ?').get(id)?.username || null; } catch { return null; } };

  // Ask for a book. body: { title, author, series, position, followId, work, note }
  app.post('/api/bookshelf/requests', requireAuth, send(req => {
    const user = userOf(req), b = req.body || {};
    const title = clip(b.title, 300);
    if (!title) throw fail('Which book? A title is needed.');
    const open = db.prepare("SELECT id FROM book_requests WHERE user_id = ? AND status = 'open' AND lower(title) = lower(?) AND COALESCE(series, '') = COALESCE(?, '')").get(user, title, clip(b.series, 200));
    if (open) return { ok: true, id: open.id, already: true };
    const id = db.prepare('INSERT INTO book_requests (user_id, title, author, series, position, follow_id, work, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(user, title, clip(b.author, 200), clip(b.series, 200), clip(b.position, 20), clip(b.followId, 80), clip(b.work, 200), clip(b.note, 1000)).lastInsertRowid;
    logger?.info?.('books-requests', `Book requested: ${title}`, { user: nameOf(user) });
    return { ok: true, id: Number(id) };
  }));
  app.get('/api/bookshelf/requests/mine', requireAuth, send(req => ({
    requests: db.prepare('SELECT id, title, author, series, position, status, admin_note AS adminNote, created_at AS createdAt, handled_at AS handledAt FROM book_requests WHERE user_id = ? ORDER BY id DESC LIMIT 200').all(userOf(req)),
  })));
  // The admin's list: open ones first.
  app.get('/api/admin/bookshelf/requests', requireAdmin, send(() => ({
    requests: db.prepare("SELECT * FROM book_requests ORDER BY status = 'open' DESC, id DESC LIMIT 500").all().map(r => ({ ...r, user: nameOf(r.user_id), canGet: !!(monitor && r.follow_id && r.work) })),
  })));
  app.put('/api/admin/bookshelf/requests/:id', requireAdmin, send(req => {
    const status = String(req.body?.status || '');
    if (!['open', 'done', 'dismissed'].includes(status)) throw fail('Open, done or dismissed.');
    const n = db.prepare("UPDATE book_requests SET status = ?, admin_note = COALESCE(?, admin_note), handled_at = CASE WHEN ? = 'open' THEN NULL ELSE datetime('now') END WHERE id = ?")
      .run(status, clip(req.body?.note, 1000), status, Number(req.params.id)).changes;
    if (!n) throw fail('Request not found', 404);
    return { ok: true };
  }));
  // Get: the book goes to Wanted (it is in a followed series), and the request is done.
  app.post('/api/admin/bookshelf/requests/:id/get', requireAdmin, send(req => {
    const r = db.prepare('SELECT * FROM book_requests WHERE id = ?').get(Number(req.params.id));
    if (!r) throw fail('Request not found', 404);
    if (!monitor || !r.follow_id || !r.work) throw fail('This book is not in a followed series: find it under Downloads › Find a book.');
    monitor.fillOne(r.follow_id, r.work);
    db.prepare("UPDATE book_requests SET status = 'done', admin_note = COALESCE(admin_note, 'Added to Wanted.'), handled_at = datetime('now') WHERE id = ?").run(r.id);
    return { ok: true };
  }));
  // Open requests by book (title + series), for a shelf's placeholders.
  const mineOpen = user => new Map(db.prepare("SELECT title, series, status FROM book_requests WHERE user_id = ? AND status = 'open'").all(user)
    .map(r => [`${String(r.title).toLowerCase()}|${String(r.series || '').toLowerCase()}`, r.status]));
  return { mineOpen };
}

module.exports = { registerBookRequests };
