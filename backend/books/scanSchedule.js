'use strict';
// ─── Scheduled scans of the books and audiobook folders (2026-12-06) ───
// User: "look at the scanner setup for the comics side. that seems like what we should do." The comics side gives each
// library an auto-scan frequency (Manual, every 3 h … every week; downloadWatcher.js): every 15 minutes the scheduler
// starts the one scan that is due. The Books side does the same for its two folders:
//   books_scan_interval_hours        the books folder (a full scan, then the audiobook folder, as "Scan now" does)
//   audiobooks_scan_interval_hours   the audiobook folder on its own
// 0 (or unset) is Manual. Due = that many hours since the folder was last read (book_scan_runs; the audiobook folder's
// time is kept in audiobooks_scanned_at). One scan per tick, never while one is running.
const INTERVALS = [0, 3, 6, 12, 24, 48, 168];
const TICK = 15 * 60 * 1000;
const sqlMs = s => (s ? Date.parse(String(s).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? '' : 'Z')) : 0) || 0;

function createScanSchedule({ db, getSetting, scanner, audioScanner, afterScan = () => {}, logger = null, now = () => Date.now() }) {
  const hours = key => { const n = Number(getSetting(key)); return INTERVALS.includes(n) ? n : 0; };
  const booksLast = () => sqlMs(db.prepare('SELECT started_at FROM book_scan_runs ORDER BY id DESC LIMIT 1').get()?.started_at);
  const audioLast = () => Math.max(sqlMs(getSetting('audiobooks_scanned_at')), booksLast());   // a books scan reads it too
  const due = (h, last) => h > 0 && now() - last >= h * 3600000;
  // What one tick starts: 'books', 'audio' or null.
  function tick() {
    if (scanner.isRunning() || audioScanner.isRunning()) return null;
    if (due(hours('books_scan_interval_hours'), booksLast())) {
      logger?.info?.('books-scan', 'Scheduled scan of the books folder', { every: `${hours('books_scan_interval_hours')}h` });
      scanner.scan().then(async r => { await audioScanner.scan(); if (r && !r.error) afterScan(); }).catch(e => logger?.warn?.('books-scan', 'Scheduled scan failed', e.message));
      return 'books';
    }
    if (due(hours('audiobooks_scan_interval_hours'), audioLast())) {
      logger?.info?.('books-scan', 'Scheduled read of the audiobook folder', { every: `${hours('audiobooks_scan_interval_hours')}h` });
      audioScanner.scan().then(r => { if (r && !r.error && !r.skipped) afterScan(); }).catch(e => logger?.warn?.('books-scan', 'Scheduled audiobook read failed', e.message));
      return 'audio';
    }
    return null;
  }
  function start() { const t = setInterval(tick, TICK); t.unref?.(); return t; }
  return { tick, start, hours, INTERVALS };
}

module.exports = { createScanSchedule, INTERVALS };
