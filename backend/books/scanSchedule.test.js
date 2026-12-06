'use strict';
// Scheduled scans of the books and audiobook folders (scanSchedule.js, 2026-12-06), like the comics' auto-scan.
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { createScanSchedule } = require('./scanSchedule');

test('each folder is scanned when its hours have passed, one at a time, never while one runs', async () => {
  const db = new Database(':memory:'); initBooksSchema(db);
  const settings = {}, started = [];
  let busy = false, T = Date.parse('2026-12-06T12:00:00Z');
  const scanner = { isRunning: () => busy, scan: async () => { started.push('books'); return {}; } };
  const audioScanner = { isRunning: () => false, scan: async () => { started.push('audio'); return { at: 'x' }; } };
  const S = createScanSchedule({ db, getSetting: k => settings[k], scanner, audioScanner, now: () => T });
  assert.equal(S.tick(), null, 'Manual: nothing');
  settings.books_scan_interval_hours = '6';
  db.prepare("INSERT INTO book_scan_runs (started_at) VALUES ('2026-12-06 08:00:00')").run();
  assert.equal(S.tick(), null, 'four hours ago: not yet');
  T += 2 * 3600000; busy = true;
  assert.equal(S.tick(), null, 'not while a scan runs');
  busy = false;
  assert.equal(S.tick(), 'books');
  await new Promise(r => setImmediate(r));
  assert.deepEqual(started, ['books', 'audio'], 'a books scan reads the audiobook folder after it');
  // The audiobook folder on its own: its last read, or the last books scan, whichever is later.
  settings.books_scan_interval_hours = '0'; settings.audiobooks_scan_interval_hours = '3';
  settings.audiobooks_scanned_at = '2026-12-06T13:00:00.000Z';
  assert.equal(S.tick(), null);
  T += 3 * 3600000;
  assert.equal(S.tick(), 'audio');
  settings.audiobooks_scan_interval_hours = '5';
  assert.equal(S.hours('audiobooks_scan_interval_hours'), 0, 'only the offered choices');
});
