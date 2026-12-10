'use strict';
// ─── Books: what a PDF says about itself (2026-11-26; Books design doc, "Metadata standard") ───
// PDFs carry little: a Title/Author in their info (often a word processor's leftovers, "Microsoft Word -
// draft.docx", or the uploader's name) and, on the first pages, a copyright page with the ISBN. In D:\Books on
// 2026-11-26: 37 PDFs, none with a cover, 13 known only by their file name. Read with poppler's tools
// (pdfinfo, pdftotext, pdftoppm; the Docker image installs poppler-utils). Without them this returns nothing
// and the scan carries on as before.
const { execFile } = require('child_process');
const { isbnsInText, isJunkTitle } = require('./standard');

const TIMEOUT = 20000;
const run = (cmd, args, opts = {}) => new Promise(resolve => {
  execFile(cmd, args, { timeout: TIMEOUT, maxBuffer: 8 * 1024 * 1024, encoding: opts.encoding || 'utf8', windowsHide: true }, (err, stdout) => resolve(err ? null : stdout));
});
let tools = null;   // { info, text, image } once checked
async function available() {
  if (tools) return tools;
  // A tool is there when running it does not fail with "not found" (pdfinfo -v exits non-zero on some versions).
  const has = c => new Promise(r => execFile(c, ['-v'], { timeout: 5000, windowsHide: true }, e => r(!e || e.code !== 'ENOENT')));
  tools = { info: await has('pdfinfo'), text: await has('pdftotext'), image: await has('pdftoppm'), html: await has('pdftohtml') };
  return tools;
}

// "Microsoft Word - Chapter 1.docx", "untitled", a file name: not a title.
const NOT_TITLE = /^(microsoft (word|powerpoint)|untitled|document|presentation|slide|chapter \d+)\b|\.(docx?|pdf|indd|tex|rtf|odt)$/i;

// → { title, authors, isbns, pages } (each may be empty). Reads the info and the first 8 pages' text.
async function readPdf(file) {
  const t = await available();
  const out = { title: null, authors: [], isbns: [], pages: null };
  if (t.info) {
    const info = await run('pdfinfo', [file]);
    if (info) {
      const field = k => (new RegExp(`^${k}:\\s*(.+)$`, 'm').exec(info) || [])[1]?.trim() || null;
      const title = field('Title'), author = field('Author'), pages = Number(field('Pages'));
      if (title && !NOT_TITLE.test(title) && !isJunkTitle(title) && title.length > 2) out.title = title;
      if (author && !/^(admin|user|owner|unknown|\w+@\w+)/i.test(author) && /\s/.test(author)) out.authors = [author];
      if (pages > 0) out.pages = pages;
    }
  }
  if (t.text) {
    const text = await run('pdftotext', ['-f', '1', '-l', '8', '-q', '-enc', 'UTF-8', file, '-']);
    if (text) out.isbns = isbnsInText(text).slice(0, 5);
  }
  return out;
}

// Why a PDF's pages could not be counted, in a few words, for a person (2026-12-02; user: a PDF that opens on disk
// but that the import could not read): poppler's own first line of complaint, that the tools are not installed, or
// that it took too long. null when pdfinfo reads the file.
async function pdfProblem(file) {
  const t = await available();
  if (!t.info) return 'the PDF tools (poppler) are not installed';
  return new Promise(resolve => execFile('pdfinfo', [file], { timeout: TIMEOUT, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
    if (!err) return resolve(/^Pages:\s*[1-9]/m.test(String(stdout)) ? null : 'pdfinfo found no pages');
    const lines = String(stderr || '').split('\n').map(s => s.trim()).filter(Boolean), said = lines.find(l => /error/i.test(l)) || lines[0];
    resolve((err.killed ? 'reading it took more than ' + TIMEOUT / 1000 + ' seconds' : said || err.message || 'pdfinfo failed').replace(/\s+/g, ' ').slice(0, 160));
  }));
}

// The first page as an image Buffer (JPEG), for a PDF's cover; null when it cannot be drawn.
async function firstPageImage(file) {
  const t = await available();
  if (!t.image) return null;
  const buf = await run('pdftoppm', ['-f', '1', '-l', '1', '-singlefile', '-jpeg', '-scale-to-y', '900', '-scale-to-x', '-1', file], { encoding: 'buffer' });
  return buf && buf.length ? buf : null;
}

// The text of the first pages (the book enricher reads it to identify a book or describe it); '' without poppler.
async function pdfText(file, { pages = 8, maxChars = 8000 } = {}) {
  const t = await available();
  if (!t.text) return '';
  const text = await run('pdftotext', ['-f', '1', '-l', String(pages), '-q', '-enc', 'UTF-8', file, '-']);
  return String(text || '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, maxChars);
}

// All of a PDF's text, counted (2026-12-04, reading times). A scan with no text layer gives 0: the caller then uses
// the page count. → a number, or null when pdftotext is missing or fails.
async function pdfWordCount(file) {
  const t = await available();
  if (!t.text) return null;
  const text = await new Promise(resolve => execFile('pdftotext', ['-q', '-enc', 'UTF-8', file, '-'],
    { timeout: 90000, maxBuffer: 128 * 1024 * 1024, encoding: 'utf8', windowsHide: true }, (err, out) => resolve(err ? null : out)));
  if (text == null) return null;
  return (String(text).match(/[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu) || []).length;
}

// ── Chapters from the PDF's outline (2026-12-10) ──
// A publisher's PDF names its chapters in its outline (the bookmarks), with their pages: far surer than finding headings
// in the text (The autumn of dictatorship's chapters are "1 GROWTH OF THE STATE UNDER MUBARAK"; its only "Chapter 1"
// lines are the endnotes' headings). pdftohtml -xml writes the outline; the top level is the book's chapters.
const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unxml = s => String(s || '').replace(/<[^>]+>/g, '').replace(/&(#\d+|#x[0-9a-f]+|\w+);/gi, (m, e) => (e[0] === '#'
  ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITY[e.toLowerCase()] ?? m));
// The outline in pdftohtml's XML → [{ title, page }], the top level only, in page order.
function outlineOf(xml) {
  const at = String(xml || '').indexOf('<outline');
  if (at < 0) return [];
  const out = [];
  let depth = 0;
  for (const m of String(xml).slice(at).matchAll(/<outline\b[^>]*>|<\/outline>|<item\b[^>]*?page="(\d+)"[^>]*>([\s\S]*?)<\/item>/g)) {
    if (m[0].startsWith('</outline')) { if (--depth <= 0) break; continue; }
    if (m[0].startsWith('<outline')) { depth++; continue; }
    if (depth === 1) { const title = unxml(m[2]).replace(/\s+/g, ' ').trim(); if (title) out.push({ title, page: Number(m[1]) }); }
  }
  return out.filter(x => x.page > 0).sort((a, b) => a.page - b.page);
}
async function pdfOutline(file) {
  const t = await available();
  if (!t.html) return [];
  const xml = await run('pdftohtml', ['-xml', '-i', '-stdout', '-q', '-f', '1', '-l', '1', file]);
  return outlineOf(xml);
}
// The text page by page (pdftotext ends each page with a form feed). → [pageText], or null.
async function pdfPages(file) {
  const t = await available();
  if (!t.text) return null;
  const text = await new Promise(resolve => execFile('pdftotext', ['-q', '-enc', 'UTF-8', file, '-'],
    { timeout: 120000, maxBuffer: 128 * 1024 * 1024, encoding: 'utf8', windowsHide: true }, (err, out) => resolve(err ? null : out)));
  return text == null ? null : String(text).split('\f');
}
// Pages and an outline → sections [{ label, text, chapter }]: what comes before the first entry, then each entry to the
// next. null when the outline does not fit the pages.
function sectionsByOutline(pages, outline) {
  const items = (outline || []).filter(o => o.page <= pages.length);
  if (items.length < 3) return null;
  const tidy = p => p.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const out = [];
  const before = pages.slice(0, items[0].page - 1).map(tidy).join('\n\n');
  if (before.trim()) out.push({ label: null, text: before });
  items.forEach((o, i) => {
    const end = i + 1 < items.length ? items[i + 1].page - 1 : pages.length;
    const text = pages.slice(o.page - 1, Math.max(o.page - 1, end)).map(tidy).join('\n\n');
    if (text.trim()) out.push({ label: o.title.length > 120 ? `${o.title.slice(0, 117)}…` : o.title, text, chapter: i });
  });
  return out.length >= 3 ? out : null;
}

module.exports = { readPdf, firstPageImage, available, pdfText, pdfProblem, pdfWordCount, pdfOutline, pdfPages, outlineOf, sectionsByOutline };
