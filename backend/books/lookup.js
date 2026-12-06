'use strict';
// ─── Books: looking a book up and applying the result (2026-11-26; design doc "Metadata standard") ───
// For one book: ask each source by the book's ISBNs, else by title and author (never by a junk title), rank
// what comes back (match.js), keep the possible matches for the review list (book_candidates), and build the
// standard record from the sure ones. apply() writes a record into the catalogue: fields locked by an edit
// are never touched, and every field says where it came from (field_sources).
// Nothing here writes files; metadata.opf and the book files are the writer's job, once a book is settled.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const N = require('./names');
const { resolvePerson } = require('./people');
const STD = require('./standard');
const { rank, merge, fill, corroborates, sameWork } = require('./match');
const { readZipEntry } = require('./sidecars');
const SER = require('./series');
const { createOpenLibrary } = require('./sources/openlibrary');
const { createGoogleBooks } = require('./sources/google');
const { createHardcover } = require('./sources/hardcover');
const { createTextLanguage } = require('./textLanguage');

const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
const sha = s => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 16);
let sharp = null; try { sharp = require('sharp'); } catch { /* no image library: source covers are not taken */ }

// A cover from a source is taken only when it is a real cover and an improvement (fix after the first real run,
// 2026-11-26: Google's 128 px thumbnails and an author's photo had replaced the books' own covers):
// book-shaped (taller than wide, 1.2–1.9), at least MIN_COVER_H tall, and, when the files have a cover of
// their own, at least a quarter taller than it. A PDF's first page is not a cover of its own.
const MIN_COVER_H = 400;
const coverShapeOk = ({ width, height }) => width > 0 && height >= MIN_COVER_H && height / width >= 1.2 && height / width <= 1.9;

function createBookLookup({ db, lane, getSetting, getSecret = getSetting, dbDir, logger = null, fetchImpl = (...a) => fetch(...a), readText = undefined }) {
  // The language of the book's own text (textLanguage.js): it decides the record's language and rules out editions
  // in other languages (2026-12-01).
  const textLanguageOf = createTextLanguage(db, { logger, ...(readText ? { read: readText } : {}) });
  const sources = {
    hardcover: createHardcover({ lane, token: () => getSecret('hardcover_api_token') }),
    openlibrary: createOpenLibrary({ lane, contact: () => getSetting('openlibrary_contact') || '' }),
    google: createGoogleBooks({ lane, apiKey: () => getSecret('google_books_api_key') }),
  };
  const ORDER = ['hardcover', 'openlibrary', 'google'];

  // The book as the catalogue has it.
  function facts(bookId) {
    const b = db.prepare('SELECT * FROM books WHERE id = ?').get(bookId);
    if (!b) return null;
    const authors = db.prepare(`SELECT p.name, c.role FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? ORDER BY c.position`).all(bookId);
    const isbns = [...new Set([b.isbn, ...db.prepare("SELECT value FROM book_identifiers WHERE book_id = ? AND scheme = 'isbn'").all(bookId).map(r => r.value)].filter(Boolean))];
    const series = db.prepare('SELECT s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? AND e.main = 1').get(bookId);
    return { ...b, authors, isbns, junkTitle: !!b.junk_title, series: series?.name || null, seriesIndex: series?.position || null, genres: parse(b.genres, []), tags: parse(b.tags, []) };
  }

  // A candidate with its full details; what the search had stays when the details call has less (match.fill).
  async function whole(src, cand) {
    const full = cand.description ? cand : fill(cand, await src.details(cand));
    return { ...full, match: cand.match, sure: true };
  }

  // Ask every source. → { status: 'matched' | 'review' | 'none', bySource, sure, record, from }
  async function lookup(bookId, { keepRaw = false } = {}) {
    if (!db.prepare('SELECT 1 FROM books WHERE id = ?').get(bookId)) throw new Error('Book not found');
    let textLang = null;
    try { textLang = await textLanguageOf(bookId); } catch (e) { logger?.warn?.('books-language', 'Could not read the text language', e.message); }
    const book = facts(bookId);
    if (!book) throw new Error('Book not found');
    book.textLanguage = textLang;
    const bySource = {}, sure = [];
    // ISBNs that lead to an edition in another language than the text (a translation's), and that edition's ids.
    const badIsbns = new Set(), dropIds = [];
    const otherLang = c => { const l = STD.language(c?.language); return textLang && l && l !== textLang ? l : null; };
    for (const name of ORDER) {
      const src = sources[name], out = { candidates: [], error: null, asked: [] };
      try {
        let found = [];
        for (const isbn of book.isbns.slice(0, 2)) {
          out.asked.push(`ISBN ${isbn}`);
          const c = await src.byIsbn(isbn);
          if (c?.error) { out.error = c.error; break; }
          // A translation's ISBN: not this book's edition. Its record is set aside and the title is searched instead.
          if (c && otherLang(c)) {
            out.asked.push(`ISBN ${isbn} is a ${otherLang(c)} edition; the book's text is ${textLang}`);
            badIsbns.add(isbn);
            for (const [scheme, value] of Object.entries(c.identifiers || {})) if (value) dropIds.push({ scheme, value: String(value) });
            continue;
          }
          if (c) { found.push(c); break; }
        }
        if (!found.length && !out.error && !book.junkTitle && book.title) {
          const author = book.authors[0]?.name || '';
          out.asked.push(`title "${book.title}"${author ? ` by ${author}` : ''}`);
          found = await src.search({ title: book.title, author, limit: 5 });
          if (found[0]?.error) { out.error = found[0].error; found = []; }
        }
        out.candidates = rank({ title: book.title, authors: book.authors, isbns: book.isbns.filter(i => !badIsbns.has(i)), junkTitle: book.junkTitle, textLanguage: textLang }, found);
        // A sure candidate from a search has no description yet: ask for the whole record.
        if (out.candidates[0]?.sure) { out.candidates[0] = await whole(src, out.candidates[0]); sure.push(out.candidates[0]); }
        if (src.problems?.length) out.problems = src.problems.splice(0);
      } catch (e) { out.error = e.message; }
      bySource[name] = out;
    }
    // A source with nothing sure of its own: its best candidate counts when it agrees with what is (match.corroborates).
    for (const name of ORDER) {
      const out = bySource[name], top = out.candidates[0];
      if (out.error || !corroborates(book, top, out.candidates, sure)) continue;
      try {
        const agreed = sure.map(c => c.source);
        out.candidates[0] = { ...(await whole(sources[name], top)), match: { ...top.match, agrees: agreed } };
        sure.push(out.candidates[0]);
        if (sources[name].problems?.length) out.problems = [...(out.problems || []), ...sources[name].problems.splice(0)];
      } catch (e) { out.error = e.message; }
    }
    if (!keepRaw) for (const s of Object.values(bySource)) for (const c of s.candidates) delete c.raw;
    const all = Object.values(bySource).flatMap(s => s.candidates);
    // No source answered at all (offline, or none set up): nothing is known, so the book is not marked.
    const reached = Object.values(bySource).some(s => !s.error);
    const status = sure.length ? 'matched' : all.some(c => c.match.score >= 0.5) ? 'review' : reached ? 'none' : 'unavailable';
    // Each sure candidate's other editions from the same source (same book, another date): the earliest year
    // stands in when no source gives a first publication.
    for (const c of sure) {
      const list = bySource[c.source]?.candidates || [];
      c.editionYears = list.filter(o => o === c || sameWork(o, c)).map(o => STD.validYear(o.editionDate) || STD.validYear(o.firstPublished)).filter(Boolean);
    }
    const { record, from } = merge(book, sure);
    // The record's language was not the text's: the ISBN it came with belongs to that other edition too, unless a sure
    // edition has it. Such ISBNs and a translation's ids are removed for good (apply), so scans do not bring them back.
    const sureIsbns = new Set(sure.flatMap(c => [c.matchedIsbn, c.isbn13, STD.isbn13(c.isbn10), ...(c.isbns || [])].filter(Boolean)));
    let fileSrc = {}; try { fileSrc = JSON.parse(book.field_sources || '{}') || {}; } catch { /* none */ }
    if (textLang && STD.language(book.language) && STD.language(book.language) !== textLang && book.isbn && !sureIsbns.has(book.isbn)
      && [undefined, null, 'file'].includes(fileSrc.isbn)) badIsbns.add(book.isbn);
    for (const i of badIsbns) if (!sureIsbns.has(i)) dropIds.push({ scheme: 'isbn', value: i });
    if (dropIds.length) record.dropIdentifiers = dropIds.filter((d, i) => dropIds.findIndex(x => x.scheme === d.scheme && x.value === d.value) === i
      && !Object.entries(record.identifiers || {}).some(([k, v]) => k === d.scheme && String(v) === d.value));
    // The main series as apply will choose it (series.js), so the lab shows what will be kept.
    if (record.seriesList?.length) { const m = SER.pickMain(record.seriesList, SER.authorCounts(db, bookId)); record.series = m?.name || null; record.seriesIndex = m?.position ?? null; }
    // Keep the possible matches for the review list (the best five per source: the AI review reads them).
    // When no source could be reached, the candidates saved last time stay (the book enricher and review use them).
    if (status !== 'unavailable') db.transaction(() => {
      db.prepare('DELETE FROM book_candidates WHERE book_id = ?').run(bookId);
      const put = db.prepare('INSERT OR REPLACE INTO book_candidates (book_id, source, source_id, score, data) VALUES (?, ?, ?, ?, ?)');
      for (const [name, s] of Object.entries(bySource)) for (const c of s.candidates.slice(0, 5)) {
        const { raw, ...data } = c;
        put.run(bookId, name, c.sourceId || sha(c.title || ''), c.match.score, JSON.stringify(data));
      }
      if (status !== 'unavailable') db.prepare("UPDATE books SET looked_up_at = datetime('now'), metadata_status = CASE WHEN metadata_status IN ('edited', 'settled') THEN metadata_status ELSE ? END WHERE id = ?").run(status, bookId);
    })();
    logger?.info?.('books-lookup', `Looked up "${book.title}"`, { status, sure: sure.map(c => c.source) });
    return { book: { id: book.id, title: book.title, isbns: book.isbns, junkTitle: book.junkTitle, textLanguage: textLang }, status, bySource, sure: sure.map(c => c.source), record, from };
  }

  // The height of the cover the files have (cover.jpg or the EPUB's own image); null when there is none or it
  // is a PDF's first page.
  async function fileCoverHeight(bookId) {
    const b = db.prepare('SELECT cover_copy_id FROM books WHERE id = ?').get(bookId);
    const c = b?.cover_copy_id && db.prepare('SELECT path, cover_path, cover_entry FROM book_copies WHERE id = ?').get(b.cover_copy_id);
    if (!c || (!c.cover_path && (!c.cover_entry || c.cover_entry.startsWith('pdf:')))) return null;
    try {
      const input = c.cover_path ? await fs.promises.readFile(c.cover_path) : await readZipEntry(c.path, c.cover_entry);
      return input ? (await sharp(input).metadata()).height || null : null;
    } catch { return null; }
  }

  // Save the first acceptable cover of a list ([{ url, source }], best first) into <data>/book-covers (served by
  // the cover route before the files' own). → { file, source, width, height } or null (the cover stays as it is).
  async function saveCover(bookId, list, { chosen = false } = {}) {
    if (!sharp || !list.length) return null;
    const own = chosen ? null : await fileCoverHeight(bookId);
    for (const { url, source } of list) {
      try {
        const r = await fetchImpl(url, { headers: { 'User-Agent': 'Omnibus' }, signal: AbortSignal.timeout(30000) });
        if (!r.ok) continue;
        const buf = Buffer.from(await r.arrayBuffer());
        if (!buf.length) continue;          // (Open Library's 1×1 "no cover" image fails the size check below)
        const meta = await sharp(buf).metadata();
        // An admin's pick (chooseCover) only has to be a real picture; Omnibus's own choice must look like a good cover.
        if (chosen ? !(meta.width >= 50 && meta.height >= 80) : (!coverShapeOk(meta) || (own && meta.height < own * 1.25))) continue;
        const dir = path.join(dbDir, 'book-covers');
        await fs.promises.mkdir(dir, { recursive: true });
        const file = path.join(dir, `src-${bookId.replace(/[^\w-]/g, '')}-${sha(url)}.img`);
        await fs.promises.writeFile(file, buf);
        return { file, source, width: meta.width, height: meta.height };
      } catch { /* the next one */ }
    }
    return null;
  }

  // Write a record into the catalogue. by: 'lookup' (a sure match), 'review' (an admin's pick) or 'edit'.
  // Locked fields are kept; an edit locks the fields it changes.
  // by 'assistant' (the book enricher): fields the AI gave are marked 'assistant'; keepStatus leaves the
  // book's status as it is (genres or a description added to a book not yet settled).
  // keepFrom: sources whose fields stay (Apply this record keeps what the book enricher and the web set).
  async function apply(bookId, record, from, { by = 'lookup', lockEdited = by === 'edit', keepStatus = false, keepFrom = [] } = {}) {
    const old = db.prepare('SELECT * FROM books WHERE id = ?').get(bookId);
    if (!old) throw new Error('Book not found');
    const locked = new Set(parse(old.locked, [])), sources = parse(old.field_sources, {});
    const kept = new Set(Object.keys(sources).filter(k => keepFrom.includes(sources[k])));
    // The classifier's genres, tags and audience (classifier.js, 2026-12-02) are not replaced by lookups or the enricher.
    const can = k => by === 'edit' || by === 'classifier' || (!locked.has(k) && !kept.has(k) && sources[k] !== 'classifier');
    const src = k => (by === 'edit' ? 'edit' : from[k] || by);
    const cols = {};
    const col = (k, column, value) => { if (record[k] === undefined || !can(k)) return; cols[column] = value; sources[k] = src(k); if (lockEdited) locked.add(k); };
    col('title', 'title', record.title); if (record.title !== undefined && can('title')) { cols.sort_title = STD.sortTitle(record.title); cols.junk_title = 0; }
    col('subtitle', 'subtitle', record.subtitle || null);
    col('description', 'description', record.description || null);
    col('language', 'language', record.language || null);
    col('publisher', 'publisher', record.publisher || null);
    col('isbn', 'isbn', record.isbn || null);
    col('pages', 'pages', record.pages || null);
    col('firstPublished', 'first_published', record.firstPublished || null);
    col('editionDate', 'edition_date', record.editionDate || null);
    col('year', 'year', record.year || null);
    col('genres', 'genres', JSON.stringify(record.genres || []));
    col('tags', 'tags', JSON.stringify(record.tags || []));
    col('kind', 'kind', record.kind || null);
    col('audience', 'audience', record.audience || null);
    if (record.narrators?.length) col('narrators', 'narrators', JSON.stringify(record.narrators));
    col('line', 'line', record.line || null); if (record.line !== undefined && can('line')) cols.line_index = record.lineIndex || null;
    if ((record.coverUrls?.length || record.coverUrl) && can('cover')) {
      const list = record.coverUrls?.length ? record.coverUrls : [{ url: record.coverUrl, source: from.coverUrl || by }];
      const got = await saveCover(bookId, list);
      if (got) {
        if (old.cover_file && old.cover_file !== got.file && path.basename(old.cover_file).startsWith('src-')) fs.promises.rm(old.cover_file, { force: true }).catch(() => {});
        cols.cover_file = got.file; sources.cover = by === 'edit' ? 'edit' : got.source; if (lockEdited) locked.add('cover');
      }
    }
    const status = keepStatus ? old.metadata_status : by === 'edit' ? 'edited' : 'settled';
    let seriesChanged = false;
    db.transaction(() => {
      const sets = Object.keys(cols).map(c => `${c} = @${c}`);
      db.prepare(`UPDATE books SET ${[...sets, 'field_sources = @field_sources', 'locked = @locked', 'metadata_status = @status', "updated_at = datetime('now')"].join(', ')} WHERE id = @id`)
        .run({ ...cols, field_sources: JSON.stringify(sources), locked: JSON.stringify([...locked]), status, id: bookId });
      if (record.authors && can('authors')) {
        db.prepare('DELETE FROM book_credits WHERE book_id = ?').run(bookId);
        record.authors.forEach((a, i) => {
          // A spelling joined to another (people.js) is credited as the kept one.
          const r = resolvePerson(db, a.name), pid = r.id;
          db.prepare('INSERT INTO book_people (id, name, sort_name) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING').run(pid, r.name, N.sortName(r.name));
          db.prepare('INSERT OR IGNORE INTO book_credits (book_id, person_id, role, position) VALUES (?, ?, ?, ?)').run(bookId, pid, a.role || 'author', i);
        });
        sources.authors = src('authors'); if (lockEdited) locked.add('authors');
      }
      if (record.series !== undefined && can('series')) {
        // A record listing several series (series.js): all kept, each with its own number; the main one is the one most
        // of the author's books are in. A single series (an edit, an AI answer) replaces the main one; the others stay.
        let main = record.series ? { name: record.series, position: record.seriesIndex ?? null } : null, also = main ? (by === 'lookup' ? [] : null) : [];
        if (record.seriesList?.length) {
          // An admin's list: the main series is theirs. A source's: no main series when none numbers the book and its
          // series number the author's other books (series.js).
          main = by === 'edit' ? record.seriesList.find(s => N.titleKey(s.name) === N.titleKey(record.series || '')) || null
            : SER.pickMain(record.seriesList, SER.authorCounts(db, bookId));
          also = record.seriesList.filter(s => s !== main);
        }
        SER.writeSeries(db, bookId, main, also);
        sources.series = src('series'); if (lockEdited) locked.add('series');
        seriesChanged = true;
      }
      // Another edition's identifiers (lookup: a translation's ISBN): removed, and kept out (metadataRoutes' removed list).
      for (const { scheme, value } of record.dropIdentifiers || []) {
        db.prepare('DELETE FROM book_identifiers WHERE book_id = ? AND scheme = ? AND value = ?').run(bookId, scheme, value);
        try { db.prepare('INSERT OR IGNORE INTO book_identifiers_removed (book_id, scheme, value) VALUES (?, ?, ?)').run(bookId, scheme, value); } catch { /* no removed list (tests) */ }
      }
      for (const [scheme, value] of Object.entries(record.identifiers || {})) if (value) db.prepare('INSERT OR IGNORE INTO book_identifiers (book_id, scheme, value) VALUES (?, ?, ?)').run(bookId, scheme, String(value));
      if (record.isbn) db.prepare("INSERT OR IGNORE INTO book_identifiers (book_id, scheme, value) VALUES (?, 'isbn', ?)").run(bookId, record.isbn);
      db.prepare('UPDATE books SET field_sources = ?, locked = ? WHERE id = ?').run(JSON.stringify(sources), JSON.stringify([...locked]), bookId);
      // The series' kinds decide its main series and set aside lines and non-series (series.js).
      if (seriesChanged) SER.settle(db, [bookId]);
      db.exec(`DELETE FROM book_people WHERE id NOT IN (SELECT DISTINCT person_id FROM book_credits);
        DELETE FROM book_series WHERE id NOT IN (SELECT DISTINCT series_id FROM book_series_entries);`);
      if (by !== 'lookup' && !keepStatus) db.prepare('DELETE FROM book_candidates WHERE book_id = ?').run(bookId);
    })();
    logger?.info?.('books-lookup', `Metadata ${by === 'edit' ? 'edited' : 'applied'}: "${record.title || old.title}"`, { id: bookId, fields: Object.keys(sources).filter(k => sources[k] !== 'file') });
    return facts(bookId);
  }

  // The covers the book's lookups found (2026-11-27, user: pick one with a click; some books got bad covers): one per
  // saved record, the matched ones first. → [{ url, source, title, matched }]
  function coverChoices(bookId) {
    const out = [];
    for (const r of db.prepare('SELECT source, score, data FROM book_candidates WHERE book_id = ? ORDER BY score DESC').all(bookId)) {
      const c = parse(r.data, {});
      const url = (c.coverUrls || [])[0] || c.coverUrl;
      if (url && /^https:\/\//.test(url) && !out.some(x => x.url === url)) out.push({ url, source: r.source, title: c.title || null, matched: r.score >= 0.9 });
    }
    return out.slice(0, 16);
  }
  // An admin's cover: one of the found ones (url), or null for the files' own. The cover is then locked.
  // found: the cover search offered it (coverSearch.js; its address is checked to be public before it is fetched).
  async function chooseCover(bookId, url, { found = false } = {}) {
    const old = db.prepare('SELECT cover_file, locked, field_sources FROM books WHERE id = ?').get(bookId);
    if (!old) throw new Error('Book not found');
    let file = null;
    if (url) {
      if (found) await require('../urlSafety').assertPublicHttpUrl(url);
      else if (!coverChoices(bookId).some(c => c.url === url)) throw new Error('That cover is not one the lookups found');
      const got = await saveCover(bookId, [{ url, source: 'edit' }], { chosen: true });
      if (!got) throw new Error('That picture could not be fetched or is not a cover');
      file = got.file;
    }
    if (old.cover_file && old.cover_file !== file && path.basename(old.cover_file).startsWith('src-')) fs.promises.rm(old.cover_file, { force: true }).catch(() => {});
    const locked = new Set(parse(old.locked, [])); locked.add('cover');
    const sources = parse(old.field_sources, {}); sources.cover = 'edit';
    db.prepare("UPDATE books SET cover_file = ?, locked = ?, field_sources = ?, updated_at = datetime('now') WHERE id = ?").run(file, JSON.stringify([...locked]), JSON.stringify(sources), bookId);
    logger?.info?.('books-lookup', `Cover chosen by hand: ${file ? 'a found cover' : 'the files\' own'}`, { id: bookId });
    return { file };
  }

  return { lookup, apply, facts, sources, coverChoices, chooseCover, textLanguageOf };
}

module.exports = { createBookLookup };
