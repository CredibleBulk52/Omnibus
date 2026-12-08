'use strict';
const { randomUUID } = require('crypto');
const path = require('path');
const fs = require('node:fs/promises');
const { createClients } = require('./downloadClients');
const { completedPath, importBook, sameBook, reviewDirectory } = require('./downloadImport');
const { bookIdFor, personIdFor } = require('./scanner');
const { isbn13, normalizePerson } = require('./standard');
const { norm } = require('./downloadClients');
const { resolveSetting } = require('./downloadSettings');
const { interpret, evaluateRelease, recommend, compareReleases } = require('./releaseMatcher');
const { wantedLanguage, languageName, OPTIONS: LANGUAGE_OPTIONS } = require('./releaseLanguage');

const { createDownloadCatalog } = require('./downloadCatalog');
const { registerMonitoring } = require('./downloadMonitoring');
const { createAudioBookBay } = require('./audiobookBay');
const { createDirect } = require('./downloadDirect');
const { importAudiobook } = require('./audioImport');

// Audiobooks (2026-12-06; claude/BOOKS_AUDIOBOOKS_PLAN.md stage 4): an audiobook is wanted as a request of its own,
// beside the ebook's, with the work's id and "~audio" (book.format 'audio', book.work the work's id). It is searched in
// Prowlarr's audiobook category, sent to each client's audiobook category, and filed into the audiobook folder
// (audioImport.js); "owned" means the library has an audio copy of the book.
const AUDIO = '~audio';
const isAudioId = id => String(id).endsWith(AUDIO);
const workOf = id => String(id).slice(0, isAudioId(id) ? -AUDIO.length : undefined);
const asAudio = book => (book.format === 'audio' ? book : { ...book, id: book.id + AUDIO, work: book.id, format: 'audio' });
const kindOf = book => (book?.format === 'audio' ? 'audio' : 'ebook');
const minute = 60000;
const api = '/api/book-downloads';
const editable = new Set(['wanted', 'review', 'setup', 'import-review','transfer-review','pick-release']);
function cache() {
  const rows = new Map();
  return {
    set(key, value) {
      rows.delete(key);
      rows.set(key, { value, until: Date.now() + 15 * minute });
      if (rows.size > 1000) rows.delete(rows.keys().next().value);
    },
    get(key) { const row = rows.get(key); return row && row.until > Date.now() ? row.value : null; }
  };
}

function registerBookDownloads({ app, db, access, logAccess = access, metadata, getSetting, qbtLogin, scanner, getRoot, logger = null,
  clients = createClients(getSetting, qbtLogin), resolvePath = (protocol, file, kind) => completedPath(protocol, file, process.env, getSetting, kind),
  getAudioRoot = () => null, audioScanner = null, requireAuth = null, mayDownload = () => false,
  abb = createAudioBookBay(getSetting), direct = createDirect({ db, getSetting }), startWorker = true,
  reviewRoot = path.join(path.dirname(process.env.DB_PATH || '/appdata/omnibus.db'),'ebook-import-review') }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS book_download_wanted (
      id TEXT PRIMARY KEY, book TEXT NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL DEFAULT '',
      release_id TEXT, release_title TEXT, protocol TEXT, token TEXT, client_id TEXT, completed TEXT,
      book_id TEXT, progress INTEGER DEFAULT 0, due INTEGER NOT NULL, updated INTEGER NOT NULL, submitted INTEGER
    );
    CREATE TABLE IF NOT EXISTS book_download_bad (
      wanted TEXT, release_id TEXT, PRIMARY KEY(wanted, release_id)
    );
    -- Releases a person rejected (2026-12-08, user: block a rejected file from being downloaded again): kept when the
    -- book leaves Wanted, and matched by release, by the file's checksum and by the same release name on any indexer.
    CREATE TABLE IF NOT EXISTS book_download_rejected (
      wanted TEXT, release_id TEXT, checksum TEXT, title_key TEXT, at INTEGER, PRIMARY KEY(wanted, release_id)
    );
    CREATE TABLE IF NOT EXISTS book_download_events (
      seq INTEGER PRIMARY KEY, wanted TEXT, title TEXT, status TEXT, message TEXT,
      at INTEGER, release_title TEXT, book_id TEXT
    );
    CREATE INDEX IF NOT EXISTS book_download_due ON book_download_wanted(status, due);
    CREATE INDEX IF NOT EXISTS book_catalog_isbn ON books(isbn);
  `);
  // Reconcile legacy AA transfers once so completed files import and incomplete requests find another source.
  if (!direct.enabled.includes('anna')) db.exec("UPDATE book_download_wanted SET status='tracking',due=0 WHERE protocol='anna' AND status IN ('unconfirmed','transfer-review')");
  // After an import: what the books pipeline did with it, followed until it is filed and written (2026-11-30, user:
  // "are we logging that so i can tell?"). followed: JSON of the steps already reported; follow_until: ms.
  const wcols = new Set(db.prepare('PRAGMA table_info(book_download_wanted)').all().map(c => c.name));
  for (const column of ['evidence','review_files','confirmed','cleanup_pending']) {
    if (!wcols.has(column)) db.exec('ALTER TABLE book_download_wanted ADD COLUMN '+column+' TEXT');
  }
  // The language wanted of this book alone (2026-12-02, releaseLanguage.js): a code or 'any'; empty: its follow's, else the default.
  if (!wcols.has('language')) db.exec('ALTER TABLE book_download_wanted ADD COLUMN language TEXT');
  if (!wcols.has('followed')) db.exec('ALTER TABLE book_download_wanted ADD COLUMN followed TEXT');
  if (!wcols.has('follow_until')) db.exec('ALTER TABLE book_download_wanted ADD COLUMN follow_until INTEGER');
  // Holding up over time (2026-12-01): searches since the last grab (the wait grows), when the progress last moved
  // (a stuck download is given up), and whether the client's job was removed after the import.
  if (!wcols.has('searches')) db.exec('ALTER TABLE book_download_wanted ADD COLUMN searches INTEGER NOT NULL DEFAULT 0');
  if (!wcols.has('progress_at')) db.exec('ALTER TABLE book_download_wanted ADD COLUMN progress_at INTEGER');
  // You pick (2026-12-06, user: "manual selection without it being automatically swept"): searched as usual, never
  // grabbed on its own; the releases wait in Releases.
  if (!wcols.has('manual_only')) db.exec('ALTER TABLE book_download_wanted ADD COLUMN manual_only INTEGER NOT NULL DEFAULT 0');
  if (!wcols.has('cleaned')) {
    db.exec('ALTER TABLE book_download_wanted ADD COLUMN cleaned INTEGER');
    // Books imported before clean-up existed stay in their clients: nothing is removed that was not asked for then.
    db.exec("UPDATE book_download_wanted SET cleaned = 1 WHERE status = 'imported'");
  }
  const catalog = createDownloadCatalog(db), releases = cache(), busy = new Set();
  const read = id => db.prepare('SELECT * FROM book_download_wanted WHERE id=?').get(id);
  // What the library has of a book, as an ebook or (kind 'audio') an audiobook.
  const ownedQueries = kind => ({
    byId: db.prepare(`SELECT c.book_id FROM book_copies c JOIN book_identifiers i ON i.book_id=c.book_id WHERE c.kind='${kind}' AND ((i.scheme='hardcover' AND i.value=?) OR (i.scheme='google' AND i.value=?) OR (i.scheme='isbn' AND i.value IN (SELECT value FROM json_each(?)))) LIMIT 1`),
    byAlias: db.prepare(`SELECT i.book_id FROM book_download_ids a
      JOIN book_identifiers i ON i.scheme=a.scheme AND i.value=a.value
      WHERE a.work=? AND EXISTS (SELECT 1 FROM book_copies c WHERE c.book_id=i.book_id AND c.kind='${kind}') LIMIT 1`),
    byIsbn: db.prepare(`SELECT b.id AS book_id FROM books b WHERE isbn IN (SELECT value FROM json_each(?))
      AND EXISTS (SELECT 1 FROM book_copies c WHERE c.book_id=b.id AND c.kind='${kind}') LIMIT 1`),
    byTitle: db.prepare(`SELECT b.id,b.title,b.subtitle,p.name,s.name AS series,e.position AS seriesIndex
      FROM book_credits a JOIN book_people p ON p.id=a.person_id JOIN books b ON b.id=a.book_id
      LEFT JOIN book_series_entries e ON e.book_id=b.id LEFT JOIN book_series s ON s.id=e.series_id
      WHERE a.role IN ('author','editor') AND b.id IN
        (SELECT book_id FROM book_credits WHERE person_id IN (SELECT value FROM json_each(?)) UNION SELECT ?)
        AND EXISTS (SELECT 1 FROM book_copies c WHERE c.book_id=b.id AND c.kind='${kind}') ORDER BY b.id`),
    imported: db.prepare(`SELECT w.book_id FROM book_download_wanted w
      JOIN book_copies c ON c.book_id=w.book_id AND c.kind='${kind}' WHERE w.id=? AND w.status='imported' LIMIT 1`),
  });
  const OWNED = { ebook: ownedQueries('ebook'), audio: ownedQueries('audio') };
  function owned(book) {
    const Q = OWNED[kindOf(book)], work = book.work || book.id;
    const imported = Q.imported.get(book.id);
    if (imported) return imported.book_id;
    const isbns = JSON.stringify(book.isbns || []);
    const byId = Q.byId.get(book.ids?.hardcover || '',book.ids?.google || '',isbns) || Q.byAlias.get(work)
      || (book.isbns?.length && Q.byIsbn.get(isbns));
    if (byId) return byId.book_id;
    if (!book.authors.length) return null;
    const people = book.authors.map(author => normalizePerson(author)?.name || author);
    const matches = new Map();
    for (const row of Q.byTitle.all(JSON.stringify(people.map(personIdFor)),bookIdFor(book.title,people[0]))) {
      if (row.subtitle && book.subtitle && norm(row.subtitle) !== norm(book.subtitle)) continue;
      if (!matches.has(row.id)) matches.set(row.id,{authors:new Set(),entries:[]});
      const match = matches.get(row.id);
      match.authors.add(row.name);
      match.entries.push(row);
    }
    for (const [id,match] of matches) {
      if (match.entries.every(row => sameBook(book,{...row,authors:[...match.authors]}))) return id;
    }
    return null;
  }
  const insertEvent = db.prepare('INSERT INTO book_download_events (wanted,title,status,message,at,release_title,book_id) VALUES (?,?,?,?,?,?,?)');
  // Every step also goes to the main log, so one search there shows a download's whole story.
  const event = { run: (wanted, title, status, message, at, release, bookId) => {
    insertEvent.run(wanted, title, status, message, at, release, bookId);
    logger?.info?.('books-download', `${title}: ${message}`, { status, ...(release ? { release } : {}), ...(bookId ? { book: bookId } : {}) });
  } };
  const add = db.transaction((book, origin = 'manual', name = 'Requested directly', releaseDate = book.date) => {
    const due = Math.max(Date.now(), Date.parse(releaseDate) || 0);
    const prior = read(book.id);
    if (prior?.status === 'imported' && !owned(book)) {
      db.prepare(`UPDATE book_download_wanted SET status='wanted',book=?,due=?,updated=?,message='',book_id=NULL,
        release_id=NULL,release_title=NULL,protocol=NULL,client_id=NULL,token=NULL,submitted=NULL,completed=NULL,
        progress=0,progress_at=NULL,searches=0,confirmed=NULL,evidence=NULL,review_files=NULL,cleanup_pending=NULL,
        cleaned=NULL,followed=NULL,follow_until=NULL WHERE id=?`).run(JSON.stringify(book),due,Date.now(),book.id);
      event.run(book.id,book.title,'wanted','Requested again after the library copy was removed.',Date.now(),null,null);
    }
    const inserted = db.prepare("INSERT OR IGNORE INTO book_download_wanted (id,book,status,due,updated) VALUES (?,?,'wanted',?,?)").run(book.id, JSON.stringify(book), due, Date.now());
    db.prepare('INSERT OR IGNORE INTO book_download_reasons VALUES (?,?,?)').run(book.id,origin,name);
    if (inserted.changes) event.run(book.id, book.title, 'wanted', 'Added to Wanted.', Date.now(), null, null);
  });
  const update = db.transaction((id, status, message, delay, fields = {}) => {
    const old = read(id);
    const values = { status, message, due: Date.now() + delay, updated: Date.now(), ...(status === 'tracking' && old?.status !== 'tracking' ? { searches: 0 } : {}), ...fields };
    db.prepare('UPDATE book_download_wanted SET ' + Object.keys(values).map(k => k + '=@' + k).join(',') + ' WHERE id=@id').run({ ...values, id });
    if (old && (status !== old.status || message !== old.message)) {
      event.run(id, JSON.parse(old.book).title, status, message, values.updated, fields.release_title ?? old.release_title, fields.book_id ?? old.book_id);
    }
  });
  const fault = (message, status = 409) => Object.assign(Error(message), { status });
  function bookOf(id) {
    const row = read(id);
    const work = row ? null : catalog.get(workOf(id));
    const book = row ? JSON.parse(row.book) : work && (isAudioId(id) ? asAudio(work) : work);
    if (!book) throw fault('Search again to refresh this title.', 404);
    return book;
  }
  function note(error, fallback) {
    if (error?.isAxiosError || error?.config || error?.code) return fallback;
    return error?.message || fallback;
  }
  // The language wanted for a book: its own, else that of a followed series or author it was wanted for, else the
  // default (Settings › Ebook downloads). → a code or 'any'.
  const defaultLanguage = () => wantedLanguage(resolveSetting('books_download_language', getSetting).value) || 'en';
  function languageFor(id) {
    const own = wantedLanguage(read(id)?.language);
    if (own) return own;
    let follow = null;
    try {
      follow = db.prepare(`SELECT f.language FROM book_download_reasons r JOIN book_download_follows f ON f.id=r.origin
        WHERE r.work=? AND f.language IS NOT NULL ORDER BY f.kind='series' DESC, f.name LIMIT 1`).get(id)?.language;
    } catch { /* no follows yet */ }
    return wantedLanguage(follow) || defaultLanguage();
  }
  // query: the person's own search words (Releases, 2026-12-06), for Prowlarr; releases whose title differs are shown, doubted.
  async function choices(book, browserSearch = null, includeTried = false, language = languageFor(book.id), query = null) {
    // Use the current catalog entry even for audiobook jobs queued before a metadata refresh.
    const work = book.work || workOf(book.id);
    const entry = catalog.get(work);
    book = { ...book, ...entry, id: book.id, work: book.work, format: book.format };
    const positions = { ...book.seriesPositions };
    const membership = db.prepare(`SELECT f.name,m.position,c.has_position FROM book_download_members m
      JOIN book_download_follows f ON f.id=m.follow
      LEFT JOIN book_download_member_choices c ON c.follow=m.follow AND c.work=m.work
      WHERE m.work=? AND f.kind='series'`).all(work);
    for (const { name, position, has_position } of membership) {
      const key = Object.keys(positions).find(s => norm(s) === norm(name)) || name;
      if (position != null) positions[key] = position;
      else if (has_position) delete positions[key];
    }
    book.seriesPositions = positions;
    const tried = new Set(db.prepare('SELECT release_id FROM book_download_bad WHERE wanted=?').all(book.id).map(r => r.release_id));
    // A rejected release stays out however it comes back: the same id, the same file, the same name elsewhere.
    const rejected = db.prepare('SELECT release_id, checksum, title_key FROM book_download_rejected WHERE wanted=?').all(book.id);
    const rejIds = new Set(rejected.map(r => r.release_id)), rejSums = new Set(rejected.map(r => r.checksum).filter(Boolean)), rejTitles = new Set(rejected.map(r => r.title_key).filter(Boolean));
    const bad = { has: id => tried.has(id) || rejIds.has(id) };
    const blocked = r => bad.has(r.id) || (!!r.hash && rejSums.has(r.hash)) || (!!r.title && rejTitles.has(norm(r.title)));
    const peers = db.prepare(`SELECT DISTINCT json_extract(w.book,'$.title') AS title FROM book_download_members m
      JOIN book_download_members sibling ON sibling.follow=m.follow AND sibling.work<>m.work
      JOIN book_download_works w ON w.id=sibling.work WHERE m.work=?
      UNION SELECT b.title FROM books b JOIN book_credits c ON c.book_id=b.id
        WHERE c.role='author' AND c.person_id IN (SELECT value FROM json_each(?))`).all(work,JSON.stringify((book.authors || []).map(personIdFor))).map(r => r.title);
    const context = interpret(book, peers);
    const evaluate = row => evaluateRelease(row,context,language);
    const sources = kindOf(book) === 'audio' ? [] : [...direct.enabled];   // the direct sources have ebooks only
    if (kindOf(book) === 'audio' && abb.enabled) sources.push('AudioBookBay');
    if (!sources.length || clients.configured?.() !== false) sources.unshift('Prowlarr');
    const results = await Promise.allSettled(sources.map(s => s === 'Prowlarr' ? clients.search(book, {query, eligible:r => !blocked(r) && evaluate(r).confident}) : s === 'AudioBookBay' ? abb.search(book,query) : direct.search(s,book,query)));
    const errors = results.flatMap((r,i) => r.status === 'rejected' ? [sources[i]+': '+note(r.reason,'Search unavailable.')] : []);
    // Every source's releases are judged against the language wanted: one in another language is never picked on its own.
    const found = results.flatMap(r => r.status === 'fulfilled' ? r.value : []);
    if (direct.memberDownloads) {
      const indexed = new Set(found.filter(r => r.protocol === 'anna').map(r => r.hash));
      for (const release of found.filter(r => r.protocol === 'libgen')) {
        if (!/^[a-f0-9]{32}$/.test(release.hash) || indexed.has(release.hash)) continue;
        indexed.add(release.hash);
        found.push({...release, id:'anna-'+release.hash, protocol:'anna', listingUrl:direct.archiveRecord?.('anna-'+release.hash), indexer:'Anna’s Archive (LibGen record)'});
      }
    }
    const initial = found.map(evaluate);
    if (abb.inspect && !initial.some(r => r.confident && !blocked(r))) {
      const inspectable = initial.filter(r => r.provider === 'audiobookbay' && !r.format && !r.otherLanguage && !blocked(r)
        && ['title','corroborated'].includes(r.titleEvidence) && r.decision === 'review')
        .sort((a,b) => compareReleases(a,b,false)).slice(0,2);
      await Promise.all(inspectable.map(async candidate => {
        const original = found.find(r => r.id === candidate.id);
        try {
          const format = await abb.inspect(original);
          if (!format) return;
          const doubts = original.doubts.filter(d => d !== 'audio format not reported'
            && !(d === 'seeders not reported' && original.reportedLanguages && original.titleEvidence === 'corroborated'));
          Object.assign(original,{format,doubts,confident:!doubts.length,why:[...original.why,format.toUpperCase()+' on source detail page']});
        } catch { /* Keep the original result available for review. */ }
      }));
    }
    const rows = found.map(evaluate)
      .sort((a,b) => compareReleases(a,b,direct.memberDownloads));
    if (!rows.length && errors.length && !browserSearch) throw Error(errors.join(' '));
    for (const row of rows) releases.set(book.id + '/' + row.id, row);
    const choices = rows.filter(r => !blocked(r));
    if (includeTried) choices.push(...rows.filter(r => blocked(r)).map(r => ({...r,previouslyTried:true})));
    const best = recommend(choices);
    if (best) best.recommended = true;
    choices.warnings = errors; choices.language = language;
    return choices;
  }
  // No release yet: search again in 6 hours for the first day, then daily for a week, then weekly (2026-12-01; a long
  // Wanted list from Fill missing no longer asks the indexers four times a day for ever).
  function nextSearch(row) {
    const n = (row.searches || 0) + 1;
    return n <= 4 ? [360 * minute, 'in six hours', n] : n <= 11 ? [1440 * minute, 'tomorrow', n] : [7 * 1440 * minute, 'in a week', n];
  }
  const STALL = { torrent: 24, usenet: 6 };   // hours without progress while the client is working on it
  const CLIENT = { usenet: 'SABnzbd', torrent: 'qBittorrent' };
  // A release that will not do (stuck, or not the book): never tried again for this book, its job and files out of the
  // client, and the next release looked for at once.
  async function giveUp(row, why) {
    let removed = false;
    try { removed = await clients.remove(row); } catch {
      return update(row.id,'unconfirmed',why+' Could not confirm client cleanup. Checking this job again before trying another release.',15*minute,{cleanup_pending:why});
    }
    db.transaction(() => {
      db.prepare('INSERT OR IGNORE INTO book_download_bad VALUES (?,?)').run(row.id, row.release_id);
      const manual = JSON.parse(row.evidence)?.selection === 'manual';
      const next = manual ? 'Choose another release.' : 'Looking for another release.';
      update(row.id, manual ? 'pick-release' : 'wanted', `${why}${removed ? ` Removed the job from ${CLIENT[row.protocol]}.` : ''} ${next}`, 0, { progress: 0, progress_at: null, searches: 0, cleanup_pending:null });
    })();
  }
  const prepare = (protocol, kind = 'ebook') => direct.handles(protocol) ? Promise.resolve() : clients.prepare(protocol, kind);
  async function grab(book, release, ready = false) {
    try { if (!ready) await prepare(release.protocol, kindOf(book)); }
    catch (e) { return update(book.id, 'setup', note(e, 'Check the download client connection and books category.'), 15 * minute); }
    if (release.provider === 'audiobookbay') {
      try { release = { ...release, url: await abb.resolve(release) }; }
      catch (e) {
        return update(book.id, ready ? 'wanted' : 'pick-release',
          'AudioBookBay: ' + note(e, 'Could not resolve this torrent.') + (ready ? ' Will retry in 15 minutes.' : ' Choose another release.'), ready ? 15 * minute : 0);
      }
    }
    const token = 'omnibus-book-' + randomUUID();
    const inLibrary = owned(book);
    if (inLibrary) return update(book.id, 'imported', 'Already in your library.', 0, { book_id: inLibrary, cleaned:1 });
    // Check again after the asynchronous search/connection check. Reserving this job below is synchronous.
    const others = db.prepare("SELECT book,release_id,evidence FROM book_download_wanted WHERE id<>? AND status IN ('tracking','unconfirmed','importing','import-review','transfer-review')").all(book.id);
    for (const other of others) {
      const activeBook = JSON.parse(other.book);
      if (kindOf(activeBook) !== kindOf(book)) continue;   // the ebook and the audiobook of a book are two requests
      if (other.release_id === release.id || (release.hash && release.hash === JSON.parse(other.evidence)?.checksum)) {
        return update(book.id,'wanted','Another request is already acquiring this release.',15*minute);
      }
      if (activeBook.ids?.hardcover && book.ids?.hardcover && activeBook.ids.hardcover !== book.ids.hardcover) continue;
      if (activeBook.subtitle && book.subtitle && norm(activeBook.subtitle) !== norm(book.subtitle)) continue;
      const positions = Object.entries(activeBook.seriesPositions || {});
      if (!positions.some(([name,pos]) => book.seriesPositions?.[name] != null && Number(book.seriesPositions[name]) !== Number(pos))
        && sameBook(book,activeBook)) return update(book.id,'wanted','Another request is already acquiring this book.',15*minute);
    }
    const evidence = JSON.stringify({selection:ready ? 'automatic' : 'manual', source:release.indexer || release.protocol,
      decision:release.decision, why:release.why, doubts:release.doubts, format:release.format || null, confident:!!release.confident, checksum:release.hash || null});
    // Save the unique client marker before the external request. A timeout or restart reconciles this attempt.
    update(book.id, 'tracking', 'Waiting for the download client.', 15000, { token, submitted: Date.now(), release_id: release.id,
      release_title: release.title, protocol: release.protocol, client_id: null, completed: null, progress: 0,
      evidence, confirmed:null, review_files:null, cleaned:null, progress_at:null });
    try {
      const clientId = await (direct.handles(release.protocol) ? direct : clients).submit(release, token);
      update(book.id, 'tracking', release.protocol === 'anna' ? 'Queued at Anna’s Archive.' : 'Sent to the download client.',
        release.protocol === 'anna' ? 0 : 15000, { client_id: clientId || null });
    } catch { update(book.id, 'tracking', 'Checking whether the client received this release.', 15000); }
  }
  async function run(row) {
    const book = JSON.parse(row.book);
    if (row.status === 'wanted' || row.status === 'review') {
      const present = owned(book);
      if (present) return update(row.id, 'imported', 'Already in your library.', 0, { book_id: present, cleaned:1 });
      const published = Date.parse(book.date);
      if (published > Date.now()) return update(row.id,'wanted','Scheduled for publication on '+book.date+'.',published-Date.now());
      let list;
      try { list = await choices(book); }
      catch (e) { return update(row.id, 'wanted', note(e, 'Prowlarr search failed. Will retry in 15 minutes.'), 15 * minute); }
      if (row.manual_only) {
        const [wait, when, searches] = nextSearch(row), n = list.length;
        return update(row.id, n ? 'review' : 'wanted', n ? `${n} ${n === 1 ? 'release' : 'releases'} found. You pick: choose one in Releases. Searching again ${when}.`
          : `No matching release yet. You pick when one turns up. Checking again ${when}.`, wait, { searches });
      }
      const unavailable = new Set();
      let setupMessage;
      for (const release of list) {
        if (!release.confident || unavailable.has(release.protocol)) continue;
        try { await prepare(release.protocol, kindOf(book)); }
        catch (e) {
          unavailable.add(release.protocol);
          setupMessage = note(e, 'Check the ebook client connection and category.');
          continue;
        }
        return grab(book, release, true);
      }
      if (setupMessage) return update(row.id, 'setup', setupMessage, 0);
      const [wait, when, searches] = nextSearch(row);
      // Torrents held back only for their seeders (fewer than 5, or none reported): said plainly (2026-12-02).
      const seedsOnly = list.length > 0 && list.every(r => !r.confident) && list.some(r => r.doubts?.length && r.doubts.every(d => /seeder/.test(d)));
      // Held back only for their language (2026-12-02): said plainly, with the languages found.
      const others = [...new Set(list.filter(r => r.otherLanguage && r.doubts.length === 1).map(r => r.languageName).filter(Boolean))];
      return update(row.id, list.length ? 'review' : 'wanted', seedsOnly ? `Only torrents with few seeders so far. Choose one in Releases, or wait. Searching again ${when}.`
        : others.length ? `Only ${others.join(', ')} releases so far; ${languageName(list.language)} is wanted. Choose one in Releases, or wait. Searching again ${when}.`
        : list.length ? `Choose a release to confirm the match. Searching again ${when}.` : `No matching release yet. Checking again ${when}.`, wait, { searches });
    }
    if (row.status === 'tracking' || row.status === 'unconfirmed') {
      let transfer;
      try { transfer = await (direct.handles(row.protocol) ? direct : clients).poll(row); }
      catch { return update(row.id, 'tracking', 'Cannot reach the download client. Will retry.', minute); }
      if (row.cleanup_pending) {
        if (!transfer || (!transfer.file && transfer.active && transfer.progress === row.progress)) return giveUp(row,row.cleanup_pending);
        db.prepare('UPDATE book_download_wanted SET cleanup_pending=NULL WHERE id=?').run(row.id);
      }
      if (!transfer) {
        const late = Date.now() - row.submitted > 10 * minute;
        return update(row.id, late ? 'unconfirmed' : 'tracking', late ? 'No matching client job. Check the client before choosing a new release.' : 'Waiting for the client to report this job.', minute);
      }
      if (transfer.blocked) return update(row.id,'transfer-review',transfer.error,0);
      if (transfer.failed) {
        if (JSON.parse(row.evidence)?.selection === 'manual') {
          if (direct.handles(row.protocol)) return update(row.id,'transfer-review',transfer.error || 'Retry the selected release or choose another.',0);
          db.prepare('INSERT OR IGNORE INTO book_download_bad VALUES (?,?)').run(row.id,row.release_id);
          return update(row.id,'pick-release','The selected release failed in the client. Choose another release.',0);
        }
        db.transaction(() => {
          db.prepare('INSERT OR IGNORE INTO book_download_bad VALUES (?,?)').run(row.id, row.release_id);
          update(row.id, 'wanted', (transfer.error || 'Download failed.') + ' Looking for another release.', 0);
        })();
        if (direct.handles(row.protocol)) await direct.discard(row.token);
        return;
      }
      if (!transfer.file) {
        // The clock runs only while the client is working on it and nothing moves (queued or paused jobs wait).
        const progress = transfer.progress || 0, moved = progress !== (row.progress || 0) || !row.progress_at || !transfer.active;
        const since = moved ? Date.now() : row.progress_at, hours = STALL[row.protocol];
        if (hours && !direct.handles(row.protocol) && Date.now() - since >= hours * 60 * minute) return giveUp({ ...row, client_id: transfer.id || row.client_id }, `No progress for ${hours} hours.`);
        // (downloaded and the client unpacking it: looked at again sooner, to import it as soon as it is ready)
        return update(row.id, 'tracking', transfer.message || 'Downloading', transfer.post ? 5000 : 15000, { progress, progress_at: since, client_id: transfer.id || row.client_id });
      }
      update(row.id, 'importing', kindOf(book) === 'audio' ? 'Checking the downloaded audiobook.' : 'Verifying the downloaded ebook.', 0, { completed: transfer.file, progress: 100 });
      row = read(row.id);
    }
    if (row.status === 'importing' && kindOf(book) === 'audio') return importAudio(row, book);
    if (row.status === 'importing') {
      try {
        const present = owned(book);
        if (present) {
          update(row.id,'imported','Already in your library. Skipped a second import.',0,{ book_id:present, cleaned:null, review_files:null, confirmed:null });
          await clearReview(row.id);
          return;
        }
        const reviewDir = reviewDirectory(reviewRoot,row.id);
        const file = row.confirmed ? path.join(reviewDir,row.confirmed) :
          direct.handles(row.protocol) ? row.completed : await resolvePath(row.protocol, row.completed);
        // A release Omnibus picked on its own must also be in the language wanted, by the file's own word; a release a
        // person picked, or a file a person confirmed, is that person's choice.
        const evidence = JSON.parse(row.evidence);
        const id = await importBook({ book, completed: file, scanner, getRoot, db, evidence,
          confirmed:row.confirmed, reviewDir, language: evidence?.selection === 'automatic' && !row.confirmed ? languageFor(row.id) : null });
        db.transaction(() => {
          const put = db.prepare('INSERT OR IGNORE INTO book_identifiers (book_id,scheme,value) VALUES (?,?,?)');
          for (const [scheme,value] of Object.entries(book.ids || {})) put.run(id,scheme,value);
          update(row.id, 'imported', 'Imported into your library.', 0, { book_id: id, followed: '{}', follow_until: Date.now() + 7 * 1440 * minute, review_files:null, confirmed:null });
        })();
      } catch (e) {
        // The wrong language, by the file's own metadata: the release is given up and the next one tried (the client's
        // job and files go, as for a stuck download). Other sources' transfers wait for a person instead.
        if (e.language && !direct.handles(row.protocol)) return giveUp(row, e.message);
        // Metadata alone cannot prove that a completed file should be removed from the client.
        return update(row.id, 'import-review', note(e, 'Check the completed books mount and file permissions, then retry the import.'), 0,
          e.options?.length ? {review_files:JSON.stringify(e.options), confirmed:null} : {});
      }
      await clearReview(row.id);
      if (direct.handles(row.protocol)) await direct.discard(row.token);
      // Handed to the books pipeline: lookup, one AI review, writing, renaming and filing.
      let handoff = 'nothing';
      try { handoff = metadata.afterScan() || 'started'; }
      catch (e) { logger?.warn?.('books-download', `${book.title}: could not start the lookup`, { error: e.message }); }
      update(row.id, 'imported', handoff === 'queued' ? 'Imported. The lookup waits for the current metadata run to finish.'
        : handoff === 'nothing' ? 'Imported. Automatic lookup is off: look it up from Manage library or its metadata page.' : 'Imported. Looking it up now.', 0);
    }
  }
  // An audiobook: copied into the audiobook folder, which is then read again; attached to the book when the library
  // has its ebook (audioImport.js).
  async function importAudio(row, book) {
    let filed, id;
    try {
      const present = owned(book);
      if (present) return update(row.id,'imported','Already in your library. Skipped a second import.',0,{ book_id:present, cleaned:null });
      const file = await resolvePath(row.protocol, row.completed, 'audio');
      const automatic = JSON.parse(row.evidence)?.selection === 'automatic';
      filed = await importAudiobook({ book, language: automatic ? languageFor(row.id) : null, completed: file, getAudioRoot, db, libraryBookId: owned({ ...book, id: book.work, format: undefined }), logger });
      await audioScanner?.scan();
      id = db.prepare('SELECT book_id FROM book_copies WHERE id=?').get(filed.copyId)?.book_id;
      if (!id) throw Object.assign(Error('Filed in the audiobook folder, but reading the folder did not find it. Read the audiobook folder from Manage library.'), { review: true });
    } catch (e) {
      if (e.reject) return giveUp(row, e.message);
      return update(row.id, 'import-review', note(e, 'Check the completed audiobook folder and its permissions, then retry the import.'), 0);
    }
    db.transaction(() => {
      const put = db.prepare('INSERT OR IGNORE INTO book_identifiers (book_id,scheme,value) VALUES (?,?,?)');
      for (const [scheme,value] of Object.entries(book.ids || {})) put.run(id,scheme,value);
      let rel = filed.folder; try { rel = path.relative(getAudioRoot(), filed.folder); } catch { /* as is */ }
      update(row.id, 'imported', `Imported into the audiobook folder as ${rel} (${filed.parts} ${filed.parts === 1 ? 'file' : 'files'}).`, 0, { book_id: id, followed: '{}', follow_until: 0 });
    })();
  }
  async function clearReview(id) {
    try { await fs.rm(reviewDirectory(reviewRoot,id),{recursive:true,force:true}); }
    catch (error) { logger?.warn?.('books-download','Could not remove retained review copies.',{id,error:error.message}); }
  }
  // What happened to imported books since the last check (see followed above). Each step is reported once.
  const bookState = db.prepare('SELECT title, metadata_status, looked_up_at, ai_enriched_at, written_at FROM books WHERE id = ?');
  const firstCopy = db.prepare("SELECT path FROM book_copies WHERE book_id = ? ORDER BY kind = 'audio', format LIMIT 1");
  const lastAnswer = db.prepare("SELECT status, applied FROM book_ai_answers WHERE book_id = ? AND status <> 'reset' ORDER BY id DESC LIMIT 1");
  function followUp() {
    const rows = db.prepare("SELECT * FROM book_download_wanted WHERE status='imported' AND book_id IS NOT NULL AND follow_until > ? AND id NOT LIKE '%~audio'").all(Date.now());
    for (const row of rows) {
      const seen = (() => { try { return JSON.parse(row.followed || '{}'); } catch { return {}; } })();
      const b = bookState.get(row.book_id);
      if (!b) { db.prepare('UPDATE book_download_wanted SET follow_until=0 WHERE id=?').run(row.id); continue; }
      const steps = [];
      if (!seen.lookup && b.looked_up_at) {
        seen.lookup = b.metadata_status;
        steps.push(['settled', 'edited'].includes(b.metadata_status) ? 'Looked up: matched.'
          : b.metadata_status === 'review' ? 'Looked up: only possible matches. Waiting for your pick in Metadata review; it is renamed and filed after that.'
          : 'Looked up: no match found. Waiting in Metadata review; it is renamed and filed once it has a record.');
      } else if (seen.lookup && seen.lookup !== b.metadata_status && ['settled', 'edited'].includes(b.metadata_status)) {
        seen.lookup = b.metadata_status; steps.push('Record settled.');
      }
      if (!seen.ai && b.ai_enriched_at) {
        const a = lastAnswer.get(row.book_id) || {};
        let applied = []; try { applied = JSON.parse(a.applied || '[]'); } catch { /* none */ }
        seen.ai = a.status || 'done';
        steps.push(a.status === 'failed' ? 'AI review failed: review it again from its metadata page.'
          : applied.length ? `Reviewed by the AI: ${applied.join(', ')}.` : 'Reviewed by the AI: nothing to change.');
      }
      const where = firstCopy.get(row.book_id)?.path;
      let rel = where; try { rel = path.relative(getRoot(), where); } catch { /* as is */ }
      if (where && !seen.filed && !/^Imports[\\/]/.test(rel)) { seen.filed = rel; steps.push(`Renamed and filed as ${rel}.`); }
      if (!seen.written && b.written_at && Date.parse(b.written_at.replace(' ', 'T') + 'Z') >= (row.submitted || 0) - minute) { seen.written = true; steps.push('Metadata written into the files.'); }
      if (!steps.length) continue;
      const done = seen.filed && seen.written;
      for (const message of steps) update(row.id, 'imported', message, 0, { followed: JSON.stringify(seen), ...(done ? { follow_until: 0 } : {}) });
    }
  }
  // After an import, the client's job goes with its files (2026-12-01, user; Settings › Ebook downloads can turn it off):
  // SABnzbd's at once, a torrent once qBittorrent has stopped it at its seeding limit (checked hourly until then).
  async function tidy() {
    if (resolveSetting('books_client_cleanup', getSetting).value === 'off') return;
    const rows = db.prepare("SELECT * FROM book_download_wanted WHERE status='imported' AND cleaned IS NULL AND token IS NOT NULL AND protocol IN ('usenet','torrent') AND due<=? ORDER BY due LIMIT 5").all(Date.now());
    for (const row of rows) {
      let result;
      try { result = await clients.cleanup(row); }
      catch (e) { db.prepare('UPDATE book_download_wanted SET due=? WHERE id=?').run(Date.now() + 60 * minute, row.id); logger?.warn?.('books-download', `${JSON.parse(row.book).title}: could not clean up ${CLIENT[row.protocol]}`, { error: e.message }); continue; }
      if (result === 'seeding') { db.prepare('UPDATE book_download_wanted SET due=? WHERE id=?').run(Date.now() + 60 * minute, row.id); continue; }
      if (result === 'removed') update(row.id, 'imported', `Confirmed job removal from ${CLIENT[row.protocol]}.`, 0, { cleaned: 1 });
      else db.prepare('UPDATE book_download_wanted SET cleaned=1 WHERE id=?').run(row.id);
    }
  }
  let ticking = false, nextCleanup = 0;
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      if (Date.now() >= nextCleanup) {
        nextCleanup = Date.now() + 3600000;
        await direct.reap();
      }
      const rows = db.prepare("SELECT id FROM book_download_wanted WHERE status IN ('wanted','review','tracking','unconfirmed','importing') AND due<=? ORDER BY due LIMIT 20").all(Date.now());
      for (const { id } of rows) {
        if (busy.has(id)) continue;
        busy.add(id);
        try {
          const row = read(id);
          if (row && row.due <= Date.now()) await run(row);
        } catch (e) {
          logger?.warn?.('books-download', 'A download step failed unexpectedly', { id, error: e?.message });
          const row = read(id);
          if (row && row.status !== 'imported') update(id, row.token && row.status === 'tracking' ? 'unconfirmed' : 'review', 'An unexpected error interrupted this request. Check the job and try again.', 15*minute);
        }
        finally { busy.delete(id); }
      }
      try { followUp(); } catch (e) { logger?.warn?.('books-download', 'Following imported books failed', { error: e.message }); }
      try { await tidy(); } catch (e) { logger?.warn?.('books-download', 'Clean-up in the download clients failed', { error: e.message }); }
    } finally { ticking = false; }
  }
  if (startWorker) setInterval(() => tick().catch(() => {}), 15000).unref();
  const handle = fn => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) { res.status(e.status >= 400 && e.status < 600 ? e.status : 502).json({ error: note(e, 'The provider could not complete this request. Check Connections in Settings.') }); }
  };
  const monitor = registerMonitoring({ app,access,db,handle,fault,source:metadata.lookup.sources.hardcover,catalog,owned,add,startWorker,defaultLanguage,asAudio });
  // Find a book (2026-11-30, user: an advanced search). q alone: Hardcover and Google, as before. More options:
  // title, author, isbn, series (that series' books in order), publisher, yearFrom/yearTo, language, hideOwned, hideWanted.
  // Hardcover's search has no publisher or language, so those filters apply where a source states them.
  const FIND = ['q', 'title', 'author', 'isbn', 'series', 'publisher', 'yearFrom', 'yearTo', 'language'];
  const quote = v => '"' + String(v).replace(/"/g, '') + '"';
  const yearOf = b => Number(String(b.year || '').slice(0, 4)) || null;
  app.get(api + '/find', access, handle(async req => {
    const p = Object.fromEntries(FIND.map(k => [k, String(req.query[k] || '').trim()]));
    if (FIND.some(k => p[k].length > 200)) throw fault('Each field takes up to 200 characters.', 400);
    const hideOwned = req.query.hideOwned === '1', hideWanted = req.query.hideWanted === '1';
    const words = p.q || p.title;
    if ([words, p.author, p.isbn, p.series, p.publisher].every(v => v.length < 2)) throw fault('Enter a title, author, ISBN, series or publisher (2 characters or more).', 400);
    const from = Number(p.yearFrom) || null, to = Number(p.yearTo) || null;
    if ((p.yearFrom && !from) || (p.yearTo && !to)) throw fault('Years are numbers, like 1977.', 400);
    const { hardcover, google } = metadata.lookup.sources;
    const isbn = p.isbn ? isbn13(p.isbn) : /^[\dXx\s-]+$/.test(words) && isbn13(words);
    if (p.isbn && !isbn) throw fault('That is not a valid ISBN.', 400);
    const requests = [], position = new Map();
    let seriesName = null;
    if (isbn) {
      requests.push(['hardcover', async () => [await hardcover.byIsbn(isbn)].filter(Boolean)]);
      if (google) requests.push(['google', () => google.discover(null, isbn)]);
    }
    if (p.series) requests.push(['hardcover', async () => {
      const groups = await hardcover.findGroups('series', p.series);
      const best = groups.find(g => norm(g.name) === norm(p.series)) || groups[0];
      if (!best) return [];
      seriesName = best.name;
      const hits = await hardcover.groupBooks('series', best.id);
      for (const h of hits) if (h.position != null) position.set('hardcover/' + h.sourceId, Number(h.position));
      return hits;
    }]);
    if (!isbn && (words || p.author || p.publisher)) {
      requests.push(['hardcover', async () => hardcover.search({ title: words, author: p.author, limit: 30 })]);
      if (google) {
        const g = p.title || p.author || p.publisher
          ? [p.q, p.title && 'intitle:' + quote(p.title), p.author && 'inauthor:' + quote(p.author), p.publisher && 'inpublisher:' + quote(p.publisher)].filter(Boolean).join(' ')
          : p.q;
        requests.push(['google', () => google.discover(g)]);
      }
    }
    const answers = await Promise.allSettled(requests.map(([,find]) => find()));
    const errors = [], matches = new Map();
    for (const [i,r] of answers.entries()) {
      const provider = requests[i][0];
      if (r.status === 'rejected' || r.value?.[0]?.error) {
        errors.push(provider + ': ' + (r.status === 'rejected' ? note(r.reason,'Search unavailable.') : r.value[0].error));
        continue;
      }
      for (const hit of r.value) {
        const book = catalog.record(provider,hit);
        if (!book) continue;
        const at = position.get(provider + '/' + hit.sourceId);
        const prev = matches.get(book.id);
        const wantedNow = id => !!db.prepare("SELECT 1 FROM book_download_wanted WHERE id=? AND status<>'imported'").get(id);
        matches.set(book.id, { ...book, owned:owned(book), wanted:wantedNow(book.id), ownedAudio:owned(asAudio(book)), wantedAudio:wantedNow(book.id + AUDIO), ...(at != null || prev?.position != null ? { position: at ?? prev.position, series: seriesName } : {}) });
      }
    }
    if (requests.length && errors.length === requests.length) throw fault(errors.join(' '),502);
    // Filters: a book is left out only when it states something else (unknown values stay).
    const has = (a, b) => norm(a).includes(norm(b));
    let books = [...matches.values()].filter(b =>
      (!p.author || b.authors.some(a => has(a, p.author) || has(p.author, a)))
      && (!p.publisher || !b.publisher || has(b.publisher, p.publisher))
      && (!from || !yearOf(b) || yearOf(b) >= from) && (!to || !yearOf(b) || yearOf(b) <= to)
      && (!p.language || !b.language || b.language === p.language.slice(0, 2).toLowerCase())
      && (!hideOwned || !b.owned) && (!hideWanted || !b.wanted));
    // A series in its order; otherwise the closest titles first.
    const t = norm(words);
    const rank = b => (t && norm(b.title) === t ? 0 : t && norm(b.title).startsWith(t) ? 1 : 2);
    books = books.sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity) || rank(a) - rank(b));
    return req.query.details === '1' ? { books, warnings:errors, series: seriesName } : books;
  }));
  app.get(api, access, handle(req => {
    const scope = req.query.current === '1' ? "WHERE status <> 'imported' OR id IN (SELECT id FROM book_download_wanted WHERE status='imported' ORDER BY updated DESC LIMIT 5)" : '';
    return db.prepare(`SELECT id,book,status,message,release_title,release_id,protocol,progress,book_id,updated,due,evidence,review_files,token,language,manual_only,
      (SELECT json_group_array(name) FROM (SELECT name FROM book_download_reasons WHERE work=w.id ORDER BY name)) AS reasons
      FROM book_download_wanted w ${scope} ORDER BY updated DESC`).all().map(({token,language,manual_only,...row}) => ({
        ...row, manual: !!manual_only, book:JSON.parse(row.book), language:{ own: wantedLanguage(language), wanted: row.status === 'imported' ? null : languageFor(row.id) }, reasons:JSON.parse(row.reasons), evidence:JSON.parse(row.evidence), review_files:JSON.parse(row.review_files) || [],
      ...(row.protocol === 'anna' && row.status === 'tracking' ? {transfer:direct.snapshot?.(token)} : {}),
      ...(row.protocol === 'anna' && row.status === 'transfer-review' ? {archiveRecord:direct.archiveRecord?.(row.release_id)} : {})
      }));
  }));
  // Live progress for the Downloads page (2026-12-03; user: smooth, like comics): the clients asked now for each job they
  // are downloading (SABnzbd and qBittorrent; direct transfers report their own). Nothing is written: the worker keeps
  // the record. → [{ id, progress, message, post, speed, eta }]
  app.get(api + '/live', access, handle(async () => {
    const rows = db.prepare("SELECT id,protocol,client_id,token,progress FROM book_download_wanted WHERE status='tracking' AND protocol IN ('usenet','torrent')").all();
    const out = await Promise.all(rows.map(async row => {
      try {
        const t = await clients.poll(row);
        if (!t) return null;
        if (t.file) return { id: row.id, progress: 100, post: true, message: 'Downloaded' };
        if (t.failed) return null;
        return { id: row.id, progress: Math.min(100, Math.max(0, Number(t.progress) || 0)), message: t.message || null, post: !!t.post, speed: t.speed ?? null, eta: t.eta ?? null };
      } catch { return null; }
    }));
    return out.filter(Boolean);
  }));
  app.get(api + '/languages', access, handle(() => ({ default: defaultLanguage(), options: LANGUAGE_OPTIONS })));
  app.get(api + '/activity', logAccess, handle(() => db.prepare('SELECT * FROM book_download_events ORDER BY seq DESC LIMIT 200').all()));
  app.get(api + '/:id/releases', access, handle(async req => {
    const book = bookOf(req.params.id);
    const browserSearch = req.query.details === '1' && direct.archiveSearch?.(book);
    // language: look under another language than the book's own (the Releases filter); 'any' shows every release unjudged.
    const asked = wantedLanguage(req.query.language);
    const query = typeof req.query.q === 'string' && req.query.q.trim().length >= 2 ? req.query.q.trim().slice(0, 200) : null;
    const list = await choices(book,browserSearch,req.query.details === '1',asked || languageFor(book.id),query);
    const rows = list.map(({url,hash,...release}) => release);
    return req.query.details === '1' ? { rows,warnings:list.warnings,...(browserSearch ? {browserSearch} : {}),
      language:{ wanted:list.language, own:wantedLanguage(read(book.id)?.language), default:defaultLanguage(), options:LANGUAGE_OPTIONS } } : rows;
  }));
  // Not this one (2026-12-06): a release set aside for this book is never picked on its own and shows under Hidden;
  // DELETE puts it back. The same list as a release that failed or was rejected.
  app.post(api + '/:id/releases/:release/aside', access, handle(req => {
    db.prepare('INSERT OR IGNORE INTO book_download_bad VALUES (?,?)').run(String(req.params.id), String(req.params.release).slice(0, 200));
    return { ok: true };
  }));
  app.delete(api + '/:id/releases/:release/aside', access, handle(req => {
    const wanted = String(req.params.id), id = String(req.params.release), seen = releases.get(wanted + '/' + id);
    db.prepare('DELETE FROM book_download_bad WHERE wanted=? AND release_id=?').run(wanted, id);
    // Put back also lifts a rejection that kept this one out (by its id, or the same name or file).
    db.prepare('DELETE FROM book_download_rejected WHERE wanted=? AND (release_id=? OR title_key=? OR checksum=?)').run(wanted, id, seen?.title ? norm(seen.title) : '\u0000', seen?.hash || '\u0000');
    return { ok: true };
  }));
  // Grab on its own, or you pick (2026-12-06). Turned back on: searched again at once.
  app.post(api + '/:id/auto', access, handle(req => {
    const row = read(req.params.id);
    if (!row) throw fault('Add this book to Wanted first.', 404);
    if (typeof req.body?.enabled !== 'boolean') throw fault('Choose whether Omnibus grabs a release on its own.', 400);
    db.prepare('UPDATE book_download_wanted SET manual_only=? WHERE id=?').run(req.body.enabled ? 0 : 1, row.id);
    if (req.body.enabled && ['wanted','review'].includes(row.status)) db.prepare('UPDATE book_download_wanted SET due=0 WHERE id=?').run(row.id);
    return { ok: true, manual: !req.body.enabled };
  }));
  // Search all now (2026-12-06; comics' Scan & grab): every book waiting for a release is searched on the next turns.
  app.post(api + '/search-all', access, handle(() => {
    const n = db.prepare("UPDATE book_download_wanted SET due=0 WHERE status IN ('wanted','review')").run().changes;
    return { ok: true, searching: n };
  }));
  // The language wanted for one book: a code, 'any', or empty for its follow's or the default. Searched again at once.
  app.post(api + '/:id/language', access, handle(req => {
    const row = read(req.params.id);
    if (!row) throw fault('Add this book to Wanted first.', 404);
    const raw = req.body?.language;
    const language = raw === '' || raw == null ? null : wantedLanguage(raw);
    if (raw && !language) throw fault('Choose a language from the list.', 400);
    db.prepare('UPDATE book_download_wanted SET language=? WHERE id=?').run(language, row.id);
    if (['wanted','review'].includes(row.status)) db.prepare('UPDATE book_download_wanted SET due=0, searches=0 WHERE id=?').run(row.id);
    return { ok:true, language:{ own:language, wanted:languageFor(row.id) } };
  }));
  // formats: ['ebook'], ['audio'] or both (2026-12-06); none: the format of the id (an id ending "~audio" is the audiobook).
  app.post(api + '/:id/want', access, handle(req => {
    const base = bookOf(workOf(req.params.id));
    const asked = Array.isArray(req.body?.formats) && req.body.formats.length ? [...new Set(req.body.formats.map(String))] : [isAudioId(req.params.id) ? 'audio' : 'ebook'];
    if (asked.some(f => !['ebook', 'audio'].includes(f))) throw fault('Choose ebook, audiobook or both.', 400);
    const language = wantedLanguage(req.body?.language), added = [];
    for (const f of asked) {
      const book = f === 'audio' ? asAudio(base) : base;
      if (owned(book)) continue;
      add(book); added.push(f);
      if (language) db.prepare('UPDATE book_download_wanted SET language=? WHERE id=? AND language IS NULL').run(language, book.id);
    }
    if (!added.length) throw fault(asked.length > 1 ? 'The ebook and the audiobook are both in your library.' : asked[0] === 'audio' ? 'This audiobook is already in your library.' : 'This ebook is already in your library.');
    return { ok:true, added };
  }));
  app.post(api + '/:id/grab', access, handle(async req => {
    const id = req.params.id, book = bookOf(id), row = read(id);
    if (owned(book)) throw fault(kindOf(book) === 'audio' ? 'This audiobook is already in your library.' : 'This ebook is already in your library.');
    if (busy.has(id) || (row && row.status !== 'imported' && !editable.has(row.status))) throw fault('This request is already active. Refresh Wanted.');
    const release = req.body?.archiveRecord ? direct.browserRelease(book, req.body.archiveRecord, req.body.format) : releases.get(id + '/' + String(req.body?.release));
    if (!release) throw fault('Refresh Releases before choosing a download.');
    add(book); busy.add(id);
    try { await grab(book, release); } finally { busy.delete(id); }
    return { ok: true, status:read(id).status };
  }));
  app.post(api + '/:id/archive-file', access, handle(async req => {
    const row = read(req.params.id);
    if (!row || row.protocol !== 'anna' || row.status !== 'transfer-review' || busy.has(row.id)
      || req.headers['x-omnibus-release'] !== row.release_id || !req.is('application/octet-stream')) {
      throw fault('Refresh the queue and choose a file for the current Anna’s Archive release.');
    }
    busy.add(row.id);
    try {
      await direct.attach(row.token,req,Number(req.headers['content-length']));
      update(row.id,'tracking','Browser download verified. Ready to import.',0);
    } finally { busy.delete(row.id); }
    return {ok:true};
  }));
  app.post(api + '/:id/confirm-file', access, handle(req => {
    const row = read(req.params.id), key = req.body?.file;
    if (row?.status !== 'import-review' || busy.has(row.id) || req.body?.release !== row.release_id ||
        typeof key !== 'string' || !/^[a-f0-9]{64}\.(epub|mobi|azw3|pdf)$/.test(key) ||
        !JSON.parse(row.review_files || '[]').some(f => f.key === key)) throw fault('Refresh the queue and select a retained file from this release.');
    update(row.id,'importing','Importing the file you confirmed.',0,{confirmed:key});
    return {ok:true,status:'importing'};
  }));
  // Reject the release waiting at the import (2026-12-02; user: a file that could not be verified, and no way to
  // turn it down): never tried again for this book, its download and kept copies removed, and the next release looked
  // for (a release a person chose: back to choosing).
  app.post(api + '/:id/reject', access, handle(async req => {
    const row = read(req.params.id);
    if (row?.status !== 'import-review' || busy.has(row.id) || req.body?.release !== row.release_id) throw fault('Refresh the queue: this release is no longer waiting at the import.');
    busy.add(row.id);
    try {
      const why = 'You rejected this release.';
      db.prepare('INSERT OR REPLACE INTO book_download_rejected (wanted, release_id, checksum, title_key, at) VALUES (?,?,?,?,?)')
        .run(row.id, row.release_id, (() => { try { return JSON.parse(row.evidence)?.checksum || null; } catch { return null; } })(), row.release_title ? norm(row.release_title) : null, Date.now());
      if (direct.handles(row.protocol)) {
        await direct.discard(row.token);
        db.transaction(() => {
          db.prepare('INSERT OR IGNORE INTO book_download_bad VALUES (?,?)').run(row.id, row.release_id);
          const manual = JSON.parse(row.evidence)?.selection === 'manual';
          update(row.id, manual ? 'pick-release' : 'wanted', why + (manual ? ' Choose another release.' : ' Looking for another release.'), 0, { progress:0, progress_at:null, searches:0, cleanup_pending:null });
        })();
      } else await giveUp(row, why);
      db.prepare('UPDATE book_download_wanted SET review_files=NULL,confirmed=NULL WHERE id=?').run(row.id);
      await clearReview(row.id);
    } finally { busy.delete(row.id); }
    return { ok:true, status:read(row.id)?.status };
  }));
  app.post(api + '/:id/retry', access, handle(async req => {
    const row = read(req.params.id);
    if (!row || busy.has(row.id)) throw fault('This job is unavailable or busy.');
    if (row.status === 'transfer-review') {
      busy.add(row.id);
      try { await direct.retry(row.token); update(row.id,'tracking','Retrying the direct transfer.',0); }
      finally { busy.delete(row.id); }
    } else if (row.status === 'unconfirmed') update(row.id, 'tracking', 'Checking the client again.', 0, { submitted: Date.now() });
    else if (row.status === 'import-review') update(row.id, 'importing', 'Retrying import.', 0);
    else if (editable.has(row.status)) update(row.id, 'wanted', 'Checking for releases.', 0, { searches: 0 });
    else throw fault('This request is already active.');
    return { ok: true };
  }));
  app.delete(api + '/:id', access, handle(async req => {
    const row = read(req.params.id);
    if (row && (busy.has(row.id) || (!editable.has(row.status) && row.status !== 'unconfirmed'))) throw fault('This job cannot be removed while active.');
    db.transaction(() => {
      if (row) event.run(row.id, JSON.parse(row.book).title, 'removed', 'Removed from Wanted.', Date.now(), row.release_title, null);
      db.prepare('DELETE FROM book_download_reasons WHERE work=?').run(req.params.id);
      db.prepare('DELETE FROM book_download_bad WHERE wanted=?').run(req.params.id);
      db.prepare('DELETE FROM book_download_wanted WHERE id=?').run(req.params.id);
    })();
    if (row && direct.handles(row.protocol)) await direct.discard(row.token);
    if (row) await clearReview(row.id);
    return { ok: true };
  }));
  // ── A book the library has, wanted in the format it lacks (2026-12-06, user: on a book page "replace the read or
  // listen button with download or request"; also the hover cards, Top Shelf and the book club). The library book
  // becomes a work (its ids, ISBNs, series), wanted as the ebook or the audiobook, with the book page as its reason.
  // A library book's narrators (2026-12-06): its audiobooks' own, else the catalog's.
  const narratorsOf = b => {
    const list = s => { try { const v = JSON.parse(s || '[]'); return Array.isArray(v) ? v.filter(x => typeof x === 'string') : []; } catch { return []; } };
    const own = db.prepare(`SELECT a.narrators FROM book_copies c JOIN book_audio a ON a.copy_id=c.id WHERE c.book_id=? AND c.kind='audio'`).all(b.id).flatMap(r => list(r.narrators));
    return [...new Set(own.length ? own : list(b.narrators))].slice(0, 6);
  };
  const libraryBook = id => {
    const b = db.prepare('SELECT id, title, subtitle, isbn, first_published, year, language, narrators FROM books WHERE id=?').get(String(id));
    if (!b) throw fault('Book not found.', 404);
    const authors = db.prepare(`SELECT p.name FROM book_credits c JOIN book_people p ON p.id=c.person_id WHERE c.book_id=? AND c.role IN ('author','editor') ORDER BY c.role='editor', c.position`).all(b.id).map(r => r.name);
    const ids = {}, isbns = new Set([b.isbn].map(isbn13).filter(Boolean));
    for (const r of db.prepare('SELECT scheme, value FROM book_identifiers WHERE book_id=?').all(b.id)) {
      if (['hardcover', 'google'].includes(r.scheme)) ids[r.scheme] = String(r.value);
      else if (r.scheme === 'isbn' && isbn13(r.value)) isbns.add(isbn13(r.value));
    }
    const series = db.prepare('SELECT s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id=e.series_id WHERE e.book_id=? ORDER BY e.main DESC LIMIT 1').get(b.id);
    const work = catalog.put({ title: b.title, subtitle: b.subtitle || null, authors, ids: { ...ids, library: b.id }, isbns: [...isbns], year: b.first_published || b.year || null,
      ...(b.language ? { language: b.language } : {}), ...(narratorsOf(b).length ? { narrators: narratorsOf(b) } : {}), ...(series ? { series: [series.name], ...(series.position != null && Number.isFinite(Number(series.position)) ? { seriesPositions: { [series.name]: Number(series.position) } } : {}) } : {}) });
    return { book: b, work };
  };
  function wantLibrary(bookId, format) {
    if (!['ebook', 'audio'].includes(format)) throw fault('Choose ebook or audiobook.', 400);
    const { book, work } = libraryBook(bookId);
    const wanted = format === 'audio' ? asAudio(work) : work;
    if (db.prepare(`SELECT 1 FROM book_copies WHERE book_id=? AND kind=?`).get(book.id, format === 'audio' ? 'audio' : 'ebook')) throw fault(format === 'audio' ? 'This audiobook is already in your library.' : 'This ebook is already in your library.');
    add(wanted, 'library:' + book.id, 'From the book page');
    // Searched at once.
    db.prepare("UPDATE book_download_wanted SET due=0 WHERE id=? AND status IN ('wanted','review')").run(wanted.id);
    return { ok: true, id: wanted.id };
  }
  app.post(api + '/library/:bookId/want', access, handle(req => wantLibrary(req.params.bookId, String(req.body?.format || ''))));
  // Where a book's missing formats stand, for its page: the request on Wanted (status, progress), or this reader's own
  // request to an admin. → { ebook: { status, message, progress } | { requested: true } | null, audio: … }
  if (requireAuth) app.get('/api/bookshelf/books/:id/getting', requireAuth, handle(req => {
    const id = String(req.params.id), out = { ebook: null, audio: null, canDownload: !!mayDownload(req) };
    for (const w of db.prepare(`SELECT w.id, w.status, w.message, w.progress, w.book FROM book_download_reasons r JOIN book_download_wanted w ON w.id=r.work
        WHERE r.origin=? AND w.status <> 'imported'`).all('library:' + id)) {
      const f = isAudioId(w.id) ? 'audio' : 'ebook';
      out[f] = { status: w.status, message: w.message, progress: w.progress || 0 };
    }
    try {
      const user = String(req.user?.sub || req.user?.id || '');
      for (const r of db.prepare("SELECT format FROM book_requests WHERE user_id=? AND book_id=? AND status='open'").all(user, id)) {
        const f = r.format === 'audio' ? 'audio' : 'ebook';
        out[f] ||= { requested: true };
      }
    } catch { /* no requests table yet */ }
    return out;
  }));
  return { tick, monitor, wantLibrary };
}
module.exports = { registerBookDownloads };

