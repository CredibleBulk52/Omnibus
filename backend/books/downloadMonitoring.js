'use strict';
const { randomUUID } = require('crypto');
const { looksForeign } = require('./language');
const followEditions = require('./followEditions');
const { wantedLanguage } = require('./releaseLanguage');
const day = 86400000;
const api = '/api/book-downloads/monitor';
const today = () => new Date().toISOString().slice(0,10);

// A series record that is a list of its own (2026-12-02; user followed Dune and got "Dune Universe (Publication
// Order)" and "The Dune Sequence" mixed in, with their numbers): a reading or publication order, a universe, the
// prequels. Such a record shares titles with the series by nature, so it is never taken for another record of the same
// series, unless both names say the same words. → true when two series records must stay apart.
const LIST_WORDS = /\b(orders?|chronolog\w*|publication|reading|release|internal|universe|timeline|prequels?|sequels?|legends|expanded|extended|world)\b/;
const nameWords = n => String(n || '').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/&/g,' and ').replace(/[^\p{L}\p{N}]+/gu,' ').trim()
  .split(' ').filter(w => w && !['series','novels','novel','saga','the','and','books','book','a','of','sequence','cycle'].includes(w)).sort().join(' ');
function separateLists(a, b) {
  const x = String(a || '').toLowerCase(), y = String(b || '').toLowerCase();
  return (LIST_WORDS.test(x) || LIST_WORDS.test(y)) && nameWords(x) !== nameWords(y);
}

function registerMonitoring({ app, access, db, handle, fault, source, catalog, owned, add, startWorker, defaultLanguage = () => 'en', asAudio = b => ({ ...b, id: b.id + '~audio', work: b.id, format: 'audio' }) }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS book_download_follows (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, external TEXT NOT NULL, name TEXT NOT NULL,
      future INTEGER NOT NULL DEFAULT 1, since TEXT NOT NULL, checked INTEGER, due INTEGER NOT NULL DEFAULT 0,
      error TEXT, UNIQUE(kind,external)
    );
    CREATE TABLE IF NOT EXISTS book_download_members (
      follow TEXT, work TEXT, position REAL, released TEXT, handled INTEGER DEFAULT 0, PRIMARY KEY(follow,work)
    );
    CREATE TABLE IF NOT EXISTS book_download_reasons (
      work TEXT, origin TEXT, name TEXT NOT NULL, PRIMARY KEY(work,origin)
    );
  `);
  // Extras in a bibliography (2026-11-30): box sets, omnibuses, companion books, other-language titles, duplicate
  // records. Listed under "Show extras", never wanted on their own (future releases or Fill missing); a pick by hand is.
  if (!db.prepare('PRAGMA table_info(book_download_members)').all().some(c => c.name === 'extra')) db.exec('ALTER TABLE book_download_members ADD COLUMN extra TEXT');
  // A followed author's photo (2026-12-02). Added once; every follow is then checked again soon, which also brings in
  // the books' descriptions.
  // The language wanted of a followed series or author (2026-12-02, releaseLanguage.js): a code, 'any', or empty for
  // the default in Settings › Ebook downloads.
  if (!db.prepare('PRAGMA table_info(book_download_follows)').all().some(c => c.name === 'language')) db.exec('ALTER TABLE book_download_follows ADD COLUMN language TEXT');
  // What a follow wants of each book (2026-12-06, audiobooks): 'ebook' (the default), 'audio' or 'ebook,audio'. Fill
  // missing and Want selected ask each time (the follow's choice preselected).
  if (!db.prepare('PRAGMA table_info(book_download_follows)').all().some(c => c.name === 'formats')) db.exec("ALTER TABLE book_download_follows ADD COLUMN formats TEXT NOT NULL DEFAULT 'ebook'");
  if (!db.prepare('PRAGMA table_info(book_download_follows)').all().some(c => c.name === 'image')) {
    db.exec('ALTER TABLE book_download_follows ADD COLUMN image TEXT');
    db.exec('UPDATE book_download_follows SET due=0');
  }
  // One series or author kept by Hardcover under more than one record (2026-11-30: "Aubrey Maturin Novels" and "Aubrey &
  // Maturin series", both Patrick O'Brian's): followed together, their books merged.
  db.exec('CREATE TABLE IF NOT EXISTS book_download_follow_aliases (follow TEXT NOT NULL, external TEXT NOT NULL, name TEXT, PRIMARY KEY(follow, external))');
  // Choices made by hand on a follow's list (2026-12-05, the bookseller's second opinion: "restore #4", "set Snow aside"):
  // a book set aside as an extra or put back, and a number changed. Kept through every check, which would otherwise
  // decide again from Hardcover's records.
  db.exec(`CREATE TABLE IF NOT EXISTS book_download_member_choices (follow TEXT NOT NULL, work TEXT NOT NULL,
    has_extra INTEGER NOT NULL DEFAULT 0, extra TEXT, has_position INTEGER NOT NULL DEFAULT 0, position REAL, at INTEGER, PRIMARY KEY(follow, work))`);
  const choiceOf = db.prepare('SELECT * FROM book_download_member_choices WHERE follow=? AND work=?');
  const log = db.prepare('INSERT INTO book_download_events(wanted,title,status,message,at) VALUES (?,?,?,?,?)');
  const follows = db.prepare('SELECT * FROM book_download_follows WHERE id=?');
  const memberList = db.prepare(`SELECT m.*,w.book,NULLIF(j.status,'imported') AS status,NULLIF(ja.status,'imported') AS audio_status FROM book_download_members m
    JOIN book_download_works w ON w.id=m.work LEFT JOIN book_download_wanted j ON j.id=m.work LEFT JOIN book_download_wanted ja ON ja.id=m.work || '~audio'
    WHERE follow=? ORDER BY position IS NULL,position,released IS NULL,released,json_extract(w.book,'$.title')`);
  const pending = new Set(), searchHits = new Map();
  const kindOf = kind => {
    if (!['series','author'].includes(kind)) throw fault('Choose series or author.',400);
    return kind;
  };
  const requireFollow = id => {
    const group = follows.get(id);
    if (!group) throw fault('This follow no longer exists.',404);
    return group;
  };
  const COLLECTION = /\b(box(ed)?\s?set|boxset|omnibus|bundle|anthology|collection|collected|stories (?:from|of the)|complete (series|novels|works|saga|trilogy)|trilogy|quartet|books?\s*\d+\s*(-|–|to|&|and)\s*\d+|\d+[- ]book)\b/i;
  const COMPANION = /\b(companion|guide to|world of|atlas|encyclop(a)?edia|cookbook|colou?ring|calendar|journal|notebook|summary|study guide|analysis|cliffs ?notes|sparknotes|quiz|unofficial|trivia|workbook|annotated)\b/i;
  const latin = v => /^[\p{Script=Latin}\p{N}\p{P}\p{S}\p{Zs}]+$/u.test(String(v || ''));
  // context.usual: the usual readers of the list's books (followEditions.usualReaders; null when not known);
  // context.english: most of its titles read as English.
  function extraOf(hit, group, context = {}) {
    const title = String(hit.title || '');
    if (hit.duplicateOf) return 'Duplicate record';
    // No release date and no year at all (2026-12-06, user: "The Winds of Winter" was downloaded, "which shouldn't be
    // possible"): not out yet, so never wanted by Fill missing or new releases; it joins the list when it has a date.
    if (!hit.releaseDate && !hit.firstPublished) return 'Not published yet';
    if (hit.compilation || title.includes(' / ') || COLLECTION.test(title)) return 'Box set or collection';
    if (COMPANION.test(title) && !(group.kind === 'series' && hit.position != null && Number.isInteger(Number(hit.position)))) return 'Companion or guide';
    if (!latin(title)) return 'Other-language title';
    // Every edition Hardcover lists for the record names a language, and none is the one wanted (2026-12-04: Finnish
    // volumes of The Wheel of Time, "Keulakuva", "Tikaripolku", whose titles do not read as foreign). An edition with
    // no language, or a record read like the list's main books, keeps it in.
    const langs = hit.editionLanguages;
    if (context.want && context.want !== 'any' && Array.isArray(langs) && langs.length && langs.every(Boolean) && !langs.includes(context.want)
      && !(context.usual && hit.readers >= Math.max(1, Math.floor(context.usual / 10)))) return 'Other-language edition';
    // A translation in Latin script ("Il Signore degli Anelli", "Sagan om ringen"): marked when it has few readers next
    // to the bibliography's main books, so a well-read book known by its own title (Les Misérables) stays in. With no
    // reader counts, marked when most of the list is in English.
    if (looksForeign(title)) {
      if (context.usual ? !(hit.readers >= Math.max(1, Math.floor(context.usual / 10))) : context.english) return 'Other-language title';
    }
    return null;
  }
  const formatsOf = v => { const f = String(v || 'ebook').split(',').filter(x => ['ebook', 'audio'].includes(x)); return f.length ? [...new Set(f)] : ['ebook']; };
  const checkFormats = v => {
    if (v == null) return null;
    const list = Array.isArray(v) ? v.map(String) : String(v).split(',');
    if (!list.length || list.some(x => !['ebook', 'audio'].includes(x))) throw fault('Choose ebook, audiobook or both.', 400);
    return [...new Set(list)];
  };
  // formats: what to want of it (the follow's own unless asked).
  function enqueue(group, book, released, formats = formatsOf(group.formats)) {
    for (const f of formats) {
      const wanted = f === 'audio' ? asAudio(book) : book;
      if (!owned(wanted)) add(wanted, group.id, group.name, released);
    }
    db.prepare('UPDATE book_download_members SET handled=1 WHERE follow=? AND work=?').run(group.id, book.id);
  }
  async function refresh(id) {
    if (pending.has(id)) return;
    const group = requireFollow(id);
    pending.add(id);
    try {
      // The record followed, then any other records of the same series or author; a book listed by more than one
      // counts once (its title before any subtitle), with the first record's number.
      // A record joined to a series follow before 2026-12-02 that is a list of its own (a reading order, a universe)
      // is let go; its books leave the list below unless the followed record has them too.
      if (group.kind === 'series') for (const a of db.prepare('SELECT external,name FROM book_download_follow_aliases WHERE follow=?').all(id)) {
        if (!a.name || !separateLists(group.name, a.name)) continue;
        db.prepare('DELETE FROM book_download_follow_aliases WHERE follow=? AND external=?').run(id, a.external);
        log.run(id, group.name, group.kind, `No longer following “${a.name}” with ${group.name}: it is a list of its own.`, Date.now());
      }
      const externals = [group.external, ...db.prepare('SELECT external FROM book_download_follow_aliases WHERE follow=?').all(id).map(r => r.external)];
      const hits = [];
      const flat = t => String(t || '').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
      const short = t => flat(String(t || '').split(/\s*[:(]\s*/)[0]);
      const num = p => (p == null || p === '' ? null : Number(p));
      for (const [i, external] of externals.entries()) {
        const list = await source.groupBooks(group.kind, external);
        if (!i) { hits.push(...list); continue; }
        // Another record: a book already listed (same title, or same title before its subtitle and the same number) is skipped.
        for (const hit of list) {
          const had = hits.find(h => flat(h.title) === flat(hit.title) || (short(h.title) === short(hit.title) && (num(h.position) == null || num(hit.position) == null || num(h.position) === num(hit.position))));
          if (!had) hits.push(hit);
          else if (had.position == null && hit.position != null) had.position = hit.position;
        }
      }
      // An author's photo, while there is none (a failure here never stops the check).
      if (group.kind === 'author' && !group.image && source.groupInfo) {
        const info = await source.groupInfo('author', group.external).catch(() => null);
        if (info?.image) db.prepare('UPDATE book_download_follows SET image=? WHERE id=?').run(info.image, id);
      }
      db.transaction(() => {
        const current = follows.get(id);
        if (!current) return;
        const previous = new Set(db.prepare('SELECT work FROM book_download_members WHERE follow=?').all(id).map(m => m.work));
        const seen = new Set();
        const upsert = db.prepare(`INSERT INTO book_download_members(follow,work,position,released,extra) VALUES (?,?,?,?,?)
          ON CONFLICT(follow,work) DO UPDATE SET position=excluded.position,released=excluded.released,extra=excluded.extra`);
        // Little-read records: an author's book nobody on Hardcover reads while the author's main books have readers.
        // The usual readers of an author's main books: the median of the ten most read (an author with dozens of
        // translations, each with a few readers, no longer drags it down: user, Mario Puzo, 2026-12-04).
        const read = hits.map(h => h.readers).filter(n => n > 0).sort((a,b) => b - a).slice(0, 10);
        const quiet = current.kind === 'author' && read.length >= 3 ? Math.max(1, Math.floor(read[Math.floor(read.length / 2)] / 50)) : 0;
        const context = { usual: followEditions.usualReaders(hits, current.kind), english: hits.filter(h => !looksForeign(h.title)).length > hits.length / 2,
          want: current.language || defaultLanguage() };
        // What each record is by itself (a box set, a companion, a duplicate, another language), then what the list
        // shows (followEditions.js): several records of one book, another author's book, a record hardly anyone reads.
        // A book Hardcover lists without a number takes the number its own duplicate records carry (user, Dune: the
        // main "Hunters of Dune" had none; its duplicate and its translations were #7).
        const byCanon = new Map();
        for (const h of hits) if (h.duplicateOf != null && h.position != null && h.position !== '' && !byCanon.has(String(h.duplicateOf))) byCanon.set(String(h.duplicateOf), h.position);
        for (const h of hits) if ((h.position == null || h.position === '') && byCanon.has(String(h.sourceId))) h.position = byCanon.get(String(h.sourceId));
        const own = new Map(hits.map(hit => [hit, extraOf(hit, current, context)]));
        const listed = followEditions.extras(hits, { kind: current.kind, since: current.since, name: current.name, skip: hit => !!own.get(hit) });
        const handled = db.prepare('SELECT handled FROM book_download_members WHERE follow=? AND work=?');
        for (const hit of hits) {
          // A followed series' book is in that series, at its number, whether or not the source named the series.
          const named = current.kind === 'series' && !(hit.series || []).length ? { ...hit, series:[{ name:current.name, position:hit.position ?? null }] } : hit;
          const book = catalog.record('hardcover',named);
          if (!book) continue;
          seen.add(book.id);
          // A date in a year no printed book has (Hardcover: "Omertà", 0020-01-01) is no date.
          const date = /^\d{4}-\d\d-\d\d$/.test(hit.releaseDate) && Number(hit.releaseDate.slice(0, 4)) >= 1450 ? hit.releaseDate : null;
          const choice = choiceOf.get(id, book.id);
          const extra = choice?.has_extra ? choice.extra || null
            : own.get(hit) || listed.get(hit) || (quiet && hit.readers != null && hit.readers < quiet && !(date && date >= current.since) ? 'Little-read record' : null);
          upsert.run(id,book.id,choice?.has_position ? choice.position : hit.position ?? null,date,extra);
          if (!extra && current.future && date && date >= current.since && date <= today() && !handled.get(id,book.id).handled) enqueue(current,book,date);
        }
        db.prepare('DELETE FROM book_download_members WHERE follow=? AND work NOT IN (SELECT value FROM json_each(?))').run(id,JSON.stringify([...seen]));
        const discovered = [...seen].filter(work => !previous.has(work)).length;
        if (!current.checked || discovered || current.error) log.run(id,current.name,group.kind,'Checked bibliography. '+discovered+' new of '+seen.size+' listed.',Date.now());
        db.prepare('UPDATE book_download_follows SET checked=?,due=?,error=NULL WHERE id=?').run(Date.now(),Date.now()+day/4,id);
      })();
    } catch (error) {
      if (follows.get(id) && group.error !== error.message) log.run(id,group.name,'monitor-error',error.message,Date.now());
      db.prepare('UPDATE book_download_follows SET error=?,due=? WHERE id=?').run(error.message || 'Hardcover refresh failed.',Date.now()+day/24,id);
      throw error;
    } finally { pending.delete(id); }
  }
  async function tick() {
    if (pending.size) return;
    const row = db.prepare('SELECT id FROM book_download_follows WHERE due<=? ORDER BY due LIMIT 1').get(Date.now());
    if (row) await refresh(row.id);
  }
  // The scheduled checks are background work (lane.js, 2026-12-05): a reader's own Hardcover requests go first.
  if (startWorker) setInterval(() => require('./sources/lane').background(() => tick()).catch(() => {}),30000).unref();
  // What the library has of a follow's books, by format (2026-12-06, user: "show on the monitored cards owned and missing
  // for audio books and ebooks"): the books out now, extras left out. seen: a work's answer, shared across follows.
  const haveOf = (id, seen) => {
    const now = today(), have = { total: 0, ebook: 0, audio: 0 };
    for (const row of memberList.all(id)) {
      if (row.extra || (row.released && row.released > now)) continue;
      if (!seen.has(row.work)) { const book = JSON.parse(row.book); seen.set(row.work, [!!owned(book), !!owned(asAudio(book))]); }
      const [e, a] = seen.get(row.work);
      have.total++; have.ebook += e; have.audio += a;
    }
    return have;
  };
  app.get(api, access, handle(() => { const seen = new Map(); return db.prepare(`SELECT f.*,(SELECT COUNT(*) FROM book_download_members m WHERE m.follow=f.id) AS total,
    (SELECT json_group_array(COALESCE(a.name, a.external)) FROM book_download_follow_aliases a WHERE a.follow=f.id) AS aliases
    FROM book_download_follows f ORDER BY name COLLATE NOCASE`).all().map(f => ({ ...f, aliases: JSON.parse(f.aliases || '[]'), have: haveOf(f.id, seen) })); }));
  app.get(api + '/search', access, handle(req => searchGroups(req.query.kind, req.query.q)));
  // Coming soon (the Books home, 2026-12-02; user: recently released books are useful too): the books of followed
  // series and authors that are not out yet, soonest first, and those out in the last 45 days that the library does
  // not have. Extras (box sets, other-language records) are left out; a book followed twice shows once.
  app.get(api + '/coming', access, handle(() => {
    const now = today(), since = new Date(Date.now() - 45 * day).toISOString().slice(0, 10);
    const rows = db.prepare(`SELECT m.work, m.released, f.id AS follow, f.name, f.kind, w.book, j.status
      FROM book_download_members m JOIN book_download_follows f ON f.id=m.follow JOIN book_download_works w ON w.id=m.work
      LEFT JOIN book_download_wanted j ON j.id=m.work
      WHERE m.extra IS NULL AND m.released IS NOT NULL AND m.released >= ? ORDER BY m.released, f.kind='author', f.name`).all(since);
    const seen = new Set(), out = [];
    for (const r of rows) {
      if (seen.has(r.work)) continue;
      seen.add(r.work);
      const book = JSON.parse(r.book), have = owned(book);
      if (r.released <= now && have) continue;   // out and in the library: it is on the shelves already
      out.push({ id: r.work, title: book.title, authors: book.authors || [], cover: book.cover || null, released: r.released, upcoming: r.released > now,
        follow: { id: r.follow, name: r.name, kind: r.kind }, status: r.status || null, owned: have || null });
      if (out.length >= 24) break;
    }
    return out;
  }));
  // Search Hardcover for a series or an author to follow (also used by My Nightstand, 2026-12-01).
  async function searchGroups(kindIn, qIn) {
    const kind = kindOf(kindIn), q = String(qIn || '').trim();
    if (q.length < 2 || q.length > 200) throw fault('Enter 2 to 200 characters.',400);
    // Ranked for relevance: the name typed, then what is in the library already, then readers and size; empty
    // records (no books) last, other-language series records (Hardcover's translations) after the rest (2026-11-30).
    const found = await source.findGroups(kind,q);
    const norm = v => String(v || '').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
    const person = v => norm(v).replace(/\b([a-z]) (?=[a-z]\b)/g,'$1');
    const ownedSeries = db.prepare(`SELECT COUNT(DISTINCT e.book_id) AS n FROM book_series_entries e JOIN book_series s ON s.id=e.series_id
      JOIN book_credits c ON c.book_id=e.book_id JOIN book_people p ON p.id=c.person_id WHERE s.name=? COLLATE NOCASE AND (?='' OR p.name=? COLLATE NOCASE)`);
    const people = db.prepare("SELECT p.name, COUNT(DISTINCT c.book_id) AS n FROM book_people p JOIN book_credits c ON c.person_id=p.id AND c.role IN ('author','editor') GROUP BY p.id").all();
    const inLibrary = g => kind === 'series' ? ownedSeries.get(g.name, g.author || '', g.author || '').n
      : people.filter(p => person(p.name) === person(g.name) || (g.personal && person(p.name) === person(g.personal))).reduce((a,p) => a + p.n, 0);
    const hits = found.map(g => ({ ...g, owned: inLibrary(g), exact: norm(g.name) === norm(q) }))
      .sort((a,b) => (b.books > 0) - (a.books > 0) || !!a.foreign - !!b.foreign || b.exact - a.exact || b.owned - a.owned || b.readers - a.readers || b.books - a.books);
    // Records of one series or author grouped under the best one ("also listed as …"): same author and a close name or
    // shared titles for a series; the same person for an author.
    const STOP = new Set(['series','novels','novel','saga','the','and','books','book','a','of']);
    const words = n => new Set(norm(String(n).replace(/&/g,' and ')).split(' ').filter(w => w && !STOP.has(w)));
    const close = (a,b) => { const x = words(a), y = words(b); const both = [...x].filter(w => y.has(w)).length; return both > 0 && both / new Set([...x,...y]).size >= 0.5; };
    const shortTitle = t => norm(String(t).split(/\s*[:(]\s*/)[0]);
    // "O'Brian" and "Patrick O'Brian": the same surname, and one name's words all in the other's (or the same first name).
    const sameAuthor = (a,b) => {
      if (!a || !b) return false;
      const x = person(a).split(' '), y = person(b).split(' ');
      return x.at(-1) === y.at(-1) && (x[0] === y[0] || x.every(w => y.includes(w)) || y.every(w => x.includes(w)));
    };
    // (a reading order or a universe is a list of its own; and two records of one series hold about as many books)
    const alike = (a,b) => !(a.books > 0 && b.books > 0) || Math.max(a.books,b.books) <= 2 * Math.min(a.books,b.books);
    const same = (a,b) => kind === 'author' ? person(a.name) === person(b.name) || (!!a.personal && person(a.personal) === person(b.personal || b.name))
      : sameAuthor(a.author, b.author) && !separateLists(a.name, b.name) && alike(a,b)
        && (close(a.name,b.name) || (a.titles || []).some(t => (b.titles || []).map(shortTitle).includes(shortTitle(t))));
    const grouped = [];
    for (const g of hits) {
      const home = grouped.find(p => same(p, g));
      if (home) home.also.push({ id: g.id, name: g.name, books: g.books, author: g.author || null });
      else grouped.push({ ...g, also: [] });
    }
    for (const g of grouped) {
      searchHits.set(kind+'/'+g.id,{ ...g, until:Date.now()+900000 });
      if (searchHits.size > 1000) searchHits.delete(searchHits.keys().next().value);
    }
    return grouped;
  }
  app.post(api, access, handle(req => followHit(req.body?.kind, req.body?.external)));
  // Follow a series or author found by a search in the last 15 minutes. future: new books only (the default).
  function followHit(kindIn, externalIn) {
    const kind = kindOf(kindIn), external = String(externalIn);
    const hit = searchHits.get(kind+'/'+external);
    if (!hit || hit.until < Date.now()) throw fault('Search for the name again.');
    const image = kind === 'author' && typeof hit.image === 'string' && /^https:\/\//.test(hit.image) ? hit.image : null;
    const inserted = db.prepare('INSERT OR IGNORE INTO book_download_follows(id,kind,external,name,since,image) VALUES (?,?,?,?,?,?)').run(randomUUID(),kind,external,hit.name,today(),image);
    const group = db.prepare('SELECT * FROM book_download_follows WHERE kind=? AND external=?').get(kind,external);
    // The other records of the same series or author, as the search grouped them.
    for (const a of hit.also || []) db.prepare('INSERT OR IGNORE INTO book_download_follow_aliases VALUES (?,?,?)').run(group.id, String(a.id), a.name || null);
    if (inserted.changes) log.run(group.id,group.name,kind,'Started following '+kind+'.',Date.now());
    if (!group.checked && startWorker) refresh(group.id).catch(() => {});
    return group;
  }
  // The followed series of this name (its own record or another record followed with it), for shelves.
  const flatName = t => String(t || '').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/&/g,' and ').replace(/[^\p{L}\p{N}]+/gu,' ').replace(/\b(the|series|novels|saga|books?)\b/g,' ').replace(/\s+/g,' ').trim();
  function followOf(name) {
    const want = flatName(name);
    if (!want) return null;
    return db.prepare("SELECT * FROM book_download_follows WHERE kind='series'").all().find(f => flatName(f.name) === want
      || db.prepare('SELECT name FROM book_download_follow_aliases WHERE follow=?').all(f.id).some(a => flatName(a.name) === want)) || null;
  }
  // A follow's books with what the library has of them (the same rows as the Downloads page).
  const membersOf = id => memberList.all(id).map(row => {
    const book = JSON.parse(row.book);
    return { ...book, work: row.work, position: row.position, released: row.released, owned: owned(book), status: row.status, upcoming: row.released > today(), extra: row.extra || null,
      ownedAudio: owned(asAudio(book)), audioStatus: row.audio_status || null };
  });
  const fillOne = (id, work, formats) => {
    const group = requireFollow(id);
    const row = memberList.all(id).find(r => r.work === work);
    if (!row) throw fault('That book is not in the followed series.',404);
    if (row.extra === 'Not published yet') throw fault('That book is not published yet, so there is nothing real to download.',400);
    enqueue(group, JSON.parse(row.book), row.released, checkFormats(formats) || undefined);
  };
  app.get(api+'/:id/books', access, handle(req => {
    requireFollow(req.params.id);
    return memberList.all(req.params.id).map(row => {
      const book = JSON.parse(row.book);
      return { ...book, position:row.position, released:row.released, owned:owned(book), status:row.status, upcoming:row.released > today(), extra:row.extra || null,
        ownedAudio:owned(asAudio(book)), audioStatus:row.audio_status || null };
    });
  }));
  app.post(api+'/:id/refresh', access, handle(async req => { await refresh(req.params.id); return { ok:true }; }));
  app.post(api+'/:id/future', access, handle(req => {
    requireFollow(req.params.id);
    if (typeof req.body?.enabled !== 'boolean') throw fault('Choose whether to follow future books.',400);
    db.prepare('UPDATE book_download_follows SET future=?,due=0 WHERE id=?').run(Number(req.body.enabled),req.params.id);
    return { ok:true };
  }));
  app.post(api+'/:id/language', access, handle(req => {
    requireFollow(req.params.id);
    const raw = req.body?.language;
    const language = raw === '' || raw == null ? null : wantedLanguage(raw);
    if (raw && !language) throw fault('Choose a language from the list.',400);
    db.prepare('UPDATE book_download_follows SET language=? WHERE id=?').run(language, req.params.id);
    // Its books still waiting for a release are searched again under the new language.
    db.prepare(`UPDATE book_download_wanted SET due=0, searches=0 WHERE status IN ('wanted','review')
      AND id IN (SELECT work FROM book_download_reasons WHERE origin=?)`).run(req.params.id);
    return { ok:true, language };
  }));
  // What a follow wants of its books from now on (new releases; preselected in Fill missing).
  app.post(api+'/:id/formats', access, handle(req => {
    requireFollow(req.params.id);
    const formats = checkFormats(req.body?.formats);
    if (!formats) throw fault('Choose ebook, audiobook or both.', 400);
    db.prepare('UPDATE book_download_follows SET formats=? WHERE id=?').run(formats.join(','), req.params.id);
    return { ok:true, formats };
  }));
  app.post(api+'/:id/fill', access, handle(req => {
    const group = requireFollow(req.params.id);
    const ids = req.body?.ids, formats = checkFormats(req.body?.formats) || undefined;
    if (ids !== 'all' && !Array.isArray(ids)) throw fault('Choose books to add.',400);
    const selected = new Set(Array.isArray(ids) ? ids : []);
    db.transaction(() => {
      for (const row of memberList.all(group.id)) {
        if (ids === 'all' ? row.released > today() || !!row.extra : !selected.has(row.work)) continue;
        enqueue(group,JSON.parse(row.book),row.released,formats);
      }
    })();
    return { ok:true };
  }));
  // One book on a follow's list, changed by hand: { extra: 'reason' } sets it aside, { extra: null } puts it back on the
  // list, { position: n | null } changes its number. Nothing is wanted or downloaded by this; Fill missing and new
  // releases then treat it as they would any book on the list.
  app.post(api+'/:id/members/:work', access, handle(req => {
    const group = requireFollow(req.params.id), work = String(req.params.work), b = req.body || {};
    const row = db.prepare('SELECT * FROM book_download_members WHERE follow=? AND work=?').get(group.id, work);
    if (!row) throw fault('That book is not on this list.', 404);
    const hasExtra = Object.prototype.hasOwnProperty.call(b, 'extra'), hasPosition = Object.prototype.hasOwnProperty.call(b, 'position');
    if (!hasExtra && !hasPosition) throw fault('Nothing to change.', 400);
    const extra = hasExtra ? (b.extra == null || b.extra === '' ? null : String(b.extra).slice(0, 80)) : null;
    const position = hasPosition ? (b.position == null || b.position === '' ? null : Number(b.position)) : null;
    if (hasPosition && position != null && !Number.isFinite(position)) throw fault('A number, or none.', 400);
    const old = choiceOf.get(group.id, work);
    db.transaction(() => {
      db.prepare(`INSERT INTO book_download_member_choices (follow, work, has_extra, extra, has_position, position, at) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(follow, work) DO UPDATE SET has_extra=excluded.has_extra, extra=excluded.extra, has_position=excluded.has_position, position=excluded.position, at=excluded.at`)
        .run(group.id, work, hasExtra || old?.has_extra ? 1 : 0, hasExtra ? extra : old?.extra ?? null, hasPosition || old?.has_position ? 1 : 0, hasPosition ? position : old?.position ?? null, Date.now());
      if (hasExtra) db.prepare('UPDATE book_download_members SET extra=? WHERE follow=? AND work=?').run(extra, group.id, work);
      if (hasPosition) db.prepare('UPDATE book_download_members SET position=? WHERE follow=? AND work=?').run(position, group.id, work);
      const title = (() => { try { return JSON.parse(db.prepare('SELECT book FROM book_download_works WHERE id=?').get(work)?.book || '{}').title; } catch { return null; } })() || work;
      log.run(group.id, group.name, 'edited', `${title}: ${hasExtra ? (extra ? `set aside (${extra})` : 'put back on the list') : ''}${hasExtra && hasPosition ? ', ' : ''}${hasPosition ? `number ${position ?? 'none'}` : ''}, by hand.`, Date.now());
    })();
    return { ok: true };
  }));
  app.delete(api+'/:id', access, handle(req => {
    db.transaction(() => {
      const group = follows.get(req.params.id);
      if (group) log.run(group.id,group.name,'unfollowed','Stopped following '+group.kind+'.',Date.now());
      db.prepare('DELETE FROM book_download_members WHERE follow=?').run(req.params.id);
      db.prepare('DELETE FROM book_download_follow_aliases WHERE follow=?').run(req.params.id);
      db.prepare('DELETE FROM book_download_member_choices WHERE follow=?').run(req.params.id);
      db.prepare('DELETE FROM book_download_follows WHERE id=?').run(req.params.id);
    })();
    return { ok:true };
  }));
  return { tick, searchGroups, followHit, followOf, membersOf, fillOne, refresh };
}
module.exports = { registerMonitoring, separateLists };
