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
  tools = { info: await has('pdfinfo'), text: await has('pdftotext'), image: await has('pdftoppm') };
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

module.exports = { readPdf, firstPageImage, available, pdfText, pdfProblem, pdfWordCount };
