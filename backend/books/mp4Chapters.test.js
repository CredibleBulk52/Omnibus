'use strict';
// m4b chapters (mp4Chapters.js): a QuickTime chapter track built by hand, and Nero's chpl.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { mp4Chapters } = require('./mp4Chapters');

const box = (type, ...parts) => { const body = Buffer.concat(parts.map(p => (Buffer.isBuffer(p) ? p : Buffer.from(p)))); const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length); h.write(type, 4, 'latin1'); return Buffer.concat([h, body]); };
const u32 = (...n) => { const b = Buffer.alloc(4 * n.length); n.forEach((v, i) => b.writeUInt32BE(v, i * 4)); return b; };
const full = (...n) => Buffer.concat([Buffer.alloc(4), u32(...n)]);   // version + flags, then fields

test('the QuickTime chapter track: titles and start times', () => {
  // mdat first: two text samples ("\0\5Intro", "\0\tChapter 1"), then moov.
  const s1 = Buffer.concat([Buffer.from([0, 5]), Buffer.from('Intro')]), s2 = Buffer.concat([Buffer.from([0, 9]), Buffer.from('Chapter 1')]);
  const ftyp = box('ftyp', 'M4B ', u32(0));
  const mdat = box('mdat', s1, s2);
  const at = ftyp.length + 8;   // the first sample's file offset
  const tkhd = id => box('tkhd', Buffer.alloc(4), u32(0, 0, id));
  const mdhd = box('mdhd', Buffer.alloc(4), u32(0, 0, 1000, 0));
  const audio = box('trak', tkhd(1), box('tref', box('chap', u32(2))), box('mdia', mdhd, box('minf', box('stbl'))));
  const stbl = box('stbl', box('stts', full(2, 1, 17367, 1, 1000)), box('stsz', full(0, 2, s1.length, s2.length)), box('stsc', full(1, 1, 2, 1)), box('stco', full(1, at)));
  const text = box('trak', tkhd(2), box('mdia', mdhd, box('minf', stbl)));
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mp4-')), 'book.m4b');
  fs.writeFileSync(file, Buffer.concat([ftyp, mdat, box('moov', audio, text)]));
  assert.deepEqual(mp4Chapters(file), [{ title: 'Intro', start: 0 }, { title: 'Chapter 1', start: 17.367 }]);
});

test('Nero\'s chpl in moov/udta; a file that is not an mp4 gives none', () => {
  const entry = (secs, t) => { const b = Buffer.alloc(9); b.writeBigUInt64BE(BigInt(Math.round(secs * 1e7))); b.writeUInt8(Buffer.byteLength(t), 8); return Buffer.concat([b, Buffer.from(t)]); };
  const chpl = box('chpl', Buffer.from([1, 0, 0, 0]), Buffer.alloc(4), Buffer.from([2]), entry(0, 'One'), entry(61.5, 'Two'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp4-'));
  fs.writeFileSync(path.join(dir, 'a.m4b'), Buffer.concat([box('ftyp', 'M4B '), box('moov', box('udta', chpl))]));
  assert.deepEqual(mp4Chapters(path.join(dir, 'a.m4b')), [{ title: 'One', start: 0 }, { title: 'Two', start: 61.5 }]);
  fs.writeFileSync(path.join(dir, 'b.m4b'), 'not an mp4');
  assert.deepEqual(mp4Chapters(path.join(dir, 'b.m4b')), []);
});
