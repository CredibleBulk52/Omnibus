'use strict';
// ─── Books: reading titles, authors and series positions from names (phase 1a, 2026-11-25) ───
// The weakest evidence, used when a book has no sidecar and its file says nothing. Shapes seen in
// D:\Books on 2026-11-25 (claude/BOOKS_DESIGN.md):
//   "Children of Memory - Adrian Tchaikovsky.epub"             title - author
//   "Project Hail Mary - Andy Weir (2021).epub"                title - author (year)
//   "12. A Fugitive Green - Diana Gabaldon (2022).epub"        position. title - author (year)
//   "Islamic History_ A Very Short Introduction (70)"          Calibre folder: title (Calibre id); "_" stands for ":"
//   "Refugees of the Revolution - Allan, Diana; (2013).epub"   "Last, First;" author (Calibre-Web export)
//   "Elder Race.mobi"                                          title only

const BOOK_FORMATS = new Set(['epub', 'pdf', 'mobi', 'azw3', 'azw', 'kepub', 'fb2', 'djvu', 'cbz', 'cbr', 'txt', 'rtf', 'docx']);
const AUDIO_FORMATS = new Set(['m4b', 'mp3', 'm4a', 'aac', 'ogg', 'opus', 'flac']);

const extOf = name => { const m = /\.([a-z0-9]+)$/i.exec(name); return m ? m[1].toLowerCase() : ''; };
const stripExt = name => name.replace(/\.[a-z0-9]{1,5}$/i, '');
const tidy = s => String(s || '').replace(/_ /g, ': ').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();

// "Allan, Diana;" → "Diana Allan"; "Tchaikovsky, Adrian" → "Adrian Tchaikovsky"; "Adrian Tchaikovsky" unchanged.
function personName(raw) {
  let s = tidy(raw).replace(/[;,]+$/, '').trim();
  const m = /^([^,]+),\s*([^,]+)$/.exec(s);
  if (m && !/\b(jr|sr|ii|iii|iv)\.?$/i.test(m[2])) s = `${m[2].trim()} ${m[1].trim()}`;
  return s;
}
// One author field can hold several people (found in D:\Books, 2026-11-25): "Dodgson, Mark; Gann, David",
// "Joel Beinin, Bassam Haddad, and Sherene Seikaly", "Brzezinski, Zbigniew, 1928-", "Dixon, Martin, MA".
// → ["Mark Dodgson", "David Gann"] … Life dates and degrees are dropped.
const EXTRA = /^(\d{4}-?(\d{4})?|\d{4}-|ma|ba|phd|ph\.d\.|md|dr|prof|editor|ed\.?|eds\.?|translator|trans\.?)$/i;
function splitPeople(raw) {
  const out = [];
  for (const chunk of tidy(raw).split(/\s*;\s*/)) {
    const parts = chunk.split(/\s*,\s*/).map(x => x.trim()).filter(x => x && !EXTRA.test(x));
    if (!parts.length) continue;
    // "Last, First" (one comma, a one-word last name): one person, turned round.
    if (parts.length === 2 && !/\s/.test(parts[0]) && !/^and\s/i.test(parts[1])) { out.push(`${parts[1]} ${parts[0]}`); continue; }
    for (const p of parts) for (const q of p.split(/\s+and\s+|\s*&\s*/i)) { const n = q.replace(/^and\s+/i, '').trim(); if (n) out.push(n); }
  }
  return [...new Set(out.map(n => n.replace(/\s+/g, ' ')))];
}
// Folder names that are not authors: Calibre-Web's uploader, Calibre's placeholder.
const NOT_AUTHOR = /^(admin|unknown|calibrelibrary|calibre library|books|ebooks)$/i;
// The same person written two ways: "J.R.R. Tolkien" / "J. R. R. Tolkien" → one key.
const personKey = name => titleKey(name).replace(/\b([a-z]) (?=[a-z]\b)/g, '$1');

// "Adrian Tchaikovsky" → "Tchaikovsky, Adrian" (sort name when no source gives one).
// "Eddie S. Glaude Jr." → "Glaude, Eddie S., Jr." (2026-11-27: the suffix had been taken for the surname: "Jr., Eddie S.
// Glaude"); "James A. Baker III" → "Baker, James A., III".
const NAME_SUFFIX = /^(jr\.?|sr\.?|ii|iii|iv|v)$/i;
function sortName(name) {
  const parts = String(name || '').trim().replace(/,\s*(?=(jr\.?|sr\.?|ii|iii|iv|v)$)/i, ' ').split(/\s+/).filter(Boolean);
  const suffix = parts.length > 2 && NAME_SUFFIX.test(parts[parts.length - 1]) ? parts.pop() : null;
  if (parts.length < 2) return name || '';
  const last = parts.pop();
  return `${last}, ${parts.join(' ')}${suffix ? `, ${suffix}` : ''}`;
}

// Read a file name. → { title, author, year, position } (any may be null)
function parseFileName(fileName) {
  let s = tidy(stripExt(fileName));
  // "Microsoft Word - final.docx.pdf": a word processor's export; what follows the dash is a document name, not an author.
  const wp = /^microsoft (word|powerpoint|excel)\s*-\s*/i.exec(s);
  if (wp) return { title: stripExt(s.slice(wp[0].length)).trim() || null, author: null, year: null, position: null };
  let year = null, position = null, author = null;
  // "Title (2003) (2)": a second copy Omnibus filed beside the first; the "(2)" is not part of the name.
  s = s.replace(/(\(\d{4}\))\s*\(\d{1,2}\)$/, '$1');
  const y = /\s*\((\d{4})\)\s*$/.exec(s);
  if (y) { year = Number(y[1]); s = s.slice(0, y.index).trim(); }
  // "1. Dragonsblood" (Calibre) or "07.5 - A Trail of Fire" (how Omnibus names a book in a series folder). Read as an
  // author before (2026-12-01): every book numbered 07.5 in a folder then had the title "07.5" and they were taken for
  // one book (The Space Between filed as a second copy of A Trail of Fire).
  const p = /^(\d{1,3}(?:\.\d+)?)(?:\.\s+|\s+-\s+)(.+)$/.exec(s);
  if (p) { position = p[1]; s = p[2]; }
  const dash = s.lastIndexOf(' - ');
  if (dash > 0) { author = s.slice(dash + 3).trim(); s = s.slice(0, dash).trim(); }
  // "Author - Title (Year)": the part after the dash reads like a title (long, a colon, its own year) and
  // the part before like a name (two to four words, no digits). Seen in D:\Books for academic titles.
  if (author && looksLikeTitle(author) && looksLikeName(s)) { const t = author; author = s; s = t; }
  const inner = /\s*\((\d{4})\)\s*$/.exec(s);
  if (inner) { year = Number(inner[1]); s = s.slice(0, inner.index).trim(); }
  return { title: s || null, author: author ? splitPeople(author).join(', ') || null : null, year, position };
}
const looksLikeTitle = s => /[:?!]|\(\d{4}\)/.test(s) || s.split(/\s+/).length > 5;
const looksLikeName = s => !/\d/.test(s) && /^[^:?!]+$/.test(s) && s.split(/\s+/).length >= 2 && s.split(/[\s,]+/).length <= 8;

// A Calibre book folder: "Title (123)". → { title, calibreId } or null
function parseCalibreFolder(folderName) {
  const m = /^(.+?) \((\d+)\)$/.exec(String(folderName || ''));
  return m ? { title: tidy(m[1]), calibreId: m[2] } : null;
}

// Words that compare equal: case, punctuation, "the", accents and ":" vs "_" ignored.
function titleKey(s) {
  return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/^the /, '').trim();
}
// Does a sidecar's title belong to this file? Either title contains the other (subtitles differ).
function sameTitle(a, b) {
  const x = titleKey(a), y = titleKey(b);
  if (!x || !y) return false;
  return x === y || x.startsWith(y + ' ') || y.startsWith(x + ' ');
}

// Titles that say nothing: two files called this are not assumed to be one book.
const GENERIC_TITLE = /^(untitled|unknown|document|book|ebook|scan|new document)\b/i;

module.exports = { GENERIC_TITLE, looksLikeName, looksLikeTitle, BOOK_FORMATS, AUDIO_FORMATS, extOf, stripExt, tidy, personName, splitPeople, personKey, NOT_AUTHOR, sortName, parseFileName, parseCalibreFolder, titleKey, sameTitle };
