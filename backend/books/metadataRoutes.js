'use strict';
// ─── Books: metadata admin routes and the automatic flow (2026-11-26; design doc "Metadata standard") ───
//   GET  /api/admin/bookshelf/settings                  Books settings (+ whether the source keys are saved)
//   PUT  /api/admin/bookshelf/settings                  books_path, openlibrary_contact, auto lookup / write
//   POST /api/admin/bookshelf/books/:id/lookup          ask the sources (the metadata lab: raw answers included)
//   POST /api/admin/bookshelf/books/:id/apply           { record, from } → a review pick (or a sure lookup)
//   PUT  /api/admin/bookshelf/books/:id                 { fields } → an edit (those fields are locked)
//   GET  /api/admin/bookshelf/books/:id/write-plan      what writing would do (files, old files to delete, the OPF)
//   POST /api/admin/bookshelf/books/:id/write           write it
//   GET  /api/admin/bookshelf/review                    books waiting for a pick, with their candidates
//   POST /api/admin/bookshelf/metadata/run              { lookup, write, limit } the code backfill (lookups) + writing
//   GET  /api/admin/bookshelf/metadata/job               its progress, what is due, the overnight switch;  POST …/job/stop
// The pipeline (user, 2026-11-27; like the comics side):
//   new imports   after each scan: looked up (code), then the book enricher once (AI), then the classifier once (AI:
//                 home, second, shelves, places; a new book in a classified series takes its answer with no call) —
//                 books_auto_lookup, books_auto_enrich and books_auto_classify, all on unless switched off
//   code backfill books never looked up, and unmatched ones (no match / to review) again after 30 days: overnight
//                 between 01:00 and 06:00 (books_lookup_nightly, on unless switched off), or on a click
//   AI backfill   the enricher's backlog, only on a click (careRoutes.js)
// A sure match is applied and the book settled; unsure books wait in the review list. Settled and edited books are
// written when their record changed, only when books_auto_write is on or on a click.
const N = require('./names');
const STD = require('./standard');
const { createLookupLane } = require('./sources/lane');
const { createBookLookup } = require('./lookup');
const { createBookWriter, recordFor, recordHash } = require('./writer');
const { merge, fill } = require('./match');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const G = require('./genres');
const { createBookEnricher } = require('./enricher');
const { createBookOrganizer, DEFAULTS: NAMING, TOKENS } = require('./organizer');
const { createPeople } = require('./people');
const SER = require('./series');
const { createLibraries } = require('./libraries');

const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
const SETTINGS = ['books_path', 'openlibrary_contact', 'books_auto_lookup', 'books_auto_write', 'books_delete_old_sidecars', 'books_embed_epub', 'books_embed_pdf', 'books_auto_enrich', 'books_auto_classify', 'books_enricher_web',
  'books_lookup_nightly', 'books_auto_rename', 'books_auto_merge_people', 'books_folder_series', 'books_file_series', 'books_folder_single', 'books_file_single',
  'books_scan_interval_hours', 'audiobooks_scan_interval_hours'];   // scheduled scans (scanSchedule.js, 2026-12-06)
const RECHECK_DAYS = 30;                 // an unmatched book is looked up again after this long
const NIGHT = { from: 1, until: 6 };     // the overnight window, server time (like the comic sweeper)
const on = v => v === true || v === '1' || v === 'true';

function registerMetadataRoutes({ app, db, dbDir, getSetting, setSetting, logger, requireAdmin, getRoot, version = '', rescan = null, rescanFolders = null, ai = null, aiReady = () => false,
  callCost = () => 0, estimateCost = () => 0, modelFor = () => null, modelName = m => m, webLookup = null, lookupImpl = null, clock = () => new Date(), timers = true,
  holdingRoot = null, scanBusy = () => false }) {
  // The genre and tag lists (genres.js): the saved ones, and books put on them once after a change.
  try { const n = G.initTaxonomy(db, getSetting, setSetting); if (n) logger?.info?.('books', `Genres and tags: ${n} book(s) moved onto the lists`); }
  catch (e) { logger?.warn?.('books', 'Genre lists could not be applied', e.message); }
  // Once: the nonfiction tags added 2026-12-01 (regions, countries, religions, topics) put on books from their titles and subjects.
  try { G.nonfictionTagsOnce(db, getSetting, setSetting, logger); } catch (e) { logger?.warn?.('books', 'New nonfiction tags not applied', e.message); }
  // Once: each book in every series its record lists, an author's books sharing a main series (series.js, 2026-11-27).
  try { require('./series').applySeriesOnce(db, getSetting, setSetting, logger); } catch (e) { logger?.warn?.('books', 'Series rebuild failed', { error: e.message }); }
  // Sort names that took a suffix for the surname ("Jr., Eddie S. Glaude", 2026-11-27): made again from the name.
  try {
    for (const p of db.prepare("SELECT id, name, sort_name FROM book_people WHERE sort_name LIKE 'Jr%' OR sort_name LIKE 'Sr%' OR sort_name LIKE 'II%' OR sort_name LIKE 'IV,%' OR sort_name LIKE 'V,%'").all()) {
      const s = N.sortName(p.name);
      if (s !== p.sort_name && !/^(jr|sr|ii|iii|iv|v)\b/i.test(s)) db.prepare('UPDATE book_people SET sort_name = ? WHERE id = ?').run(s, p.id);
    }
  } catch (e) { logger?.warn?.('books', 'Sort names not fixed', { error: e.message }); }
  // What each series is (series.js): checked at start, after scans and before each write pass.
  require('./series').refresh(db, logger);
  const lane = createLookupLane({ db, logger, version });
  const L = lookupImpl || createBookLookup({ db, lane, getSetting, dbDir, logger });
  // Any change to a record (a lookup, an edit, the AI) clears the cached count of books to write (below).
  { const apply = L.apply; L.apply = async (...a) => { try { return await apply(...a); } finally { dueCache = null; } }; }
  const W = createBookWriter({ db, getRoot, logger, embed: { get epub() { return getSetting('books_embed_epub') !== '0'; }, get pdf() { return getSetting('books_embed_pdf') !== '0'; } },
    cleanup: () => getSetting('books_delete_old_sidecars') !== '0' });
  // Post-processing (organizer.js, 2026-11-27): settled books' files renamed and filed, on unless switched off.
  const O = createBookOrganizer({ db, getRoot, getSetting, logger, holdingRoot, coverDir: path.join(dbDir, 'book-covers') });
  const renameOn = () => getSetting('books_auto_rename') !== '0';
  // Libraries (libraries.js): folders inside the books folder by kind; filing moves books into theirs.
  const LIB = createLibraries({ db, getRoot, logger });
  // One name per author (people.js): the sure and likely spellings joined on their own, unless switched off.
  const P = createPeople({ db, logger });
  const joinOn = () => getSetting('books_auto_merge_people') !== '0';
  const checkSeries = () => { const n = SER.refresh(db, logger); if (n) dueCache = null; return n; };
  const joinNames = () => { if (!joinOn()) return 0; try { const n = P.autoMerge(); if (n) dueCache = null; return n; } catch (e) { logger?.warn?.('books-people', 'Joining names failed', e.message); return 0; } };
  // The book enricher (AI, enricher.js): on its own once for each new import (afterScan), else when an admin starts it.
  // The classifier (classifier.js) is created after this (routes.js) and handed over with useClassifier. While it
  // classifies new books, the enricher leaves genres and tags to it (cutover step 3, 2026-12-02).
  let classifier = null;
  const classifyOn = () => getSetting('books_auto_classify') !== '0';
  const enricher = createBookEnricher({ db, lookup: L, ai: ai || { complete: async () => { throw new Error('AI is not available'); } }, aiReady: () => !!ai && aiReady(),
    callCost, estimateCost, modelFor, modelName, getSetting, setSetting, logger, webLookup,
    afterRun: () => { if (on(getSetting('books_auto_write'))) requestWrite('after the AI review'); } });
  const fail = (res, e, code = 500) => res.status(/not found/i.test(e.message) ? 404 : code).json({ error: e.message });

  app.get('/api/admin/bookshelf/settings', requireAdmin, (req, res) => {
    const s = Object.fromEntries(SETTINGS.map(k => [k, getSetting(k)]));
    res.json({ ...s, root: getRoot(), keys: { hardcover: !!getSetting('hardcover_api_token'), google: !!getSetting('google_books_api_key') } });
  });
  app.put('/api/admin/bookshelf/settings', requireAdmin, (req, res) => {
    for (const k of SETTINGS) if (req.body && k in req.body) setSetting(k, req.body[k] == null ? '' : String(req.body[k]));
    res.json({ ok: true });
  });

  // Connection tests for Settings › Connections (shared with comics): one live request each, not cached.
  // A known edition: Leviathan Wakes (Orbit, 2011), ISBN 9780316129084.
  const TEST_ISBN = '9780316129084';
  const testers = {
    openlibrary: async () => { const r = await lane.request('openlibrary', { url: `https://openlibrary.org/isbn/${TEST_ISBN}.json`, noCache: true, userAgentContact: getSetting('openlibrary_contact') || '' });
      return r.status === 200 ? { ok: true, version: getSetting('openlibrary_contact') ? 'Connected · 3 requests a second' : 'Connected · 1 request a second (add a contact for 3)' } : { ok: false, error: `Open Library answered ${r.status}` }; },
    hardcover: async () => {
      const t = String(getSetting('hardcover_api_token') || '').trim();
      if (!t) return { ok: false, error: 'No token saved' };
      const r = await lane.request('hardcover', { url: 'https://api.hardcover.app/v1/graphql', method: 'POST', noCache: true, headers: { 'Content-Type': 'application/json', authorization: /^bearer\s/i.test(t) ? t : `Bearer ${t}` },
        body: JSON.stringify({ query: 'query($i: String!) { editions(where: {isbn_13: {_eq: $i}}, limit: 1) { id title } }', variables: { i: TEST_ISBN } }) });
      if (r.status === 401 || r.status === 403) return { ok: false, error: 'Hardcover refused the token (expired or wrong)' };
      if (r.status !== 200 || r.body?.errors) return { ok: false, error: r.body?.errors?.[0]?.message || `Hardcover answered ${r.status}` };
      return { ok: true, version: r.body?.data?.editions?.length ? 'Connected' : 'Connected (test book not found)' };
    },
    googlebooks: async () => {
      const k = getSetting('google_books_api_key');
      const q = new URLSearchParams({ q: `isbn:${TEST_ISBN}`, maxResults: '1' }); if (k) q.set('key', k);
      const r = await lane.request('google', { url: `https://www.googleapis.com/books/v1/volumes?${q}`, key: 'test', noCache: true });
      if (r.status !== 200) return { ok: false, error: r.body?.error?.message || `Google Books answered ${r.status}` };
      return k ? { ok: true, version: 'Connected with your key' } : { ok: true, warning: 'Works without a key, at a low shared quota: add a key for regular use' };
    },
  };
  for (const [name, fn] of Object.entries(testers)) {
    app.get(`/api/settings/test/${name}`, requireAdmin, async (req, res) => { try { res.json(await fn()); } catch (e) { res.json({ ok: false, error: e.message }); } });
  }

  app.post('/api/admin/bookshelf/books/:id/lookup', requireAdmin, async (req, res) => {
    try { res.json(await L.lookup(req.params.id, { keepRaw: true })); } catch (e) { fail(res, e); }
  });
  app.post('/api/admin/bookshelf/books/:id/apply', requireAdmin, async (req, res) => {
    try {
      const { record, from = {} } = req.body || {};
      if (!record || typeof record !== 'object') return res.status(400).json({ error: 'record required' });
      // What the book enricher or the web set stays: an admin applying the lookup's record takes the sources'
      // other fields, not a step back from the review (2026-11-27).
      await L.apply(req.params.id, record, from, { by: req.body.by === 'lookup' ? 'lookup' : 'review', keepFrom: ['assistant', 'web'] });
      res.json({ ok: true, book: recordFor(db, req.params.id) });
    } catch (e) { fail(res, e); }
  });
  // An edit: only the fields sent; they are locked so no lookup or scan replaces them.
  const EDITABLE = ['title', 'subtitle', 'authors', 'series', 'seriesIndex', 'seriesList', 'line', 'lineIndex', 'firstPublished', 'year', 'editionDate', 'publisher', 'language', 'isbn',
    'pages', 'description', 'genres', 'tags', 'kind', 'audience'];
  app.get('/api/admin/bookshelf/genres', requireAdmin, (req, res) => res.json(G.lists()));
  // A review pick: one candidate (from the last lookup) becomes the book's record, with its full details.
  app.post('/api/admin/bookshelf/books/:id/pick', requireAdmin, async (req, res) => {
    try {
      const { source, sourceId } = req.body || {};
      const row = db.prepare('SELECT data FROM book_candidates WHERE book_id = ? AND source = ? AND source_id = ?').get(req.params.id, source, String(sourceId));
      if (!row) return res.status(404).json({ error: 'That candidate is no longer there; look the book up again' });
      const cand = parse(row.data, null);
      const full = fill(cand, await L.sources[source].details(cand).catch(() => null));
      const { record, from } = merge(L.facts(req.params.id), [{ ...full, match: cand.match, sure: true }]);
      await L.apply(req.params.id, record, from, { by: 'review', keepFrom: ['assistant', 'web'] });
      res.json({ ok: true, book: recordFor(db, req.params.id) });
    } catch (e) { fail(res, e); }
  });
  app.put('/api/admin/bookshelf/books/:id', requireAdmin, async (req, res) => {
    try {
      // Unlock: those fields may be set by lookups and scans again.
      if (Array.isArray(req.body?.unlock) && req.body.unlock.length) {
        const b = db.prepare('SELECT locked FROM books WHERE id = ?').get(req.params.id);
        if (!b) return res.status(404).json({ error: 'Book not found' });
        db.prepare('UPDATE books SET locked = ? WHERE id = ?').run(JSON.stringify(parse(b.locked, []).filter(k => !req.body.unlock.includes(k))), req.params.id);
        if (!req.body.fields) return res.json({ ok: true, book: recordFor(db, req.params.id) });
      }
      const f = req.body?.fields || {};
      const record = Object.fromEntries(Object.entries(f).filter(([k]) => EDITABLE.includes(k)));
      if (record.title !== undefined && !String(record.title).trim()) return res.status(400).json({ error: 'A title is required' });
      if (record.authors) record.authors = record.authors.filter(a => a?.name?.trim()).map(a => ({ name: a.name.trim(), role: a.role || 'author' }));
      // Every series the book is in, each with its number; one is the main series (2026-11-27, user: show all, add and remove).
      if (record.seriesList !== undefined) {
        if (!Array.isArray(record.seriesList)) return res.status(400).json({ error: 'seriesList is a list' });
        const seen = new Set(), list = [];
        for (const s of record.seriesList) {
          const name = N.tidy(String(s?.name || '')), k = N.titleKey(name);
          if (!name || !k || seen.has(k)) continue;
          seen.add(k); list.push({ name, position: STD.position(s.position), main: !!s.main });
        }
        const main = list.find(s => s.main) || list[0] || null;
        record.series = main?.name || null; record.seriesIndex = main?.position ?? null;
        record.seriesList = list.map(({ name, position }) => ({ name, position }));
        // A name set aside earlier (a line, not a series) that an admin puts on a book is a series again.
        for (const s of list) { const r = SER.rules(db).get(SER.seriesId(s.name)); if (r && ['line', 'none'].includes(r.kind)) SER.decide(db, r.id, { kind: 'series' }); }
      }
      await L.apply(req.params.id, record, {}, { by: 'edit' });
      res.json({ ok: true, book: recordFor(db, req.params.id) });
    } catch (e) { fail(res, e); }
  });
  // Identifiers an admin removed (2026-12-01: two collections kept their novellas' ISBN, Hardcover, Open Library and
  // Google numbers from when each pair was one record, so the duplicate check paired them). A removed one is never
  // added back to that book: not by a scan (the old metadata file still has it until the next write), a lookup, an
  // import or an AI review's Undo. The trigger covers every place that adds identifiers.
  db.exec(`CREATE TABLE IF NOT EXISTS book_identifiers_removed (book_id TEXT NOT NULL, scheme TEXT NOT NULL, value TEXT NOT NULL, at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (book_id, scheme, value));
    CREATE TRIGGER IF NOT EXISTS book_identifiers_keep_removed BEFORE INSERT ON book_identifiers
      WHEN EXISTS (SELECT 1 FROM book_identifiers_removed r WHERE r.book_id = NEW.book_id AND r.scheme = NEW.scheme AND r.value = NEW.value)
      BEGIN SELECT RAISE(IGNORE); END;`);
  function changeIdentifier(id, scheme, value, remove) {
    scheme = String(scheme || ''); value = String(value || '');
    const b = db.prepare('SELECT id, title, isbn, asin, field_sources FROM books WHERE id = ?').get(id);
    if (!b) throw Object.assign(new Error('Book not found'), { status: 404 });
    if (!scheme || !value) throw Object.assign(new Error('Which identifier?'), { status: 400 });
    if (scheme === 'calibre_uuid') throw Object.assign(new Error('That one is the book\'s own id in its files.'), { status: 400 });
    db.transaction(() => {
      if (remove) {
        if (!db.prepare('DELETE FROM book_identifiers WHERE book_id = ? AND scheme = ? AND value = ?').run(id, scheme, value).changes) throw Object.assign(new Error('Not on this book'), { status: 404 });
        db.prepare('INSERT OR IGNORE INTO book_identifiers_removed (book_id, scheme, value) VALUES (?, ?, ?)').run(id, scheme, value);
      } else {
        db.prepare('DELETE FROM book_identifiers_removed WHERE book_id = ? AND scheme = ? AND value = ?').run(id, scheme, value);
        db.prepare('INSERT OR IGNORE INTO book_identifiers (book_id, scheme, value) VALUES (?, ?, ?)').run(id, scheme, value);
      }
      // The record's own ISBN or ASIN follows: another of its ISBNs (the 13-digit one first), else none; set by an edit, so
      // a scan of the old metadata file does not put it back.
      const col = scheme === 'isbn' ? 'isbn' : scheme === 'asin' ? 'asin' : null;
      if (col && (remove ? b[col] === value : !b[col])) {
        const next = remove ? db.prepare('SELECT value FROM book_identifiers WHERE book_id = ? AND scheme = ? ORDER BY length(value) DESC, value LIMIT 1').get(id, scheme)?.value || null : value;
        db.prepare(`UPDATE books SET ${col} = ?, field_sources = ? WHERE id = ?`).run(next, JSON.stringify({ ...parse(b.field_sources, {}), [col]: 'edit' }), id);
      }
    })();
    dueCache = null;
    logger?.info?.('books-metadata', `${remove ? 'Identifier removed' : 'Identifier put back'}: "${b.title}"`, { id, scheme, value });
    if (on(getSetting('books_auto_write'))) requestWrite(remove ? 'after removing an identifier' : 'after putting an identifier back');
    return recordFor(db, id);
  }
  app.delete('/api/admin/bookshelf/books/:id/identifiers', requireAdmin, (req, res) => {
    try { res.json({ ok: true, book: changeIdentifier(req.params.id, req.query.scheme, req.query.value, true) }); } catch (e) { fail(res, e, e.status || 500); }
  });
  app.post('/api/admin/bookshelf/books/:id/identifiers', requireAdmin, (req, res) => {
    try { res.json({ ok: true, book: changeIdentifier(req.params.id, req.body?.scheme, req.body?.value, false) }); } catch (e) { fail(res, e, e.status || 500); }
  });
  // Covers the lookups found, and an admin's pick (2026-11-27).
  app.get('/api/admin/bookshelf/books/:id/covers', requireAdmin, (req, res) => { try { res.json({ covers: L.coverChoices(req.params.id) }); } catch (e) { fail(res, e); } });
  // Covers found apart from a lookup (2026-12-03, coverSearch.js): every edition's cover at the sources; and for a
  // series, the same publisher's covers of its other books.
  const C = L.sources ? require('./coverSearch').createCoverSearch({ db, sources: L.sources, logger }) : null;
  app.get('/api/admin/bookshelf/books/:id/covers/search', requireAdmin, async (req, res) => {
    if (!C) return res.status(503).json({ error: 'Cover search is not available.' });
    try { res.json(await C.find(req.params.id)); } catch (e) { fail(res, e, e.status || 500); }
  });
  app.post('/api/admin/bookshelf/books/:id/covers/series', requireAdmin, async (req, res) => {
    if (!C) return res.status(503).json({ error: 'Cover search is not available.' });
    try { res.json(await C.seriesMatch(req.params.id, req.body || {})); } catch (e) { fail(res, e, e.status || 500); }
  });
  app.put('/api/admin/bookshelf/books/:id/cover', requireAdmin, async (req, res) => {
    const url = req.body?.url || null;
    try { await L.chooseCover(req.params.id, url, { found: !!(url && C?.allowed(req.params.id, url)) }); res.json({ ok: true }); } catch (e) { fail(res, e, 400); }
  });
  // The whole record as the writer sees it, with where each field came from and what is locked.
  app.get('/api/admin/bookshelf/books/:id/record', requireAdmin, (req, res) => {
    const r = recordFor(db, req.params.id);
    if (!r) return res.status(404).json({ error: 'Book not found' });
    const b = db.prepare('SELECT * FROM books WHERE id = ?').get(req.params.id);
    const libs = LIB.list();
    // Every series it is in (main first), with what each is (series.js).
    const R = SER.rules(db);
    const seriesAll = db.prepare(`SELECT s.id, s.name, e.position, e.main FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? ORDER BY e.main DESC, s.name`)
      .all(req.params.id).map(s => ({ ...s, main: !!s.main, kind: R.get(s.id)?.kind || 'series' }));
    // Each identifier with the other books that have it too (a number left over from another book shows itself).
    const others = db.prepare('SELECT b.id, b.title FROM book_identifiers i JOIN books b ON b.id = i.book_id WHERE i.scheme = ? AND i.value = ? AND i.book_id <> ? ORDER BY b.title LIMIT 3');
    const identifiers = r.identifiers.map(i => ({ ...i, alsoOn: i.scheme === 'calibre_uuid' ? [] : others.all(i.scheme, i.value, req.params.id) }));
    const removed = db.prepare('SELECT scheme, value FROM book_identifiers_removed WHERE book_id = ? ORDER BY at DESC').all(req.params.id);
    res.json({ ...r, identifiers, removedIdentifiers: removed, seriesAll, coverKey: b.cover_file ? path.basename(b.cover_file) : 'file', written: { at: b.written_at, current: !!b.written_hash && b.written_hash === recordHash(r) }, lookedUpAt: b.looked_up_at, junkTitle: !!b.junk_title,
      library: libs.length ? { now: b.library_id, pin: b.library_pin, target: LIB.target(b)?.id || null, options: libs.map(l => ({ id: l.id, name: l.name, kind: l.kind })) } : null });
  });
  app.get('/api/admin/bookshelf/books/:id/write-plan', requireAdmin, (req, res) => {
    try {
      const p = W.plan(req.params.id), f = O.plan(req.params.id), root = getRoot();
      res.json({ ...p, record: undefined, written: db.prepare('SELECT written_hash, written_at FROM books WHERE id = ?').get(req.params.id),
        filing: { on: renameOn(), skip: f?.skip || null, moves: (f?.moves || []).map(m => ({ from: path.relative(root, m.from), to: path.relative(root, m.to) })) } });
    }
    catch (e) { fail(res, e); }
  });
  app.post('/api/admin/bookshelf/books/:id/write', requireAdmin, async (req, res) => {
    try {
      const filed = renameOn() && !scanBusy() ? O.apply(req.params.id) : null;
      const w = await W.write(req.params.id);
      if (filed?.moved.length) O.noteWritten(filed.batch, req.params.id, w.sidecar);
      res.json({ ...w, filed: filed?.moved || [] });
    } catch (e) { fail(res, e, 400); } finally { dueCache = null; }
  });

  app.get('/api/admin/bookshelf/review', requireAdmin, (req, res) => {
    const books = db.prepare(`SELECT id, title, junk_title, metadata_status, looked_up_at FROM books WHERE metadata_status IN ('review', 'none') ORDER BY metadata_status, sort_title LIMIT 500`).all();
    const cands = db.prepare('SELECT source, score, data FROM book_candidates WHERE book_id = ? ORDER BY score DESC LIMIT 6');
    const authors = db.prepare(`SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? ORDER BY c.position`);
    const counts = Object.fromEntries(db.prepare('SELECT COALESCE(metadata_status, \'new\') AS s, COUNT(*) AS n FROM books GROUP BY 1').all().map(r => [r.s, r.n]));
    // The book enricher's suggestions (likely answers it did not apply) wait here too.
    const ai = enricher.suggestions().map(a => ({ ...a, authors: authors.all(a.bookId).map(x => x.name) }));
    res.json({ counts, ai, books: books.map(b => ({ ...b, authors: authors.all(b.id).map(a => a.name), candidates: cands.all(b.id).map(c => ({ source: c.source, score: c.score, ...parse(c.data, {}) })) })) });
  });

  // ── The flow ─────────────────────────────────────────────────────
  let job = null;
  // New books that arrived while a run was going (a scan or a download's import): looked up when that run ends
  // (2026-11-30: the Silmarillion's download was imported during a run and quietly never looked up).
  let scanAgain = false;
  // Settled and edited books whose record differs from what was last written (or was never written).
  // With renaming on (or asked for), books whose files are not where their record says are due too: the files move,
  // then the record is written at the new place.
  function dueWrites({ rename = renameOn() } = {}) {
    const out = db.prepare("SELECT id, written_hash FROM books WHERE metadata_status IN ('settled', 'edited')").all()
      .filter(b => { const r = recordFor(db, b.id); return r && r.copies.length && recordHash(r) !== b.written_hash; });
    if (rename) { const have = new Set(out.map(b => b.id)); for (const p of O.due()) if (!have.has(p.bookId)) out.push({ id: p.bookId }); }
    return out;
  }
  // The count for the status endpoints (Manage library polls them): kept for 20 seconds, cleared when a run ends.
  let dueCache = null;
  const dueWriteCount = () => {
    if (!dueCache || Date.now() - dueCache.at > 20000) dueCache = { at: Date.now(), n: dueWrites().length };
    return dueCache.n;
  };
  // Write what changed: now, or after the run going (when that run will not write after this point itself).
  function requestWrite(reason) {
    if (job?.running) { if (!(job.willWrite && !job.writing)) job.writeAgain = reason; return null; }
    return runFlow({ lookup: false, write: true, reason }).catch(e => logger?.warn?.('books-metadata', 'Writing failed', e.message));
  }
  // What the code backfill would look up: books never looked up, and unmatched ones due again.
  function dueLookups() {
    const never = db.prepare('SELECT id FROM books WHERE metadata_status IS NULL ORDER BY created_at').all().map(r => r.id);
    const recheck = db.prepare(`SELECT id FROM books WHERE metadata_status IN ('none', 'review') AND (looked_up_at IS NULL OR looked_up_at < datetime('now', ?)) ORDER BY looked_up_at`)
      .all(`-${RECHECK_DAYS} days`).map(r => r.id);
    return { never, recheck };
  }
  // New imports not looked up yet (added after the first scan's mark, like the enricher's new imports).
  const newLookups = () => { const ids = new Set(enricher.newImports()); return ids.size ? dueLookups().never.filter(id => ids.has(id)) : []; };
  // scope: 'backlog' (never looked up + unmatched due again) or 'new' (new imports only). deadline: ms; the run
  // stops there (the overnight window's end) and goes on the next night.
  // scope 'list': the books in ids (the language check). keepFrom: sources whose fields a lookup leaves (apply).
  async function runFlow({ lookup = true, write = true, enrich = false, classify = false, limit = 0, reason = 'manual', scope = 'backlog', deadline = null, rename = renameOn(), ids = [], keepFrom = [] } = {}) {
    if (job?.running) return job;
    const due = lookup && scope === 'backlog' ? dueLookups() : null;
    const needLookup = !lookup ? [] : scope === 'list' ? ids : scope === 'new' ? newLookups() : [...due.never, ...due.recheck];
    job = { running: true, reason, scope, willWrite: !!write, writing: false, writeAgain: null, startedAt: new Date().toISOString(), total: 0, done: 0, looked: 0, applied: 0, review: 0, none: 0, unavailable: 0, written: 0, rechecked: 0,
      errors: [], current: null, stop: false };
    const recheckSet = new Set(due?.recheck || []);
    const list = limit ? needLookup.slice(0, limit) : needLookup;
    let unreachable = 0;
    job.total = list.length;
    try {
      for (const id of list) {
        if (job.stop) break;
        if (deadline && clock().getTime() >= deadline) { job.stoppedEarly = 'The overnight window ended; the rest goes on tomorrow night.'; break; }
        job.current = db.prepare('SELECT title FROM books WHERE id = ?').get(id)?.title || id;
        try {
          const r = await L.lookup(id);
          job.looked++; if (recheckSet.has(id)) job.rechecked++;
          if (r.status === 'matched') { await L.apply(id, r.record, r.from, { by: 'lookup', keepFrom }); job.applied++; }
          else {
            job[r.status]++;
            // No sure match, but the book's text said what its language is (textLanguage.js): that, the other
            // edition's facts cleared and its identifiers removed are applied anyway; the book's status stays.
            const fix = Object.fromEntries(Object.entries(r.record || {}).filter(([k]) => r.from?.[k] === 'text'));
            if (r.record?.dropIdentifiers?.length) fix.dropIdentifiers = r.record.dropIdentifiers;
            if (Object.keys(fix).length) await L.apply(id, fix, r.from, { by: 'lookup', keepStatus: true, keepFrom });
          }
          // No source reachable: stop rather than ask for every book (the books stay "not looked up").
          if (r.status === 'unavailable' && ++unreachable >= 3) { job.errors.push('No metadata source could be reached; stopped. Check Settings › Connections.'); break; }
          if (r.status !== 'unavailable') unreachable = 0;
        } catch (e) { if (job.errors.length < 50) job.errors.push(`${job.current}: ${e.message}`); }
        job.done++;
      }
      // New imports: the book enricher, once each (like the comic enricher on a new series).
      if (enrich && !job.stop && enricher.ready() && !enricher.busy()) {
        const ids = enricher.newImports();
        if (ids.length) {
          job.current = `Book enricher: ${ids.length} new book${ids.length === 1 ? '' : 's'}`;
          try { const e = await enricher.run(ids, { reason: 'import' }); job.enriched = { applied: e.applied, suggested: e.suggested, failed: e.failed, cost: e.cost }; }
          catch (e) { job.errors.push(`Book enricher: ${e.message}`); }
        }
      }
      // New imports: the classifier, once each, after the enricher (its description is the one classified).
      if (classify && classifier && !job.stop) {
        job.current = 'Book classifier: new books';
        try { const c = await classifier.runImports(); if (c) job.classified = c; }
        catch (e) { job.errors.push(`Book classifier: ${e.message}`); }
      }
      // Spellings of one author joined before writing, so the files are written and filed under one name.
      const joined = joinNames(); if (joined) job.joined = joined;
      checkSeries();
      if (write && !job.stop && !job.stoppedEarly) {
        job.writing = true;
        const due = dueWrites({ rename });
        const batch = crypto.randomUUID();
        job.writeTotal = (limit ? Math.min(limit, due.length) : due.length);
        job.total += due.length;
        for (const b of limit ? due.slice(0, limit) : due) {
          if (job.stop) break;
          job.current = db.prepare('SELECT title FROM books WHERE id = ?').get(b.id)?.title || b.id;
          try {
            // Filed first (renamed and moved), then written at the new place. Not while a scan is reading the folder.
            const m = rename && !scanBusy() ? O.apply(b.id, batch) : null;
            if (m?.moved.length) job.filed = (job.filed || 0) + 1;
            const w = await W.write(b.id); job.written++;
            if (m?.moved.length) O.noteWritten(batch, b.id, w.sidecar); for (const e of w.errors) if (job.errors.length < 50) job.errors.push(`${job.current}: ${e}`);
          }
          catch (e) { if (job.errors.length < 50) job.errors.push(`${job.current}: ${e.message}`); }
          job.done++;
        }
      }
    } finally { Object.assign(job, { running: false, current: null, finishedAt: new Date().toISOString() }); dueCache = null; }
    logger?.info?.('books-metadata', 'Metadata run finished', { reason, scope, looked: job.looked, applied: job.applied, review: job.review, written: job.written, errors: job.errors.length });
    if (job.writeAgain) { const again = job.writeAgain; setImmediate(() => requestWrite(again)); }
    if (scanAgain) { scanAgain = false; logger?.info?.('books-metadata', 'Looking up the new books that arrived during that run'); setImmediate(() => afterScan()); }
    if ((reason === 'nightly' || reason === 'manual') && lookup) setSetting('books_lookup_last', JSON.stringify({ reason, at: job.finishedAt, looked: job.looked, applied: job.applied, review: job.review,
      none: job.none, rechecked: job.rechecked, stoppedEarly: job.stoppedEarly || null, errors: job.errors.length }));
    return job;
  }

  // ── The language check (2026-12-01; user: an English Antony and Cleopatra recorded as a Spanish edition) ──
  // Every book's text language (textLanguage.js, read once per file) against its record. A book recorded in another
  // language, or matched to an edition in another language by its ISBN, is looked up again: the text's language,
  // the translation's ISBN and ids removed, a match in the right language (lookup.js, match.js). The AI's and the web's
  // fields stay; locked (edited) languages are left alone. A book with no language gets the text's. No AI, no cost.
  // Runs once on its own (LANGUAGE_CHECK below), and again when an admin asks.
  async function languageCheck({ write = on(getSetting('books_auto_write')) } = {}) {
    if (job?.running || !L.textLanguageOf) return null;
    const differs = (a, b) => !!(STD.language(a) && STD.language(b) && STD.language(a) !== STD.language(b));
    const due = []; let filled = 0, read = 0;
    for (const b of db.prepare('SELECT id, language, locked, field_sources FROM books').all()) {
      if (parse(b.locked, []).includes('language')) continue;
      const t = await L.textLanguageOf(b.id).catch(() => null);
      if (!t) continue;
      read++;
      const wrongEdition = db.prepare('SELECT data FROM book_candidates WHERE book_id = ?').all(b.id).map(r => parse(r.data, {}))
        .some(c => c.match?.byIsbn && differs(c.language, t));
      if (differs(b.language, t) || wrongEdition) due.push(b.id);
      else if (!STD.language(b.language)) {
        const src = parse(b.field_sources, {}); src.language = 'text';
        db.prepare("UPDATE books SET language = ?, field_sources = ?, updated_at = datetime('now') WHERE id = ?").run(t, JSON.stringify(src), b.id);
        filled++;
      }
    }
    logger?.info?.('books-language', 'Language check', { read, otherLanguage: due.length, filled });
    if (!due.length) { if (filled && write) requestWrite('after the language check'); return { read, due: 0, filled }; }
    const j = await runFlow({ lookup: true, write, reason: 'language check', scope: 'list', ids: due, keepFrom: ['assistant', 'web'] });
    return { read, due: due.length, filled, applied: j?.applied ?? 0 };
  }
  const LANGUAGE_CHECK = '1';
  if (timers) {
    const once = () => {
      if (getSetting('books_language_check') === LANGUAGE_CHECK) return;
      if (job?.running || enricher.busy() || scanBusy()) { const t = setTimeout(once, 10 * 60 * 1000); t.unref?.(); return; }
      languageCheck().then(r => { if (r) setSetting('books_language_check', LANGUAGE_CHECK); else { const t = setTimeout(once, 10 * 60 * 1000); t.unref?.(); } })
        .catch(e => logger?.warn?.('books-language', 'Language check failed', e.message));
    };
    const t = setTimeout(once, 2 * 60 * 1000); t.unref?.();
  }
  app.post('/api/admin/bookshelf/metadata/language-check', requireAdmin, (req, res) => {
    if (job?.running) return res.status(409).json({ error: 'A metadata run is going; try again when it ends' });
    languageCheck().catch(e => logger?.warn?.('books-language', 'Language check failed', e.message));
    res.json({ started: true });
  });

  // ── Overnight: the code backfill between 01:00 and 06:00 (server time), once a night ──
  const dayOf = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  async function nightly() {
    const now = clock();
    if (getSetting('books_lookup_nightly') === '0') return null;
    if (now.getHours() < NIGHT.from || now.getHours() >= NIGHT.until) return null;
    if (getSetting('books_lookup_night') === dayOf(now)) return null;   // already ran tonight
    if (job?.running || enricher.busy()) return null;
    setSetting('books_lookup_night', dayOf(now));
    const due = dueLookups();
    if (!due.never.length && !due.recheck.length) return null;
    const end = new Date(now); end.setHours(NIGHT.until, 0, 0, 0);
    logger?.info?.('books-metadata', 'Overnight lookups starting', { never: due.never.length, recheck: due.recheck.length });
    return runFlow({ lookup: true, write: on(getSetting('books_auto_write')), reason: 'nightly', scope: 'backlog', deadline: end.getTime() });
  }
  // Checked every ten minutes; the timer does not keep the process alive (tests).
  // Background work (lane.js, 2026-12-05): a reader's own lookups go first.
  if (timers) { const t = setInterval(() => { require('./sources/lane').background(() => nightly()).catch(e => logger?.warn?.('books-metadata', 'Overnight lookups failed', e.message)); }, 10 * 60 * 1000); t.unref?.(); }
  app.post('/api/admin/bookshelf/metadata/run', requireAdmin, (req, res) => {
    if (job?.running) return res.json({ job });
    const { lookup = true, write = true, limit = 0 } = req.body || {};
    runFlow({ lookup: !!lookup, write: !!write, limit: Math.max(0, Number(limit) || 0), reason: 'manual', scope: 'backlog' }).catch(e => logger?.warn?.('books-metadata', 'Metadata run failed', e.message));
    res.json({ started: true });
  });
  app.get('/api/admin/bookshelf/metadata/job', requireAdmin, (req, res) => {
    const due = dueLookups();
    res.json({ job, due: { never: due.never.length, recheck: due.recheck.length, recheckDays: RECHECK_DAYS, write: job?.running && job.writing ? Math.max(0, (job.writeTotal || 0) - job.written) : dueWriteCount() }, nightly: getSetting('books_lookup_nightly') !== '0',
      window: NIGHT, last: parse(getSetting('books_lookup_last'), null) });
  });
  app.post('/api/admin/bookshelf/metadata/job/stop', requireAdmin, (req, res) => { if (job) job.stop = true; res.json({ job }); });

  // ── Post-processing: renaming and filing (Manage library › Configuration) ──
  app.get('/api/admin/bookshelf/organize', requireAdmin, (req, res) => {
    try {
      const root = getRoot(), due = O.due();
      res.json({ on: renameOn(), templates: O.templates(), defaults: NAMING, tokens: TOKENS, holding: holdingRoot, due: due.length,
        preview: due.slice(0, 60).map(p => ({ bookId: p.bookId, title: p.title, moves: p.moves.map(m => ({ from: path.relative(root, m.from), to: path.relative(root, m.to) })) })),
        batches: O.batches() });
    } catch (e) { fail(res, e); }
  });
  app.post('/api/admin/bookshelf/organize/run', requireAdmin, (req, res) => {
    if (job?.running) return res.status(409).json({ error: 'A metadata run is going; wait for it or stop it first' });
    if (scanBusy()) return res.status(409).json({ error: 'A scan is reading the folder; try again when it has finished' });
    runFlow({ lookup: false, write: true, rename: true, reason: 'filing' }).catch(e => logger?.warn?.('books-organize', 'Filing failed', e.message));
    res.json({ started: true });
  });
  app.post('/api/admin/bookshelf/organize/batches/:batch/undo', requireAdmin, (req, res) => {
    if (job?.running) return res.status(409).json({ error: 'A metadata run is going; wait for it or stop it first' });
    try { const r = O.undo(req.params.batch); dueCache = null; res.json(r); } catch (e) { fail(res, e); }
  });

  // ── Libraries (Manage library › Libraries) ──
  // A change of libraries or of a book's pin moves books on the next write pass (with writing on), else from
  // Renaming & folders.
  const afterLibraries = () => { dueCache = null; if (on(getSetting('books_auto_write'))) requestWrite('after a library change'); };
  app.get('/api/admin/bookshelf/libraries', requireAdmin, (req, res) => {
    try { res.json({ libraries: LIB.list(), root: getRoot(), unplaced: db.prepare('SELECT COUNT(*) AS n FROM books WHERE library_id IS NULL').get().n, toMove: O.due().length }); } catch (e) { fail(res, e); }
  });
  app.post('/api/admin/bookshelf/libraries', requireAdmin, (req, res) => {
    try { const id = req.body?.setup === 'kinds' ? LIB.setupKinds() : LIB.create(req.body || {}); afterLibraries(); res.json({ ok: true, id }); } catch (e) { fail(res, e, 400); }
  });
  app.put('/api/admin/bookshelf/libraries/:id', requireAdmin, (req, res) => {
    try { LIB.update(req.params.id, { name: req.body?.name, kind: req.body?.kind }); afterLibraries(); res.json({ ok: true }); } catch (e) { fail(res, e, 400); }
  });
  app.delete('/api/admin/bookshelf/libraries/:id', requireAdmin, (req, res) => {
    try { LIB.remove(req.params.id); dueCache = null; res.json({ ok: true }); } catch (e) { fail(res, e, 400); }
  });
  app.put('/api/admin/bookshelf/books/:id/library', requireAdmin, (req, res) => {
    try { LIB.pin(req.params.id, req.body?.library || null); afterLibraries(); res.json({ ok: true, target: LIB.target(db.prepare('SELECT * FROM books WHERE id = ?').get(req.params.id))?.id || null }); } catch (e) { fail(res, e, 400); }
  });

  // ── Authors: one name per person (Manage library › Authors) ──
  app.get('/api/admin/bookshelf/people/same', requireAdmin, (req, res) => {
    try { const g = P.groups(); res.json({ on: joinOn(), check: g.filter(x => !x.auto), sure: g.filter(x => x.auto), history: P.history() }); } catch (e) { fail(res, e); }
  });
  const afterNames = () => { dueCache = null; if (on(getSetting('books_auto_write'))) requestWrite('after joining author names'); };
  app.post('/api/admin/bookshelf/people/merge', requireAdmin, (req, res) => {
    try { const r = P.merge(String(req.body?.from || ''), String(req.body?.to || ''), { why: 'joined by an admin' }); afterNames(); res.json(r); } catch (e) { fail(res, e, 400); }
  });
  app.post('/api/admin/bookshelf/people/auto', requireAdmin, (req, res) => {
    try { const n = P.autoMerge(); if (n) afterNames(); res.json({ joined: n }); } catch (e) { fail(res, e); }
  });
  app.post('/api/admin/bookshelf/people/dismiss', requireAdmin, (req, res) => {
    const key = String(req.body?.key || ''); if (!key) return res.status(400).json({ error: 'key required' });
    P.dismiss(key); res.json({ ok: true });
  });
  app.post('/api/admin/bookshelf/people/merges/:id/undo', requireAdmin, (req, res) => {
    try { const r = P.undo(Number(req.params.id)); afterNames(); res.json(r); } catch (e) { fail(res, e, 400); }
  });

  // ── Book sources usage (Settings › Connections, 2026-11-27; like the comics' Comic Vine usage) ──
  // Requests in the last 24 hours come from the answers kept (every request that worked is kept for 30 days);
  // cached answers, errors and slow-downs are counted since the server started.
  app.get('/api/admin/bookshelf/sources/usage', requireAdmin, (req, res) => {
    const contact = !!getSetting('openlibrary_contact');
    const limits = { openlibrary: contact ? '3 requests a second (contact set)' : '1 request a second (add a contact for 3)', hardcover: '60 requests a minute and a daily allowance (5,000 on Hardcover\'s free plan), resetting at midnight UTC',
      google: getSetting('google_books_api_key') ? 'Daily quota of your key; 1 request a second here' : 'Shared low quota without a key; 1 request a second here' };
    const ready = { openlibrary: true, hardcover: !!getSetting('hardcover_api_token'), google: true };
    const q = db.prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN fetched_at > datetime('now', '-1 day') THEN 1 ELSE 0 END) AS day, MAX(fetched_at) AS last FROM book_lookup_cache WHERE source = ?");
    const sources = ['openlibrary', 'hardcover', 'google'].map(id => {
      const k = q.get(id), s = lane.stats?.bySource?.[id] || {};
      return { id, name: lane.NAMES?.[id] || id, ready: ready[id], limit: limits[id], last24h: k.day || 0, kept: k.n || 0, lastAnswer: k.last || null,
        sinceStart: { requests: s.requests || 0, cached: s.cached || 0, errors: s.errors || 0, slowDowns: s.slowDowns || 0 }, lastError: s.lastError || null,
        // Hardcover's day, as its last answer gave it (lane.js, 2026-12-05); restingUntil while it is left alone.
        daily: s.daily || null, restingUntil: s.restingUntil && Date.parse(s.restingUntil) > Date.now() ? s.restingUntil : null };
    });
    res.json({ sources, cacheDays: 30 });
  });

  // ── Export: the catalogue as CSV or JSON (Manage library › More, 2026-11-27) ──
  const EXPORT_COLS = ['id', 'title', 'subtitle', 'authors', 'series', 'seriesIndex', 'line', 'lineIndex', 'firstPublished', 'year', 'publisher', 'editionDate', 'language', 'isbn', 'pages',
    'genres', 'tags', 'kind', 'audience', 'status', 'files'];
  app.get('/api/admin/bookshelf/export', requireAdmin, (req, res) => {
    const rows = db.prepare('SELECT id FROM books ORDER BY sort_title').all().map(r => recordFor(db, r.id)).filter(Boolean).map(r => ({
      id: r.id, title: r.title, subtitle: r.subtitle, authors: r.people.filter(p => ['author', 'editor'].includes(p.role)).map(p => p.name), series: r.series, seriesIndex: r.seriesIndex,
      line: r.line, lineIndex: r.lineIndex, firstPublished: r.firstPublished, year: r.year, publisher: r.publisher, editionDate: r.editionDate, language: r.language, isbn: r.isbn,
      pages: r.pages, genres: r.genres, tags: r.tags, kind: r.kind, audience: r.audience, status: r.status || 'not looked up', files: r.copies.map(c => path.relative(getRoot(), c.path)),
      ...(req.query.format === 'json' ? { description: r.description, identifiers: Object.fromEntries(r.identifiers.map(i => [i.scheme, i.value])) } : {}) }));
    const day = new Date().toISOString().slice(0, 10);
    if (req.query.format === 'json') {
      res.setHeader('Content-Disposition', `attachment; filename="omnibus-books-${day}.json"`);
      return res.json({ exported: new Date().toISOString(), books: rows });
    }
    const cell = v => { const s = Array.isArray(v) ? v.join('; ') : v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="omnibus-books-${day}.csv"`);
    res.send('\ufeff' + [EXPORT_COLS.join(','), ...rows.map(r => EXPORT_COLS.map(k => cell(r[k])).join(','))].join('\r\n'));
  });

  // ── Reset: a book back to what its files say, as if never looked up ──
  // Clears the lookup's fields, sources, locks (edits too), saved candidates, identifiers and the cover saved from
  // a source, and the enricher's review mark (the book is backlog again), then re-reads the files (a scan, without
  // the automatic flow). Files already written are not changed.
  const coverDir = path.resolve(dbDir, 'book-covers');
  function resetBook(id) {
    dueCache = null;
    const b = db.prepare('SELECT id, cover_file FROM books WHERE id = ?').get(id);
    if (!b) throw new Error('Book not found');
    if (b.cover_file && path.dirname(path.resolve(b.cover_file)) === coverDir && path.basename(b.cover_file).startsWith('src-')) {
      try { fs.rmSync(b.cover_file, { force: true }); } catch { /* left for later */ }
    }
    db.transaction(() => {
      db.prepare("UPDATE books SET field_sources = '{}', locked = '[]', metadata_status = NULL, looked_up_at = NULL, cover_file = CASE WHEN cover_file LIKE '%own-%' THEN cover_file ELSE NULL END, edition_date = NULL, ai_enriched_at = NULL, ai_version = NULL, updated_at = datetime('now') WHERE id = ?").run(id);
      db.prepare('DELETE FROM book_candidates WHERE book_id = ?').run(id);
      db.prepare('DELETE FROM book_identifiers WHERE book_id = ?').run(id);   // the scan puts the files' own back
      // Its earlier AI reviews become history: their Undo would put back the data from before the reset (2026-11-27).
      db.prepare("UPDATE book_ai_answers SET status = 'reset' WHERE book_id = ? AND status IN ('applied', 'accepted', 'suggested')").run(id);
    })();
  }
  // The reset books' own folders are read again (rescanFolders), not the whole library (2026-11-27).
  async function reread(ids = []) {
    const dirs = ids.length ? db.prepare(`SELECT path FROM book_copies WHERE book_id IN (${ids.map(() => '?').join(', ')})`).all(...ids).map(r => path.dirname(r.path)) : [];
    const r = rescanFolders && dirs.length ? await rescanFolders(dirs) : rescan ? await rescan() : null;
    if (r?.error) throw new Error(`Reset done, but the files could not be read again: ${r.error}`);
  }
  app.post('/api/admin/bookshelf/books/:id/reset', requireAdmin, async (req, res) => {
    if (job?.running) return res.status(409).json({ error: 'A metadata run is going; stop it first' });
    try {
      resetBook(req.params.id); await reread([req.params.id]);
      logger?.info?.('books-metadata', 'Metadata reset to the files', { id: req.params.id });
      res.json({ ok: true, book: recordFor(db, req.params.id) });
    } catch (e) { fail(res, e); }
  });
  // Every book a lookup has touched; edited books only when asked (includeEdited).
  app.post('/api/admin/bookshelf/metadata/reset', requireAdmin, async (req, res) => {
    if (job?.running) return res.status(409).json({ error: 'A metadata run is going; stop it first' });
    try {
      const withEdits = !!req.body?.includeEdited;
      const ids = db.prepare(`SELECT id FROM books WHERE (metadata_status IS NOT NULL OR looked_up_at IS NOT NULL OR cover_file IS NOT NULL OR ai_enriched_at IS NOT NULL) ${withEdits ? '' : "AND COALESCE(metadata_status, '') <> 'edited'"}`).all().map(r => r.id);
      for (const id of ids) resetBook(id);
      await reread(ids);
      logger?.info?.('books-metadata', 'Metadata reset to the files', { books: ids.length, includeEdited: withEdits });
      res.json({ ok: true, reset: ids.length });
    } catch (e) { fail(res, e); }
  });

  // ── Series (the series page; series.js) ──
  app.get('/api/admin/bookshelf/series/pending', requireAdmin, (req, res) => { try { res.json(SER.pending(db)); } catch (e) { fail(res, e); } });
  app.put('/api/admin/bookshelf/series/:id', requireAdmin, (req, res) => {
    try {
      const b = req.body || {};
      SER.decide(db, req.params.id, { kind: b.kind, parentId: b.parentId, name: b.name, confirm: !!b.confirm });
      SER.refresh(db, logger); afterLibraries();
      res.json({ ok: true, ...SER.view(db, req.params.id), pending: SER.pending(db) });
    } catch (e) { fail(res, e, 400); }
  });

  // Genres and tags for every book of a series at once (2026-12-08, user: hand edit a whole series): each book takes the
  // same labels as an edit, so they are locked (changed by hand) as one book's edit would be. Its books in this series
  // as their main one, unless all: true.
  app.put('/api/admin/bookshelf/series/:id/labels', requireAdmin, async (req, res) => {
    try {
      const b = req.body || {}, clean = v => (Array.isArray(v) ? [...new Set(v.map(x => String(x || '').trim()).filter(Boolean))] : null);
      const genres = clean(b.genres), tags = clean(b.tags);
      if (!genres || !genres.length) return res.status(400).json({ error: 'At least one genre' });
      if (!tags) return res.status(400).json({ error: 'tags is a list' });
      const ids = db.prepare(`SELECT DISTINCT book_id FROM book_series_entries WHERE series_id = ?${b.all ? '' : ' AND main = 1'}`).all(req.params.id).map(r => r.book_id);
      if (!ids.length) return res.status(404).json({ error: 'No books in that series' });
      const record = { genres, tags, ...(['fiction', 'nonfiction'].includes(b.kind) ? { kind: b.kind } : {}) };
      for (const id of ids) await L.apply(id, record, {}, { by: 'edit' });
      logger?.info?.('books-metadata', 'Genres and tags set for a whole series', { series: req.params.id, books: ids.length });
      res.json({ ok: true, books: ids.length });
    } catch (e) { fail(res, e); }
  });

  // ── Additional tags by hand (2026-12-08, user: "additional tag edits for series and books, either choose from
  // existing or custom add"). A book's list replaces its terms and marks them hand-edited ('extra' in books.locked),
  // so the classifier leaves them alone until the book is handed back. ──
  const ET = require('./extraTags');
  const extraReady = res => {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'book_extra_tags'").get()) return true;
    res.status(503).json({ error: 'Additional tags are not set up yet' }); return false;
  };
  const seriesBooks = (id, all) => db.prepare(`SELECT DISTINCT book_id FROM book_series_entries WHERE series_id = ?${all ? '' : ' AND main = 1'}`).all(id).map(r => r.book_id);
  app.get('/api/admin/bookshelf/extra-tags', requireAdmin, (req, res) => {
    if (!extraReady(res)) return;
    try { res.json({ terms: ET.inUse(db, 5000) }); } catch (e) { fail(res, e); }
  });
  app.get('/api/admin/bookshelf/books/:id/extra', requireAdmin, (req, res) => {
    if (!extraReady(res)) return;
    res.json({ terms: ET.termsOf(db, req.params.id), edited: ET.editedByHand(db, req.params.id) });
  });
  app.put('/api/admin/bookshelf/books/:id/extra', requireAdmin, (req, res) => {
    if (!extraReady(res)) return;
    try {
      if (!Array.isArray(req.body?.tags)) return res.status(400).json({ error: 'tags is a list' });
      const out = ET.setByHand(db, req.params.id, req.body.tags);
      logger?.info?.('books-metadata', 'Additional tags set by hand', { book: req.params.id, terms: out.terms.length });
      res.json({ ...out, edited: true });
    } catch (e) { fail(res, e); }
  });
  app.post('/api/admin/bookshelf/books/:id/extra/hand-back', requireAdmin, (req, res) => {
    if (!extraReady(res)) return;
    ET.handBack(db, req.params.id, { unlock: true });
    res.json({ terms: ET.termsOf(db, req.params.id), edited: false });
  });
  app.get('/api/admin/bookshelf/series/:id/extra', requireAdmin, (req, res) => {
    if (!extraReady(res)) return;
    const ids = seriesBooks(req.params.id, req.query.all === '1');
    const count = new Map();
    for (const id of ids) for (const t of ET.termsOf(db, id)) {
      const k = t.term.toLowerCase(), c = count.get(k) || { term: t.term, books: 0, weight: 0 };
      c.books++; c.weight = Math.max(c.weight, t.weight); count.set(k, c);
    }
    res.json({ books: ids.length, terms: [...count.values()].sort((a, b) => b.books - a.books || b.weight - a.weight || a.term.localeCompare(b.term)) });
  });
  app.put('/api/admin/bookshelf/series/:id/extra', requireAdmin, (req, res) => {
    if (!extraReady(res)) return;
    try {
      const b = req.body || {};
      if (!Array.isArray(b.add || []) || !Array.isArray(b.remove || [])) return res.status(400).json({ error: 'add and remove are lists' });
      const ids = seriesBooks(req.params.id, b.all);
      if (!ids.length) return res.status(404).json({ error: 'No books in that series' });
      const out = ET.changeByHand(db, ids, { add: b.add, remove: b.remove });
      logger?.info?.('books-metadata', 'Additional tags changed for a whole series', { series: req.params.id, books: ids.length });
      res.json({ ok: true, ...out });
    } catch (e) { fail(res, e); }
  });

  // After a scan: the switched-on parts of the flow.
  // → 'started' | 'queued' (a run is going: the new books follow when it ends) | 'nothing'
  function afterScan() {
    if (job?.running) {
      scanAgain = true;
      logger?.info?.('books-metadata', 'New books will be looked up when the current run ends', { running: job.reason });
      return 'queued';
    }
    // New imports are looked up unless switched off (2026-11-27; it was the whole not-looked-up backlog, off by
    // default: the backlog is now the overnight code backfill's).
    const lookup = getSetting('books_auto_lookup') !== '0', write = on(getSetting('books_auto_write'));
    // The enricher is on unless switched off (like the comic enricher); the first scan only marks where "new" starts.
    const autoEnrich = getSetting('books_auto_enrich') !== '0';
    const first = !getSetting('books_enricher_since');
    joinNames(); checkSeries();
    if (first) { try { enricher.newImports(); } catch (e) { logger?.warn?.('books-enricher', 'Could not mark where new books start', e.message); } }
    const enrich = autoEnrich && !first && enricher.ready();
    const classify = !!classifier && classifyOn();
    // Only when there is something new (or writing is on): an empty run would hide the last real one.
    let pending = false;
    try { pending = (lookup && newLookups().length) || (enrich && enricher.newImports().length) || (classify && classifier.importIds().length); }
    catch (e) { logger?.warn?.('books-metadata', 'Could not list new imports', e.message); return 'nothing'; }
    if (!pending && !write) return 'nothing';
    runFlow({ lookup, write, enrich, classify, reason: 'scan', scope: 'new' }).catch(e => logger?.warn?.('books-metadata', 'Metadata run after scan failed', e.message));
    return 'started';
  }
  // routes.js hands the classifier over once it exists; its first call marks where new books start.
  const useClassifier = c => { classifier = c; try { c.importIds(); } catch (e) { logger?.warn?.('books-classifier', 'Could not mark where new books start', e.message); } };
  return { useClassifier, afterScan, runFlow, nightly, dueLookups, dueWrites, dueWriteCount, requestWrite, languageCheck, organizer: O, people: P, libraries: LIB, lookup: L, writer: W, lane, enricher };
}

module.exports = { registerMetadataRoutes, SETTINGS };
