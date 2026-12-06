'use strict';
// ─── The chapters of an m4b (2026-12-05; audio.js) ───
// music-metadata's chapter reader fails on many audiobook m4b files ("Expected equal chunk-offset-table &
// sample-size-table length", D:\AudioBooks), so the chapters are read here: the QuickTime chapter track (a text track
// that another track names in its tref/chap box: each sample is one chapter title, timed by the track's stts), else
// Nero's chpl box in moov/udta. Only the moov box is read (and the few bytes of each title). → [{ title, start }] seconds
const fs = require('fs');

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'udta', 'tref', 'edts', 'dinf']);
const MAX_MOOV = 64 * 1024 * 1024;

function readAt(fd, pos, len) { const b = Buffer.alloc(len); const n = fs.readSync(fd, b, 0, len, pos); return n === len ? b : b.subarray(0, n); }

// The top-level moov box. → Buffer of its body, or null
function moovOf(fd, size) {
  let pos = 0;
  while (pos + 8 <= size) {
    const h = readAt(fd, pos, 16);
    if (h.length < 8) return null;
    let len = h.readUInt32BE(0), head = 8;
    const type = h.toString('latin1', 4, 8);
    if (len === 1) { len = Number(h.readBigUInt64BE(8)); head = 16; } else if (len === 0) len = size - pos;
    if (len < head) return null;
    if (type === 'moov') return len - head > MAX_MOOV ? null : readAt(fd, pos + head, len - head);
    pos += len;
  }
  return null;
}
// The boxes in a body. → [{ type, body }]
function boxes(buf) {
  const out = [];
  let pos = 0;
  while (pos + 8 <= buf.length) {
    let len = buf.readUInt32BE(pos), head = 8;
    const type = buf.toString('latin1', pos + 4, pos + 8);
    if (len === 1) { if (pos + 16 > buf.length) break; len = Number(buf.readBigUInt64BE(pos + 8)); head = 16; } else if (len === 0) len = buf.length - pos;
    if (len < head || pos + len > buf.length) break;
    out.push({ type, body: buf.subarray(pos + head, pos + len) });
    pos += len;
  }
  return out;
}
const find = (buf, ...path) => { let cur = [{ body: buf }]; for (const t of path) { cur = cur.flatMap(b => boxes(b.body).filter(x => x.type === t)); if (!cur.length) return null; } return cur[0].body; };

function trackOf(trak) {
  const tkhd = find(trak, 'tkhd'), mdhd = find(trak, 'mdia', 'mdhd'), stbl = find(trak, 'mdia', 'minf', 'stbl');
  if (!tkhd || !mdhd || !stbl) return null;
  const id = tkhd[0] === 1 ? tkhd.readUInt32BE(20) : tkhd.readUInt32BE(12);
  const timescale = mdhd[0] === 1 ? mdhd.readUInt32BE(20) : mdhd.readUInt32BE(12);
  const tref = find(trak, 'tref', 'chap');
  const chap = tref ? Array.from({ length: Math.floor(tref.length / 4) }, (_, i) => tref.readUInt32BE(i * 4)) : [];
  return { id, timescale, chap, stbl };
}
// The time and file position of each sample of a track.
function samples({ stbl, timescale }) {
  const stts = find(stbl, 'stts'), stsz = find(stbl, 'stsz'), stsc = find(stbl, 'stsc'), stco = find(stbl, 'stco'), co64 = find(stbl, 'co64');
  if (!stts || !stsz || !stsc || !(stco || co64)) return [];
  const times = []; let t = 0;
  for (let i = 0, n = stts.readUInt32BE(4); i < n; i++) { const count = stts.readUInt32BE(8 + i * 8), delta = stts.readUInt32BE(12 + i * 8); for (let k = 0; k < count; k++) { times.push(t / timescale); t += delta; } }
  const uniform = stsz.readUInt32BE(4), count = stsz.readUInt32BE(8);
  const sizes = Array.from({ length: count }, (_, i) => (uniform || stsz.readUInt32BE(12 + i * 4)));
  const chunks = stco ? Array.from({ length: stco.readUInt32BE(4) }, (_, i) => stco.readUInt32BE(8 + i * 4)) : Array.from({ length: co64.readUInt32BE(4) }, (_, i) => Number(co64.readBigUInt64BE(8 + i * 8)));
  const runs = Array.from({ length: stsc.readUInt32BE(4) }, (_, i) => ({ first: stsc.readUInt32BE(8 + i * 12), per: stsc.readUInt32BE(12 + i * 12) }));
  const out = []; let s = 0;
  for (let c = 0; c < chunks.length && s < count; c++) {
    const run = runs.filter(r => r.first <= c + 1).pop(); if (!run) break;
    let off = chunks[c];
    for (let k = 0; k < run.per && s < count; k++, s++) { out.push({ time: times[s] ?? 0, offset: off, size: sizes[s] }); off += sizes[s]; }
  }
  return out;
}
// Nero's chpl: a list of 100-ns start times and titles.
function chpl(moov) {
  const b = find(moov, 'udta', 'chpl');
  if (!b || b.length < 9) return [];
  const out = []; let pos = 8; const n = b.readUInt8(8); pos = 9;
  for (let i = 0; i < n && pos + 9 <= b.length; i++) {
    const start = Number(b.readBigUInt64BE(pos)) / 1e7, len = b.readUInt8(pos + 8);
    out.push({ title: b.toString('utf8', pos + 9, pos + 9 + len).trim(), start }); pos += 9 + len;
  }
  return out;
}

function mp4Chapters(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const moov = moovOf(fd, fs.fstatSync(fd).size);
    if (!moov) return [];
    const tracks = boxes(moov).filter(b => b.type === 'trak').map(b => trackOf(b.body)).filter(Boolean);
    const ids = new Set(tracks.flatMap(t => t.chap));
    const text = tracks.find(t => ids.has(t.id));
    if (text) {
      const out = samples(text).map(s => {
        const b = readAt(fd, s.offset, Math.min(s.size, 1024));
        const len = b.length >= 2 ? b.readUInt16BE(0) : 0;
        return { title: b.toString('utf8', 2, 2 + Math.min(len, b.length - 2)).replace(/\u0000/g, '').trim(), start: Math.round(s.time * 1000) / 1000 };
      });
      if (out.length) return out;
    }
    return chpl(moov);
  } catch { return []; } finally { if (fd != null) try { fs.closeSync(fd); } catch { /* closed */ } }
}

module.exports = { mp4Chapters };
