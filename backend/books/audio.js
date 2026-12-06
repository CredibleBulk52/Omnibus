'use strict';
// ─── Audiobooks: the audiobook folder in the catalogue (2026-12-05; claude/BOOKS_AUDIOBOOKS_PLAN.md, stage 1) ───
// The user: one book record with an option to read or listen. An audiobook is another copy of a book: a book_copies row
// (kind 'audio', its path the first part) with its parts, length, chapters and narrators in book_audio.
// Read-only: files are never renamed, moved or written here (the organiser is a later stage, off by default).
//
// What the folder holds (D:\AudioBooks, read 2026-12-05), and how each is read:
//   Author/Book/Book.m4b + cover.jpg + metadata.json      one m4b with its chapters
//   Author/Book/Book.m4b, Book_1.m4b                       an m4b in parts
//   Author/Book/Book.mp3, Book_1.mp3 … Book_97.mp3         numbered parts (Book_10 sorts before Book_2 by name: the
//                                                          track tag, else the number after the name, gives the order)
//   Author/Book.mp3, Book_1.mp3 …                          loose parts in the author's folder: grouped by album tag,
//                                                          else by the name without its part number
//   "{Series Index} - Children of Time"                    Audiobookshelf's unfilled folder template: the braces go
// Evidence, first source that has a field wins: metadata.json (Audiobookshelf's) → the files' tags → folder and file names.
//
// Which book: an admin's choice (book_audio_links) → a book with the same ASIN or ISBN → the book of the same title and
// first author (the same id an ebook gets) → the one book by that author whose title matches (subtitles may differ).
// Otherwise the audiobook is a book of its own, and a likely match (same author, a title word in common) is named for
// review. A book that has an ebook keeps its record as the ebook side made it: the audio scan adds the copy only.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const N = require('./names');
const S = require('./sidecars');
const STD = require('./standard');
const G = require('./genres');
const { resolvePerson } = require('./people');
const { mp4Chapters } = require('./mp4Chapters');

const sha = s => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 16);
const bookIdFor = (title, author, folder = '') => 'bk_' + sha(`ta:${N.titleKey(title)}|${N.personKey(author || '')}${author ? '' : '|' + folder}`);
const copyIdFor = p => 'bc_' + sha(p);
const seriesIdFor = name => 'bs_' + sha(N.titleKey(name));
const SKIP = name => name.startsWith('.') || /^(thumbs\.db|desktop\.ini|@eadir)$/i.test(name);
const COVER_RE = /^(cover|folder)\.(jpe?g|png|webp)$/i;
const isAudio = f => N.AUDIO_FORMATS.has(N.extOf(f));
const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };

// "Unruly_ A History…" (a colon a file name could not hold) → "Unruly: A History…"; Audiobookshelf's "{Series Index}" goes.
function cleanName(s) {
  return String(s || '').replace(/\{[^}]*\}/g, ' ').replace(/_ /g, ': ').replace(/_/g, ' ')
    .replace(/^[\s\-–—:.]+|[\s\-–—:.]+$/g, '').replace(/\s+/g, ' ').trim();
}
// A part's name without its part number: "Dark Matter_7" → "Dark Matter"; "01 - Title" → "Title".
const partBase = f => N.stripExt(f).replace(/(?:[\s_-]+(?:part|pt|track|cd|disc|disk)?[\s_-]*\d{1,3})$/i, '').replace(/^\d{1,3}[\s._-]+(?=\D)/, '').trim() || N.stripExt(f);
// The number after the name ("Book_10" → 10); none (the first part, "Book") → 0.
const partNo = f => { const m = /(?:[\s_-]+(?:part|pt|track|cd|disc|disk)?[\s_-]*)(\d{1,3})$/i.exec(N.stripExt(f)) || /^(\d{1,3})[\s._-]/.exec(f); return m ? Number(m[1]) : 0; };
const untitled = s => String(s || '').replace(/^\d{1,3}[\s.\-–]+(?=[A-Za-z])/, '').trim() || s;
const yearIn = s => { const m = /\((\d{4})\)\s*$/.exec(s || ''); return m ? Number(m[1]) : null; };

// The tags of one file (music-metadata, pure JS; loaded when first needed). No full decode: the length is read from
// the headers (an estimate for VBR mp3 without a Xing header, close enough for a timeline).
let MM = null;
// A narrator tag of a file's own (2026-12-06, user: "close those gaps"): ID3 TXXX:NARRATOR, an iTunes freeform
// ----:com.apple.iTunes:NARRATOR, the ©nrt atom, a Vorbis or APE NARRATOR. → the first one, or null.
function nativeNarrator(native) {
  for (const tags of Object.values(native || {})) {
    for (const t of tags || []) {
      const id = String(t?.id || ''), key = id.split(':').pop().toLowerCase();
      const value = typeof t?.value === 'string' ? t.value : Array.isArray(t?.value) && typeof t.value[0] === 'string' ? t.value[0] : typeof t?.value?.text === 'string' ? t.value.text : null;
      if (value && value.trim() && (id === '©nrt' || ['narrator', 'narrators', 'narratedby', 'narrated by'].includes(key))) return value.trim();
    }
  }
  return null;
}
async function probe(file) {
  MM ||= await import('music-metadata');
  // Some m4b files' chapter tracks do not parse ("Expected equal chunk-offset-table & sample-size-table length"):
  // read again without them (their chapters then come from metadata.json).
  // An m4b's chapters are read by mp4Chapters.js instead.
  const mp4 = /^(m4b|m4a|mp4|aac)$/.test(N.extOf(file));
  let m;
  try { m = await MM.parseFile(file, { duration: false, skipCovers: true, includeChapters: !mp4 }); }
  catch { m = await MM.parseFile(file, { duration: false, skipCovers: true, includeChapters: false }); }
  const c = m.common || {}, f = m.format || {};
  const rate = f.sampleRate || 44100;
  const chapters = (f.chapters || []).map(ch => {
    // A chapter's start: sampleOffset (in samples), else start (in the track's time scale, else milliseconds).
    const start = Number.isFinite(ch.sampleOffset) ? ch.sampleOffset / rate : Number.isFinite(ch.start) ? ch.start / (ch.timeScale || 1000) : null;
    return { title: String(ch.title || '').trim(), start };
  }).filter(ch => Number.isFinite(ch.start));
  if (mp4 && !chapters.length) chapters.push(...mp4Chapters(file));
  return { duration: Number(f.duration) || 0, title: c.title || null, language: c.language || null, album: c.album || null, artist: c.albumartist || c.artist || null,
    narrator: nativeNarrator(m.native) || (Array.isArray(c.composer) ? c.composer[0] : c.composer) || null, track: c.track?.no ?? null, disc: c.disk?.no ?? null, chapters, year: c.year || null };
}
// The cover inside the first part (for a book with no cover.jpg). → Buffer or null
async function pictureOf(file) {
  MM ||= await import('music-metadata');
  try { const m = await MM.parseFile(file, { duration: false, skipCovers: false }); return m.common?.picture?.[0]?.data ? Buffer.from(m.common.picture[0].data) : null; }
  catch { return null; }
}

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

// Parts in playing order: by disc and track when every part has a different one, else by the number after the name.
function ordered(parts) {
  const tracks = parts.map(p => `${p.tags.disc || 1}:${p.tags.track}`);
  const byTag = parts.every(p => Number.isFinite(p.tags.track)) && new Set(tracks).size === parts.length;
  return parts.slice().sort((a, b) => (byTag ? ((a.tags.disc || 1) - (b.tags.disc || 1)) || (a.tags.track - b.tags.track) : 0)
    || partNo(a.name) - partNo(b.name) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

// One read of the audiobook folder. → { books: [{ fields, narrators, copy }], notes, stats }
async function readAudioLibrary(root, { logger = null, probeFile = probe, cache = null } = {}) {
  const notes = [], stats = { folders: 0, files: 0, books: 0, formats: {}, unreadable: 0 };
  const note = (p, level, message) => notes.push({ path: p ? path.relative(root, p) || '.' : null, level, message });
  const folders = [];
  await walk(root, (dir, files, err) => { if (err) note(dir, 'error', `Folder could not be read: ${err.message}`); else { stats.folders++; folders.push({ dir, files }); } });
  const books = [];
  for (const { dir, files } of folders) {
    const audio = files.filter(isAudio);
    if (!audio.length) continue;
    const rel = path.relative(root, dir), segs = rel ? rel.split(path.sep) : [];
    const parts = [];
    for (const name of audio) {
      const p = path.join(dir, name);
      let st = null; try { st = await fs.promises.stat(p); } catch { /* gone */ }
      let tags = cache?.get(p, st) || null;
      if (!tags) {
        try { tags = await probeFile(p); cache?.put(p, st, tags); } catch (e) { tags = {}; stats.unreadable++; note(p, 'warning', `Its tags could not be read: ${e.message}`); }
      }
      parts.push({ name, path: p, size: st?.size ?? null, mtime: st ? Math.round(st.mtimeMs) : null, tags });
      stats.files++; const ext = N.extOf(name); stats.formats[ext] = (stats.formats[ext] || 0) + 1;
    }
    // A folder below an author's folder is one book, unless its files' names (without part numbers) name two or more
    // books of several parts each. Album tags are not trusted to split one: Claudius the God's 56 parts carry three
    // album names. Loose parts in an author's folder (or the root) are grouped by album tag, else by name.
    const byName = new Map();
    for (const p of parts) { const k = N.titleKey(partBase(p.name)); byName.set(k, (byName.get(k) || 0) + 1); }
    const manyNames = [...byName.values()].filter(n => n > 1).length > 1;
    const groups = new Map();
    const keyOf = p => (segs.length >= 2 ? 'n:' + N.titleKey(partBase(p.name)) : p.tags.album ? 'a:' + N.titleKey(p.tags.album) : 'n:' + N.titleKey(partBase(p.name)));
    for (const p of parts) {
      const k = segs.length >= 2 && !manyNames ? 'folder' : keyOf(p);
      (groups.get(k) || groups.set(k, []).get(k)).push(p);
    }
    const single = groups.size === 1;
    const jsonFile = files.find(f => /^metadata\.json$/i.test(f));
    let json = null, raw = null;
    if (jsonFile) {
      try { raw = JSON.parse(await fs.promises.readFile(path.join(dir, jsonFile), 'utf8')); json = S.fromMetadataJson(raw); }
      catch (e) { note(path.join(dir, jsonFile), 'error', `metadata.json could not be read: ${e.message}`); }
    }
    const cover = files.find(f => COVER_RE.test(f)) || null;
    for (const group of groups.values()) {
      let list = ordered(group);
      // The same m4b twice (There Is No Antimemetics Division.m4b and _1.m4b: the same chapters, the same length) is one
      // copy, not two parts: the first is used.
      const same = (a, b) => a.tags.chapters?.length > 1 && JSON.stringify((a.tags.chapters || []).map(c => c.title)) === JSON.stringify((b.tags.chapters || []).map(c => c.title))
        && Math.abs((a.tags.duration || 0) - (b.tags.duration || 0)) <= Math.max(1, (a.tags.duration || 0) * 0.01);
      if (list.length > 1 && list.every(p => same(list[0], p))) { note(list[1].path, 'warning', `${list.length} copies of the same audiobook here; the first is used`); list = list.slice(0, 1); }
      const first = list[0], t = first.tags || {};
      const folderTitle = segs.length >= 2 ? cleanName(path.basename(dir)) : null;
      const nameTitle = list.length === 1 && !folderTitle ? cleanName(N.stripExt(first.name)) : cleanName(partBase(first.name));
      const guess = folderTitle || cleanName(t.album) || nameTitle;
      const side = json && json.title && (single || N.sameTitle(json.title, guess) || N.sameTitle(json.title, t.album || '')) ? json : null;
      // The author: metadata.json, else the author's folder (Audiobookshelf's layout), else the artist tag. The artist
      // tag is often the narrator (A Game of Thrones: Roy Dotrice), so it is the narrator when it is not the author.
      const authorFolder = segs.length >= 1 && N.looksLikeName(cleanName(segs[0])) ? cleanName(segs[0]) : null;
      const authorName = side?.authors?.[0]?.name || authorFolder || t.artist || null;
      // "01 The Will of the Many": a number in front of the title is its place in a series, not the title.
      const title = untitled(side?.title || cleanName(t.album) || folderTitle?.replace(/\s*\(\d{4}\)$/, '') || nameTitle);
      // A metadata.json subtitle that is a whole description (Children of Time's) is not a subtitle.
      const subtitle = side?.subtitle && side.subtitle.length <= 150 ? side.subtitle : null;
      const fields = STD.standardize({
        title, subtitle, description: side?.description || (side?.subtitle && !subtitle ? side.subtitle : null), language: side?.language || null,
        year: side?.year || yearIn(path.basename(dir)) || (Number(t.year) || null), publisher: side?.publisher || null, isbn: side?.isbn || null, asin: side?.asin || null,
        genres: [...new Set(side?.subjects || [])].slice(0, 12),
        authors: side?.authors?.length ? side.authors.filter(a => !N.NOT_AUTHOR.test(a.name)) : authorName ? N.splitPeople(authorName).map(name => ({ name, sort: null })) : [],
        series: side?.series || null, seriesIndex: side?.seriesIndex ?? null, seriesAlso: [], identifiedBy: side ? 'metadata.json' : t.album ? 'tags' : 'file name',
        notes: [], tags: [], identifiers: {},
      });
      const mapped = G.mapSubjects([...(fields.genres || []), ...(fields.tags || [])]);
      fields.genres = mapped.genres; fields.tags = mapped.tags; fields.kind ||= mapped.kind;
      // The timeline: each part starts where the one before ends.
      let at = 0;
      const timeline = list.map(p => { const d = Number(p.tags.duration) || 0, out = { path: p.path, size: p.size, duration: Math.round(d * 1000) / 1000, start: Math.round(at * 1000) / 1000 }; at += d; return out; });
      const duration = Math.round(at * 1000) / 1000;
      // Chapters: Audiobookshelf's list, else the m4b's own (each part's, moved to where the part starts), else one per part.
      const sideChapters = side && Array.isArray(raw?.chapters) ? raw.chapters.map(c => ({ title: String(c.title || '').trim(), start: Number(c.start), end: Number(c.end) })).filter(c => Number.isFinite(c.start)) : [];
      let chapters = sideChapters.length > 1 ? sideChapters
        : list.flatMap((p, i) => (p.tags.chapters || []).map(c => ({ title: c.title, start: Math.round((timeline[i].start + c.start) * 1000) / 1000 })));
      if (chapters.length < 2) chapters = list.length > 1 ? timeline.map((p, i) => ({ title: `Part ${i + 1}`, start: p.start })) : [];
      chapters = chapters.map((c, i) => ({ title: c.title || `Chapter ${i + 1}`, start: c.start, end: Number.isFinite(c.end) ? c.end : (chapters[i + 1]?.start ?? duration) }));
      // A file whose length could not be read (its tags failed): the chapters' end, else the player finds it.
      if (!duration && chapters.length) { const end = Math.max(...chapters.map(c => c.end || 0)); if (list.length === 1 && end > 0) { timeline[0].duration = end; } }
      const artistNarrator = t.artist && N.personKey(t.artist) !== N.personKey(authorName || '') ? N.splitPeople(t.artist) : [];
      const narrators = side?.narrators?.length ? side.narrators : t.narrator ? N.splitPeople(t.narrator) : artistNarrator;
      const copyId = copyIdFor(first.path);
      books.push({ fields, narrators, copy: {
        id: copyId, format: N.extOf(first.name), path: first.path, size: list.reduce((n, p) => n + (p.size || 0), 0), mtime: Math.max(0, ...list.map(p => p.mtime || 0)),
        coverPath: single && cover ? path.join(dir, cover) : null, coverEntry: single && cover ? null : 'audio', folder: dir,
        parts: timeline, duration: duration || timeline.reduce((n, p) => n + (p.duration || 0), 0), chapters, sidecar: side && jsonFile ? path.join(dir, jsonFile) : null, abridged: raw && side ? (raw.abridged ? 1 : 0) : null,
        title: fields.title, author: fields.authors[0]?.name || null } });
      if (!fields.authors.length) note(first.path, 'warning', 'no author found');
    }
    if (json?.title && !single && !books.some(b => b.copy.sidecar === path.join(dir, jsonFile))) note(dir, 'warning', `metadata.json here describes "${json.title}", which matches no audiobook in the folder`);
  }
  stats.books = books.length;
  logger?.info?.('books', `Audiobooks read from ${root}: ${stats.books} audiobooks, ${stats.files} files`);
  return { books, notes, stats };
}

// The read written into the catalogue. → { books, attached, own, review }
function applyAudio(db, { books, notes = [] }, { root, now = () => new Date().toISOString() } = {}) {
  const at = now();
  const q = {
    link: db.prepare('SELECT * FROM book_audio_links WHERE copy_id = ?'),
    book: db.prepare('SELECT * FROM books WHERE id = ?'),
    byIdent: db.prepare(`SELECT i.book_id FROM book_identifiers i WHERE i.scheme = ? AND lower(i.value) = lower(?)
      AND EXISTS (SELECT 1 FROM book_copies c WHERE c.book_id = i.book_id AND c.kind <> 'audio') LIMIT 1`),
    ebookOf: db.prepare("SELECT 1 FROM book_copies WHERE book_id = ? AND kind <> 'audio' LIMIT 1"),
    byAuthor: db.prepare(`SELECT DISTINCT b.id, b.title FROM book_credits c JOIN book_people p ON p.id = c.person_id JOIN books b ON b.id = c.book_id
      WHERE c.role = 'author' AND EXISTS (SELECT 1 FROM book_copies x WHERE x.book_id = b.id AND x.kind <> 'audio')`),
    people: db.prepare('SELECT id, name FROM book_people'),
  };
  // Books that have an ebook, by each author's person key (aliases resolved as the people page joins them).
  const byPerson = new Map();
  const nameOf = new Map(q.people.all().map(p => [p.id, p.name]));
  for (const r of db.prepare(`SELECT c.person_id, b.id, b.title FROM book_credits c JOIN books b ON b.id = c.book_id
      WHERE c.role = 'author' AND EXISTS (SELECT 1 FROM book_copies x WHERE x.book_id = b.id AND x.kind <> 'audio')`).all()) {
    const k = N.personKey(nameOf.get(r.person_id) || ''); if (!k) continue;
    (byPerson.get(k) || byPerson.set(k, []).get(k)).push({ id: r.id, title: r.title });
  }
  const words = s => new Set(N.titleKey(s).split(' ').filter(w => w.length > 3));
  function place(f) {
    const ids = [['asin', f.asin], ['isbn', f.isbn]].filter(([, v]) => v);
    for (const [scheme, value] of ids) { const r = q.byIdent.get(scheme, String(value)); if (r) return { id: r.book_id, how: 'matched' }; }
    const author = f.authors[0]?.name;
    const same = bookIdFor(f.title, author);
    if (q.ebookOf.get(same)) return { id: same, how: 'matched' };
    const mine = author ? (byPerson.get(N.personKey(resolvePerson(db, author).name)) || byPerson.get(N.personKey(author)) || []) : [];
    const sure = mine.filter(b => N.sameTitle(b.title, f.title) || (f.subtitle && N.sameTitle(b.title, `${f.title} ${f.subtitle}`)));
    if (sure.length === 1) return { id: sure[0].id, how: 'matched' };
    const w = words(f.title);
    const likely = sure[0] || mine.find(b => [...words(b.title)].some(x => w.has(x)));
    return { id: same, how: 'new', candidate: likely?.id || null };
  }
  const up = {
    book: db.prepare(`INSERT INTO books (id, title, subtitle, sort_title, description, language, year, publisher, isbn, asin, genres, identified_by, notes, cover_copy_id,
        field_sources, kind, tags, updated_at)
      VALUES (@id, @title, @subtitle, @sort_title, @description, @language, @year, @publisher, @isbn, @asin, @genres, @identified_by, '[]', @cover_copy_id, @field_sources, @kind, @tags, @now)
      ON CONFLICT(id) DO UPDATE SET title=excluded.title, subtitle=excluded.subtitle, sort_title=excluded.sort_title, description=excluded.description,
        language=excluded.language, year=excluded.year, publisher=excluded.publisher, isbn=excluded.isbn, asin=excluded.asin, genres=excluded.genres,
        identified_by=excluded.identified_by, cover_copy_id=COALESCE(books.cover_copy_id, excluded.cover_copy_id), field_sources=excluded.field_sources,
        kind=excluded.kind, tags=excluded.tags, updated_at=excluded.updated_at`),
    copy: db.prepare(`INSERT INTO book_copies (id, book_id, kind, format, path, size, mtime, identified_by, cover_path, cover_entry, seen_at)
      VALUES (@id, @book_id, 'audio', @format, @path, @size, @mtime, @identified_by, @cover_path, @cover_entry, @now)
      ON CONFLICT(id) DO UPDATE SET book_id=excluded.book_id, kind='audio', format=excluded.format, path=excluded.path, size=excluded.size, mtime=excluded.mtime,
        identified_by=excluded.identified_by, cover_path=excluded.cover_path, cover_entry=excluded.cover_entry, seen_at=excluded.seen_at`),
    audio: db.prepare(`INSERT OR REPLACE INTO book_audio (copy_id, folder, parts, duration, chapters, narrators, sidecar, abridged, title, author)
      VALUES (@copy_id, @folder, @parts, @duration, @chapters, @narrators, @sidecar, @abridged, @title, @author)`),
    link: db.prepare(`INSERT INTO book_audio_links (copy_id, book_id, how, candidate, updated_at) VALUES (?, NULL, ?, ?, datetime('now'))
      ON CONFLICT(copy_id) DO UPDATE SET how = CASE WHEN book_audio_links.book_id IS NULL AND book_audio_links.how <> 'detached' THEN excluded.how ELSE book_audio_links.how END,
        candidate = CASE WHEN book_audio_links.book_id IS NULL AND book_audio_links.how <> 'detached' THEN excluded.candidate ELSE book_audio_links.candidate END,
        updated_at = datetime('now')`),
    ident: db.prepare('INSERT OR IGNORE INTO book_identifiers (book_id, scheme, value) VALUES (?, ?, ?)'),
    person: db.prepare('INSERT INTO book_people (id, name, sort_name) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, sort_name=COALESCE(excluded.sort_name, book_people.sort_name)'),
    cover: db.prepare('UPDATE books SET cover_copy_id = ? WHERE id = ? AND cover_copy_id IS NULL AND cover_file IS NULL'),
  };
  const out = { books: books.length, attached: 0, own: 0, review: 0 };
  // A copy deleted from the catalogue stays out (book_excluded_copies, as for ebooks).
  const excluded = new Set(db.prepare('SELECT id FROM book_excluded_copies').all().map(r => r.id));
  books = books.filter(b => !excluded.has(b.copy.id));
  out.books = books.length;
  db.transaction(() => {
    for (const b of books) {
      const f = b.fields, c = b.copy, link = q.link.get(c.id);
      let target;
      if (link?.book_id && q.book.get(link.book_id)) target = { id: link.book_id, how: link.how };
      else if (link?.how === 'detached') target = { id: 'bk_' + sha('audio:' + c.id), how: 'detached' };
      else target = place(f);
      const old = q.book.get(target.id), ownedByAudio = !q.ebookOf.get(target.id);
      if (ownedByAudio) {
        // An audiobook with no ebook is its own record: the scan sets its fields as the ebook scan does (a field a lookup
        // or an edit set, or a locked one, keeps its value).
        const locked = new Set(parse(old?.locked, [])), sources = parse(old?.field_sources, {});
        const keep = k => !!old && (locked.has(k) || (sources[k] && sources[k] !== 'file'));
        const v = (k, scanned, col = k) => (keep(k) ? old[col] : scanned);
        for (const k of ['title', 'subtitle', 'description', 'language', 'year', 'publisher', 'isbn', 'asin', 'genres', 'authors', 'series', 'kind', 'tags']) if (!keep(k)) sources[k] = 'file';
        const title = v('title', f.title);
        up.book.run({ id: target.id, title, subtitle: v('subtitle', f.subtitle || null), sort_title: STD.sortTitle(title), description: v('description', f.description || null),
          language: v('language', f.language || null), year: v('year', f.year || null), publisher: v('publisher', f.publisher || null), isbn: v('isbn', f.isbn || null),
          asin: v('asin', f.asin || null), genres: v('genres', JSON.stringify(f.genres || [])), identified_by: f.identifiedBy, cover_copy_id: c.id,
          field_sources: JSON.stringify(sources), kind: v('kind', f.kind || null), tags: v('tags', JSON.stringify(f.tags || [])), now: at });
        if (!keep('authors')) {
          db.prepare("DELETE FROM book_credits WHERE book_id = ? AND role = 'author'").run(target.id);
          f.authors.forEach((a, i) => {
            const r = resolvePerson(db, a.name);
            up.person.run(r.id, r.name, r.name === a.name ? a.sort || N.sortName(a.name) : N.sortName(r.name));
            db.prepare("INSERT OR IGNORE INTO book_credits (book_id, person_id, role, position) VALUES (?, ?, 'author', ?)").run(target.id, r.id, i);
          });
        }
        if (!keep('series') && f.series) {
          const sid = seriesIdFor(f.series);
          db.prepare('INSERT INTO book_series (id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name').run(sid, N.tidy(f.series));
          db.prepare('INSERT OR REPLACE INTO book_series_entries (book_id, series_id, position, sort, main) VALUES (?, ?, ?, ?, 1)')
            .run(target.id, sid, f.seriesIndex ?? null, Number.isFinite(parseFloat(f.seriesIndex)) ? parseFloat(f.seriesIndex) : null);
        }
        out.own++;
      } else out.attached++;
      up.copy.run({ id: c.id, book_id: target.id, format: c.format, path: c.path, size: c.size, mtime: c.mtime, identified_by: f.identifiedBy,
        cover_path: c.coverPath, cover_entry: c.coverEntry, now: at });
      up.audio.run({ copy_id: c.id, folder: c.folder, parts: JSON.stringify(c.parts), duration: c.duration, chapters: JSON.stringify(c.chapters),
        narrators: JSON.stringify(b.narrators || []), sidecar: c.sidecar, abridged: c.abridged, title: c.title, author: c.author });
      up.cover.run(c.id, target.id);
      if (f.asin) up.ident.run(target.id, 'asin', f.asin);
      if (f.isbn && ownedByAudio) up.ident.run(target.id, 'isbn', f.isbn);
      up.link.run(c.id, target.how, target.candidate || null);
      if (target.how === 'new' && target.candidate && !link?.dismissed) out.review++;
    }
    // Audio copies under this folder that were not found: their files are gone.
    const seen = new Set(books.map(b => b.copy.id)), prefix = path.resolve(root) + path.sep;
    for (const c of db.prepare("SELECT id, path FROM book_copies WHERE kind = 'audio'").all()) {
      if (!seen.has(c.id) && path.resolve(c.path).startsWith(prefix)) { db.prepare('DELETE FROM book_copies WHERE id = ?').run(c.id); db.prepare('DELETE FROM book_audio WHERE copy_id = ?').run(c.id); }
    }
    db.exec(`DELETE FROM book_audio WHERE copy_id NOT IN (SELECT id FROM book_copies);
      UPDATE books SET cover_copy_id = NULL WHERE cover_copy_id IS NOT NULL AND cover_copy_id NOT IN (SELECT id FROM book_copies);
      DELETE FROM books WHERE id NOT IN (SELECT DISTINCT book_id FROM book_copies);
      DELETE FROM book_credits WHERE book_id NOT IN (SELECT id FROM books);
      DELETE FROM book_series_entries WHERE book_id NOT IN (SELECT id FROM books);
      DELETE FROM book_people WHERE id NOT IN (SELECT DISTINCT person_id FROM book_credits);
      DELETE FROM book_series WHERE id NOT IN (SELECT DISTINCT series_id FROM book_series_entries);
      DELETE FROM book_identifiers WHERE book_id NOT IN (SELECT id FROM books);`);
    // A book whose cover went with a removed copy takes another copy's.
    db.exec(`UPDATE books SET cover_copy_id = (SELECT c.id FROM book_copies c WHERE c.book_id = books.id ORDER BY c.cover_path IS NULL, c.kind = 'audio' LIMIT 1)
      WHERE cover_copy_id IS NULL AND cover_file IS NULL`);
  })();
  for (const n of notes) if (n.level === 'error') out.errors = (out.errors || 0) + 1;
  return out;
}

// What an audio copy is, for the book page and the player. → { copyId, format, duration, chapters, narrators, parts: n, … }
// Narrators: the copy's own (its tags or metadata.json), else the catalog's for the book (books.narrators, 2026-12-06).
function audioOf(db, bookId) {
  return db.prepare(`SELECT c.id, c.format, c.size, a.duration, a.chapters, a.narrators, a.parts, a.abridged, a.title, l.how, l.candidate, b.narrators AS book_narrators
      FROM book_copies c JOIN book_audio a ON a.copy_id = c.id LEFT JOIN book_audio_links l ON l.copy_id = c.id LEFT JOIN books b ON b.id = c.book_id
      WHERE c.book_id = ? AND c.kind = 'audio' ORDER BY c.id`)
    .all(String(bookId)).map(r => ({ copyId: r.id, format: r.format, size: r.size, duration: r.duration, chapters: parse(r.chapters, []),
      narrators: parse(r.narrators, []).length ? parse(r.narrators, []) : parse(r.book_narrators, []),
      parts: parse(r.parts, []).length, abridged: r.abridged == null ? null : !!r.abridged, title: r.title, how: r.how || null }));
}

// An admin's choice: attach an audio copy to another book, or give it a book of its own (detach). Kept across scans.
function attach(db, copyId, bookId) {
  const c = db.prepare("SELECT id, book_id FROM book_copies WHERE id = ? AND kind = 'audio'").get(String(copyId));
  if (!c) throw Object.assign(new Error('Audiobook not found'), { status: 404 });
  const b = db.prepare('SELECT id FROM books WHERE id = ?').get(String(bookId));
  if (!b) throw Object.assign(new Error('Book not found'), { status: 404 });
  db.transaction(() => {
    db.prepare("INSERT INTO book_audio_links (copy_id, book_id, how, updated_at) VALUES (?, ?, 'attached', datetime('now')) ON CONFLICT(copy_id) DO UPDATE SET book_id = excluded.book_id, how = 'attached', candidate = NULL, updated_at = datetime('now')").run(c.id, b.id);
    db.prepare('UPDATE book_copies SET book_id = ? WHERE id = ?').run(b.id, c.id);
    db.prepare('UPDATE books SET cover_copy_id = ? WHERE id = ? AND cover_copy_id IS NULL AND cover_file IS NULL').run(c.id, b.id);
    cleanup(db, c.book_id);
  })();
  return { bookId: b.id };
}
function detach(db, copyId) {
  const c = db.prepare("SELECT c.id, c.book_id, a.title, a.author FROM book_copies c JOIN book_audio a ON a.copy_id = c.id WHERE c.id = ? AND c.kind = 'audio'").get(String(copyId));
  if (!c) throw Object.assign(new Error('Audiobook not found'), { status: 404 });
  const id = 'bk_' + sha('audio:' + c.id);
  const from = db.prepare('SELECT * FROM books WHERE id = ?').get(c.book_id);
  db.transaction(() => {
    db.prepare("INSERT INTO book_audio_links (copy_id, book_id, how, updated_at) VALUES (?, NULL, 'detached', datetime('now')) ON CONFLICT(copy_id) DO UPDATE SET book_id = NULL, how = 'detached', candidate = NULL, updated_at = datetime('now')").run(c.id);
    // Its own record, named as its files name it, until the next audio scan fills it in.
    db.prepare(`INSERT OR IGNORE INTO books (id, title, sort_title, cover_copy_id, field_sources, kind, genres, tags, notes) VALUES (?, ?, ?, ?, '{}', ?, '[]', '[]', '[]')`)
      .run(id, c.title || from?.title || 'Audiobook', STD.sortTitle(c.title || from?.title || 'Audiobook'), c.id, from?.kind || null);
    if (c.author) { const r = resolvePerson(db, c.author); db.prepare('INSERT INTO book_people (id, name, sort_name) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING').run(r.id, r.name, N.sortName(r.name)); db.prepare("INSERT OR IGNORE INTO book_credits (book_id, person_id, role, position) VALUES (?, ?, 'author', 0)").run(id, r.id); }
    db.prepare('UPDATE book_copies SET book_id = ? WHERE id = ?').run(id, c.id);
    db.prepare('UPDATE books SET cover_copy_id = NULL WHERE id = ? AND cover_copy_id = ?').run(c.book_id, c.id);
    cleanup(db, c.book_id);
  })();
  return { bookId: id };
}
// A book left with no copy goes (its cover taken from another copy first).
function cleanup(db, bookId) {
  db.prepare(`UPDATE books SET cover_copy_id = (SELECT c.id FROM book_copies c WHERE c.book_id = books.id ORDER BY c.cover_path IS NULL, c.kind = 'audio' LIMIT 1)
    WHERE id = ? AND (cover_copy_id IS NULL OR cover_copy_id NOT IN (SELECT id FROM book_copies WHERE book_id = books.id)) AND cover_file IS NULL`).run(bookId);
  if (!db.prepare('SELECT 1 FROM book_copies WHERE book_id = ?').get(bookId)) {
    for (const t of ['book_credits', 'book_series_entries', 'book_identifiers']) db.prepare(`DELETE FROM ${t} WHERE book_id = ?`).run(bookId);
    db.prepare('DELETE FROM books WHERE id = ?').run(bookId);
  }
}
// Audiobooks the scan could not place for sure: each with the book it may belong to.
function reviewList(db) {
  return db.prepare(`SELECT l.copy_id, l.candidate, c.book_id, a.title, a.author, a.duration, b.title AS candidate_title
      FROM book_audio_links l JOIN book_copies c ON c.id = l.copy_id JOIN book_audio a ON a.copy_id = l.copy_id JOIN books b ON b.id = l.candidate
      WHERE l.how = 'new' AND l.candidate IS NOT NULL AND l.dismissed = 0 ORDER BY a.author, a.title`).all()
    .map(r => ({ copyId: r.copy_id, bookId: r.book_id, title: r.title, author: r.author, duration: r.duration, candidate: { id: r.candidate, title: r.candidate_title } }));
}
const dismissReview = (db, copyId) => db.prepare('UPDATE book_audio_links SET dismissed = 1 WHERE copy_id = ?').run(String(copyId)).changes;

// Tags kept per file (book_audio_probe), read again when its size or time changes.
function probeCache(db) {
  const get = db.prepare('SELECT size, mtime, tags FROM book_audio_probe WHERE path = ?'), put = db.prepare('INSERT OR REPLACE INTO book_audio_probe (path, size, mtime, tags) VALUES (?, ?, ?, ?)');
  return {
    // (Tags read before a narrator tag of the file's own was looked for (2026-12-06, v 2), with no narrator found then:
    // read once more.)
    get: (p, st) => {
      const r = st && get.get(p), tags = r && r.size === st.size && r.mtime === Math.round(st.mtimeMs) ? parse(r.tags, null) : null;
      return tags && (tags.v >= 2 || tags.narrator) ? tags : null;
    },
    put: (p, st, tags) => { if (st) put.run(p, st.size, Math.round(st.mtimeMs), JSON.stringify({ ...tags, v: 2 })); },
  };
}

// A scan of the audiobook folder, one at a time.
function createAudioScanner({ db, logger = null, getRoot, probeFile = probe, afterApply = () => {} }) {
  let running = null, last = null;
  async function scan() {
    if (running) return running;
    running = (async () => {
      const root = getRoot();
      try {
        if (!root || !fs.existsSync(root)) return (last = { skipped: true, root, at: new Date().toISOString() });
        const result = await readAudioLibrary(root, { logger, probeFile, cache: probeCache(db) });
        const applied = applyAudio(db, result, { root });
        try { afterApply(); } catch (e) { logger?.warn?.('books', 'After the audiobooks scan', e.message); }
        last = { root, at: new Date().toISOString(), ...result.stats, ...applied, notes: result.notes.slice(0, 200) };
        logger?.info?.('books', `Audiobooks scan finished: ${applied.books} audiobooks (${applied.attached} with an ebook, ${applied.own} on their own, ${applied.review} to check)`);
        return last;
      } catch (e) {
        logger?.warn?.('books', 'Audiobooks scan failed', e.message);
        return (last = { error: e.message, root, at: new Date().toISOString() });
      }
    })().finally(() => { running = null; });
    return running;
  }
  return { scan, isRunning: () => !!running, last: () => last };
}

module.exports = { nativeNarrator, readAudioLibrary, applyAudio, createAudioScanner, audioOf, attach, detach, reviewList, dismissReview, pictureOf, probe, cleanName, partBase, partNo, ordered, copyIdFor };
