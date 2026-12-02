'use strict';
// The downloader over time (2026-12-01): searches back off, stuck downloads and wrong files give way to the next
// release, imported jobs leave the clients, and release names may carry edition words and series tags.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { registerBookDownloads } = require('./downloadRoutes');
const { rankReleases } = require('./downloadClients');

const hour = 3600000;
function setup(t, clients, settings = {}) {
  const real = Date.now; let now = Date.UTC(2026, 11, 1);
  Date.now = () => now; t.after(() => { Date.now = real; });
  const db = new Database(':memory:'); initBooksSchema(db);
  const worker = registerBookDownloads({ app: express(), db, startWorker: false, access: (q, s, n) => n(), metadata: { afterScan: () => 'started', lookup: { sources: {} } },
    getSetting: k => settings[k] ?? null, clients: { prepare: async () => {}, ...clients } });
  const row = id => db.prepare('SELECT * FROM book_download_wanted WHERE id=?').get(id);
  const put = (id, fields) => {
    const values = { id, book: JSON.stringify({ id, title: 'Moon Library', authors: ['Alex Smith'], isbns: [] }), status: 'wanted', due: 0, updated: 0, ...fields };
    db.prepare(`INSERT INTO book_download_wanted (${Object.keys(values)}) VALUES (${Object.keys(values).map(k => '@' + k)})`).run(values);
  };
  return { db, worker, row, put, later: ms => { now += ms; db.exec(`UPDATE book_download_wanted SET due = MIN(due, ${now})`); }, at: () => now };
}

test('no release: searched again in 6 hours for a day, then daily for a week, then weekly; Search again starts over', async t => {
  let searches = 0;
  const s = setup(t, { search: async () => { searches++; return []; } });
  s.put('b1', {});
  const waits = [];
  for (let i = 0; i < 13; i++) {
    const before = s.at();
    s.db.exec('UPDATE book_download_wanted SET due = 0'); await s.worker.tick();
    waits.push(Math.round((s.row('b1').due - before) / hour));
  }
  assert.equal(searches, 13);
  assert.deepEqual(waits, [6, 6, 6, 6, 24, 24, 24, 24, 24, 24, 24, 168, 168]);
  assert.match(s.row('b1').message, /Checking again in a week/);
});

test('a download with no progress for a day while the client works on it is removed and the next release tried; waiting in the queue does not count', async t => {
  const removed = [];
  let state = { progress: 10, id: 'h1', active: true };
  const s = setup(t, { poll: async () => state, remove: async job => { removed.push(job.client_id); return true; } });
  s.put('b2', { status: 'tracking', protocol: 'torrent', token: 'omnibus-book-x', release_id: 'r1', submitted: s.at(), progress: 0 });
  await s.worker.tick();
  assert.equal(s.row('b2').progress, 10);
  // Paused or queued for two days: the clock does not run.
  state = { progress: 10, id: 'h1', active: false };
  for (let i = 0; i < 4; i++) { s.later(12 * hour); await s.worker.tick(); }
  assert.equal(s.row('b2').status, 'tracking');
  // Working on it, nothing moving, for a day.
  state = { progress: 10, id: 'h1', active: true };
  // (The clock started at the last check that found it waiting.)
  s.later(hour); await s.worker.tick();
  s.later(22 * hour); await s.worker.tick();
  assert.equal(s.row('b2').status, 'tracking', 'not yet a day');
  s.later(hour); await s.worker.tick();
  const r = s.row('b2');
  assert.equal(r.status, 'wanted'); assert.match(r.message, /No progress for 24 hours\. Removed the job from qBittorrent\. Looking for another release\./);
  assert.deepEqual(removed, ['h1']);
  assert.deepEqual(s.db.prepare('SELECT release_id FROM book_download_bad').all(), [{ release_id: 'r1' }]);
});

test('after an import the job leaves the client: SABnzbd at once, qBittorrent once stopped at its seeding limit; off in settings; earlier imports untouched', async t => {
  const calls = [];
  let torrent = 'seeding';
  const s = setup(t, { cleanup: async job => { calls.push(job.id); return job.protocol === 'usenet' ? 'removed' : torrent; } });
  s.put('old', { status: 'imported', protocol: 'usenet', token: 'omnibus-book-o' });
  // The column is new: rows imported before it are marked done (set up again so the migration sees "old").
  registerBookDownloads({ app: express(), db: s.db, startWorker: false, access: (q, r, n) => n(), metadata: { lookup: { sources: {} } }, getSetting: () => null, clients: {} });
  assert.equal(s.row('old').cleaned, null, 'the migration ran when the table was first made, before "old" existed');
  s.db.exec("UPDATE book_download_wanted SET cleaned = 1 WHERE id = 'old'");
  s.put('nzb', { status: 'imported', protocol: 'usenet', token: 'omnibus-book-n' });
  s.put('tor', { status: 'imported', protocol: 'torrent', token: 'omnibus-book-t' });
  s.put('own', { status: 'imported', protocol: null, token: null });
  await s.worker.tick();
  assert.deepEqual(calls.sort(), ['nzb', 'tor']);
  assert.equal(s.row('nzb').cleaned, 1); assert.match(s.row('nzb').message, /Confirmed job removal from SABnzbd\./);
  assert.equal(s.row('tor').cleaned, null);
  await s.worker.tick();
  assert.deepEqual(calls.sort(), ['nzb', 'tor'], 'the seeding torrent waits an hour');
  torrent = 'removed'; s.later(hour); await s.worker.tick();
  assert.equal(s.row('tor').cleaned, 1);
  // Turned off: nothing is touched.
  const off = setup(t, { cleanup: async () => { throw Error('must not run'); } }, { books_client_cleanup: 'off' });
  off.put('nzb', { status: 'imported', protocol: 'usenet', token: 'omnibus-book-n' });
  await off.worker.tick();
  assert.equal(off.row('nzb').cleaned, null);
});

test('a completed SAB job for an already-owned book is imported and cleaned exactly once', async t => {
  const cleanedJobs = [];
  const s = setup(t, {
    poll: async () => ({ file: '/completed/moon.epub' }),
    cleanup: async job => {
      cleanedJobs.push([job.client_id, job.status, job.cleaned]);
      return 'removed';
    },
  }, { books_client_cleanup: 'on' });
  s.db.exec(`
    INSERT INTO books (id,title,isbn) VALUES ('owned','Moon Library','9780000000002');
    INSERT INTO book_copies (id,book_id,format,path) VALUES ('copy','owned','epub','/library/moon.epub');
  `);
  s.put('duplicate', {
    book: JSON.stringify({ id: 'duplicate', title: 'Moon Library', authors: ['Alex Smith'], isbns: ['9780000000002'] }),
    status: 'tracking', protocol: 'usenet', token: 'omnibus-book-duplicate', client_id: 'sab-job',
  });

  await s.worker.tick();
  const row = s.row('duplicate');
  assert.equal(row.status, 'imported');
  assert.equal(row.book_id, 'owned');
  assert.equal(row.review_files, null);
  assert.equal(row.confirmed, null);
  await s.worker.tick();
  assert.deepEqual(cleanedJobs, [['sab-job', 'imported', null]]);
  assert.equal(row.cleaned, 1);
});

test('an ebook catalogued during client preparation prevents submission, including under an edited library title', async t => {
  const {personIdFor} = require('./scanner');
  let submits = 0;
  const release = {id:'r1',title:'Moon Library',confident:true,protocol:'usenet'};
  const s = setup(t,{
    search:async () => [release],
    prepare:async () => {
      s.db.exec("INSERT INTO books (id,title) VALUES ('old-library-id','The Moon Library (A Novel)')");
      s.db.exec("INSERT INTO book_copies (id,book_id,format,path) VALUES ('c','old-library-id','epub','/lib/book.epub')");
      const person = personIdFor('Alex Smith');
      s.db.prepare("INSERT INTO book_people (id,name) VALUES (?,'Alex Smith')").run(person);
      s.db.prepare("INSERT INTO book_credits(book_id,person_id) VALUES ('old-library-id',?)").run(person);
    },
    submit:async () => { submits++; },
  });
  s.put('wanted1',{});
  await s.worker.tick();
  assert.equal(submits,0);
  assert.equal(s.row('wanted1').book_id,'old-library-id');
  assert.equal(s.row('wanted1').status,'imported');
});

test('a second catalog record waits when the same release is already in flight', async t => {
  let submits = 0;
  const s = setup(t,{
    search:async () => [{id:'same-release',protocol:'usenet',title:'Moon Library',confident:true}],
    submit:async () => { submits++; return '123'; },
  });
  s.put('first',{});
  s.put('second',{});
  await s.worker.tick();
  assert.equal(submits,1);
  assert.match(s.row('second').message,/already acquiring/);
});

test('a failed manual selection waits for the reader to pick a replacement', async t => {
  let searches = 0;
  const s = setup(t,{poll:async () => ({failed:true}), search:async () => { searches++; return []; }});
  s.put('one',{status:'tracking',protocol:'usenet',release_id:'failed-release',evidence:JSON.stringify({selection:'manual'})});
  await s.worker.tick();
  assert.equal(s.row('one').status,'pick-release');
  s.later(hour);
  await s.worker.tick();
  assert.equal(searches,0);
});

test('release names: edition words, series tags and release groups are fine; another title or a tiny file needs a person', () => {
  const book = { title: 'Red Dragon', authors: ['Thomas Harris'], isbns: [], series: ['Hannibal Lecter'] };
  const hit = (title, size = 400000) => ({ title, size, indexer: 'x', protocol: 'usenet', downloadUrl: 'https://example.invalid/r' });
  const rows = Object.fromEntries(rankReleases(book, [
    hit('Thomas Harris - Red Dragon (Hannibal Lecter 1) (Retail) EPUB'), hit('Harris, Thomas - Red Dragon [Illustrated Edition] epub-BitBook'),
    hit('Thomas.Harris-Red.Dragon.1981.RETAIL.EPUB-eBook'), hit('Red Dragon Rising Thomas Harris epub'), hit('Red Dragon Thomas Harris epub', 3000),
  ]).map(r => [r.title, r]));
  assert.equal(rows['Thomas Harris - Red Dragon (Hannibal Lecter 1) (Retail) EPUB'].confident, true);
  assert.deepEqual(rows['Thomas Harris - Red Dragon (Hannibal Lecter 1) (Retail) EPUB'].why, ['title and author match', 'EPUB', 'retail']);
  assert.equal(rows['Harris, Thomas - Red Dragon [Illustrated Edition] epub-BitBook'].confident, true);
  assert.equal(rows['Thomas.Harris-Red.Dragon.1981.RETAIL.EPUB-eBook'].confident, true);
  assert.deepEqual(rows['Red Dragon Rising Thomas Harris epub'].doubts, ['other words: rising']);
  assert.deepEqual(rows['Red Dragon Thomas Harris epub'].doubts, ['too small for a book']);
});
