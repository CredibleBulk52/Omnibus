'use strict';
// ─── Books: metadata from sidecar files and from inside EPUBs (phase 1a, 2026-11-25) ───
// metadata.opf  Calibre's sidecar (and the package file inside every EPUB): Dublin Core title, creators,
//               identifiers, publisher, date, description, subjects; Calibre's series meta tags or
//               EPUB 3's belongs-to-collection with group-position.
// metadata.json Audiobookshelf's sidecar: title, subtitle, authors, narrators, series ["Name #3"],
//               genres, publishedYear, publisher, description, isbn, asin, language.
// Nothing here writes to a book file or folder.
const fs = require('fs');
const path = require('path');
const yauzl = require('yauzl');
const xml2js = require('xml2js');
const { splitPeople, tidy } = require('./names');
const { copyrightBlock, withCopyright } = require('./copyright');

const MAX_XML = 2 * 1024 * 1024, MAX_IMAGE = 25 * 1024 * 1024;
const strip = xml2js.processors.stripPrefix;
const text = v => { const x = Array.isArray(v) ? v[0] : v; return x == null ? '' : String(typeof x === 'object' ? (x._ ?? '') : x).trim(); };
const attr = (v, k) => { const x = Array.isArray(v) ? v[0] : v; return x && typeof x === 'object' && x.$ ? (x.$[k] ?? null) : null; };
const yearOf = s => { const m = /(\d{4})/.exec(String(s || '')); return m ? Number(m[1]) : null; };
const htmlToText = s => String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&rsquo;|&lsquo;/g, "'")
  .replace(/&ldquo;|&rdquo;/g, '"').replace(/&ndash;/g, '–').replace(/&mdash;/g, '—').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
function isbnOf(s) {
  const d = String(s || '').replace(/[-\s]/g, '');
  const m = /(97[89]\d{10})|(?:^|\D)(\d{9}[\dXx])(?:\D|$)/.exec(d);
  return m ? (m[1] || m[2]).toUpperCase() : null;
}

// Parse OPF text. → { title, authors:[{name, sort}], description, publisher, year, language, isbn, asin,
//   calibreId, uuid, series, seriesIndex, subjects:[], coverHref, manifest } — fields absent when not given.
async function parseOpf(xml) {
  const doc = await xml2js.parseStringPromise(xml, { tagNameProcessors: [strip], attrNameProcessors: [strip], explicitArray: true });
  const pkg = doc.package || {};
  const md = (pkg.metadata || [])[0] || {};
  const out = { authors: [], subjects: [] };
  out.title = text(md.title) || null;
  for (const c of md.creator || []) {
    const role = attr([c], 'role');
    if (role && role !== 'aut' && role !== 'edt') continue;
    const names = splitPeople(text([c]));   // "Dodgson, Mark; Gann, David" in one creator: two people
    // An editor keeps the role (standard.js reads "(Editor)").
    names.forEach(name => out.authors.push({ name: role === 'edt' ? `${name} (Editor)` : name, sort: names.length === 1 ? attr([c], 'file-as') || null : null }));
  }
  out.description = md.description ? htmlToText(text(md.description)) || null : null;
  out.publisher = text(md.publisher) || null;
  out.year = yearOf(text(md.date));
  out.language = text(md.language) || null;
  for (const s of md.subject || []) { const v = text([s]); if (v) out.subjects.push(v); }
  for (const id of md.identifier || []) {
    const scheme = String(attr([id], 'scheme') || '').toLowerCase(), v = text([id]);
    if (scheme === 'calibre') out.calibreId = v;
    else if (scheme === 'uuid' || /^urn:uuid:/i.test(v)) out.uuid = v.replace(/^urn:uuid:/i, '');
    else if (scheme === 'amazon' || scheme === 'asin' || scheme === 'mobi-asin') out.asin = v;
    else if (!out.isbn && (scheme === 'isbn' || /isbn/i.test(v) || /^\d{9}[\dX]$|^97[89]\d{10}$/i.test(v.replace(/[-\s]/g, '')))) out.isbn = isbnOf(v);
  }
  const metas = md.meta || [];
  const metaByName = n => { const m = metas.find(x => x.$ && x.$.name === n); return m ? m.$.content : null; };
  out.series = metaByName('calibre:series') || null;
  out.seriesIndex = metaByName('calibre:series_index') || null;
  if (!out.series) {   // EPUB 3: <meta property="belongs-to-collection" id="c">Name</meta> + group-position
    const coll = metas.find(x => x.$ && x.$.property === 'belongs-to-collection');
    if (coll) {
      out.series = text([coll]) || null;
      const pos = coll.$.id && metas.find(x => x.$ && x.$.refines === '#' + coll.$.id && x.$.property === 'group-position');
      out.seriesIndex = pos ? text([pos]) : null;
    }
  }
  // What Omnibus wrote (writer.js, 2026-11-26): the standard record's fields Calibre has no place for.
  const om = metaByName;
  out.subtitle = om('omnibus:subtitle') || null;
  out.line = om('omnibus:line') || null; out.lineIndex = om('omnibus:line_index') || null;
  out.firstPublished = Number(om('omnibus:first_published')) || null; out.pages = Number(om('omnibus:pages')) || null;
  out.kind = om('omnibus:kind') || null; out.audience = om('omnibus:audience') || null;
  try { out.tags = JSON.parse(om('omnibus:tags') || '[]'); } catch { out.tags = []; }
  // Additional tags (2026-12-07, tagging v2): [{ term, weight }].
  try { const x = JSON.parse(om('omnibus:extra_tags') || '[]'); out.extraTags = Array.isArray(x) ? x.filter(t => t && typeof t.term === 'string' && t.term.trim()) : []; } catch { out.extraTags = []; }
  // The book's other series (series.js, 2026-11-27): [{ name, position }].
  try { const a = JSON.parse(om('omnibus:series_also') || '[]'); out.seriesAlso = Array.isArray(a) ? a.filter(x => x && x.name) : []; } catch { out.seriesAlso = []; }
  out.omnibus = !!om('omnibus:version');
  for (const id of md.identifier || []) {
    const scheme = String(attr([id], 'scheme') || '').toUpperCase(), v = text([id]);
    const k = { GOOGLE: 'google', OPENLIBRARY: 'openlibrary_work', 'OPENLIBRARY-EDITION': 'openlibrary_edition', HARDCOVER: 'hardcover' }[scheme];
    if (k && v) (out.identifiers = out.identifiers || {})[k] = v;
  }
  if (out.seriesIndex != null) out.seriesIndex = String(Number(out.seriesIndex)) === 'NaN' ? out.seriesIndex : String(Number(out.seriesIndex));
  // Cover: EPUB 3 manifest property, else <meta name="cover" content="<id>">, else the guide's cover reference.
  const items = ((pkg.manifest || [])[0]?.item || []).map(i => i.$ || {});
  out.manifest = items;
  const coverId = metaByName('cover');
  const cover = items.find(i => /(^|\s)cover-image(\s|$)/.test(i.properties || ''))
    || (coverId && items.find(i => i.id === coverId))
    || items.find(i => /image\//.test(i['media-type'] || '') && /cover/i.test(i.id + ' ' + i.href));
  out.coverHref = cover ? decodeURIComponent(cover.href) : null;
  if (!out.coverHref) {
    const ref = (((pkg.guide || [])[0]?.reference) || []).map(r => r.$ || {}).find(r => r.type === 'cover' && /\.(jpe?g|png|gif|webp)$/i.test(r.href || ''));
    if (ref) out.coverHref = decodeURIComponent(ref.href);
  }
  return out;
}

// Audiobookshelf's metadata.json (already parsed). Same shape as parseOpf.
function fromMetadataJson(j) {
  if (!j || typeof j !== 'object') return null;
  const out = { authors: [], subjects: [] };
  out.title = tidy(j.title) || null;
  out.subtitle = tidy(j.subtitle) || null;
  for (const a of Array.isArray(j.authors) ? j.authors : []) for (const name of splitPeople(a)) out.authors.push({ name, sort: null });
  out.narrators = (Array.isArray(j.narrators) ? j.narrators : []).flatMap(splitPeople);
  const s = (Array.isArray(j.series) ? j.series : []).map(String).find(Boolean);
  if (s) { const m = /^(.*?)\s*#\s*([\d.]+)\s*$/.exec(s); out.series = (m ? m[1] : s).trim() || null; out.seriesIndex = m ? m[2] : null; }
  out.subjects = [...(Array.isArray(j.genres) ? j.genres : []), ...(Array.isArray(j.tags) ? j.tags : [])].map(String).filter(Boolean);
  out.year = yearOf(j.publishedYear || j.publishedDate);
  out.publisher = tidy(j.publisher) || null;
  out.description = j.description ? htmlToText(j.description) : null;
  out.isbn = isbnOf(j.isbn);
  out.asin = j.asin || null;
  out.language = j.language || null;
  return out;
}

// ─── EPUB (a zip) ─────────────────────────────────────────────────
function openZip(file) { return new Promise((res, rej) => yauzl.open(file, { lazyEntries: true, autoClose: false }, (e, z) => e ? rej(e) : res(z))); }
function listEntries(zip) {
  return new Promise((res, rej) => {
    const out = new Map();
    zip.on('entry', e => { out.set(e.fileName, e); zip.readEntry(); });
    zip.on('end', () => res(out)); zip.on('error', rej); zip.readEntry();
  });
}
function readEntry(zip, entry, max) {
  return new Promise((res, rej) => {
    if (entry.uncompressedSize > max) return rej(new Error(`${entry.fileName} is too large (${entry.uncompressedSize} bytes)`));
    zip.openReadStream(entry, (e, s) => {
      if (e) return rej(e);
      const parts = []; let n = 0;
      s.on('data', d => { n += d.length; if (n > max) { s.destroy(); rej(new Error(`${entry.fileName} is too large`)); } else parts.push(d); });
      s.on('end', () => res(Buffer.concat(parts))); s.on('error', rej);
    });
  });
}
const resolveIn = (opfPath, href) => path.posix.normalize(path.posix.join(path.posix.dirname(opfPath), href)).replace(/^\.\//, '');

// The EPUB's package metadata. → same shape as parseOpf plus coverEntry (the cover image's name in the zip).
async function readEpub(file) {
  const zip = await openZip(file);
  try {
    const entries = await listEntries(zip);
    const container = entries.get('META-INF/container.xml');
    if (!container) throw new Error('not an EPUB (no META-INF/container.xml)');
    const c = await xml2js.parseStringPromise((await readEntry(zip, container, MAX_XML)).toString('utf8'), { tagNameProcessors: [strip], attrNameProcessors: [strip] });
    const opfPath = c?.container?.rootfiles?.[0]?.rootfile?.[0]?.$?.['full-path'];
    if (!opfPath || !entries.get(opfPath)) throw new Error('EPUB package file not found');
    const meta = await parseOpf((await readEntry(zip, entries.get(opfPath), MAX_XML)).toString('utf8'));
    meta.coverEntry = null;
    if (meta.coverHref) { const name = resolveIn(opfPath, meta.coverHref); if (entries.get(name)) meta.coverEntry = name; }
    if (!meta.coverEntry) { const any = [...entries.keys()].find(n => /(^|\/)cover[^/]*\.(jpe?g|png|webp)$/i.test(n)); if (any) meta.coverEntry = any; }
    delete meta.manifest;
    return meta;
  } finally { zip.close(); }
}
// One file from inside a zip (the EPUB cover). → Buffer
async function readZipEntry(file, name) {
  const zip = await openZip(file);
  try {
    const entries = await listEntries(zip);
    const e = entries.get(name);
    if (!e) throw new Error(`${name} not found in ${path.basename(file)}`);
    return await readEntry(zip, e, MAX_IMAGE);
  } finally { zip.close(); }
}

async function readSidecarOpf(file) { return parseOpf(await fs.promises.readFile(file, 'utf8')); }
async function readSidecarJson(file) { return fromMetadataJson(JSON.parse(await fs.promises.readFile(file, 'utf8'))); }

// The text of an EPUB's first documents in reading order (the book enricher: title page, copyright page,
// the opening), up to maxChars. Documents with next to no text (a cover image) are passed over.
async function epubText(file, { maxChars = 8000, maxDocs = 12 } = {}) {
  const zip = await openZip(file);
  try {
    const entries = await listEntries(zip);
    const container = entries.get('META-INF/container.xml');
    if (!container) return '';
    const c = await xml2js.parseStringPromise((await readEntry(zip, container, MAX_XML)).toString('utf8'), { tagNameProcessors: [strip], attrNameProcessors: [strip] });
    const opfPath = c?.container?.rootfiles?.[0]?.rootfile?.[0]?.$?.['full-path'];
    if (!opfPath || !entries.get(opfPath)) return '';
    const pkg = (await xml2js.parseStringPromise((await readEntry(zip, entries.get(opfPath), MAX_XML)).toString('utf8'), { tagNameProcessors: [strip], attrNameProcessors: [strip] })).package || {};
    const items = new Map(((pkg.manifest || [])[0]?.item || []).map(i => i.$ || {}).map(i => [i.id, i]));
    const order = ((pkg.spine || [])[0]?.itemref || []).map(r => r.$?.idref).filter(Boolean);
    const docText = async id => {
      const item = items.get(id);
      const name = item?.href && resolveIn(opfPath, decodeURIComponent(item.href));
      const e = name && entries.get(name);
      if (!e || e.uncompressedSize > MAX_XML) return '';
      const html = (await readEntry(zip, e, MAX_XML)).toString('utf8').replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
      return htmlToText(html.replace(/<\/(h\d|div|li|tr)>/gi, '\n')).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#?\w+;/g, ' ')
        .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
    };
    let out = '';
    for (const id of order.slice(0, 40)) {
      if (out.length >= maxChars || maxDocs-- <= 0) break;
      const t = await docText(id);
      if (t.length < 15) { maxDocs++; continue; }   // a cover image page; a title page is short but kept
      out += (out ? '\n\n' : '') + t;
    }
    // No copyright page at the front: many ebooks keep it at the back (2026-11-27). The last documents are read for it.
    if (!copyrightBlock(out)) {
      for (const id of order.slice(-8).reverse()) {
        const t = await docText(id);
        if (copyrightBlock(t)) return withCopyright(out, t, { maxChars });
      }
    }
    return out.slice(0, maxChars);
  } catch { return ''; } finally { zip.close(); }
}

// Words in a text: runs of letters or digits (with inner apostrophes and hyphens). Used for reading times.
const countWords = t => (String(t || '').match(/[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu) || []).length;
// Every word in an EPUB's reading order (2026-12-04, hover cards: a reading time from the words, not the pages).
// → a number, or null when the file has no reading order. Documents over 2 MB are skipped.
async function epubWordCount(file) {
  const zip = await openZip(file);
  try {
    const entries = await listEntries(zip);
    const container = entries.get('META-INF/container.xml');
    if (!container) return null;
    const c = await xml2js.parseStringPromise((await readEntry(zip, container, MAX_XML)).toString('utf8'), { tagNameProcessors: [strip], attrNameProcessors: [strip] });
    const opfPath = c?.container?.rootfiles?.[0]?.rootfile?.[0]?.$?.['full-path'];
    if (!opfPath || !entries.get(opfPath)) return null;
    const pkg = (await xml2js.parseStringPromise((await readEntry(zip, entries.get(opfPath), MAX_XML)).toString('utf8'), { tagNameProcessors: [strip], attrNameProcessors: [strip] })).package || {};
    const items = new Map(((pkg.manifest || [])[0]?.item || []).map(i => i.$ || {}).map(i => [i.id, i]));
    const order = ((pkg.spine || [])[0]?.itemref || []).map(r => r.$?.idref).filter(Boolean);
    if (!order.length) return null;
    let words = 0;
    for (const id of new Set(order)) {
      const item = items.get(id);
      const name = item?.href && resolveIn(opfPath, decodeURIComponent(item.href));
      const e = name && entries.get(name);
      if (!e || e.uncompressedSize > MAX_XML) continue;
      const html = (await readEntry(zip, e, MAX_XML)).toString('utf8').replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
      words += countWords(htmlToText(html.replace(/<\/(h\d|p|div|li|tr|td|blockquote)>|<br\s*\/?>/gi, '\n')).replace(/&#?\w+;/g, ' '));   // blocks apart: "One</h1><p>It" is two words
    }
    return words;
  } finally { zip.close(); }
}

// Every document of an EPUB's reading order as text, with its first heading (2026-12-05, the bookseller's story so
// far: the text up to the reader's place). → [{ label, text }] in reading order; documents over 2 MB are skipped.
async function epubSections(file) {
  const zip = await openZip(file);
  try {
    const entries = await listEntries(zip);
    const container = entries.get('META-INF/container.xml');
    if (!container) return [];
    const c = await xml2js.parseStringPromise((await readEntry(zip, container, MAX_XML)).toString('utf8'), { tagNameProcessors: [strip], attrNameProcessors: [strip] });
    const opfPath = c?.container?.rootfiles?.[0]?.rootfile?.[0]?.$?.['full-path'];
    if (!opfPath || !entries.get(opfPath)) return [];
    const pkg = (await xml2js.parseStringPromise((await readEntry(zip, entries.get(opfPath), MAX_XML)).toString('utf8'), { tagNameProcessors: [strip], attrNameProcessors: [strip] })).package || {};
    const items = new Map(((pkg.manifest || [])[0]?.item || []).map(i => i.$ || {}).map(i => [i.id, i]));
    const order = ((pkg.spine || [])[0]?.itemref || []).map(r => r.$?.idref).filter(Boolean);
    const out = [];
    for (const id of new Set(order)) {
      const item = items.get(id);
      const name = item?.href && resolveIn(opfPath, decodeURIComponent(item.href));
      const e = name && entries.get(name);
      if (!e || e.uncompressedSize > MAX_XML) continue;
      const html = (await readEntry(zip, e, MAX_XML)).toString('utf8').replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
      const h = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(html);
      const label = h ? htmlToText(h[1]).replace(/\s+/g, ' ').trim().slice(0, 80) || null : null;
      const body = (/<body[^>]*>([\s\S]*)<\/body>/i.exec(html) || [null, html])[1];
      const text = htmlToText(body.replace(/<\/(h\d|p|div|li|tr|blockquote)>|<br\s*\/?>/gi, '\n')).replace(/&#?\w+;/g, ' ')
        .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
      out.push({ label, text });
    }
    return out;
  } finally { zip.close(); }
}

// An EPUB's text cut by its table of contents (2026-12-06, user: "can he read the chapter data in ebook … files?"; The
// First Man in Rome's files all open with the book's title as their heading, so headings named nothing). The TOC is
// the EPUB 3 nav document or the NCX, flattened in order; an entry that points into the middle of a file (#anchor)
// starts its chapter there. → [{ label, chapter, text }] in reading order: chapter is the TOC entry's number (0-based),
// null before the first; a file the TOC does not name continues the chapter before it. No usable TOC (fewer than
// three entries): epubSections with chapter null.
const htmlBodyText = html => {
  const body = (/<body[^>]*>([\s\S]*)<\/body>/i.exec(html) || [null, html])[1];
  return htmlToText(body.replace(/<\/(h\d|p|div|li|tr|blockquote)>|<br\s*\/?>/gi, '\n')).replace(/&#?\w+;/g, ' ')
    .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
};
const xmlText = s => htmlToText(String(s || '')).replace(/\s+/g, ' ').trim();
function tocEntries(xml, isNcx) {
  const out = [];
  if (isNcx) {
    // navPoints in document order (nested ones follow their parent): each label, then its content src.
    const re = /<(?:\w+:)?navPoint\b[\s\S]*?<(?:\w+:)?text>([\s\S]*?)<\/(?:\w+:)?text>[\s\S]*?<(?:\w+:)?content\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi;
    for (const m of xml.matchAll(re)) out.push({ label: xmlText(m[1]), href: m[2] });
  } else {
    const nav = (/<nav\b[^>]*epub:type\s*=\s*["'][^"']*\btoc\b[^"']*["'][^>]*>([\s\S]*?)<\/nav>/i.exec(xml) || /<nav\b[^>]*>([\s\S]*?)<\/nav>/i.exec(xml) || [])[1] || '';
    for (const m of nav.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) out.push({ label: xmlText(m[2]), href: m[1] });
  }
  return out.filter(e => e.label && e.href);
}
async function epubChapters(file) {
  const zip = await openZip(file);
  try {
    const entries = await listEntries(zip);
    const container = entries.get('META-INF/container.xml');
    if (!container) return [];
    const c = await xml2js.parseStringPromise((await readEntry(zip, container, MAX_XML)).toString('utf8'), { tagNameProcessors: [strip], attrNameProcessors: [strip] });
    const opfPath = c?.container?.rootfiles?.[0]?.rootfile?.[0]?.$?.['full-path'];
    if (!opfPath || !entries.get(opfPath)) return [];
    const pkg = (await xml2js.parseStringPromise((await readEntry(zip, entries.get(opfPath), MAX_XML)).toString('utf8'), { tagNameProcessors: [strip], attrNameProcessors: [strip] })).package || {};
    const manifest = ((pkg.manifest || [])[0]?.item || []).map(i => i.$ || {});
    const items = new Map(manifest.map(i => [i.id, i]));
    const spine = (pkg.spine || [])[0] || {};
    const order = [...new Set((spine.itemref || []).map(r => r.$?.idref).filter(Boolean))];
    // The TOC: the nav document (EPUB 3), else the NCX.
    const navItem = manifest.find(i => /\bnav\b/.test(i.properties || '')), ncxItem = items.get(spine.$?.toc) || manifest.find(i => /dtbncx/.test(i['media-type'] || ''));
    let toc = [];
    for (const [it, isNcx] of [[navItem, false], [ncxItem, true]]) {
      if (toc.length >= 3 || !it?.href) continue;
      const name = resolveIn(opfPath, decodeURIComponent(it.href)), e = entries.get(name);
      if (!e || e.uncompressedSize > MAX_XML) continue;
      const xml = (await readEntry(zip, e, MAX_XML)).toString('utf8');
      toc = tocEntries(xml, isNcx).map(t => { const [f, frag] = t.href.split('#'); return { label: t.label.slice(0, 80), file: resolveIn(name, decodeURIComponent(f)), frag: frag ? decodeURIComponent(frag) : null }; });
    }
    if (toc.length < 3) return (await epubSections(file)).map(x => ({ ...x, chapter: null }));
    const out = [];
    let chapter = null;
    const spineFiles = order.map(id => items.get(id)?.href && resolveIn(opfPath, decodeURIComponent(items.get(id).href))).filter(Boolean);
    const known = new Set(spineFiles);
    for (const name of spineFiles) {
      const e = entries.get(name);
      if (!e || e.uncompressedSize > MAX_XML) continue;
      const html = (await readEntry(zip, e, MAX_XML)).toString('utf8').replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
      // Where each TOC entry for this file starts in it (its anchor's tag), in order.
      const cuts = [];
      toc.forEach((t, i) => {
        if (t.file !== name || !known.has(t.file)) return;
        let at = 0;
        if (t.frag) {
          const m = new RegExp(`<[^>]*\\b(?:id|name)\\s*=\\s*["']${t.frag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`, 'i').exec(html);
          if (!m) return;
          at = m.index;
        }
        cuts.push({ at, i });
      });
      cuts.sort((a, b) => a.at - b.at || a.i - b.i);
      // The body only (the head's <title> is no text of the book).
      const open = /<body\b[^>]*>/i.exec(html), close = html.search(/<\/body>/i);
      const start = open ? open.index + open[0].length : 0, end = close > start ? close : html.length;
      let from = start;
      const piece = (a, b, ch) => { const t = htmlBodyText(`<body>${html.slice(a, b)}</body>`); if (t) out.push({ label: ch == null ? null : toc[ch].label, chapter: ch, text: t }); };
      for (const k of cuts) {
        const at = Math.min(end, Math.max(start, k.at));
        if (at > from) { piece(from, at, chapter); from = at; }
        chapter = k.i;
      }
      piece(from, end, chapter);
    }
    return out;
  } finally { zip.close(); }
}

module.exports = { parseOpf, fromMetadataJson, readEpub, readZipEntry, readSidecarOpf, readSidecarJson, isbnOf, htmlToText, epubText, epubSections, epubChapters, epubWordCount, countWords };
