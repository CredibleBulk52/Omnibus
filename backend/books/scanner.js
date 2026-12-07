'use strict';
// ─── Books: scanning a books folder into the catalogue (phase 1a, 2026-11-25) ───
// Read-only: files and folders are never renamed, moved or written (renaming and refiling is a later step).
// For each book file the evidence is read in this order and the first source that has a field wins
// (claude/BOOKS_DESIGN.md "Reading files and identifying books"):
//   1. metadata.opf beside it (Calibre)      2. metadata.json beside it (Audiobookshelf)
//   3. the EPUB's own package metadata       4. a Kindle file's own header (mobi.js, 2026-11-27)
//   5. a PDF's own info and the ISBN on its first pages (pdf.js)
//   6. the copyright page, for an ISBN none of the above gave (copyright.js; often at the back of an ebook)
//   7. the file and folder names
// Subjects are mapped onto the genre and tag lists (genres.js) as they are read.
// What they say is then put into the standard record shape (standard.js; design doc "Metadata standard").
// Rescans keep what a lookup or an edit set: a field whose source is not the files, or that is locked, is not
// replaced, and a book keeps its id when its title changes (its files say which book it is).
// A sidecar is trusted for a file only when the folder holds one book, or when the sidecar's title matches
// the file (14 folders in D:\Books hold several books and share one metadata.json).
// Files in one folder whose names give the same title are copies of one book (an EPUB and a PDF of it); a file with
// its own "<name>.opf" goes only with the files of its own name.
// A book's id comes from its title and first author, so it stays the same across scans and formats.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const N = require('./names');
const S = require('./sidecars');
const STD = require('./standard');
const PDF = require('./pdf');
const M = require('./mobi');
const G = require('./genres');
const { ownIsbn } = require('./copyright');
const { resolvePerson } = require('./people');
const { assignLibraries } = require('./libraries');

const sha = s => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 16);
// A book with no author is keyed by its folder too, so two unrelated "Untitled" PDFs stay apart.
const bookIdFor = (title, author, folder = '') => 'bk_' + sha(`ta:${N.titleKey(title)}|${N.personKey(author || '')}${author ? '' : '|' + folder}`);
const personIdFor = name => 'bp_' + sha(N.personKey(name));
const seriesIdFor = name => 'bs_' + sha(N.titleKey(name));
const copyIdFor = p => 'bc_' + sha(p);
const SKIP = name => name.startsWith('.') || /^(thumbs\.db|desktop\.ini|@eadir)$/i.test(name);
const COVER_RE = /^(cover|folder)\.(jpe?g|png|webp)$/i;
const SIDE_RE = /^metadata\.(opf|json)$/i;
const sortNum = p => { const n = parseFloat(p); return Number.isFinite(n) ? n : null; };

async function walk(root, onFolder) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { onFolder(dir, null, e); continue; }
    const files = [];
    for (const e of entries) {
      if (SKIP(e.name)) continue;
      if (e.isDirectory()) stack.push(path.join(dir, e.name));
      else if (e.isFile()) files.push(e.name);
    }
    onFolder(dir, files.sort(), null);
  }
}

// One scan. → { stats, books:Map, notes:[] } (the catalogue is written by applyCatalog).
// only: folders to read instead of the whole library (a reset book's own folders, 2026-11-27: a reset waited on a
// full scan of every book, four minutes after a restart, and the lookup ran before the files were read again).
async function readLibrary(root, { logger = null, only = null, libraryDirs = [] } = {}) {
  const pdfTools = await PDF.available();
  const notes = [];
  const note = (p, level, message) => notes.push({ path: p ? path.relative(root, p) || '.' : null, level, message });
  const stats = { files: 0, formats: {}, skipped: 0, audioFiles: 0, folders: 0, multiBookFolders: 0, identifiedBy: {}, unreadable: 0 };
  const folders = [];
  const onFolder = (dir, files, err) => { if (err) { note(dir, 'error', `Folder could not be read: ${err.message}`); return; } stats.folders++; folders.push({ dir, files }); };
  if (only) {
    for (const dir of only) {
      try { onFolder(dir, (await fs.promises.readdir(dir, { withFileTypes: true })).filter(e => e.isFile() && !SKIP(e.name)).map(e => e.name).sort(), null); }
      catch (e) { onFolder(dir, null, e); }
    }
  } else await walk(root, onFolder);
  const books = new Map();   // id → { fields, copies:[] }

  for (const { dir, files } of folders) {
    const bookFiles = files.filter(f => N.BOOK_FORMATS.has(N.extOf(f)));
    for (const f of files) {
      const ext = N.extOf(f);
      if (N.AUDIO_FORMATS.has(ext)) stats.audioFiles++;
      else if (!N.BOOK_FORMATS.has(ext) && !SIDE_RE.test(f) && !COVER_RE.test(f) && !/\.(jpe?g|png|webp|opf|json|db|original_\w+)$/i.test(f)) { stats.skipped++; note(path.join(dir, f), 'skipped', `Not a book format (.${ext || '?'})`); }
    }
    if (!bookFiles.length) continue;
    // Several books in one folder is normal once Omnibus files them (Author/Title (Year).epub, each with its own
    // "<name>.opf", 2026-11-27): a note only when a book there has no metadata file of its own.
    const ownOpfFor = f => files.some(x => x.toLowerCase() === `${N.stripExt(f)}.opf`.toLowerCase());
    // Group the files into books: one group per book in this folder. A file with its own "<name>.opf" belongs with the
    // files of the same name only (Omnibus names every format of a book alike): its name's title is not compared, so
    // "Applied Math … - Workbook (1991).pdf" (" - Workbook" reads as an author) is not taken for a copy of "Applied math
    // … (1991).pdf" in the same series folder (2026-11-30: the two were joined and the text renamed as the workbook).
    // Other files go by the title their names give, joining a book of that title already here when there is one.
    const groups = new Map();
    const nameKey = f => { const t = N.parseFileName(f).title; return (!t || N.GENERIC_TITLE.test(t)) ? f : N.titleKey(t); };
    const add = (key, f) => (groups.get(key) || groups.set(key, []).get(key)).push(f);
    for (const f of bookFiles) if (ownOpfFor(f)) add('own:' + N.stripExt(f).toLowerCase(), f);
    for (const f of bookFiles) {
      if (ownOpfFor(f)) continue;
      const key = nameKey(f);
      const owned = [...groups.keys()].filter(k => k.startsWith('own:') && nameKey(groups.get(k)[0]) === key);
      add(owned.length === 1 ? owned[0] : key, f);
    }
    const single = groups.size === 1;
    if (!single) { stats.multiBookFolders++; if (![...groups.values()].every(g => ownOpfFor(g[0]))) note(dir, 'warning', `${groups.size} different books in one folder; each file is read on its own and the folder's metadata files are used only where their title matches`); }
    const folderName = path.basename(dir), parentName = path.basename(path.dirname(dir));
    const calibreFolder = N.parseCalibreFolder(folderName);
    // A library's folder ("Fiction") is a root too: a book lying in it has no author folder.
    const atRoot = [root, ...libraryDirs].some(r => path.resolve(dir) === path.resolve(r));
    let opf = null, json = null;
    const opfFile = files.find(f => /^metadata\.opf$/i.test(f)), jsonFile = files.find(f => /^metadata\.json$/i.test(f));
    if (opfFile) try { opf = await S.readSidecarOpf(path.join(dir, opfFile)); } catch (e) { note(path.join(dir, opfFile), 'error', `metadata.opf could not be read: ${e.message}`); }
    if (jsonFile) try { json = await S.readSidecarJson(path.join(dir, jsonFile)); } catch (e) { note(path.join(dir, jsonFile), 'error', `metadata.json could not be read: ${e.message}`); }
    const folderCover = files.find(f => COVER_RE.test(f)) || null;
    let usedOpf = false, usedJson = false;

    for (const groupFiles of groups.values()) {
      const named = N.parseFileName(groupFiles[0]);
      // "Malcolm David Evans - International Law": the part before the dash is the author folder's name.
      const folderAsAuthor = calibreFolder ? parentName : named.position ? parentName : folderName;
      if (named.author && named.title && N.personKey(named.title) === N.personKey(folderAsAuthor) && N.personKey(named.author) !== N.personKey(folderAsAuthor)) { const t = named.title; named.title = named.author; named.author = t; }
      const nameTitle = calibreFolder && single ? calibreFolder.title : named.title;
      const trust = side => side && side.title && (single || N.sameTitle(side.title, nameTitle));
      const sources = [];
      // "<book file>.opf": written by Omnibus for a book sharing its folder (writer.js); it is this book's own.
      const ownOpfName = files.find(f => f.toLowerCase() === `${N.stripExt(groupFiles[0])}.opf`.toLowerCase());
      if (ownOpfName) { try { sources.push(['metadata.opf', await S.readSidecarOpf(path.join(dir, ownOpfName))]); } catch (e) { note(path.join(dir, ownOpfName), 'error', `${ownOpfName} could not be read: ${e.message}`); } }
      if (trust(opf)) { sources.push(['metadata.opf', opf]); usedOpf = true; }
      if (trust(json)) { sources.push(['metadata.json', json]); usedJson = true; }
      let epub = null;
      const epubFile = groupFiles.find(f => N.extOf(f) === 'epub');
      if (epubFile) {
        try { epub = await S.readEpub(path.join(dir, epubFile)); if (epub.title) sources.push(['epub', epub]); }
        catch (e) { stats.unreadable++; note(path.join(dir, epubFile), 'error', `EPUB could not be read: ${e.message}`); }
      }
      // A Kindle file (.mobi, .azw3): its header's title, authors, publisher, language, and an ISBN (the header's,
      // else its copyright page's), when no EPUB of the same book said them.
      const kindleFile = groupFiles.find(f => M.KINDLE.has(N.extOf(f)));
      if (kindleFile) {
        try { const k = await M.readMobi(path.join(dir, kindleFile), { wantIsbn: !sources.some(([, s]) => s.isbn) }); if (k.title) sources.push(['kindle', k]); }
        catch (e) { note(path.join(dir, kindleFile), 'warning', `Kindle file could not be read: ${e.message}`); }
      }
      // Names: the author comes from the file name, else the author folder (the Calibre book folder's parent,
      // or the folder holding the file when it is not the library root and not a numbered series folder).
      const authorFolder = calibreFolder ? parentName : named.position ? parentName : (!atRoot ? folderName : null);
      // A folder name counts as an author only when it reads like one ("Rousseau A Very Short Introduction (1995)" does not).
      const folderAuthor = authorFolder && !N.NOT_AUTHOR.test(authorFolder) && !N.parseCalibreFolder(authorFolder) && (/,/.test(authorFolder) || N.looksLikeName(authorFolder)) ? N.splitPeople(authorFolder) : [];
      const nameAuthors = named.author ? N.splitPeople(named.author) : folderAuthor;
      const nameAuthor = nameAuthors[0] || null;
      const fromNames = { title: nameTitle, authors: nameAuthors.map(name => ({ name, sort: null })), year: named.year, subjects: [] };
      if (named.position && !calibreFolder && N.titleKey(folderName) !== N.titleKey(nameAuthor)) { fromNames.series = N.tidy(folderName); fromNames.seriesIndex = named.position; }
      // An ISBN in the file name ("dokumen.pub …-9780192898142").
      fromNames.isbn = STD.isbnsInText(groupFiles.join(' '))[0] || null;
      // A PDF: its own title and author when they read like one, and the ISBN from its first pages.
      let pdf = null;
      const pdfFile = groupFiles.find(f => N.extOf(f) === 'pdf');
      if (pdfFile) {
        try { pdf = await PDF.readPdf(path.join(dir, pdfFile)); } catch { pdf = null; }
        if (pdf && (pdf.title || pdf.isbns.length)) sources.push(['pdf', { title: pdf.title, authors: pdf.authors.map(name => ({ name, sort: null })), isbn: pdf.isbns[0] || null, subjects: [] }]);
      }
      // An EPUB that gave no ISBN: the one on its copyright page (front or back).
      if (epubFile && !sources.some(([, s]) => s.isbn) && !fromNames.isbn) {
        try { const isbn = ownIsbn(await S.epubText(path.join(dir, epubFile))); if (isbn) sources.push(['copyright page', { isbn, subjects: [] }]); } catch { /* none */ }
      }
      sources.push(['file name', fromNames]);

      const pick = k => { for (const [, s] of sources) { const v = s[k]; if (v != null && v !== '' && !(Array.isArray(v) && !v.length)) return v; } return null; };
      const titleFrom = sources.find(([, s]) => s.title)?.[0] || 'file name';
      const title = pick('title') || N.stripExt(groupFiles[0]);
      const authors = (pick('authors') || []).filter(a => !N.NOT_AUTHOR.test(a.name));
      const raw = {
        title, subtitle: pick('subtitle'), description: pick('description'), language: pick('language'), year: pick('year'),
        publisher: pick('publisher'), isbn: pick('isbn'), asin: pick('asin'), genres: [...new Set(pick('subjects') || [])].slice(0, 12),
        authors, seriesAlso: pick('seriesAlso') || [], series: pick('series'), seriesIndex: pick('series') ? (sources.find(([, s]) => s.series)?.[1].seriesIndex ?? null) : null,
        identifiedBy: titleFrom, notes: [], pages: pick('pages') || pdf?.pages || null,
        // Written by Omnibus into metadata.opf (writer.js): kept when the catalogue is rebuilt from the files.
        line: pick('line'), lineIndex: pick('lineIndex'), firstPublished: pick('firstPublished'), kind: pick('kind'), audience: pick('audience'), tags: pick('tags') || [],
        identifiers: pick('identifiers') || {}, extraTags: pick('extraTags') || [],
        // A subtitle Omnibus wrote (its metadata.opf) was judged already (standard.js junkSubtitle, 2026-12-06).
        omnibus: !!sources.find(([, x]) => x.subtitle)?.[1].omnibus,
      };
      const fields = STD.standardize(raw);
      // The files' subjects (or the genres and tags Omnibus wrote) onto the two lists.
      const mapped = G.mapSubjects([...(fields.genres || []), ...(fields.tags || [])]);
      fields.genres = mapped.genres; fields.tags = mapped.tags;
      fields.kind ||= mapped.kind;
      // Disagreements worth a look.
      const titles = sources.filter(([n, s]) => n !== 'file name' && s.title).map(([n, s]) => [n, s.title]);
      for (let i = 1; i < titles.length; i++) if (!N.sameTitle(titles[0][1], titles[i][1])) fields.notes.push(`${titles[0][0]} says "${titles[0][1]}" but ${titles[i][0]} says "${titles[i][1]}"`);
      // Different ISBNs across sources are usually the print and ebook editions (37 of 42 "conflicts" in the
      // first probe of D:\\Books): not noted; the first source's ISBN is kept.
      if (!authors.length) fields.notes.push('no author found');
      if (titleFrom === 'file name') fields.notes.push('identified from the file name only');
      if (fields.junkTitle) fields.notes.push(`the title "${raw.title}" says nothing about the book`);
      for (const n of fields.notes) note(path.join(dir, groupFiles[0]), /says/.test(n) ? 'conflict' : 'warning', n);
      stats.identifiedBy[titleFrom] = (stats.identifiedBy[titleFrom] || 0) + 1;

      const id = bookIdFor(title, authors[0]?.name, path.relative(root, dir));
      const book = books.get(id) || { id, fields, copies: [] };
      if (!books.has(id)) books.set(id, book);
      else if (rank(titleFrom) < rank(book.fields.identifiedBy)) book.fields = { ...fields, notes: [...new Set([...book.fields.notes, ...fields.notes])] };
      for (const f of groupFiles) {
        const p = path.join(dir, f);
        let st = null; try { st = await fs.promises.stat(p); } catch {}
        const ext = N.extOf(f);
        stats.files++; stats.formats[ext] = (stats.formats[ext] || 0) + 1;
        book.copies.push({ id: copyIdFor(p), format: ext, path: p, size: st?.size ?? null, mtime: st ? Math.round(st.mtimeMs) : null,
          calibreId: (single && opf?.calibreId) || (epub?.calibreId) || calibreFolder?.calibreId || null, calibreUuid: (single && opf?.uuid) || epub?.uuid || null,
          identifiedBy: titleFrom, coverPath: single && folderCover ? path.join(dir, folderCover) : null,
          // A PDF's cover is its first page, drawn when first asked for (routes.js).
          coverEntry: ext === 'epub' && f === epubFile ? epub?.coverEntry || null : ext === 'pdf' && pdfTools.image ? 'pdf:1' : null });
      }
    }
    for (const [name, side, used] of [['metadata.opf', opf, usedOpf], ['metadata.json', json, usedJson]]) {
      if (!side?.title || single) continue;
      note(dir, 'warning', used ? `${name} here describes "${side.title}" and was used for that book only` : `${name} here describes "${side.title}", which matches no file in the folder, so it was not used`);
    }
  }
  stats.books = books.size;
  for (const b of books.values()) {
    const seen = {}; for (const c of b.copies) seen[c.format] = (seen[c.format] || 0) + 1;
    for (const [fmt, n] of Object.entries(seen)) if (n > 1) { stats.duplicates = (stats.duplicates || 0) + 1; note(b.copies.find(c => c.format === fmt).path, 'warning', `${n} ${fmt.toUpperCase()} files of "${b.fields.title}": ${b.copies.filter(c => c.format === fmt).map(c => path.relative(root, c.path)).join('; ')}`); }
  }
  if (!only) logger?.info?.('books', `Scanned ${root}: ${stats.files} book files read`);
  return { stats, books, notes };
}
const RANK = { 'metadata.opf': 0, 'metadata.json': 1, epub: 2, kindle: 3, pdf: 4, 'file name': 5 };
const rank = s => RANK[s] ?? 9;

// Publisher lines (Very Short Introductions, Stanford Studies in …): a label on many unrelated books, not a
// story read in order. Decided over the whole scan: a known line name, or several books by mostly different
// first authors (standard.js isPublisherLine). Those books get line + line number instead of a series.
// db (a partial read): a series the catalogue already has as a line stays one, as one book alone cannot show it.
function splitLines(books, db = null) {
  const knownLine = db ? (() => { const q = db.prepare('SELECT 1 FROM books WHERE line = ? LIMIT 1'); return name => !!q.get(name); })() : () => false;
  const bySeries = new Map();
  for (const b of books.values()) if (b.fields.series) {
    const k = N.titleKey(b.fields.series), e = bySeries.get(k) || { books: 0, authors: new Set() };
    e.books++; if (b.fields.authors[0]) e.authors.add(N.personKey(b.fields.authors[0].name)); bySeries.set(k, e);
  }
  for (const b of books.values()) {
    const f = b.fields, e = f.series && bySeries.get(N.titleKey(f.series));
    if (f.line) continue;   // already a line (Omnibus wrote it)
    if (e && (knownLine(f.series) || STD.isPublisherLine(f.series, { books: e.books, firstAuthors: e.authors.size }))) { f.line = f.series; f.lineIndex = f.seriesIndex; f.series = null; f.seriesIndex = null; }
  }
}

// Fields a scan may set. A field whose source is a lookup or an edit, or that is locked, keeps its value.
const FILE_FIELDS = ['title', 'subtitle', 'description', 'language', 'year', 'publisher', 'isbn', 'asin', 'genres', 'authors', 'series', 'line', 'pages', 'firstPublished', 'kind', 'audience', 'tags'];
const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };

// Write a scan into the catalogue: upsert what was found, drop copies whose files are gone and books left
// with no copy. → stats with people and series counts added.
// only: the folders a partial read covered (readLibrary's only): copies elsewhere are left alone, and no notes are
// kept (the scan report is the last full scan's).
function applyCatalog(db, { stats, books, notes }, { root, runId, only = null }) {
  const now = new Date().toISOString();
  // Read exclusions at commit time so deletion also wins against an in-flight full or partial scan.
  const excluded = new Set(db.prepare('SELECT id FROM book_excluded_copies').all().map(row => row.id));
  if (excluded.size) {
    for (const [id, book] of books) {
      book.copies = book.copies.filter(copy => !excluded.has(copy.id));
      if (!book.copies.length) books.delete(id);
    }
    stats.books = books.size;
  }
  splitLines(books, only ? db : null);
  // A book keeps the id it already has when one of its files is in the catalogue, so a title changed by a
  // lookup or an edit (and written to metadata.opf) does not make it a new book.
  const known = db.prepare('SELECT book_id FROM book_copies WHERE id = ?');
  for (const [id, b] of [...books.entries()]) {
    const had = b.copies.map(c => known.get(c.id)?.book_id).find(Boolean);
    if (!had || had === id) continue;
    books.delete(id);
    const other = books.get(had);
    if (other) other.copies.push(...b.copies);
    else books.set(had, { ...b, id: had });
  }
  // The count once files are matched to the books they already belong to (the read's own count can be higher:
  // 2026-12-01 "310 books" when the library held 307).
  stats.books = books.size;
  const up = {
    book: db.prepare(`INSERT INTO books (id, title, subtitle, sort_title, description, language, year, publisher, isbn, asin, genres, identified_by, notes, cover_copy_id,
        pages, line, line_index, junk_title, field_sources, first_published, kind, audience, tags, updated_at)
      VALUES (@id, @title, @subtitle, @sort_title, @description, @language, @year, @publisher, @isbn, @asin, @genres, @identified_by, @notes, @cover_copy_id,
        @pages, @line, @line_index, @junk_title, @field_sources, @first_published, @kind, @audience, @tags, @now)
      ON CONFLICT(id) DO UPDATE SET title=excluded.title, subtitle=excluded.subtitle, sort_title=excluded.sort_title, description=excluded.description,
        language=excluded.language, year=excluded.year, publisher=excluded.publisher, isbn=excluded.isbn, asin=excluded.asin, genres=excluded.genres,
        identified_by=excluded.identified_by, notes=excluded.notes, cover_copy_id=excluded.cover_copy_id, pages=excluded.pages, line=excluded.line,
        line_index=excluded.line_index, junk_title=excluded.junk_title, field_sources=excluded.field_sources, first_published=excluded.first_published,
        kind=excluded.kind, audience=excluded.audience, tags=excluded.tags, updated_at=excluded.updated_at`),
    existing: db.prepare('SELECT * FROM books WHERE id = ?'),
    ident: db.prepare('INSERT OR IGNORE INTO book_identifiers (book_id, scheme, value) VALUES (?, ?, ?)'),
    copy: db.prepare(`INSERT INTO book_copies (id, book_id, kind, format, path, size, mtime, calibre_id, calibre_uuid, identified_by, cover_path, cover_entry, seen_at)
      VALUES (@id, @book_id, 'ebook', @format, @path, @size, @mtime, @calibre_id, @calibre_uuid, @identified_by, @cover_path, @cover_entry, @now)
      ON CONFLICT(id) DO UPDATE SET book_id=excluded.book_id, format=excluded.format, path=excluded.path, size=excluded.size, mtime=excluded.mtime,
        calibre_id=excluded.calibre_id, calibre_uuid=excluded.calibre_uuid, identified_by=excluded.identified_by, cover_path=excluded.cover_path,
        cover_entry=excluded.cover_entry, seen_at=excluded.seen_at`),
    person: db.prepare(`INSERT INTO book_people (id, name, sort_name) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, sort_name=COALESCE(excluded.sort_name, book_people.sort_name)`),
    series: db.prepare(`INSERT INTO book_series (id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name`),
  };
  const rootPrefix = path.resolve(root) + path.sep;
  const hasExtra = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'book_extra_tags'").get();
  db.transaction(() => {
    for (const b of books.values()) {
      const f = b.fields;
      const cover = b.copies.find(c => c.coverPath) || b.copies.find(c => c.coverEntry && !c.coverEntry.startsWith('pdf:')) || b.copies.find(c => c.coverEntry) || null;
      const old = up.existing.get(b.id);
      const locked = new Set(parse(old?.locked, [])), sources = parse(old?.field_sources, {});
      // Owned elsewhere: locked, or set by a lookup or an edit. The scan leaves it as it is.
      const keep = k => !!old && (locked.has(k) || (sources[k] && sources[k] !== 'file'));
      const v = (k, scanned, col = k) => (keep(k) ? old[col] : scanned);
      for (const k of FILE_FIELDS) if (!keep(k)) sources[k] = 'file';
      const title = v('title', f.title);
      up.book.run({ id: b.id, title, subtitle: v('subtitle', f.subtitle || null), sort_title: STD.sortTitle(title), description: v('description', f.description || null),
        language: v('language', f.language || null), year: v('year', f.year || null), publisher: v('publisher', f.publisher || null), isbn: v('isbn', f.isbn || null),
        asin: v('asin', f.asin || null), genres: v('genres', JSON.stringify(f.genres || [])), identified_by: f.identifiedBy, notes: JSON.stringify(f.notes || []),
        cover_copy_id: cover?.id || null, pages: v('pages', f.pages || null), line: v('line', f.line || null), line_index: keep('line') ? old.line_index : (f.lineIndex ?? null),
        junk_title: keep('title') ? (old.junk_title || 0) : (f.junkTitle ? 1 : 0), field_sources: JSON.stringify(sources),
        first_published: v('firstPublished', f.firstPublished || null, 'first_published'), kind: v('kind', f.kind || null), audience: v('audience', f.audience || null),
        tags: v('tags', JSON.stringify(f.tags || [])), now });
      for (const [scheme, value] of Object.entries(f.identifiers || {})) if (value) up.ident.run(b.id, scheme, String(value));
      if (f.isbn) up.ident.run(b.id, 'isbn', f.isbn);
      if (f.asin) up.ident.run(b.id, 'asin', f.asin);
      for (const c of b.copies) if (c.calibreUuid) up.ident.run(b.id, 'calibre_uuid', c.calibreUuid);
      for (const c of b.copies) up.copy.run({ id: c.id, book_id: b.id, format: c.format, path: c.path, size: c.size, mtime: c.mtime, calibre_id: c.calibreId,
        calibre_uuid: c.calibreUuid, identified_by: c.identifiedBy, cover_path: c.coverPath, cover_entry: c.coverEntry, now });
      if (!keep('authors')) {
        db.prepare('DELETE FROM book_credits WHERE book_id = ?').run(b.id);
        f.authors.forEach((a, i) => {
          // A spelling joined to another (people.js) comes in as the kept one.
          const r = resolvePerson(db, a.name), pid = r.id;
          up.person.run(pid, r.name, r.name === a.name ? a.sort || N.sortName(a.name) : N.sortName(r.name));
          db.prepare('INSERT OR IGNORE INTO book_credits (book_id, person_id, role, position) VALUES (?, ?, ?, ?)').run(b.id, pid, a.role || 'author', i);
        });
      }
      // Additional tags Omnibus wrote (omnibus:extra_tags, 2026-12-07): back when the catalogue is rebuilt from the files;
      // a book that has its own keeps them.
      if (f.extraTags?.length && hasExtra && !db.prepare('SELECT 1 FROM book_extra_tags WHERE book_id = ? LIMIT 1').get(b.id))
        for (const t of f.extraTags.slice(0, 15)) db.prepare("INSERT OR IGNORE INTO book_extra_tags (book_id, term, weight, source) VALUES (?, ?, ?, 'file')").run(b.id, String(t.term).trim().slice(0, 40), [1, 2, 3].includes(Number(t.weight)) ? Number(t.weight) : 2);
      if (keep('series')) continue;
      db.prepare('DELETE FROM book_series_entries WHERE book_id = ?').run(b.id);
      if (f.series) {
        const sid = seriesIdFor(f.series);
        up.series.run(sid, N.tidy(f.series));
        db.prepare('INSERT OR REPLACE INTO book_series_entries (book_id, series_id, position, sort, main) VALUES (?, ?, ?, ?, 1)').run(b.id, sid, f.seriesIndex ?? null, sortNum(f.seriesIndex));
      }
      // The other series Omnibus wrote (omnibus:series_also, series.js).
      for (const s of f.seriesAlso || []) {
        const name = N.tidy(s.name), sid = seriesIdFor(name);
        if (!name || (f.series && sid === seriesIdFor(f.series))) continue;
        up.series.run(sid, name);
        db.prepare('INSERT OR IGNORE INTO book_series_entries (book_id, series_id, position, sort, main) VALUES (?, ?, ?, ?, 0)').run(b.id, sid, s.position ?? null, sortNum(s.position));
      }
    }
    // Copies under this root not seen in this scan: their files are gone (or were renamed outside Omnibus).
    const seen = new Set([...books.values()].flatMap(b => b.copies.map(c => c.id)));
    for (const c of db.prepare('SELECT id, path FROM book_copies').all()) {
      if (!seen.has(c.id) && path.resolve(c.path).startsWith(rootPrefix) && (!only || only.includes(path.dirname(path.resolve(c.path))))) db.prepare('DELETE FROM book_copies WHERE id = ?').run(c.id);
    }
    db.exec(`DELETE FROM books WHERE id NOT IN (SELECT DISTINCT book_id FROM book_copies);
      DELETE FROM book_credits WHERE book_id NOT IN (SELECT id FROM books);
      DELETE FROM book_series_entries WHERE book_id NOT IN (SELECT id FROM books);
      DELETE FROM book_people WHERE id NOT IN (SELECT DISTINCT person_id FROM book_credits);
      DELETE FROM book_series WHERE id NOT IN (SELECT DISTINCT series_id FROM book_series_entries);
      DELETE FROM book_identifiers WHERE book_id NOT IN (SELECT id FROM books);
      DELETE FROM book_candidates WHERE book_id NOT IN (SELECT id FROM books);`);
    const addNote = db.prepare('INSERT INTO book_scan_notes (run_id, path, level, message) VALUES (?, ?, ?, ?)');
    if (!only) for (const n of notes) addNote.run(runId, n.path, n.level, n.message);
  })();
  try { assignLibraries(db, root); } catch { /* no libraries table yet */ }
  // Series read from the files follow what each series is (series.js: set-aside names off, main series by kind).
  try { require('./series').settle(db); } catch { /* no rules yet */ }
  return { ...stats, people: db.prepare('SELECT COUNT(*) AS n FROM book_people').get().n, series: db.prepare('SELECT COUNT(*) AS n FROM book_series').get().n,
    notes: notes.length, conflicts: notes.filter(n => n.level === 'conflict').length };
}

// A whole scan with its run record. One at a time.
function createBookScanner({ db, logger, getRoot }) {
  const libraryDirsOf = root => { try { return db.prepare('SELECT folder FROM book_libraries').all().map(l => path.join(root, l.folder)); } catch { return []; } };
  let running = null;
  async function scan() {
    if (running) return running;
    running = (async () => {
      const root = getRoot();
      const runId = db.prepare('INSERT INTO book_scan_runs (root) VALUES (?)').run(root).lastInsertRowid;
      try {
        if (!fs.existsSync(root)) throw new Error(`The books folder ${root} is not there (is it mounted?)`);
        const result = await readLibrary(root, { logger, libraryDirs: libraryDirsOf(root) });
        const stats = applyCatalog(db, result, { root, runId });
        db.prepare("UPDATE book_scan_runs SET finished_at = datetime('now'), stats = ? WHERE id = ?").run(JSON.stringify(stats), runId);
        logger?.info?.('books', `Books scan finished: ${stats.books} books, ${stats.people} authors, ${stats.series} series, ${stats.conflicts} conflict(s)`);
        return { runId, stats };
      } catch (e) {
        db.prepare("UPDATE book_scan_runs SET finished_at = datetime('now'), error = ? WHERE id = ?").run(e.message, runId);
        logger?.warn?.('books', 'Books scan failed', e.message);
        return { runId, error: e.message };
      }
    })().finally(() => { running = null; });
    return running;
  }
  // A few folders only (a reset book's): after any full scan going, then on their own (no scan run recorded).
  async function scanFolders(dirs) {
    if (running) await running;
    const root = getRoot();
    const rootPrefix = path.resolve(root) + path.sep;
    const only = [...new Set(dirs.map(d => path.resolve(d)))].filter(d => (d + path.sep).startsWith(rootPrefix) && fs.existsSync(d));
    if (!only.length) return scan();
    try {
      const result = await readLibrary(root, { logger, only, libraryDirs: libraryDirsOf(root) });
      return { stats: applyCatalog(db, result, { root, runId: null, only }) };
    } catch (e) { logger?.warn?.('books', 'Re-reading the files failed', e.message); return { error: e.message }; }
  }
  return { scan, scanFolders, isRunning: () => !!running };
}

module.exports = { readLibrary, applyCatalog, createBookScanner, bookIdFor, personIdFor, seriesIdFor, copyIdFor, COVER_RE, SIDE_RE };
