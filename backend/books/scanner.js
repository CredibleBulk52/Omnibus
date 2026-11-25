'use strict';
// ─── Books: scanning a books folder into the catalogue (phase 1a, 2026-11-25) ───
// Read-only: files and folders are never renamed, moved or written (renaming and refiling is a later step).
// For each book file the evidence is read in this order and the first source that has a field wins
// (claude/BOOKS_DESIGN.md "Reading files and identifying books"):
//   1. metadata.opf beside it (Calibre)      2. metadata.json beside it (Audiobookshelf)
//   3. the EPUB's own package metadata       4. the file and folder names
// A sidecar is trusted for a file only when the folder holds one book, or when the sidecar's title matches
// the file (14 folders in D:\Books hold several books and share one metadata.json).
// Files in one folder whose names give the same title are copies of one book (an EPUB and a PDF of it).
// A book's id comes from its title and first author, so it stays the same across scans and formats.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const N = require('./names');
const S = require('./sidecars');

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
async function readLibrary(root, { logger = null } = {}) {
  const notes = [];
  const note = (p, level, message) => notes.push({ path: p ? path.relative(root, p) || '.' : null, level, message });
  const stats = { files: 0, formats: {}, skipped: 0, audioFiles: 0, folders: 0, multiBookFolders: 0, identifiedBy: {}, unreadable: 0 };
  const folders = [];
  await walk(root, (dir, files, err) => { if (err) { note(dir, 'error', `Folder could not be read: ${err.message}`); return; } stats.folders++; folders.push({ dir, files }); });
  const books = new Map();   // id → { fields, copies:[] }

  for (const { dir, files } of folders) {
    const bookFiles = files.filter(f => N.BOOK_FORMATS.has(N.extOf(f)));
    for (const f of files) {
      const ext = N.extOf(f);
      if (N.AUDIO_FORMATS.has(ext)) stats.audioFiles++;
      else if (!N.BOOK_FORMATS.has(ext) && !SIDE_RE.test(f) && !COVER_RE.test(f) && !/\.(jpe?g|png|webp|opf|json|db|original_\w+)$/i.test(f)) { stats.skipped++; note(path.join(dir, f), 'skipped', `Not a book format (.${ext || '?'})`); }
    }
    if (!bookFiles.length) continue;
    // Group the files by the title their names give: one group per book in this folder.
    const groups = new Map();
    for (const f of bookFiles) { const t = N.parseFileName(f).title; const key = (!t || N.GENERIC_TITLE.test(t)) ? f : N.titleKey(t); (groups.get(key) || groups.set(key, []).get(key)).push(f); }
    const single = groups.size === 1;
    if (!single) { stats.multiBookFolders++; note(dir, 'warning', `${groups.size} different books in one folder; each file is read on its own and the folder's metadata files are used only where their title matches`); }
    const folderName = path.basename(dir), parentName = path.basename(path.dirname(dir));
    const calibreFolder = N.parseCalibreFolder(folderName);
    const atRoot = path.resolve(dir) === path.resolve(root);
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
      if (trust(opf)) { sources.push(['metadata.opf', opf]); usedOpf = true; }
      if (trust(json)) { sources.push(['metadata.json', json]); usedJson = true; }
      let epub = null;
      const epubFile = groupFiles.find(f => N.extOf(f) === 'epub');
      if (epubFile) {
        try { epub = await S.readEpub(path.join(dir, epubFile)); if (epub.title) sources.push(['epub', epub]); }
        catch (e) { stats.unreadable++; note(path.join(dir, epubFile), 'error', `EPUB could not be read: ${e.message}`); }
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
      sources.push(['file name', fromNames]);

      const pick = k => { for (const [, s] of sources) { const v = s[k]; if (v != null && v !== '' && !(Array.isArray(v) && !v.length)) return v; } return null; };
      const titleFrom = sources.find(([, s]) => s.title)?.[0] || 'file name';
      const title = pick('title') || N.stripExt(groupFiles[0]);
      const authors = (pick('authors') || []).filter(a => !N.NOT_AUTHOR.test(a.name));
      const fields = {
        title, subtitle: pick('subtitle'), description: pick('description'), language: pick('language'), year: pick('year'),
        publisher: pick('publisher'), isbn: pick('isbn'), asin: pick('asin'), genres: [...new Set(pick('subjects') || [])].slice(0, 12),
        authors, series: pick('series'), seriesIndex: pick('series') ? (sources.find(([, s]) => s.series)?.[1].seriesIndex ?? null) : null,
        identifiedBy: titleFrom, notes: [],
      };
      // Disagreements worth a look.
      const titles = sources.filter(([n, s]) => n !== 'file name' && s.title).map(([n, s]) => [n, s.title]);
      for (let i = 1; i < titles.length; i++) if (!N.sameTitle(titles[0][1], titles[i][1])) fields.notes.push(`${titles[0][0]} says "${titles[0][1]}" but ${titles[i][0]} says "${titles[i][1]}"`);
      // Different ISBNs across sources are usually the print and ebook editions (37 of 42 "conflicts" in the
      // first probe of D:\\Books): not noted; the first source's ISBN is kept.
      if (!authors.length) fields.notes.push('no author found');
      if (titleFrom === 'file name') fields.notes.push('identified from the file name only');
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
          identifiedBy: titleFrom, coverPath: single && folderCover ? path.join(dir, folderCover) : null, coverEntry: ext === 'epub' && f === epubFile ? epub?.coverEntry || null : null });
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
  logger?.info?.('books', `Scanned ${root}: ${stats.files} book files, ${stats.books} books`);
  return { stats, books, notes };
}
const RANK = { 'metadata.opf': 0, 'metadata.json': 1, epub: 2, 'file name': 3 };
const rank = s => RANK[s] ?? 9;

// Write a scan into the catalogue: upsert what was found, drop copies whose files are gone and books left
// with no copy. → stats with people and series counts added.
function applyCatalog(db, { stats, books, notes }, { root, runId }) {
  const now = new Date().toISOString();
  const up = {
    book: db.prepare(`INSERT INTO books (id, title, subtitle, sort_title, description, language, year, publisher, isbn, asin, genres, identified_by, notes, cover_copy_id, updated_at)
      VALUES (@id, @title, @subtitle, @sort_title, @description, @language, @year, @publisher, @isbn, @asin, @genres, @identified_by, @notes, @cover_copy_id, @now)
      ON CONFLICT(id) DO UPDATE SET title=excluded.title, subtitle=excluded.subtitle, sort_title=excluded.sort_title, description=excluded.description,
        language=excluded.language, year=excluded.year, publisher=excluded.publisher, isbn=excluded.isbn, asin=excluded.asin, genres=excluded.genres,
        identified_by=excluded.identified_by, notes=excluded.notes, cover_copy_id=excluded.cover_copy_id, updated_at=excluded.updated_at`),
    copy: db.prepare(`INSERT INTO book_copies (id, book_id, kind, format, path, size, mtime, calibre_id, calibre_uuid, identified_by, cover_path, cover_entry, seen_at)
      VALUES (@id, @book_id, 'ebook', @format, @path, @size, @mtime, @calibre_id, @calibre_uuid, @identified_by, @cover_path, @cover_entry, @now)
      ON CONFLICT(id) DO UPDATE SET book_id=excluded.book_id, format=excluded.format, path=excluded.path, size=excluded.size, mtime=excluded.mtime,
        calibre_id=excluded.calibre_id, calibre_uuid=excluded.calibre_uuid, identified_by=excluded.identified_by, cover_path=excluded.cover_path,
        cover_entry=excluded.cover_entry, seen_at=excluded.seen_at`),
    person: db.prepare(`INSERT INTO book_people (id, name, sort_name) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, sort_name=COALESCE(excluded.sort_name, book_people.sort_name)`),
    series: db.prepare(`INSERT INTO book_series (id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name`),
  };
  const rootPrefix = path.resolve(root) + path.sep;
  db.transaction(() => {
    for (const b of books.values()) {
      const f = b.fields;
      const cover = b.copies.find(c => c.coverPath) || b.copies.find(c => c.coverEntry) || null;
      up.book.run({ id: b.id, title: f.title, subtitle: f.subtitle || null, sort_title: N.titleKey(f.title), description: f.description || null, language: f.language || null,
        year: f.year || null, publisher: f.publisher || null, isbn: f.isbn || null, asin: f.asin || null, genres: JSON.stringify(f.genres || []),
        identified_by: f.identifiedBy, notes: JSON.stringify(f.notes || []), cover_copy_id: cover?.id || null, now });
      for (const c of b.copies) up.copy.run({ id: c.id, book_id: b.id, format: c.format, path: c.path, size: c.size, mtime: c.mtime, calibre_id: c.calibreId,
        calibre_uuid: c.calibreUuid, identified_by: c.identifiedBy, cover_path: c.coverPath, cover_entry: c.coverEntry, now });
      db.prepare('DELETE FROM book_credits WHERE book_id = ?').run(b.id);
      f.authors.forEach((a, i) => {
        const pid = personIdFor(a.name);
        up.person.run(pid, a.name, a.sort || N.sortName(a.name));
        db.prepare('INSERT OR IGNORE INTO book_credits (book_id, person_id, role, position) VALUES (?, ?, ?, ?)').run(b.id, pid, 'author', i);
      });
      db.prepare('DELETE FROM book_series_entries WHERE book_id = ?').run(b.id);
      if (f.series) {
        const sid = seriesIdFor(f.series);
        up.series.run(sid, N.tidy(f.series));
        db.prepare('INSERT OR REPLACE INTO book_series_entries (book_id, series_id, position, sort) VALUES (?, ?, ?, ?)').run(b.id, sid, f.seriesIndex ?? null, sortNum(f.seriesIndex));
      }
    }
    // Copies under this root not seen in this scan: their files are gone (or were renamed outside Omnibus).
    const seen = new Set([...books.values()].flatMap(b => b.copies.map(c => c.id)));
    for (const c of db.prepare('SELECT id, path FROM book_copies').all()) {
      if (!seen.has(c.id) && path.resolve(c.path).startsWith(rootPrefix)) db.prepare('DELETE FROM book_copies WHERE id = ?').run(c.id);
    }
    db.exec(`DELETE FROM books WHERE id NOT IN (SELECT DISTINCT book_id FROM book_copies);
      DELETE FROM book_credits WHERE book_id NOT IN (SELECT id FROM books);
      DELETE FROM book_series_entries WHERE book_id NOT IN (SELECT id FROM books);
      DELETE FROM book_people WHERE id NOT IN (SELECT DISTINCT person_id FROM book_credits);
      DELETE FROM book_series WHERE id NOT IN (SELECT DISTINCT series_id FROM book_series_entries);`);
    const addNote = db.prepare('INSERT INTO book_scan_notes (run_id, path, level, message) VALUES (?, ?, ?, ?)');
    for (const n of notes) addNote.run(runId, n.path, n.level, n.message);
  })();
  return { ...stats, people: db.prepare('SELECT COUNT(*) AS n FROM book_people').get().n, series: db.prepare('SELECT COUNT(*) AS n FROM book_series').get().n,
    notes: notes.length, conflicts: notes.filter(n => n.level === 'conflict').length };
}

// A whole scan with its run record. One at a time.
function createBookScanner({ db, logger, getRoot }) {
  let running = null;
  async function scan() {
    if (running) return running;
    running = (async () => {
      const root = getRoot();
      const runId = db.prepare('INSERT INTO book_scan_runs (root) VALUES (?)').run(root).lastInsertRowid;
      try {
        if (!fs.existsSync(root)) throw new Error(`The books folder ${root} is not there (is it mounted?)`);
        const result = await readLibrary(root, { logger });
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
  return { scan, isRunning: () => !!running };
}

module.exports = { readLibrary, applyCatalog, createBookScanner, bookIdFor, personIdFor, seriesIdFor };
