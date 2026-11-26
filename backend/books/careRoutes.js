'use strict';
// ─── Books: Library care routes (2026-11-26; user: bring the comics Library groups over for books) ───
// Admin only. The groups of the Books "Manage library" page:
//   Metadata checks + the book enricher   /api/admin/bookshelf/enricher…, /books/:id/enrich, /ai/answers/:id/…
//   Genres (list and AI retag)             /api/admin/bookshelf/genres/status, /genres/retag
//   Books without details                  /api/admin/bookshelf/checks
//   Duplicate copies                       /api/admin/bookshelf/duplicates
const N = require('./names');
const { GENRES, GENRE_VERSION } = require('./genres');

const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
const GENRE_NOTES = {
  'Literary Fiction': 'Character- and style-driven novels', 'Science Fiction': 'Futures, space, science and technology', 'Space Opera': 'Large-scale adventure across space',
  'Military SF': 'War and soldiers in science-fiction settings', 'Dystopian & Post-Apocalyptic': 'Broken or oppressive futures', Fantasy: 'Magic and invented worlds',
  'Epic Fantasy': 'Large invented worlds and quests', 'Urban Fantasy': 'Magic in the modern world, the paranormal', Horror: 'Fear, the supernatural, dread',
  Mystery: 'A puzzle or crime to solve', Thriller: 'Suspense, danger, espionage', Crime: 'Criminals and investigators, noir', Romance: 'A love story at the centre',
  'Historical Fiction': 'Fiction set in a real past', Adventure: 'Journeys and action', Humor: 'Comic novels and satire', 'Short Stories': 'Collections and anthologies',
  Classics: 'Long-established literature', History: 'The past, from any period', 'Military History': 'Wars, armies and battles', 'Politics & Government': 'Political systems, ideas and parties',
  'International Relations': 'Foreign policy, diplomacy, international law', Economics: 'Economies, money, business', Philosophy: 'Ideas, ethics, thought', Religion: 'Faiths, theology, scripture',
  Science: 'The natural sciences and mathematics', 'Nature & Environment': 'The natural world and climate', Technology: 'Computing, engineering, the internet',
  'Biography & Memoir': 'Lives, told by others or themselves', 'Society & Culture': 'Sociology, anthropology, culture', Law: 'Legal systems and cases', Psychology: 'The mind and behaviour',
  'Art & Design': 'Art, architecture, design, photography', Travel: 'Places and journeys', 'Self-Help': 'Personal development', Reference: 'Dictionaries, handbooks, guides',
};

function registerCareRoutes({ app, db, requireAdmin, enricher, logger = null }) {
  const fail = (res, e, code = 500) => res.status(/not found/i.test(e.message) ? 404 : /already running|stop it first/i.test(e.message) ? 409 : code).json({ error: e.message });
  const authorsOf = db.prepare('SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? ORDER BY c.position');
  const brief = b => ({ id: b.id, title: b.title, authors: authorsOf.all(b.id).map(a => a.name), status: b.metadata_status || null });
  const userOf = req => req.user?.sub || req.user?.id || null;

  // What waits for an admin (the sidebar's Manage library badge): books in review and the enricher's suggestions.
  app.get('/api/admin/bookshelf/attention', requireAdmin, (req, res) => {
    const review = db.prepare("SELECT COUNT(*) AS n FROM books WHERE metadata_status = 'review'").get().n;
    const suggestions = db.prepare("SELECT COUNT(*) AS n FROM book_ai_answers WHERE suggestion IS NOT NULL AND status = 'suggested'").get().n;
    res.json({ review, suggestions, total: review + suggestions });
  });

  // ── The book enricher ─────────────────────────────────────────────
  app.get('/api/admin/bookshelf/enricher', requireAdmin, (req, res) => {
    const b = enricher.backlog();
    res.json({ ready: enricher.ready(), model: enricher.model(), version: enricher.version, web: enricher.web(),
      auto: db.prepare("SELECT value FROM settings WHERE key = 'books_auto_enrich'").get()?.value !== '0',
      job: enricher.job(), backlog: { total: b.total, counts: b.counts, perBook: b.perBook, reviewed: b.reviewed }, runs: enricher.runs(), suggestions: enricher.suggestions().length });
  });
  // The backlog (never reviewed, or by an older version): limit 0 = all of it. all: review every book again (a click only).
  app.post('/api/admin/bookshelf/enricher/run', requireAdmin, (req, res) => {
    try {
      if (enricher.busy()) return res.status(409).json({ error: 'The book enricher is already running' });
      if (!enricher.ready()) return res.status(400).json({ error: 'No AI key for the Book Enricher\'s model (Settings › AI)' });
      const limit = Math.max(0, Number(req.body?.limit) || 0);
      const ids = enricher.backlog({ all: !!req.body?.all }).ids;
      const list = limit ? ids.slice(0, limit) : ids;
      if (!list.length) return res.json({ started: false, job: enricher.job() });
      enricher.run(list, { reason: 'backlog', userId: userOf(req) }).catch(e => logger?.warn?.('books-enricher', 'Backlog run failed', e.message));
      res.json({ started: true, total: list.length });
    } catch (e) { fail(res, e); }
  });
  app.post('/api/admin/bookshelf/enricher/stop', requireAdmin, (req, res) => res.json({ job: enricher.stop() }));
  app.post('/api/admin/bookshelf/enricher/runs/:runId/undo', requireAdmin, (req, res) => {
    if (enricher.busy()) return res.status(409).json({ error: 'The book enricher is running; stop it first' });
    try { res.json({ ok: true, undone: enricher.undoRun(req.params.runId) }); } catch (e) { fail(res, e); }
  });

  // One book, from its Metadata page (applies sure answers like a run; Undo on the page).
  app.post('/api/admin/bookshelf/books/:id/enrich', requireAdmin, async (req, res) => {
    try {
      if (!enricher.ready()) return res.status(400).json({ error: 'No AI key for the Book Enricher\'s model (Settings › AI)' });
      const r = await enricher.enrichBook(req.params.id, { reason: 'manual' });
      res.json({ ...r, answers: enricher.answersOf(req.params.id) });
    } catch (e) { fail(res, e); }
  });
  app.get('/api/admin/bookshelf/books/:id/ai', requireAdmin, (req, res) => res.json({ ready: enricher.ready(), model: enricher.model(), answers: enricher.answersOf(req.params.id), needs: enricher.needsOf(req.params.id) }));
  app.post('/api/admin/bookshelf/ai/answers/:id/undo', requireAdmin, (req, res) => {
    try { res.json({ ok: enricher.undoAnswer(Number(req.params.id)) }); } catch (e) { fail(res, e); }
  });
  app.post('/api/admin/bookshelf/ai/answers/:id/accept', requireAdmin, async (req, res) => {
    try { await enricher.accept(Number(req.params.id), String(req.body?.part || '')); res.json({ ok: true }); } catch (e) { fail(res, e, 400); }
  });
  app.post('/api/admin/bookshelf/ai/answers/:id/dismiss', requireAdmin, (req, res) => {
    try { enricher.dismiss(Number(req.params.id), req.body?.part ? String(req.body.part) : null); res.json({ ok: true }); } catch (e) { fail(res, e, 400); }
  });

  // ── Genres: the list and an AI retag (like comics Library › Genres) ──
  const TEST_SIZE = 30;
  app.get('/api/admin/bookshelf/genres/status', requireAdmin, (req, res) => {
    const job = enricher.job();
    res.json({ version: GENRE_VERSION, genres: GENRES.map(([name, kind]) => ({ name, kind, definition: GENRE_NOTES[name] || '' })), pending: enricher.genresPending().length,
      ready: enricher.ready(), model: enricher.model(), perBook: enricher.perBook('genres'), job: job?.kind === 'genres' ? job : null });
  });
  app.post('/api/admin/bookshelf/genres/retag', requireAdmin, (req, res) => {
    try {
      if (enricher.busy()) return res.status(409).json({ error: 'The book enricher is already running' });
      if (!enricher.ready()) return res.status(400).json({ error: 'No AI key for the Book Enricher\'s model (Settings › AI)' });
      const ids = enricher.genresPending();
      const list = req.body?.test ? ids.slice(0, TEST_SIZE) : ids;
      if (!list.length) return res.json({ started: false });
      enricher.run(list, { kind: 'genres', userId: userOf(req), label: `Book genres retag${req.body?.test ? ' (test)' : ''}: ${list.length} book${list.length === 1 ? '' : 's'}` })
        .catch(e => logger?.warn?.('books-enricher', 'Genres retag failed', e.message));
      res.json({ started: true, total: list.length });
    } catch (e) { fail(res, e); }
  });

  // ── Books without details (like comics "Series without details") ──
  const GAPS = {
    notLookedUp: "metadata_status IS NULL",
    review: "metadata_status = 'review'",
    none: "metadata_status = 'none'",
    fileName: "(junk_title = 1 OR identified_by = 'file name')",
    noDescription: "(description IS NULL OR TRIM(description) = '')",
    noCover: "(cover_copy_id IS NULL AND cover_file IS NULL)",
    noGenres: "(genres IS NULL OR genres = '[]')",
    noAuthor: "NOT EXISTS (SELECT 1 FROM book_credits c WHERE c.book_id = books.id)",
  };
  app.get('/api/admin/bookshelf/checks', requireAdmin, (req, res) => {
    const counts = Object.fromEntries(Object.entries(GAPS).map(([k, where]) => [k, db.prepare(`SELECT COUNT(*) AS n FROM books WHERE ${where}`).get().n]));
    const gap = GAPS[req.query.gap] ? req.query.gap : null;
    const books = gap ? db.prepare(`SELECT id, title, metadata_status FROM books WHERE ${GAPS[gap]} ORDER BY sort_title LIMIT 500`).all().map(brief) : [];
    res.json({ total: db.prepare('SELECT COUNT(*) AS n FROM books').get().n, counts, gap, books });
  });

  // ── Duplicate copies: the same book in more than one book record ──
  // Same ISBN, same Open Library work or Hardcover book, or the same title and first author.
  function duplicateGroups() {
    const parent = new Map();
    const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    const join = (a, b) => { for (const x of [a, b]) if (!parent.has(x)) parent.set(x, x); const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
    const why = new Map();
    const note = (ids, reason) => { for (let i = 1; i < ids.length; i++) join(ids[0], ids[i]); for (const id of ids) why.set(id, [...new Set([...(why.get(id) || []), reason])]); };
    for (const r of db.prepare(`SELECT scheme, value, GROUP_CONCAT(DISTINCT book_id) AS ids FROM book_identifiers WHERE scheme IN ('isbn', 'openlibrary_work', 'hardcover')
        GROUP BY scheme, value HAVING COUNT(DISTINCT book_id) > 1`).all()) {
      note(r.ids.split(','), r.scheme === 'isbn' ? `same ISBN ${r.value}` : r.scheme === 'hardcover' ? 'same Hardcover book' : 'same Open Library work');
    }
    const byKey = new Map();
    for (const b of db.prepare("SELECT b.id, b.title, (SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = b.id ORDER BY c.position LIMIT 1) AS author FROM books b WHERE COALESCE(b.junk_title, 0) = 0").all()) {
      if (!b.author || !N.titleKey(b.title)) continue;
      const k = `${N.titleKey(b.title)}|${N.personKey(b.author)}`;
      byKey.set(k, [...(byKey.get(k) || []), b.id]);
    }
    for (const ids of byKey.values()) if (ids.length > 1) note(ids, 'same title and author');
    const groups = new Map();
    for (const id of parent.keys()) { const r = find(id); groups.set(r, [...(groups.get(r) || []), id]); }
    const dismissed = new Set(db.prepare('SELECT key FROM book_duplicate_dismissed').all().map(r => r.key));
    const copies = db.prepare('SELECT format, path, size FROM book_copies WHERE book_id = ? ORDER BY format');
    const book = db.prepare('SELECT id, title, metadata_status FROM books WHERE id = ?');
    return [...groups.values()].map(ids => ids.sort()).map(ids => ({ key: ids.join(','), reasons: [...new Set(ids.flatMap(id => why.get(id) || []))],
      books: ids.map(id => book.get(id)).filter(Boolean).map(b => ({ ...brief(b), copies: copies.all(b.id) })) }))
      .filter(g => g.books.length > 1 && !dismissed.has(g.key)).sort((a, b) => a.books[0].title.localeCompare(b.books[0].title));
  }
  app.get('/api/admin/bookshelf/duplicates', requireAdmin, (req, res) => res.json({ groups: duplicateGroups(), dismissed: db.prepare('SELECT COUNT(*) AS n FROM book_duplicate_dismissed').get().n }));
  app.post('/api/admin/bookshelf/duplicates/dismiss', requireAdmin, (req, res) => {
    const key = String(req.body?.key || '');
    if (!key) return res.status(400).json({ error: 'key required' });
    db.prepare('INSERT OR REPLACE INTO book_duplicate_dismissed (key) VALUES (?)').run(key);
    res.json({ ok: true });
  });
  app.post('/api/admin/bookshelf/duplicates/restore', requireAdmin, (req, res) => { db.prepare('DELETE FROM book_duplicate_dismissed').run(); res.json({ ok: true }); });

  return { duplicateGroups };
}

module.exports = { registerCareRoutes, GENRE_NOTES };
