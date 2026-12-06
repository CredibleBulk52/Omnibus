'use strict';
// ─── Books: Library care routes (2026-11-26; user: bring the comics Library groups over for books) ───
// Admin only. The groups of the Books "Manage library" page:
//   Metadata checks + the book enricher   /api/admin/bookshelf/enricher…, /books/:id/enrich, /ai/answers/:id/…
//   Genres and tags (the lists, read-only) /api/admin/bookshelf/genres/status
//   Books without details                  /api/admin/bookshelf/checks
//   Duplicate copies                       /api/admin/bookshelf/duplicates
const fs = require('fs');
const path = require('path');
const N = require('./names');
const G = require('./genres');
const { REVIEW_VERSION } = require('./enricher');

const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
// What each genre covers: in genres.js now (the lists can be edited); kept here for older callers.
const GENRE_NOTES = Object.fromEntries(G.DEFAULT_GENRES.map(g => [g[0], g[3]]));

function registerCareRoutes({ app, db, requireAdmin, enricher, logger = null, pipeline = null, getRoot = () => '/books', getAudioRoot = () => '/audiobooks', holdingRoot = null }) {
  const fail = (res, e, code = 500) => res.status(/not found/i.test(e.message) ? 404 : /already running|stop it first/i.test(e.message) ? 409 : code).json({ error: e.message });
  const authorsOf = db.prepare('SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? ORDER BY c.position');
  const brief = b => ({ id: b.id, title: b.title, authors: authorsOf.all(b.id).map(a => a.name), status: b.metadata_status || null });
  const userOf = req => req.user?.sub || req.user?.id || null;

  // ── What needs an admin, and how the library stands (2026-11-27; like the comics Library's attention list) ──
  // needsYou adds up to the sidebar badge; info does not. pipeline: the three stages' counts; groups: the
  // numbers on Manage library's group headers.
  const n = (sql, ...a) => db.prepare(sql).get(...a).n;
  const settingOf = k => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null;
  function overview(badgeOnly = false) {
    const status = Object.fromEntries(db.prepare("SELECT COALESCE(metadata_status, 'new') AS s, COUNT(*) AS n FROM books GROUP BY 1").all().map(r => [r.s, r.n]));
    const suggestions = n("SELECT COUNT(*) AS n FROM book_ai_answers WHERE suggestion IS NOT NULL AND status = 'suggested'");
    const failedAi = n(`SELECT COUNT(DISTINCT a.book_id) AS n FROM book_ai_answers a WHERE a.status = 'failed'
      AND NOT EXISTS (SELECT 1 FROM book_ai_answers b WHERE b.book_id = a.book_id AND b.id > a.id AND b.status <> 'reset')`);
    const run = db.prepare('SELECT * FROM book_scan_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1').get();
    const notes = run ? Object.fromEntries(db.prepare('SELECT level, COUNT(*) AS n FROM book_scan_notes WHERE run_id = ? GROUP BY level').all(run.id).map(r => [r.level, r.n])) : {};
    let duplicates = 0; try { duplicates = duplicateGroups().length; } catch { /* none */ }
    const autoWrite = ['1', 'true'].includes(String(settingOf('books_auto_write')));
    let unwritten = 0;
    if (!badgeOnly || !autoWrite) {
      try { unwritten = pipeline?.dueWriteCount ? pipeline.dueWriteCount() : pipeline?.dueWrites?.().length || 0; } catch { /* not ready */ }
    }
    let sameAuthors = 0; try { sameAuthors = pipeline?.people ? pipeline.people.groups().filter(g => !g.auto).length : 0; } catch { /* none */ }
    // Series Omnibus was not sure about, and names it set aside (series.js; each opens a series page).
    let series = { check: [], aside: [] }; try { series = require('./series').pending(db); } catch { /* none */ }
    // The classifier's answers waiting for an admin, and books it has not placed yet (cutover step 4, 2026-12-02).
    let classify = 0, notClassified = 0;
    try { classify = n("SELECT COUNT(*) AS n FROM book_classify_answers WHERE status = 'review'"); notClassified = n('SELECT COUNT(*) AS n FROM books WHERE id NOT IN (SELECT book_id FROM book_class)'); } catch { /* the classifier's tables come with it */ }
    const needsYou = { review: status.review || 0, suggestions, failedAi, duplicates, sameAuthors, seriesToCheck: series.check.length, classify, scanErrors: notes.error || 0, unwritten: autoWrite ? 0 : unwritten };
    const badge = Object.values(needsYou).reduce((sum, count) => sum + count, 0);
    if (badgeOnly) return { ...needsYou, total: badge };
    const total = n('SELECT COUNT(*) AS n FROM books');
    const reviewed = n('SELECT COUNT(*) AS n FROM books WHERE ai_version >= ?', REVIEW_VERSION);
    let due = { never: [], recheck: [] };
    try { if (pipeline?.dueLookups) due = pipeline.dueLookups(); } catch { /* not ready */ }
    const info = { notLookedUp: due.never.length, recheck: due.recheck.length, noMatch: status.none || 0, notReviewed: total - reviewed,
      noDescription: n("SELECT COUNT(*) AS n FROM books WHERE description IS NULL OR TRIM(description) = ''"), noCover: n('SELECT COUNT(*) AS n FROM books WHERE cover_copy_id IS NULL AND cover_file IS NULL'),
      scanConflicts: notes.conflict || 0, writing: autoWrite ? unwritten : 0, seriesAside: series.aside.length, notClassified };
    const T = G.lists();
    return { total, needsYou, info, links: { seriesToCheck: series.check[0]?.id || null, seriesAside: series.aside[0]?.id || null }, badge,
      pipeline: { lookups: { settled: status.settled || 0, edited: status.edited || 0, review: status.review || 0, none: status.none || 0, never: due.never.length, recheck: due.recheck.length },
        ai: { reviewed, backlog: total - reviewed, failed: failedAi, suggestions, running: !!enricher.job()?.running },
        writing: { due: unwritten, written: n('SELECT COUNT(*) AS n FROM books WHERE written_hash IS NOT NULL'), auto: autoWrite } },
      groups: { scan: run ? { finishedAt: run.finished_at, books: total, errors: notes.error || 0, conflicts: notes.conflict || 0, warnings: notes.warning || 0 } : null,
        genres: { genres: (T.genres || []).length, tags: (T.tags || []).length }, duplicates, sameAuthors,
        authors: n('SELECT COUNT(*) AS n FROM book_people'),
        libraries: (() => { try { return n('SELECT COUNT(*) AS n FROM book_libraries'); } catch { return 0; } })(),
        withoutDetails: n(`SELECT COUNT(*) AS n FROM books WHERE metadata_status IS NULL OR description IS NULL OR TRIM(description) = '' OR (cover_copy_id IS NULL AND cover_file IS NULL)
          OR genres IS NULL OR genres = '[]' OR NOT EXISTS (SELECT 1 FROM book_credits c WHERE c.book_id = books.id)`) } };
  }
  app.get('/api/admin/bookshelf/overview', requireAdmin, (req, res) => { try { res.json(overview()); } catch (e) { fail(res, e); } });
  // The sidebar's Manage library badge: the same "needs you" count.
  app.get('/api/admin/bookshelf/attention', requireAdmin, (req, res) => {
    try { res.json(overview(true)); } catch (e) { fail(res, e); }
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

  // ── Genres and tags: the lists, read-only (the Omnibus scheme, 2026-12-02; the AI retag was retired: the classifier gives them) ──
  app.get('/api/admin/bookshelf/genres/status', requireAdmin, (req, res) => {
    const L = G.lists();
    // How many books have each genre and tag.
    const count = new Map();
    for (const r of db.prepare('SELECT genres, tags FROM books').all()) for (const n of [...parse(r.genres, []), ...parse(r.tags, [])]) count.set(n, (count.get(n) || 0) + 1);
    res.json({ ...L, genres: L.genres.map(g => ({ ...g, definition: g.note || '', books: count.get(g.name) || 0 })), tags: L.tags.map(t => ({ ...t, books: count.get(t.name) || 0 })) });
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
    const book = db.prepare('SELECT id, title, subtitle, metadata_status, year, first_published, publisher, language, pages, isbn, description, cover_copy_id, cover_file FROM books WHERE id = ?');
    const root = getRoot();
    return [...groups.values()].map(ids => ids.sort()).map(ids => {
      const books = ids.map(id => book.get(id)).filter(Boolean).map(b => ({ ...brief(b), subtitle: b.subtitle, year: b.year, firstPublished: b.first_published, publisher: b.publisher,
        language: b.language, pages: b.pages, isbn: b.isbn, hasDescription: !!String(b.description || '').trim(), hasCover: !!(b.cover_copy_id || b.cover_file),
        copies: copies.all(b.id).map(c => ({ ...c, rel: path.relative(root, c.path) })) }));
      const best = suggestKeep(books);
      return { key: ids.join(','), reasons: [...new Set(ids.flatMap(id => why.get(id) || []))], books, suggest: best?.id || null, suggestWhy: best?.why || null };
    }).filter(g => g.books.length > 1 && !dismissed.has(g.key)).sort((a, b) => a.books[0].title.localeCompare(b.books[0].title));
  }
  // The copy Omnibus would keep (like the comics' duplicate check): a settled record, then the better format, then
  // the fuller record, then the larger file.
  const FORMAT_RANK = { epub: 0, azw3: 1, kfx: 2, mobi: 3, azw: 3, pdf: 4 };
  function suggestKeep(books) {
    const score = b => [['settled', 'edited'].includes(b.status) ? 0 : 1, Math.min(...b.copies.map(c => FORMAT_RANK[c.format] ?? 9)),
      -[b.hasDescription, b.hasCover, b.isbn, b.publisher].filter(Boolean).length, -Math.max(...b.copies.map(c => c.size || 0))];
    const sorted = [...books].sort((a, b) => { const x = score(a), y = score(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; });
    const top = sorted[0], next = sorted[1];
    if (!top) return null;
    const sa = score(top), sb = next ? score(next) : sa;
    const why = sa[0] !== sb[0] ? 'its record is settled' : sa[1] !== sb[1] ? `${top.copies[0]?.format?.toUpperCase()} is the better format` : sa[2] !== sb[2] ? 'its record is fuller' : 'the larger file';
    return { id: top.id, why };
  }

  // Keep one book of a group; the others' files go to the holding folder (not deleted), their records go.
  // A book's own folder goes with it when nothing else is left in it but its metadata files and cover.
  const SIDE = /^(metadata\.opf|metadata\.json|cover\.(jpe?g|png|webp))$/i;
  function holdingPath(file) {
    const root = getRoot();
    const rel = file.startsWith(path.resolve(root) + path.sep) ? path.relative(root, file) : path.basename(file);
    let target = path.join(holdingRoot, rel);
    for (let i = 2; fs.existsSync(target); i++) target = path.join(holdingRoot, path.dirname(rel), `${path.basename(rel, path.extname(rel))} (${i})${path.extname(rel)}`);
    return target;
  }
  function moveFile(from, to) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    try { fs.renameSync(from, to); } catch (e) { if (e.code !== 'EXDEV') throw e; fs.copyFileSync(from, to); fs.unlinkSync(from); }   // across drives
  }
  function forgetBook(id) {
    db.transaction(() => {
      for (const t of ['book_copies', 'book_credits', 'book_series_entries', 'book_identifiers', 'book_candidates', 'book_ai_answers']) db.prepare(`DELETE FROM ${t} WHERE book_id = ?`).run(id);
      db.prepare('DELETE FROM books WHERE id = ?').run(id);
      db.exec(`DELETE FROM book_people WHERE id NOT IN (SELECT DISTINCT person_id FROM book_credits);
        DELETE FROM book_series WHERE id NOT IN (SELECT DISTINCT series_id FROM book_series_entries);`);
    })();
  }
  // ─── Delete a book's files (2026-12-06; user: "i want 'delete book' to delete the file on disk too. Its purpose is to
  // clean out files that are wrong and need to be replaced or to just remove unwanted books"; permanently, no undo; one
  // button for the ebook and one for the audiobook, and the record goes with the last of them) ───
  // ?kind=ebook: every ebook copy's file (and its own .opf); ?kind=audio: every part of the audiobook. Without kind:
  // both. A book folder left with only its metadata files and cover goes too. Only files inside the books folder (or
  // the audiobook folder) are deleted; a copy outside it is left as it is and its record kept.
  const realIn = (root, file) => {
    let r = path.resolve(root), f;
    try { r = fs.realpathSync(r); } catch { /* as is */ }
    try { f = fs.realpathSync(file); } catch { return { missing: true }; }
    return f.startsWith(r + path.sep) ? { file: f } : { outside: true };
  };
  function tidyFolder(dir, root) {
    try {
      const real = fs.realpathSync(dir), r = fs.realpathSync(path.resolve(root));
      if (!real.startsWith(r + path.sep)) return;
      const left = fs.readdirSync(real);
      if (left.some(n => !SIDE.test(n) && !/^(Thumbs\.db|\.DS_Store|desktop\.ini)$/i.test(n))) return;
      for (const n of left) fs.rmSync(path.join(real, n), { force: true });
      fs.rmdirSync(real);
    } catch { /* left as it is */ }
  }
  function deleteCopies(bookId, kind) {
    const out = { deleted: [], missing: [], kept: [] };
    const copies = db.prepare('SELECT id, path, kind FROM book_copies WHERE book_id = ?').all(bookId)
      .filter(c => !kind || (kind === 'audio' ? c.kind === 'audio' : c.kind !== 'audio'));
    for (const c of copies) {
      const audio = c.kind === 'audio', root = audio ? getAudioRoot() : getRoot();
      const parts = audio ? parse(db.prepare('SELECT parts FROM book_audio WHERE copy_id = ?').get(c.id)?.parts, []).map(p => p.path).filter(Boolean) : [c.path];
      const own = audio ? [] : [path.join(path.dirname(c.path), `${path.basename(c.path, path.extname(c.path))}.opf`)];
      const checked = parts.map(p => [p, realIn(root, p)]);
      if (checked.some(([, x]) => x.outside)) { out.kept.push(c.path); continue; }
      for (const [p, x] of checked) {
        if (x.missing) { out.missing.push(p); continue; }
        fs.rmSync(x.file);          // permanently (the user's choice)
        out.deleted.push(p);
      }
      for (const o of own) { const x = realIn(root, o); if (x.file) { fs.rmSync(x.file, { force: true }); out.deleted.push(o); } }
      db.transaction(() => {
        db.prepare('DELETE FROM book_copies WHERE id = ?').run(c.id);
        if (audio) for (const t of ['book_audio', 'book_audio_links']) db.prepare(`DELETE FROM ${t} WHERE copy_id = ?`).run(c.id);
      })();
      for (const dir of new Set(parts.map(p => path.dirname(p)))) tidyFolder(dir, root);
    }
    return out;
  }
  app.delete('/api/admin/bookshelf/books/:id', requireAdmin, (req, res) => {
    const id = req.params.id, kind = ['ebook', 'audio'].includes(req.query.kind) ? req.query.kind : null;
    try {
      const b = db.prepare('SELECT title FROM books WHERE id = ?').get(id);
      if (!b) return res.status(404).json({ error: 'Book not found' });
      const out = deleteCopies(id, kind);
      const left = db.prepare('SELECT COUNT(*) AS n FROM book_copies WHERE book_id = ?').get(id).n;
      // The last copy gone: the record goes too (the reader's and listener's places stay with no book).
      if (!left) forgetBook(id);
      logger?.info?.('books-delete', `Deleted ${kind || 'all'} files of "${b.title}"`, { deleted: out.deleted.length, missing: out.missing.length, kept: out.kept.length, record: left ? 'kept' : 'removed' });
      res.json({ removed: !left, deleted: out.deleted.length, missing: out.missing.length, kept: out.kept,
        note: out.kept.length ? `${out.kept.length} file${out.kept.length === 1 ? ' is' : 's are'} outside the folder Omnibus looks after and ${out.kept.length === 1 ? 'was' : 'were'} left as ${out.kept.length === 1 ? 'it is' : 'they are'}.` : null });
    } catch (error) { fail(res, error); }
  });

  function keepOne(key, keepId) {
    if (!holdingRoot) throw new Error('No holding folder is set up');
    const g = duplicateGroups().find(x => x.key === key);
    if (!g) throw new Error('That group is no longer there; refresh the list');
    if (!g.books.some(b => b.id === keepId)) throw new Error('The book to keep is not in that group');
    const root = path.resolve(getRoot());
    const moved = [], errors = [];
    for (const b of g.books.filter(x => x.id !== keepId)) {
      const files = db.prepare('SELECT path FROM book_copies WHERE book_id = ?').all(b.id).map(r => r.path);
      if (files.some(f => !path.resolve(f).startsWith(root + path.sep))) { errors.push(`${b.title}: outside the books folder, left as it is`); continue; }
      try {
        for (const f of files) {
          if (fs.existsSync(f)) { const to = holdingPath(f); moveFile(f, to); moved.push({ from: f, to }); }
          const ownOpf = path.join(path.dirname(f), `${path.basename(f, path.extname(f))}.opf`);
          if (fs.existsSync(ownOpf)) { const to = holdingPath(ownOpf); moveFile(ownOpf, to); moved.push({ from: ownOpf, to }); }
        }
        // The book's folder, when only its metadata files and cover are left (and no other book file is in it).
        for (const dir of [...new Set(files.map(f => path.dirname(f)))]) {
          if (path.resolve(dir) === root || !fs.existsSync(dir)) continue;
          const left = fs.readdirSync(dir);
          if (left.length && left.every(n => SIDE.test(n))) for (const n of left) { const p2 = path.join(dir, n); const to = holdingPath(p2); moveFile(p2, to); moved.push({ from: p2, to }); }
          try { if (!fs.readdirSync(dir).length) fs.rmdirSync(dir); } catch { /* left */ }
        }
        forgetBook(b.id);
      } catch (e) { errors.push(`${b.title}: ${e.message}`); }
    }
    logger?.info?.('books-care', `Duplicate kept: "${g.books.find(x => x.id === keepId).title}"`, { moved: moved.length, holding: holdingRoot, errors });
    return { moved, errors, holding: holdingRoot };
  }
  app.get('/api/admin/bookshelf/duplicates', requireAdmin, (req, res) => res.json({ holding: holdingRoot, groups: duplicateGroups(), dismissed: db.prepare('SELECT COUNT(*) AS n FROM book_duplicate_dismissed').get().n }));
  app.post('/api/admin/bookshelf/duplicates/dismiss', requireAdmin, (req, res) => {
    const key = String(req.body?.key || '');
    if (!key) return res.status(400).json({ error: 'key required' });
    db.prepare('INSERT OR REPLACE INTO book_duplicate_dismissed (key) VALUES (?)').run(key);
    res.json({ ok: true });
  });
  app.post('/api/admin/bookshelf/duplicates/keep', requireAdmin, (req, res) => {
    try { res.json(keepOne(String(req.body?.key || ''), String(req.body?.keep || ''))); } catch (e) { fail(res, e, 400); }
  });
  app.post('/api/admin/bookshelf/duplicates/restore', requireAdmin, (req, res) => { db.prepare('DELETE FROM book_duplicate_dismissed').run(); res.json({ ok: true }); });

  return { duplicateGroups, keepOne };
}

module.exports = { registerCareRoutes, GENRE_NOTES };
