'use strict';
// ─── Books: routes for the Books pages and the scan report (phase 1a, 2026-11-25) ───
// /api/bookshelf/…        signed-in readers: summary, books, a book, authors, an author, series, a series
// /api/bookshelf/covers/:id  a book's cover (public like comic covers: <img> cannot send a sign-in header)
// /api/admin/bookshelf/scan  admins: start a scan (POST) and read the last scan's report (GET)
// Under /api/bookshelf rather than /api/books, which the comics side uses for issues.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { initBooksSchema } = require('./schema');
const { createBookScanner } = require('./scanner');
const { readZipEntry } = require('./sidecars');
const { firstPageImage } = require('./pdf');
const { registerMetadataRoutes } = require('./metadataRoutes');
const { registerCareRoutes } = require('./careRoutes');
const G = require('./genres');
const SER = require('./series');
const { createDetailShelves } = require('./detailShelves');
const R = require('./shelfRules');
const { shelve } = require('./shelving');
const ET = require('./extraTags');

const NEEDS = ['app', 'db', 'dbDir', 'getSetting', 'logger', 'requireAdmin', 'requireAuth', 'sharp'];
module.exports.NEEDS = NEEDS;

module.exports.registerBookRoutes = function registerBookRoutes(deps) {
  const missing = NEEDS.filter(k => deps[k] === undefined);
  if (missing.length) throw new Error(`registerBookRoutes: missing ${missing.join(', ')}`);
  const { app, db, dbDir, getSetting, logger, requireAdmin, requireAuth, sharp } = deps;
  initBooksSchema(db);
  // The books folder: Settings › books_path, else BOOKS_PATH, else /books (docker-compose.test.yml mounts it).
  const getRoot = () => getSetting('books_path') || process.env.BOOKS_PATH || '/books';
  const scanner = createBookScanner({ db, logger, getRoot });
  // Audiobooks (audio.js, 2026-12-05; claude/BOOKS_AUDIOBOOKS_PLAN.md): Settings › audiobooks_path, else AUDIOBOOKS_PATH,
  // else /audiobooks. Read after each books scan; an audiobook joins its book as another copy.
  const AUD = require('./audio');
  const getAudioRoot = () => getSetting('audiobooks_path') || process.env.AUDIOBOOKS_PATH || '/audiobooks';
  const audioScanner = AUD.createAudioScanner({ db, logger, getRoot: getAudioRoot, afterApply: () => require('./libraries').assignLibraries(db, getRoot()) });
  // Metadata: lookups, review, edits, the writer and the automatic flow (metadataRoutes.js, 2026-11-26). Books
  // settings are plain settings rows; the Hardcover token and Google Books key are saved through the shared
  // Settings › Connections, which encrypts them.
  const setSetting = (k, v) => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(k, v);
  // When the audiobook folder was last read, for its schedule (scanSchedule.js, 2026-12-06).
  const readAudio = audioScanner.scan;
  audioScanner.scan = () => readAudio().then(r => { if (r && !r.skipped && !r.error) setSetting('audiobooks_scanned_at', r.at || new Date().toISOString()); return r; });
  let version = ''; try { version = require('../package.json').version; } catch {}
  // Junk subtitles already in the library, removed once (subtitleSweep.js, 2026-12-06).
  try { require('./subtitleSweep').sweepSubtitles(db, { getSetting, setSetting, logger }); } catch (e) { logger?.warn?.('books-metadata', 'Subtitle sweep failed', { error: e.message }); }
  // The AI (optional deps, 2026-11-26): the shared AI client and helpers from server.js, for the book enricher.
  const { ai = null, aiReady = () => false, callCost, estimateCost, modelFor, modelName, webLookup = null } = deps;
  // Files Omnibus takes out of the books folder (removed duplicates, what is left after renaming) wait here, like the
  // comics' /downloads/_Removed duplicates.
  const holdingRoot = fs.existsSync('/downloads') ? '/downloads/_Removed duplicates/Books' : path.join(dbDir, 'removed-duplicates', 'books');
  const metadata = registerMetadataRoutes({ app, db, dbDir, getSetting, setSetting, logger, requireAdmin, getRoot, version, rescan: () => scanner.scan(), rescanFolders: dirs => scanner.scanFolders(dirs),
    holdingRoot, scanBusy: () => scanner.isRunning(),
    ai, aiReady, callCost, estimateCost, modelFor, modelName, webLookup });
  // Library care: the enricher's runs, genres, books without details, duplicate copies (careRoutes.js).
  registerCareRoutes({ app, db, requireAdmin, enricher: metadata.enricher, logger, pipeline: metadata, getRoot, getAudioRoot, holdingRoot });
  // The reader (readerRoutes.js, 2026-12-01): the book file, each reader's place, notes and settings, a dictionary.
  require('./readerRoutes').registerReaderRoutes({ app, db, requireAuth, getRoot, logger });
  // The audiobook player (listenRoutes.js, 2026-12-06): the listener's place and the parts, streamed.
  require('./listenRoutes').registerListenRoutes({ app, db, requireAuth, getAudioRoot, logger });
  const downloads = require('./downloadRoutes').registerBookDownloads({ app, db, metadata, scanner, getRoot, getSetting, logger, getAudioRoot, audioScanner, requireAuth,
    mayDownload: req => (deps.mayDownload ? deps.mayDownload(req.user) : req.user?.role === 'admin' || getSetting('download_manager_admin_only') !== 'true'),
    access: deps.requireDownloadAccess || requireAdmin, logAccess: requireAdmin, qbtLogin: deps.qbtLogin });
  const coverDir = path.join(dbDir, 'book-covers');
  const json = v => { try { return JSON.parse(v || '[]'); } catch { return []; } };

  // Authors, or editors when a book has no author (collections, handbooks); role says which.
  const authorsOf = db.prepare(`SELECT p.id, p.name, p.sort_name AS sortName, c.role FROM book_credits c JOIN book_people p ON p.id = c.person_id
    WHERE c.book_id = ? AND c.role IN ('author', 'editor') ORDER BY c.role = 'editor', c.position`);
  const seriesOf = db.prepare(`SELECT s.id, s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? ORDER BY e.main DESC`);
  const detailShelves = createDetailShelves(db, authorsOf);
  // A book's main series (series.js): its card and folder. A book no series numbers has none (still on its shelves).
  const mainSeriesOf = db.prepare(`SELECT s.id, s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? AND e.main = 1`);
  const formatsOf = db.prepare('SELECT DISTINCT format FROM book_copies WHERE book_id = ? ORDER BY format');
  // Older scans saved genres without a kind. Use an unambiguous shelf from the current taxonomy.
  function shelfKind(book) {
    if (book.kind === 'fiction' || book.kind === 'nonfiction') return book.kind;
    if (json(book.locked).includes('kind')) return null;
    const taxonomy = G.taxonomy();
    const kinds = new Set(json(book.genres).map(name => taxonomy.genreOf.get(String(name).toLowerCase())?.kind).filter(Boolean));
    return kinds.size === 1 ? [...kinds][0] : null;
  }
  const catalogCard = (b, authors, series, formats) => ({ id: b.id, title: b.title, subtitle: b.subtitle || null, kind: shelfKind(b), year: b.first_published || b.year, authors, series,
    publisher: b.publisher, language: b.language, audience: b.audience, isbn: b.isbn,
    line: b.line ? { name: b.line, number: b.line_index || null } : null,
    formats, genres: json(b.genres), tags: json(b.tags), extra: [], hasCover: !!(b.cover_copy_id || b.cover_file) });
  const card = b => catalogCard(b, authorsOf.all(b.id), mainSeriesOf.get(b.id) || null, formatsOf.all(b.id).map(r => r.format));

  const listedIds = 'IN (SELECT value FROM json_each(?))';
  const listAuthors = db.prepare(`SELECT c.book_id, p.id, p.name, p.sort_name AS sortName, c.role
    FROM book_credits c JOIN book_people p ON p.id = c.person_id
    WHERE c.book_id ${listedIds} AND c.role IN ('author', 'editor') ORDER BY c.book_id, c.role = 'editor', c.position`);
  const listSeries = db.prepare(`SELECT e.book_id, s.id, s.name, e.position FROM book_series_entries e
    JOIN book_series s ON s.id = e.series_id WHERE e.book_id ${listedIds} AND e.main = 1`);
  const listFormats = db.prepare(`SELECT DISTINCT book_id, format FROM book_copies WHERE book_id ${listedIds} ORDER BY book_id, format`);
  // Additional tags (tagging v2 step 6, 2026-12-08): each card's terms, strongest first, for the Tag filter and the
  // library search. Prepared on first use: the classifier makes the table when it is registered, below.
  let listExtra = null;
  const extraOf = ids => { try { return (listExtra ||= db.prepare(`SELECT book_id, term FROM book_extra_tags WHERE book_id ${listedIds} ORDER BY book_id, weight DESC, term`)).iterate(ids); } catch { return []; } };
  function listCards(rows) {
    const cards = rows.map(b => catalogCard(b, [], null, []));
    const byId = new Map(cards.map(c => [c.id, c]));
    const ids = JSON.stringify(cards.map(c => c.id));
    for (const { book_id, ...author } of listAuthors.iterate(ids)) byId.get(book_id).authors.push(author);
    for (const { book_id, ...series } of listSeries.iterate(ids)) byId.get(book_id).series ??= series;
    for (const { book_id, format } of listFormats.iterate(ids)) byId.get(book_id).formats.push(format);
    for (const { book_id, term } of extraOf(ids)) byId.get(book_id)?.extra.push(term);
    // The broader tags their tags fall under (2026-12-08): Ancient Rome for a book tagged Imperial Rome.
    const pm = ET.parentsMap(db);
    if (pm.size) for (const c of cards) if (c.extra.length) c.extra = ET.withBroader(c.extra, pm);
    return cards;
  }

  // Shelves (shelfRoutes.js, 2026-12-01): My Nightstand, readers' own shelves, shared and library shelves.
  const cardColumns = `b.id, b.title, b.subtitle, b.kind, b.locked, b.first_published, b.year, b.publisher, b.language, b.audience, b.isbn, b.line, b.line_index,
    b.genres, b.tags, b.cover_copy_id, b.cover_file`;
  const cardsFor = ids => {
    if (!ids.length) return [];
    const rows = db.prepare(`SELECT ${cardColumns} FROM books b WHERE b.id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ids));
    const byId = new Map(listCards(rows).map(c => [c.id, c]));
    return ids.map(id => byId.get(id)).filter(Boolean);
  };
  // Who may download (downloadAccess.js): an admin; anyone while downloads are open to all; else the users an admin marked.
  const canDownload = req => (deps.mayDownload ? deps.mayDownload(req.user) : req.user?.role === 'admin' || getSetting('download_manager_admin_only') !== 'true');
  // The classifier (classifier.js; claude/BOOKS_METADATA_PLAN.md): each book's home, second, shelves and places
  // (book_class), the source of the library pages since the cutover (2026-12-02).
  const classifier = require('./classifier').registerClassifierRoutes({ app, db, requireAdmin, logger, ai, aiReady, callCost, estimateCost, modelFor, modelName });
  // Dry runs (classifierDryRun.js, 2026-12-08): the classifier asked about test sets, nothing written; reports in the logs folder.
  const dryRuns = require('./classifierDryRun').registerDryRunRoutes({ app, db, requireAdmin, classifier, logDir: deps.logDir || null, logger, version: require('./classifier').VERSION });
  classifier.holdWhile(() => dryRuns.busy());
  // The post-processor classifies each new import once, after the enricher (cutover step 3, 2026-12-02).
  metadata.useClassifier(classifier);
  const requests = require('./bookRequests').registerBookRequests({ app, db, requireAuth, requireAdmin, monitor: downloads?.monitor || null, wantLibrary: downloads?.wantLibrary || null, logger });
  require('./shelfRoutes').registerShelfRoutes({ app, db, requireAuth, cardsFor, logger, monitor: downloads?.monitor || null, canDownload, requests });
  // The book club (club.js, 2026-12-05; claude/BOOKS_CLUB_PLAN.md): the pool, the wheel or a vote, meetings.
  const club = require('./club').registerClub({ app, db, requireAuth, cardsFor, getSetting, setSetting, canDownload, logger });

  // Libraries (libraries.js, 2026-11-27): ?library=<id> narrows the browse routes to one ("all" or none: every book).
  const libsOf = () => { try { return db.prepare('SELECT id, name, folder, kind FROM book_libraries ORDER BY position, name').all(); } catch { return []; } };
  // A user limited to some Books libraries (Settings › People, 2026-12-05) gets only theirs: libOf is then one id or a
  // list of ids (libScope.js); "All" is all of theirs.
  const L = require('./libScope');
  const libOf = req => { const id = String(req.query.library || ''); return L.scoped(id && id !== 'all' && libsOf().some(l => l.id === id) ? id : null); };
  const inLib = (req, rows) => { const l = libOf(req); return l == null ? rows : rows.filter(b => L.has(l, b.library_id)); };
  // Top Shelf (topShelf.js, 2026-12-03): award winners and shortlisted books in the library, from data/book_awards.json.
  // Adapted to screen (adaptations.js): Wikidata's films and TV based on books, pulled again once a week.
  const adaptations = require('./adaptations').createAdaptations({ dataDir: dbDir, getSetting, logger });
  if (process.env.NODE_ENV !== 'test') adaptations.startTimer();
  // New award winners between app updates (awardUpdates.js): Wikidata, once a month, years after the bundled table's.
  let topShelf = null;
  const awardUpdates = require('./awardUpdates').createAwardUpdates({ dataDir: dbDir, getSetting, logger, latest: () => topShelf.latestYears() });
  topShelf = require('./topShelf').registerTopShelf({ app, db, requireAuth, requireAdmin, libOf, logger, adaptations, awardUpdates });
  if (process.env.NODE_ENV !== 'test') awardUpdates.startTimer();
  // Hover cards (bookCards.js, 2026-12-04): a shelf's books in one request; reading times from counted words (wordCount.js).
  const words = require('./wordCount').createWordCounter({ db, logger, getRoot });
  if (process.env.NODE_ENV !== 'test') words.startTimer();
  require('./bookCards').registerBookCards({ app, db, requireAuth, topShelf });
  // Discover (discover.js, 2026-12-04): prize winners, books on screen and NYT number ones that are not in the library;
  // covers and blurbs from Hardcover, cached. The best sellers come from Wikipedia once a month (bestsellers.js).
  const bestsellers = require('./bestsellers').createBestsellers({ dataDir: dbDir, getSetting, logger });
  // Hardcover Most Read (hardcoverPopular.js) and Gutenberg Classics (gutenberg.js, from Wikidata), monthly (2026-12-04).
  const mostRead = require('./hardcoverPopular').createHardcoverPopular({ dataDir: dbDir, hardcover: metadata.lookup.sources.hardcover, getSetting, logger });
  const gutenberg = require('./gutenberg').createGutenberg({ dataDir: dbDir, getSetting, logger });
  if (process.env.NODE_ENV !== 'test') { bestsellers.startTimer(); mostRead.startTimer(); gutenberg.startTimer(); }
  const discover = require('./discover').registerDiscover({ app, db, requireAuth, libOf, topShelf, adaptations, bestsellers, mostRead, gutenberg, hardcover: metadata.lookup.sources.hardcover,
    openlibrary: metadata.lookup.sources.openlibrary, google: metadata.lookup.sources.google, monitor: downloads?.monitor || null, canDownload, logger });
  // The bookseller (bookseller.js, 2026-12-05; claude/BOOKS_ASSISTANT_DESIGN.md): the Books side's assistant, Mortimer
  // Vellum by default. The shared AI client and models (Quick Answers, Long Answers), as Comic Book Guy.
  if (deps.ai && deps.modelFor) require('./bookseller').registerBookseller({ app, db, requireAuth, requireAdmin, canDownload, getSetting, setSetting, logger, club,
    ai: deps.ai, aiRun: deps.ai.run ? (o, fn) => deps.ai.run(o, fn) : null, modelFor: deps.modelFor, webLookup: deps.webLookup || null, estimateCost: deps.estimateCost || null,
    dataDir: dbDir, sharp, hardcover: metadata.lookup.sources.hardcover, discover, topShelf, monitor: downloads?.monitor || null, getRoot, coverDir });
  app.get('/api/bookshelf/libraries', requireAuth, (req, res) => {
    const count = db.prepare('SELECT COUNT(*) AS n FROM books WHERE library_id = ?');
    const mine = L.scoped(null), libs = libsOf().filter(l => L.has(mine, l.id)), w = L.where(mine, 'library_id', ' WHERE ');
    res.json({ libraries: libs.map(l => ({ id: l.id, name: l.name, kind: l.kind, books: count.get(l.id).n })), total: db.prepare(`SELECT COUNT(*) AS n FROM books${w.sql}`).get(...w.args).n });
  });

  app.get('/api/bookshelf/summary', requireAuth, (req, res) => {
    const lw = L.where(libOf(req), 'b.library_id', ' WHERE '), w = lw.sql, a = lw.args;
    const n = (sql, ...x) => db.prepare(sql).get(...x).n;
    const last = db.prepare('SELECT id, root, started_at, finished_at, stats, error FROM book_scan_runs ORDER BY id DESC LIMIT 1').get() || null;
    res.json({ books: n(`SELECT COUNT(*) AS n FROM books b${w}`, ...a),
      authors: n(`SELECT COUNT(DISTINCT c.person_id) AS n FROM book_credits c JOIN books b ON b.id = c.book_id${w}`, ...a),
      series: n(`SELECT COUNT(DISTINCT e.series_id) AS n FROM book_series_entries e JOIN books b ON b.id = e.book_id${w}`, ...a),
      copies: n(`SELECT COUNT(*) AS n FROM book_copies c JOIN books b ON b.id = c.book_id${w}`, ...a), root: getRoot(), rootFound: fs.existsSync(getRoot()), scanning: scanner.isRunning(),
      lastScan: last && { ...last, stats: last.stats ? JSON.parse(last.stats) : null } });
  });

  // Search suggestions for the top bar (bookSearch.js, 2026-12-01): books, series, authors, genres; forgiving matching.
  const { suggestBooks } = require('./bookSearch');
  app.get('/api/bookshelf/suggest', requireAuth, (req, res) => {
    res.json({ results: suggestBooks(db, String(req.query.q || '').slice(0, 200), { library: libOf(req), limit: Math.min(20, Number(req.query.limit) || 8) }) });
  });

  // The search results page (2026-12-08): every kind of match; books as library cards.
  const { searchAll } = require('./bookSearch');
  app.get('/api/bookshelf/search', requireAuth, (req, res) => {
    const r = searchAll(db, String(req.query.q || '').slice(0, 200), { library: libOf(req) });
    res.json({ ...r, books: cardsFor(r.books), tagged: cardsFor(r.tagged) });
  });

  app.get('/api/bookshelf/books', requireAuth, (req, res) => {
    const sort = req.query.sort === 'recent' ? 'b.created_at DESC, b.sort_title' : req.query.sort === 'year' ? 'b.year IS NULL, b.year DESC, b.sort_title' : 'b.sort_title';
    const lw = L.where(libOf(req), 'b.library_id', ' WHERE ');
    const rows = db.prepare(`SELECT b.id, b.title, b.subtitle, b.kind, b.locked, b.first_published, b.year,
      b.publisher, b.language, b.audience, b.isbn, b.line, b.line_index, b.genres, b.tags, b.cover_copy_id, b.cover_file
      FROM books b${lw.sql} ORDER BY ${sort}`).all(...lw.args);
    const q = String(req.query.q || '').trim().toLowerCase();
    let out = listCards(rows);
    if (q) out = out.filter(c => c.title.toLowerCase().includes(q) || c.authors.some(a => a.name.toLowerCase().includes(q)) || (c.series?.name || '').toLowerCase().includes(q));
    // By author's sort name ("Tchaikovsky, Adrian"); books with no author last.
    const by = c => c.authors[0]?.sortName || c.authors[0]?.name || '';
    if (req.query.sort === 'author') out.sort((a, b) => (!by(a)) - (!by(b)) || by(a).localeCompare(by(b)) || a.title.localeCompare(b.title));
    // The bookstore order (Fiction Library, 2026-12-01; shelfRules.js): by surname, a series together under its lead
    // author in reading order; each book carries its letter for the markers.
    if (req.query.sort === 'shelf') out = R.orderBooks(out, 'author', { leads: R.seriesLeads(db) });
    // meta=1: the genre and tag lists, so a department shows its own genres and a genre its subgenres.
    const meta = req.query.meta ? (() => { const T = G.taxonomy(); return {
      genres: T.genres.map(g => ({ name: g.name, kind: g.kind })), tags: T.tags.map(t => ({ name: t.name, genre: t.genre || null, kind: t.kind || null })) }; })() : undefined;
    // Each book's places: every shelf it stands on, with no home among them, by code from its own genres and tags
    // (2026-12-07, tagging v2 step 2; shelving.js, claude/BOOKS_TAGGING_V2.md), Regional Studies and its audience, for
    // the Fiction and Non-fiction Libraries; and the scheme, so the pages keep its order.
    if (meta) {
      const byId = new Map(rows.map(r => [r.id, r]));
      for (const c of out) {
        const r = byId.get(c.id), placed = r ? shelve({ kind: shelfKind(r), genres: r.genres, tags: r.tags, locked: r.locked }) : null;
        if (placed?.shelves.length) c.cls = { ...placed, audience: r.audience || null };
      }
      meta.scheme = classifier.schemeFor();
    }
    res.json({ books: out, ...(meta ? { taxonomy: meta } : {}) });
  });

  // A book's additional tags, strongest first, with how many books carry each (a term is a link once 2 or more do).
  // With the broader tags they fall under, after them (broader: true; books: those with any tag under it).
  const extraTermsOf = id => {
    try {
      const own = db.prepare(`SELECT e.term, e.weight, (SELECT COUNT(*) FROM book_extra_tags x WHERE x.term = e.term) AS books
        FROM book_extra_tags e WHERE e.book_id = ? ORDER BY e.weight DESC, e.term`).all(id);
      const pm = ET.parentsMap(db), seen = new Set(own.map(t => t.term.toLowerCase())), out = [...own];
      const count = db.prepare('SELECT COUNT(DISTINCT book_id) AS n FROM book_extra_tags WHERE term IN (SELECT value FROM json_each(?))');
      for (const t of own) {
        const p = pm.get(t.term.toLowerCase());
        if (!p || seen.has(p.toLowerCase())) continue;
        seen.add(p.toLowerCase());
        out.push({ term: p, weight: Math.max(...own.filter(x => pm.get(x.term.toLowerCase()) === p).map(x => x.weight)), books: count.get(JSON.stringify(ET.termsFor(db, p))).n, broader: true });
      }
      return out;
    } catch { return []; }
  };
  app.get('/api/bookshelf/books/:id', requireAuth, (req, res) => {
    const b = db.prepare('SELECT * FROM books WHERE id = ?').get(req.params.id);
    if (!b) return res.status(404).json({ error: 'Book not found' });
    const root = path.resolve(getRoot());
    const aroot = path.resolve(getAudioRoot());
    const copies = db.prepare("SELECT id, kind, format, path, size, identified_by FROM book_copies WHERE book_id = ? ORDER BY kind = 'audio', format").all(b.id)
      .map(c => ({ id: c.id, kind: c.kind || 'ebook', format: c.format, size: c.size, file: path.basename(c.path),
        folder: req.user?.role === 'admin' ? path.relative(c.kind === 'audio' ? aroot : root, path.dirname(c.path)) || '.' : undefined }));
    const series = seriesOf.all(b.id).map(s => {
      const list = db.prepare(`SELECT b.id, b.title, e.position FROM book_series_entries e JOIN books b ON b.id = e.book_id WHERE e.series_id = ? ORDER BY e.sort IS NULL, e.sort, COALESCE(b.first_published, b.year) IS NULL, COALESCE(b.first_published, b.year), b.sort_title`).all(s.id);
      const i = list.findIndex(x => x.id === b.id);
      return { ...s, count: list.length, previous: list[i - 1] || null, next: list[i + 1] || null };
    });
    res.json({ id: b.id, title: b.title, subtitle: b.subtitle, description: b.description, language: b.language, year: b.year, publisher: b.publisher,
      kind: shelfKind(b), audience: b.audience, editionDate: b.edition_date, shelving: classifier.viewOf(b.id),
      ...detailShelves(b, series.length > 0, libOf(req)),
      isbn: b.isbn, asin: b.asin, genres: json(b.genres), tags: json(b.tags), extra: extraTermsOf(b.id), authors: authorsOf.all(b.id), series, copies, hasCover: !!(b.cover_copy_id || b.cover_file),
      // Its audiobooks (2026-12-05): length, chapters, narrators; for an admin, how each found this book.
      audio: AUD.audioOf(db, b.id).map(a => ({ ...a, how: req.user?.role === 'admin' ? a.how : undefined })),
      identifiedBy: b.identified_by, notes: req.user?.role === 'admin' ? json(b.notes) : undefined,
      // The standard record's other fields (2026-11-26).
      line: b.line ? { name: b.line, number: b.line_index || null } : null, firstPublished: b.first_published || null, pages: b.pages || null,
      identifiers: db.prepare('SELECT scheme, value FROM book_identifiers WHERE book_id = ? ORDER BY scheme').all(b.id),
      metadataStatus: b.metadata_status || null, junkTitle: !!b.junk_title,
      // For the Metadata tab (2026-12-01): everyone credited, the library, when it was added, where the details came from.
      credits: db.prepare(`SELECT p.id, p.name, c.role FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? ORDER BY c.role = 'author' DESC, c.role, c.position`).all(b.id),
      library: (libsOf().find(l => l.id === b.library_id) || null)?.name || null, addedAt: b.created_at || null,
      sources: [...new Set(Object.values((() => { try { return JSON.parse(b.field_sources || '{}') || {}; } catch { return {}; } })()))].filter(v => typeof v === 'string') });
  });

  // ?kind=fiction|nonfiction|unclassified (2026-12-01, the Fiction and Non-fiction Libraries): the ids of the books
  // of that department, in the picked library; null when no kind is asked for.
  const kindIds = req => {
    const k = String(req.query.kind || '');
    if (!['fiction', 'nonfiction', 'unclassified'].includes(k)) return null;
    const lw = L.where(libOf(req), 'library_id', ' WHERE ');
    return new Set(db.prepare(`SELECT id, kind, locked, genres FROM books${lw.sql}`).all(...lw.args)
      .filter(b => (shelfKind(b) || 'unclassified') === k).map(b => b.id));
  };
  app.get('/api/bookshelf/authors', requireAuth, (req, res) => {
    // covers: up to three of the author's books with covers (the Authors page fans them out).
    const coversOf = db.prepare(`SELECT b.id FROM book_credits c JOIN books b ON b.id = c.book_id WHERE c.person_id = ? AND (b.cover_copy_id IS NOT NULL OR b.cover_file IS NOT NULL)
      ORDER BY b.year IS NULL, b.year, b.sort_title LIMIT 3`);
    const lib = libOf(req), ids = kindIds(req), lw = L.where(lib, 'b.library_id');
    const coversIn = db.prepare(`SELECT b.id FROM book_credits c JOIN books b ON b.id = c.book_id WHERE c.person_id = ?${lw.sql} AND (b.cover_copy_id IS NOT NULL OR b.cover_file IS NOT NULL)
      ORDER BY b.year IS NULL, b.year, b.sort_title LIMIT 3`);
    const coversKind = db.prepare(`SELECT b.id FROM book_credits c JOIN books b ON b.id = c.book_id WHERE c.person_id = ? AND b.id IN (SELECT value FROM json_each(?)) AND (b.cover_copy_id IS NOT NULL OR b.cover_file IS NOT NULL)
      ORDER BY b.year IS NULL, b.year, b.sort_title LIMIT 3`);
    const where = ids ? 'WHERE b.id IN (SELECT value FROM json_each(?))' : lib != null ? `WHERE 1=1${lw.sql}` : '';
    const args = ids ? [JSON.stringify([...ids])] : lib != null ? lw.args : [];
    res.json({ authors: db.prepare(`SELECT p.id, p.name, p.sort_name, COUNT(*) AS books
      FROM book_people p JOIN book_credits c ON c.person_id = p.id JOIN books b ON b.id = c.book_id ${where}
      GROUP BY p.id ORDER BY COALESCE(p.sort_name, p.name) COLLATE NOCASE`).all(...args)
      .map(a => { const covers = (ids ? coversKind.all(a.id, args[0]) : lib != null ? coversIn.all(a.id, ...lw.args) : coversOf.all(a.id)).map(r => r.id); return { ...a, coverBook: covers[0] || null, covers }; }) });
  });
  app.get('/api/bookshelf/authors/:id', requireAuth, (req, res) => {
    const p = db.prepare('SELECT id, name, sort_name FROM book_people WHERE id = ?').get(req.params.id);
    if (!p) return res.status(404).json({ error: 'Author not found' });
    const books = inLib(req, db.prepare(`SELECT b.* FROM book_credits c JOIN books b ON b.id = c.book_id WHERE c.person_id = ? ORDER BY b.sort_title`).all(p.id)).map(card);
    res.json({ ...p, books });
  });

  // A genre or a tag: its books (2026-11-27: every genre and tag on a book is a link). A genre lists its tags that
  // books have; a tag names its genre.
  const withLabel = col => db.prepare(`SELECT b.* FROM books b WHERE EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(b.${col}) THEN b.${col} ELSE '[]' END) WHERE value = ?) ORDER BY b.sort_title`);
  const byGenre = withLabel('genres'), byTag = withLabel('tags');
  app.get('/api/bookshelf/genres/:name', requireAuth, (req, res) => {
    const T = G.taxonomy(), g = T.genreOf.get(String(req.params.name).toLowerCase());
    const name = g?.name || req.params.name;
    const books = inLib(req, byGenre.all(name)).map(card);
    if (!g && !books.length) return res.status(404).json({ error: 'Genre not found' });
    const counts = new Map();
    for (const b of books) for (const t of b.tags) counts.set(t, (counts.get(t) || 0) + 1);
    res.json({ name, kind: g?.kind || null, note: g?.note || null, books, tags: [...counts].filter(([t]) => T.tagOf.get(t.toLowerCase())?.genre === name).sort((a, b) => b[1] - a[1]).map(([t, n]) => ({ name: t, books: n })) });
  });
  // A tag's page also lists the books with it as an additional tag (tagging v2 step 6, 2026-12-08), through the
  // aliases: a former topic (Cold War) is in both. additional: true when no book carries it as a scheme tag.
  app.get('/api/bookshelf/tags/:name', requireAuth, (req, res) => {
    const T = G.taxonomy(), t = T.tagOf.get(String(req.params.name).toLowerCase());
    let name = t?.name || req.params.name;
    const rows = byTag.all(name), seen = new Set(rows.map(b => b.id)), schemeBooks = rows.length;
    let includes = [], broader = null;
    try {
      const term = db.prepare('SELECT term FROM book_extra_tag_aliases WHERE alias = ?').get(name)?.term || name;
      // A broader tag: its own books and those of every tag under it (2026-12-08).
      const terms = ET.termsFor(db, term);
      const extra = db.prepare(`SELECT b.*, e.term AS extra_term FROM book_extra_tags e JOIN books b ON b.id = e.book_id WHERE e.term IN (SELECT value FROM json_each(?)) ORDER BY b.sort_title`).all(JSON.stringify(terms));
      if (terms.length > 1) { includes = terms.slice(1); if (!t && !rows.length) name = db.prepare('SELECT parent FROM book_extra_tag_parents WHERE parent = ? COLLATE NOCASE').get(term)?.parent || term; }
      else if (extra.length && !t && !rows.length) name = extra[0].extra_term;
      broader = ET.parentsMap(db).get(String(name).toLowerCase()) || null;
      for (const b of extra) if (!seen.has(b.id)) { seen.add(b.id); rows.push(b); }
    } catch { /* no additional tags yet */ }
    const books = inLib(req, rows).map(card);
    if (!t && !books.length) return res.status(404).json({ error: 'Tag not found' });
    res.json({ name, genre: t?.genre || null, additional: !schemeBooks, includes, broader, books });
  });

  // A series' books in their numbers; books it does not number come after, in publication order, not by title (user,
  // 2026-12-04: Mario Puzo's Mafia showed The Godfather, The Last Don, Omertà, The Sicilian).
  const entriesOf = db.prepare(`SELECT b.id, b.title, b.cover_copy_id, b.cover_file, b.library_id, e.position, (SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id
      WHERE c.book_id = b.id AND c.role = 'author' ORDER BY c.position LIMIT 1) AS author
    FROM book_series_entries e JOIN books b ON b.id = e.book_id WHERE e.series_id = ? ORDER BY e.sort IS NULL, e.sort, COALESCE(b.first_published, b.year) IS NULL, COALESCE(b.first_published, b.year), b.sort_title`);
  app.get('/api/bookshelf/series', requireAuth, (req, res) => {
    const kindOf = SER.rules(db), ids = kindIds(req);
    res.json({ series: db.prepare(`SELECT s.id, s.name, COUNT(*) AS books FROM book_series s JOIN book_series_entries e ON e.series_id = s.id
      GROUP BY s.id ORDER BY s.name COLLATE NOCASE`).all().map(s => {
        // entries: every book in series order, for the series shelves (one wood shelf per series).
        // covers: the first three with covers (kept for older callers).
        const entries = inLib(req, entriesOf.all(s.id)).filter(e => !ids || ids.has(e.id)).map(e => ({ id: e.id, title: e.title, position: e.position, hasCover: !!(e.cover_copy_id || e.cover_file), author: e.author || null }));
        const covers = entries.filter(e => e.hasCover).slice(0, 3).map(e => e.id);
        const authors = db.prepare(`SELECT DISTINCT p.id, p.name FROM book_series_entries e JOIN book_credits c ON c.book_id = e.book_id AND c.role = 'author' AND c.position = 0
          JOIN book_people p ON p.id = c.person_id WHERE e.series_id = ? LIMIT 3`).all(s.id);
        const v = kindOf.get(s.id);
        return { id: s.id, name: s.name, kind: v?.kind || 'series', parentId: v?.parent_id || null, books: libOf(req) != null || ids ? entries.length : s.books, coverBook: covers[0] || null, covers, entries, authors };
      }).filter(s => s.books > 0) });
  });
  app.get('/api/bookshelf/series/:id', requireAuth, (req, res) => {
    // A name set aside as a line or not a series has no books but keeps its page (an admin can take it back).
    const rule = SER.rules(db).get(req.params.id);
    const s = db.prepare('SELECT id, name FROM book_series WHERE id = ?').get(req.params.id) || (rule ? { id: rule.id, name: rule.display || rule.name } : null);
    if (!s) return res.status(404).json({ error: 'Series not found' });
    const books = inLib(req, db.prepare(`SELECT b.*, e.position FROM book_series_entries e JOIN books b ON b.id = e.book_id WHERE e.series_id = ? ORDER BY e.sort IS NULL, e.sort, COALESCE(b.first_published, b.year) IS NULL, COALESCE(b.first_published, b.year), b.sort_title`)
      .all(s.id)).map(b => ({ ...card(b), position: b.position }));
    // What the series is (series.js): a world lists the series inside it; a series names its world.
    res.json({ ...s, ...SER.view(db, s.id), books });
  });

  // Cover: cover.jpg beside the book when it belongs to it, else the EPUB's own cover image; resized to
  // 720 px tall JPEG once and kept in <data>/book-covers (re-made when the source file changes).
  app.get('/api/bookshelf/covers/:id', async (req, res) => {
    try {
      const b = db.prepare('SELECT cover_copy_id, cover_file FROM books WHERE id = ?').get(req.params.id);
      // A cover saved from a source (Hardcover, Open Library, Google Books) comes first.
      const fromSource = b?.cover_file && fs.existsSync(b.cover_file) ? b.cover_file : null;
      const c = fromSource ? { cover_path: fromSource, path: fromSource, mtime: fs.statSync(fromSource).mtimeMs, cover_entry: null }
        : b?.cover_copy_id && db.prepare('SELECT path, mtime, cover_path, cover_entry FROM book_copies WHERE id = ?').get(b.cover_copy_id);
      if (!c) return res.status(404).end();
      const source = c.cover_path || c.path;
      const key = crypto.createHash('sha1').update(`${source}|${c.cover_entry || ''}|${c.mtime || ''}`).digest('hex').slice(0, 16);
      const file = path.join(coverDir, `${req.params.id.replace(/[^\w-]/g, '')}-${key}.jpg`);
      if (!fs.existsSync(file)) {
        // cover.jpg beside the file, the EPUB's cover image, or a PDF's first page ("pdf:1", drawn by poppler).
        // An audiobook's own picture, in its first part (2026-12-05).
        const input = c.cover_path ? await fs.promises.readFile(c.cover_path) : c.cover_entry === 'pdf:1' ? await firstPageImage(c.path)
          : c.cover_entry === 'audio' ? await AUD.pictureOf(c.path) : await readZipEntry(c.path, c.cover_entry);
        if (!input) return res.status(404).end();
        const out = await sharp(input).rotate().resize({ height: 720, withoutEnlargement: true }).jpeg({ quality: 80, mozjpeg: true }).toBuffer();
        await fs.promises.mkdir(coverDir, { recursive: true });
        await fs.promises.writeFile(file, out);
      }
      // Asked again each time (an unchanged cover answers 304): a cover chosen by hand shows at once (2026-11-27).
      res.set('Cache-Control', 'private, no-cache');
      res.type('jpeg').sendFile(file);
    } catch (e) {
      logger.warn('books', 'Book cover failed', { id: req.params.id, error: e.message });
      res.status(404).end();
    }
  });

  // Audiobooks (2026-12-05): the folder, the last read, the ones to check; read again; attach, detach, dismiss.
  // Scheduled scans of both folders, like the comics libraries' auto-scan (scanSchedule.js, 2026-12-06).
  const schedule = require('./scanSchedule').createScanSchedule({ db, getSetting, scanner, audioScanner, afterScan: () => metadata.afterScan(), logger });
  if (deps.schedule !== false) schedule.start();
  app.get('/api/admin/bookshelf/audio', requireAdmin, (req, res) => {
    const root = getAudioRoot();
    res.json({ root, rootFound: fs.existsSync(root), scanning: audioScanner.isRunning(), last: audioScanner.last(), review: AUD.reviewList(db),
      every: schedule.hours('audiobooks_scan_interval_hours'), lastAt: getSetting('audiobooks_scanned_at') || null,
      count: db.prepare("SELECT COUNT(*) AS n FROM book_copies WHERE kind = 'audio'").get().n });
  });
  app.post('/api/admin/bookshelf/audio/scan', requireAdmin, (req, res) => {
    if (audioScanner.isRunning()) return res.json({ started: false, running: true });
    audioScanner.scan().then(r => { if (r && !r.error && !r.skipped) metadata.afterScan(); });
    res.json({ started: true, running: true });
  });
  const audioAct = fn => (req, res) => { try { res.json(fn(req)); } catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'That did not work. Please try again.' }); } };
  app.post('/api/admin/bookshelf/audio/:copyId/attach', requireAdmin, audioAct(req => AUD.attach(db, req.params.copyId, String(req.body?.bookId || ''))));
  app.post('/api/admin/bookshelf/audio/:copyId/detach', requireAdmin, audioAct(req => AUD.detach(db, req.params.copyId)));
  app.post('/api/admin/bookshelf/audio/:copyId/dismiss', requireAdmin, audioAct(req => ({ dismissed: AUD.dismissReview(db, req.params.copyId) })));

  // Scan: start one (it runs in the background; the page polls the report).
  app.post('/api/admin/bookshelf/scan', requireAdmin, (req, res) => {
    if (scanner.isRunning()) return res.json({ started: false, running: true });
    scanner.scan().then(async r => { await audioScanner.scan(); if (r && !r.error) metadata.afterScan(); });
    res.json({ started: true, running: true });
  });
  app.get('/api/admin/bookshelf/scan', requireAdmin, (req, res) => {
    const run = db.prepare('SELECT * FROM book_scan_runs ORDER BY id DESC LIMIT 1').get();
    const notes = run ? db.prepare('SELECT path, level, message FROM book_scan_notes WHERE run_id = ? ORDER BY level, path').all(run.id) : [];
    const byLevel = {}; for (const n of notes) (byLevel[n.level] ||= []).push(n);
    res.json({ running: scanner.isRunning(), root: getRoot(), rootFound: fs.existsSync(getRoot()), every: schedule.hours('books_scan_interval_hours'),
      run: run ? { id: run.id, startedAt: run.started_at, finishedAt: run.finished_at, error: run.error, stats: run.stats ? JSON.parse(run.stats) : null } : null,
      notes: byLevel });
  });

  return { scanner, metadata, club };
};
