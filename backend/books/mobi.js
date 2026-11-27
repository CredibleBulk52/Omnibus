'use strict';
// ─── Books: Kindle files (.mobi, .azw3, .azw) — their own metadata and their text (2026-11-27) ───
// Dark Agent's review found no edition facts because its copy is a .mobi and nothing read it: its header said
// Macmillan, 2026-09-01, and its copyright page (at the back) "First published 2026 by Tor … ISBN 978-1-0350-3791-9".
// A Kindle file is a Palm database: record 0 holds the PalmDOC and MOBI headers and the EXTH metadata block; the
// book's HTML follows in records 1…n, stored plainly or PalmDOC-compressed. HUFF/CDIC-compressed and DRM files are
// not read (their metadata still is). Nothing here writes to a file.
const fs = require('fs');
const { splitPeople } = require('./names');
const STD = require('./standard');
const { htmlToText } = require('./sidecars');
const { withCopyright, ownIsbn } = require('./copyright');

const EXTH = { 100: 'author', 101: 'publisher', 103: 'description', 104: 'isbn', 105: 'subject', 106: 'date', 113: 'asin', 503: 'title', 524: 'language' };

function decoder(encoding) {
  const name = encoding === 65001 ? 'utf-8' : 'windows-1252';
  try { const d = new TextDecoder(name); return b => d.decode(b); } catch { return b => b.toString('latin1'); }
}

// The headers and the metadata. → { title, authors, publisher, date, year, language, isbn, asin, description, subjects, compression, encrypted, records }
function parseHeader(buf) {
  if (buf.length < 86) throw new Error('not a Kindle book (too short)');
  const type = buf.toString('latin1', 60, 68);
  if (!/^(BOOKMOBI|TEXtREAd)$/.test(type)) throw new Error('not a Kindle book');
  const count = buf.readUInt16BE(76);
  const offsets = [];
  for (let i = 0; i < count; i++) offsets.push(buf.readUInt32BE(78 + 8 * i));
  offsets.push(buf.length);
  const r0 = offsets[0];
  const h = { compression: buf.readUInt16BE(r0), textRecords: buf.readUInt16BE(r0 + 8), encrypted: buf.readUInt16BE(r0 + 12) !== 0, offsets, extraFlags: 0, encoding: 1252 };
  const out = { authors: [], subjects: [] };
  if (buf.toString('latin1', r0 + 16, r0 + 20) === 'MOBI') {
    const mlen = buf.readUInt32BE(r0 + 20);
    h.encoding = buf.readUInt32BE(r0 + 28);
    const dec = decoder(h.encoding);
    const nameOff = buf.readUInt32BE(r0 + 84), nameLen = buf.readUInt32BE(r0 + 88);
    if (nameLen && nameLen < 1024 && r0 + nameOff + nameLen <= buf.length) out.title = dec(buf.subarray(r0 + nameOff, r0 + nameOff + nameLen)).trim() || null;
    if (mlen >= 0xE4 && r0 + 0xF4 <= buf.length) h.extraFlags = buf.readUInt16BE(r0 + 0xF2);
    const exthFlag = buf.readUInt32BE(r0 + 0x80);
    let p = r0 + 16 + mlen;
    if ((exthFlag & 0x40) && buf.toString('latin1', p, p + 4) === 'EXTH') {
      const n = buf.readUInt32BE(p + 8);
      p += 12;
      for (let i = 0; i < n && p + 8 <= buf.length; i++) {
        const t = buf.readUInt32BE(p), len = buf.readUInt32BE(p + 4);
        if (len < 8 || p + len > buf.length) break;
        const k = EXTH[t];
        if (k) {
          const v = dec(buf.subarray(p + 8, p + len)).replace(/\0+$/, '').trim();
          if (v) {
            if (k === 'author') out.authors.push(v);
            else if (k === 'subject') out.subjects.push(v);
            else if (k === 'title') out.title = v;
            else if (!out[k]) out[k] = v;
          }
        }
        p += len;
      }
    }
  } else out.title = buf.toString('latin1', 0, 32).replace(/\0.*$/s, '').replace(/_/g, ' ').trim() || null;
  // The header's date is often when the file was made (Calibre writes the conversion day: Dark Agent says
  // 2026-09-01, the day the file was saved), so it is not taken as the edition's year.
  return { meta: out, h };
}

// The trailing bytes some text records carry (multibyte and indexing entries), from the extra-data flags.
function trailing(data, flags) {
  let num = 0;
  const entry = size => { let bit = 0, v = 0; for (;;) { const b = data[size - 1]; v |= (b & 0x7f) << bit; bit += 7; size--; if ((b & 0x80) || bit >= 28 || size <= 0) return v; } };
  for (let f = flags >> 1; f; f >>= 1) if (f & 1) { if (data.length - num <= 0) break; num += entry(data.length - num); }
  if ((flags & 1) && data.length - num > 0) num += (data[data.length - num - 1] & 0x3) + 1;
  return Math.min(num, data.length);
}
function palmdoc(data) {
  const out = Buffer.alloc(data.length * 8 + 16);
  let o = 0, i = 0;
  while (i < data.length && o < out.length - 10) {
    const c = data[i++];
    if (c >= 1 && c <= 8) { for (let k = 0; k < c && i < data.length; k++) out[o++] = data[i++]; }
    else if (c < 0x80) out[o++] = c;
    else if (c >= 0xc0) { out[o++] = 0x20; out[o++] = c ^ 0x80; }
    else if (i < data.length) {
      const x = (c << 8) | data[i++], dist = (x >> 3) & 0x7ff, len = (x & 7) + 3;
      if (dist < 1 || dist > o) continue;
      for (let k = 0; k < len; k++) { out[o] = out[o - dist]; o++; }
    }
  }
  return out.subarray(0, o);
}

// The book's text, as plain text. maxRecords bounds the work (a record holds about 4 KB of text).
function textOf(buf, h, { maxRecords = 2000 } = {}) {
  if (h.encrypted || ![1, 2].includes(h.compression)) return '';
  const parts = [];
  for (let i = 1; i <= Math.min(h.textRecords, maxRecords) && i < h.offsets.length - 1; i++) {
    let rec = buf.subarray(h.offsets[i], h.offsets[i + 1]);
    rec = rec.subarray(0, rec.length - trailing(rec, h.extraFlags));
    parts.push(h.compression === 2 ? palmdoc(rec) : rec);
  }
  const html = decoder(h.encoding)(Buffer.concat(parts));
  return html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').replace(/<\/(p|div|h\d|li|tr)>|<br\s*\/?>|<mbp:pagebreak\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#?\w+;/g, ' ')
    .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
}

const MAX_FILE = 200 * 1024 * 1024;
async function load(file) {
  const st = await fs.promises.stat(file);
  if (st.size > MAX_FILE) throw new Error('too large to read');
  return fs.promises.readFile(file);
}
// The file's own metadata, in the shape sidecars.js gives (authors as {name, sort}).
// isbn: the header's, else the copyright page's (wantIsbn: read the text for it).
async function readMobi(file, { wantIsbn = true } = {}) {
  const buf = await load(file);
  const { meta, h } = parseHeader(buf);
  const out = { ...meta, authors: meta.authors.flatMap(a => splitPeople(a)).map(name => ({ name, sort: null })),
    description: meta.description ? htmlToText(meta.description) || null : null, year: null, isbn: STD.isbn13(meta.isbn) || null };
  delete out.date;
  if (!out.isbn && wantIsbn) { try { out.isbn = ownIsbn(textOf(buf, h)); } catch { /* none */ } }
  return out;
}
// The text, for the book enricher and the copyright page.
// The front pages, with the copyright page added from the back when it is there (book enricher evidence).
async function mobiText(file, { maxChars = 8000 } = {}) {
  const buf = await load(file);
  const { h } = parseHeader(buf);
  const t = textOf(buf, h);
  return withCopyright(t.slice(0, maxChars), t, { maxChars });
}

module.exports = { readMobi, mobiText, parseHeader, palmdoc, trailing, textOf, KINDLE: new Set(['mobi', 'azw3', 'azw']) };
