'use strict';
// ─── Books: writing the standard record to disk (2026-11-26; design doc "Metadata standard") ───
// User's choices (2026-11-26): write it beside the book AND inside EPUB and PDF files; delete the old
// Calibre/Audiobookshelf metadata files outright once Omnibus has read them; write automatically once a book
// is settled (a sure match, a review pick or an edit).
//   metadata.opf       Calibre's OPF 2.0 layout + omnibus:* entries, in the book's folder when the folder holds
//                      only this book; "<book file name>.opf" when it shares the folder (until post-processing
//                      gives every book its own folder).
//   inside an EPUB     the package's <metadata> rewritten (its unique identifier, cover entry and anything
//                      the reader needs are kept); skipped for DRM-protected files.
//   inside a PDF       Title, Author, Subject, Keywords and XMP (dc:identifier urn:isbn …) with exiftool, as an
//                      appended update; skipped for encrypted PDFs.
// Safety: only files under the books folder are touched (real paths, no links followed); every new file is
// written beside the old one, read back and checked, then renamed over it, so a failed write leaves the
// original; book files are never deleted. plan() says what write() would do, without doing it.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const yauzl = require('yauzl');
const ZipArchive = require('archiver').ZipArchive;
const N = require('./names');
const S = require('./sidecars');

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
const ROLE = { author: 'aut', editor: 'edt', translator: 'trl', illustrator: 'ill', narrator: 'nrt' };
const SCHEME = { isbn: 'ISBN', asin: 'AMAZON', google: 'GOOGLE', openlibrary_work: 'OPENLIBRARY', openlibrary_edition: 'OPENLIBRARY-EDITION', hardcover: 'HARDCOVER', calibre_uuid: 'uuid' };
const run = (cmd, args) => new Promise(resolve => execFile(cmd, args, { timeout: 60000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || err?.message || '') })));

// The book's record from the catalogue, in the shape the writer uses.
// The statements, prepared once per database (2026-11-27: the status of every book is worked out on each status
// refresh; preparing five statements per book each time kept the server busy enough to stall a write).
const STMTS = new WeakMap();
function stmts(db) {
  let s = STMTS.get(db);
  if (!s) {
    s = { book: db.prepare('SELECT * FROM books WHERE id = ?'),
      people: db.prepare('SELECT p.name, p.sort_name AS sort, c.role FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? ORDER BY c.position'),
      series: db.prepare('SELECT s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? AND e.main = 1'),
      also: db.prepare('SELECT s.name, e.position FROM book_series_entries e JOIN book_series s ON s.id = e.series_id WHERE e.book_id = ? AND e.main = 0 ORDER BY s.name'),
      ids: db.prepare('SELECT scheme, value FROM book_identifiers WHERE book_id = ? ORDER BY scheme'),
      copies: db.prepare("SELECT id, format, path, cover_path FROM book_copies WHERE book_id = ? AND kind <> 'audio' ORDER BY format"),   // metadata.opf beside the ebooks only
      // Additional tags (2026-12-07, tagging v2; extraTags.js): the classifier's, an admin's and those read from a file.
      // Terms carried over from the scheme (source 'scheme') are already among the tags.
      extra: (() => { try { return db.prepare("SELECT term, weight FROM book_extra_tags WHERE book_id = ? AND source <> 'scheme' ORDER BY weight DESC, term"); } catch { return null; } })() };
    STMTS.set(db, s);
  }
  return s;
}
function recordFor(db, bookId) {
  const q = stmts(db);
  const b = q.book.get(bookId);
  if (!b) return null;
  const people = q.people.all(bookId);
  const series = q.series.get(bookId);
  // Other series (series.js): only when there are some, so the hash of a book in one series is as before.
  const also = q.also.all(bookId);
  const ids = q.ids.all(bookId);
  const copies = q.copies.all(bookId);
  // Only when there are some, so the hash of a book without them is as before.
  const extra = q.extra ? q.extra.all(bookId) : [];
  return { id: b.id, title: b.title, subtitle: b.subtitle, sortTitle: b.sort_title, people, series: series?.name || null, seriesIndex: series?.position || null, seriesAlso: also.length ? also : undefined,
    line: b.line, lineIndex: b.line_index, firstPublished: b.first_published, year: b.year, editionDate: b.edition_date, publisher: b.publisher, language: b.language,
    pages: b.pages, description: b.description, genres: parse(b.genres, []), tags: parse(b.tags, []), extraTags: extra.length ? extra : undefined, kind: b.kind, audience: b.audience,
    isbn: b.isbn, identifiers: ids, status: b.metadata_status, sources: parse(b.field_sources, {}), locked: parse(b.locked, []), copies };
}
// What the record says, as one hash: a book is written again when it changes.
const recordHash = r => crypto.createHash('sha1').update(JSON.stringify({ ...r, copies: undefined, sources: undefined, status: undefined })).digest('hex').slice(0, 16);

// ── metadata.opf ──────────────────────────────────────────────────
function metadataElements(r, { epub3 = false, keepIds = [] } = {}) {
  const out = [];
  const uid = r.identifiers.find(i => i.scheme === 'calibre_uuid')?.value;
  for (const i of r.identifiers) {
    // Already in the package as its unique identifier ("urn:isbn:978…" counts as the same ISBN).
    if (keepIds.some(k => String(k).replace(/^urn:[a-z]+:/i, '').replace(/[-\s]/g, '') === String(i.value).replace(/[-\s]/g, ''))) continue;
    if (i.scheme === 'calibre_uuid') continue;
    out.push(`<dc:identifier opf:scheme="${SCHEME[i.scheme] || esc(i.scheme.toUpperCase())}">${esc(i.value)}</dc:identifier>`);
  }
  out.push(`<dc:title>${esc(r.title)}</dc:title>`);
  r.people.forEach((p, n) => {
    if (epub3) { out.push(`<dc:creator id="omnibus-creator-${n}">${esc(p.name)}</dc:creator>`, `<meta refines="#omnibus-creator-${n}" property="role" scheme="marc:relators">${ROLE[p.role] || 'aut'}</meta>`, `<meta refines="#omnibus-creator-${n}" property="file-as">${esc(p.sort || N.sortName(p.name))}</meta>`); }
    else out.push(`<dc:creator opf:role="${ROLE[p.role] || 'aut'}" opf:file-as="${esc(p.sort || N.sortName(p.name))}">${esc(p.name)}</dc:creator>`);
  });
  if (r.publisher) out.push(`<dc:publisher>${esc(r.publisher)}</dc:publisher>`);
  const date = r.editionDate && /^\d{4}(-\d{2}(-\d{2})?)?$/.test(r.editionDate) ? r.editionDate : r.year || r.firstPublished;
  if (date) out.push(`<dc:date>${esc(date)}</dc:date>`);
  if (r.language) out.push(`<dc:language>${esc(r.language)}</dc:language>`);
  if (r.description) out.push(`<dc:description>${esc(r.description)}</dc:description>`);
  for (const g of r.genres) out.push(`<dc:subject>${esc(g)}</dc:subject>`);
  const meta = (name, content) => (content == null || content === '' ? null : `<meta name="${name}" content="${esc(content)}"/>`);
  out.push(meta('calibre:title_sort', r.sortTitle && r.sortTitle !== r.title.toLowerCase() ? r.sortTitle : null));
  if (r.series) {
    out.push(meta('calibre:series', r.series), meta('calibre:series_index', r.seriesIndex ?? '1'));
    if (epub3) out.push('<meta property="belongs-to-collection" id="omnibus-series">' + esc(r.series) + '</meta>', '<meta refines="#omnibus-series" property="collection-type">series</meta>',
      r.seriesIndex != null ? `<meta refines="#omnibus-series" property="group-position">${esc(r.seriesIndex)}</meta>` : null);
  }
  out.push(meta('omnibus:version', '1'), meta('omnibus:subtitle', r.subtitle), meta('omnibus:line', r.line), meta('omnibus:line_index', r.lineIndex),
    meta('omnibus:first_published', r.firstPublished), meta('omnibus:pages', r.pages), meta('omnibus:kind', r.kind), meta('omnibus:audience', r.audience),
    meta('omnibus:tags', r.tags.length ? JSON.stringify(r.tags) : null), meta('omnibus:extra_tags', r.extraTags?.length ? JSON.stringify(r.extraTags) : null), meta('omnibus:series_also', r.seriesAlso?.length ? JSON.stringify(r.seriesAlso) : null), meta('omnibus:status', r.status), meta('omnibus:sources', JSON.stringify(r.sources)),
    meta('omnibus:locked', r.locked.length ? JSON.stringify(r.locked) : null));
  return { elements: out.filter(Boolean), uid };
}
function buildOpf(r, { coverFile = null } = {}) {
  const { elements, uid } = metadataElements(r);
  const id = uid || r.id;
  return `<?xml version='1.0' encoding='utf-8'?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uuid_id" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:identifier opf:scheme="uuid" id="uuid_id">${esc(id)}</dc:identifier>
    ${elements.join('\n    ')}
  </metadata>${coverFile ? `\n  <guide>\n    <reference type="cover" title="Cover" href="${esc(coverFile)}"/>\n  </guide>` : ''}
</package>
`;
}

// ── Paths and safety ───────────────────────────────────────────────
function inside(root, p) {
  const real = fs.realpathSync(root);
  let target; try { target = fs.realpathSync(p); } catch { target = path.join(fs.realpathSync(path.dirname(p)), path.basename(p)); }
  return target === real || target.startsWith(real + path.sep);
}
async function atomicWrite(file, data) {
  const tmp = `${file}.omnibus-tmp`;
  await fs.promises.writeFile(tmp, data);
  await fs.promises.rename(tmp, file);
}

// Where this book's sidecar goes, and which old metadata files describe it.
function sidecarPlan(root, r) {
  const files = r.copies.map(c => c.path);
  const dir = path.dirname(files[0]);
  let names = []; try { names = fs.readdirSync(dir); } catch {}
  const bookFiles = names.filter(n => N.BOOK_FORMATS.has(N.extOf(n)));
  const own = new Set(files.filter(f => path.dirname(f) === dir).map(f => path.basename(f)));
  // metadata.opf only in a folder that is this book's own (Calibre's "Title (id)", Audiobookshelf's book
  // folder): the only book there AND the folder named after it or already holding a metadata file. A book
  // lying alone in an author's folder ("Neal Asher/Dark Agent.mobi") gets "Dark Agent.opf", so a second book
  // added there later does not collide with it, and the folder's cover.jpg is not taken as its cover.
  const stem = N.stripExt(path.basename(files[0]));
  const folder = path.basename(dir).replace(/\s*\(\d+\)\s*$/, '');
  const alone = bookFiles.every(n => own.has(n))
    && (N.sameTitle(folder, r.title) || N.sameTitle(folder, stem) || names.includes('metadata.opf') || names.includes('metadata.json'));
  const target = path.join(dir, alone ? 'metadata.opf' : `${stem}.opf`);
  const cover = names.find(n => /^cover\.(jpe?g|png|webp)$/i.test(n)) || null;
  // Old files to delete: Audiobookshelf's metadata.json and Calibre's metadata.opf, when they describe this
  // book (always in a folder of its own; in a shared folder only when their title is this book's).
  const old = [];
  for (const n of ['metadata.json', 'metadata.opf']) {
    const p = path.join(dir, n);
    if (!names.includes(n) || p === target) continue;
    if (alone) old.push(p);
    else {
      try {
        const t = n.endsWith('.json') ? JSON.parse(fs.readFileSync(p, 'utf8')).title : /<dc:title[^>]*>([^<]*)</i.exec(fs.readFileSync(p, 'utf8'))?.[1];
        if (t && N.sameTitle(t, r.title)) old.push(p);
      } catch {}
    }
  }
  return { dir, alone, target, coverFile: alone ? cover : null, old };
}

// ── Inside an EPUB ─────────────────────────────────────────────────
const openZip = file => new Promise((res, rej) => yauzl.open(file, { lazyEntries: true, autoClose: false }, (e, z) => (e ? rej(e) : res(z))));
function entries(zip) {
  return new Promise((res, rej) => { const all = []; zip.on('entry', e => { all.push(e); zip.readEntry(); }); zip.on('end', () => res(all)); zip.on('error', rej); zip.readEntry(); });
}
const streamOf = (zip, e) => new Promise((res, rej) => zip.openReadStream(e, (err, s) => (err ? rej(err) : res(s))));
async function readText(zip, e) { const s = await streamOf(zip, e); const parts = []; for await (const c of s) parts.push(c); return Buffer.concat(parts).toString('utf8'); }

// The new package document: <metadata> rebuilt from the record. Kept from the old one: the identifier the
// package names as unique (font obfuscation depends on it), the cover entry, and dcterms:modified (updated).
function rewritePackage(opfText, r) {
  const m = /<((?:\w+:)?metadata)\b([^>]*)>([\s\S]*?)<\/\1>/.exec(opfText);
  if (!m) throw new Error('The EPUB has no <metadata> to rewrite');
  const version = /<(?:\w+:)?package\b[^>]*\bversion="([^"]+)"/.exec(opfText)?.[1] || '2.0';
  const epub3 = /^3/.test(version);
  const uidName = /<(?:\w+:)?package\b[^>]*\bunique-identifier="([^"]+)"/.exec(opfText)?.[1];
  const keep = [];
  const uidEl = uidName && new RegExp(`<dc:identifier\\b[^>]*\\bid="${uidName}"[^>]*>[\\s\\S]*?</dc:identifier>`).exec(m[3]);
  if (uidEl) keep.push(uidEl[0]);
  const uidValue = uidEl ? uidEl[0].replace(/<[^>]+>/g, '').trim() : null;
  if (uidName) for (const x of m[3].match(new RegExp(`<meta\\b[^>]*refines="#${uidName}"[^>]*>[\\s\\S]*?</meta>`, 'g')) || []) keep.push(x);
  const cover = /<meta\b[^>]*name="cover"[^>]*\/?>(?:<\/meta>)?/.exec(m[3]); if (cover) keep.push(cover[0]);
  if (epub3) keep.push(`<meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</meta>`);
  const { elements } = metadataElements(r, { epub3, keepIds: uidValue ? [uidValue] : [] });
  let open = m[2];
  if (!/xmlns:dc=/.test(open) && !/xmlns:dc=/.test(opfText.slice(0, m.index))) open += ' xmlns:dc="http://purl.org/dc/elements/1.1/"';
  if (!/xmlns:opf=/.test(open) && !/xmlns:opf=/.test(opfText.slice(0, m.index))) open += ' xmlns:opf="http://www.idpf.org/2007/opf"';
  const body = `\n    ${[...keep, ...elements].join('\n    ')}\n  `;
  return opfText.slice(0, m.index) + `<${m[1]}${open}>${body}</${m[1]}>` + opfText.slice(m.index + m[0].length);
}

async function writeEpub(file, r, progress = {}) {
  progress.step = 'opening the EPUB';
  const zip = await openZip(file);
  let list, tmp = null;
  try {
    list = await entries(zip);
    const names = list.map(e => e.fileName);
    if (names.includes('META-INF/rights.xml')) return { skipped: 'protected (DRM)' };
    const enc = list.find(e => e.fileName === 'META-INF/encryption.xml');
    if (enc && /Algorithm="(?!http:\/\/www\.idpf\.org\/2008\/embedding|http:\/\/ns\.adobe\.com\/pdf\/enc#RC)/.test(await readText(zip, enc))) return { skipped: 'protected (DRM)' };
    const container = list.find(e => e.fileName === 'META-INF/container.xml');
    const opfPath = container && /full-path="([^"]+)"/.exec(await readText(zip, container))?.[1];
    const opfEntry = opfPath && list.find(e => e.fileName === opfPath);
    if (!opfEntry) return { skipped: 'no package document' };
    const newOpf = rewritePackage(await readText(zip, opfEntry), r);
    // The new copy is built in the server's own temporary folder and copied beside the book once (2026-11-27: on the
    // test server the books folder is a Windows folder shared into Docker, where an EPUB built in place took over 120 s;
    // here it takes well under a second). It replaces the book only after it reads back.
    tmp = path.join(os.tmpdir(), `omnibus-epub-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.epub`);
    progress.step = 'writing the new copy';
    const out = fs.createWriteStream(tmp), a = new ZipArchive({ zlib: { level: 6 } });
    const closed = new Promise((resolve, reject) => { out.on('close', resolve); out.on('error', reject); a.on('error', reject); });
    a.pipe(out);
    // mimetype first and stored, as EPUB requires; every other entry copied in its order, the package replaced.
    a.append('application/epub+zip', { name: 'mimetype', store: true });
    for (const e of list) {
      if (e.fileName === 'mimetype' || /\/$/.test(e.fileName)) continue;
      if (e === opfEntry) { a.append(newOpf, { name: e.fileName }); continue; }
      const s = await streamOf(zip, e); const parts = []; for await (const c of s) parts.push(c);
      a.append(Buffer.concat(parts), { name: e.fileName, store: e.compressionMethod === 0, date: e.getLastModDate() });
    }
    progress.step = 'finishing the new copy';
    await a.finalize();
    await closed;
    progress.step = 'reading the new copy back';
    // Read the new file back before it replaces the old one.
    const check = await S.readEpub(tmp);
    if (N.titleKey(check.title) !== N.titleKey(r.title)) { fs.rmSync(tmp, { force: true }); throw new Error('The rewritten EPUB did not read back correctly'); }
    const z2 = await openZip(tmp); const n2 = (await entries(z2)).filter(e => !/\/$/.test(e.fileName)).length; z2.close();
    if (n2 !== list.filter(e => !/\/$/.test(e.fileName)).length + (list.some(e => e.fileName === 'mimetype') ? 0 : 1)) { fs.rmSync(tmp, { force: true }); throw new Error('The rewritten EPUB lost files'); }
    zip.close();
    progress.step = 'putting the new copy in place';
    const beside = `${file}.omnibus-tmp`;
    await fs.promises.copyFile(tmp, beside);
    await fs.promises.rename(beside, file);
    return { written: true };
  } finally { try { zip.close(); } catch {} if (tmp) fs.promises.rm(tmp, { force: true }).catch(() => {}); }
}

// ── Inside a PDF ───────────────────────────────────────────────────
async function writePdf(file, r) {
  const info = await run('pdfinfo', [file]);
  if (/^Encrypted:\s+yes/m.test(info.stdout)) return { skipped: 'encrypted' };
  const authors = r.people.filter(p => p.role === 'author' || p.role === 'editor').map(p => p.name);
  const isbn = r.isbn || r.identifiers.find(i => i.scheme === 'isbn')?.value;
  const args = ['-q', '-overwrite_original', '-m',
    `-PDF:Title=${r.title}${r.subtitle ? `: ${r.subtitle}` : ''}`, `-PDF:Author=${authors.join('; ')}`, `-PDF:Subject=${r.subtitle || ''}`, `-PDF:Keywords=${r.genres.join('; ')}`,
    `-XMP-dc:Title=${r.title}`, ...authors.map(a => `-XMP-dc:Creator+=${a}`), `-XMP-dc:Publisher=${r.publisher || ''}`, `-XMP-dc:Language=${r.language || ''}`,
    `-XMP-dc:Description=${(r.description || '').slice(0, 2000)}`, ...(isbn ? [`-XMP-dc:Identifier=urn:isbn:${isbn}`] : []),
    ...(r.firstPublished || r.year ? [`-XMP-dc:Date=${r.firstPublished || r.year}`] : []), ...r.genres.map(g => `-XMP-dc:Subject+=${g}`), file];
  const res = await run('exiftool', args);
  if (!res.ok) throw new Error(`exiftool could not write the PDF: ${res.stderr.trim().slice(0, 200)}`);
  const back = await run('pdfinfo', [file]);
  if (!new RegExp(`^Title:\\s+${r.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm').test(back.stdout)) throw new Error('The PDF did not read back correctly');
  return { written: true };
}

// ── The plan and the write ─────────────────────────────────────────
const FILE_TIMEOUT_MS = 120000;
function withTimeout(promise, ms, message) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(typeof message === 'function' ? message() : message)), ms); t.unref?.(); })]).finally(() => clearTimeout(t));
}
function createBookWriter({ db, getRoot, logger = null, embed = { epub: true, pdf: true }, cleanup = () => true }) {
  // What write() would do for this book. → { sidecar, opf, files: [{ path, format, action }], delete: [paths], record }
  function plan(bookId) {
    const r = recordFor(db, bookId);
    if (!r) throw new Error('Book not found');
    if (!r.copies.length) throw new Error('The book has no files');
    const root = getRoot();
    const sc = sidecarPlan(root, r);
    const files = r.copies.map(c => ({ path: c.path, format: c.format,
      action: c.format === 'epub' && embed.epub ? 'write metadata inside the EPUB' : c.format === 'pdf' && embed.pdf ? 'write metadata inside the PDF' : 'unchanged' }));
    return { record: r, hash: recordHash(r), sidecar: sc.target, alone: sc.alone, opf: buildOpf(r, { coverFile: sc.coverFile }), files,
      delete: cleanup() ? sc.old : [], outside: [sc.target, ...files.map(f => f.path), ...sc.old].filter(p => !inside(root, p)) };
  }

  // Write it. Stops before touching anything when a path is outside the books folder.
  // One write per book at a time: a second ask while one is going gets the same result (2026-11-27: Between
  // Muslims sat on "Writing" with its rewritten copy finished but never put in place). A file that takes longer
  // than FILE_TIMEOUT_MS is left as it was and reported, so one file cannot hold up the whole run.
  const writing = new Map();
  function write(bookId) {
    if (writing.has(bookId)) return writing.get(bookId);
    const w = writeOnce(bookId).finally(() => writing.delete(bookId));
    writing.set(bookId, w);
    return w;
  }
  async function writeOnce(bookId) {
    const p = plan(bookId);
    if (p.outside.length) throw new Error(`Refused: outside the books folder: ${p.outside.join(', ')}`);
    const done = { sidecar: null, files: [], deleted: [], skipped: [], errors: [] };
    for (const f of p.files) {
      try {
        const progress = { step: 'starting' };
        const work = f.format === 'epub' && embed.epub ? writeEpub(f.path, p.record, progress) : f.format === 'pdf' && embed.pdf ? writePdf(f.path, p.record) : null;
        const res = work && await withTimeout(work, FILE_TIMEOUT_MS, () => `took longer than ${FILE_TIMEOUT_MS / 1000} s (${progress.step}); the file was left as it was`);
        if (res?.written) done.files.push(f.path); else if (res?.skipped) done.skipped.push(`${path.basename(f.path)}: ${res.skipped}`);
      } catch (e) { done.errors.push(`${path.basename(f.path)}: ${e.message}`); }
    }
    await atomicWrite(p.sidecar, p.opf);
    done.sidecar = p.sidecar;
    // The old Calibre / Audiobookshelf files go once the new one is written and reads back.
    const check = await S.readSidecarOpf(p.sidecar);
    if (N.titleKey(check.title) === N.titleKey(p.record.title)) {
      for (const old of p.delete) { try { fs.unlinkSync(old); done.deleted.push(old); } catch (e) { done.errors.push(`${path.basename(old)}: ${e.message}`); } }
    } else done.errors.push('metadata.opf did not read back correctly; old files kept');
    db.prepare("UPDATE books SET written_hash = ?, written_at = datetime('now') WHERE id = ?").run(p.hash, bookId);
    logger?.info?.('books-writer', `Metadata written: "${p.record.title}"`, { sidecar: path.basename(p.sidecar), files: done.files.length, deleted: done.deleted.length, skipped: done.skipped, errors: done.errors });
    return { ...done, hash: p.hash };
  }
  return { plan, write };
}

module.exports = { createBookWriter, buildOpf, rewritePackage, recordFor, recordHash };
