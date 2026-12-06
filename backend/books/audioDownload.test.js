'use strict';
// Audiobook downloads (2026-12-06; claude/BOOKS_AUDIOBOOKS_PLAN.md stage 4): ranking, filing, and the request's way
// from Wanted to the audiobook folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { once } = require('node:events');
const Database = require('better-sqlite3');
const express = require('express');
const { rankAudioReleases } = require('./audioReleases');
const { importAudiobook, folderFor } = require('./audioImport');
const { registerBookDownloads } = require('./downloadRoutes');
const { createAudioScanner } = require('./audio');
const { initBooksSchema } = require('./schema');
const { bookMapping } = require('./downloadSettings');

const MB = 1024 * 1024;
const book = { id: 'w1', title: 'Project Hail Mary', authors: ['Andy Weir'], isbns: [], narrators: ['Ray Porter'] };
const hit = (title, size = 400 * MB, protocol = 'usenet', extra = {}) => ({ title, indexer: 'Test', size, protocol, downloadUrl: 'https://example.invalid/r', ...extra });

test('audiobook releases: m4b, then m4a/AAC, mp3, opus, FLAC; abridged and ebooks left out; the usual doubts', () => {
  const rows = rankAudioReleases(book, [
    hit('Andy Weir - Project Hail Mary (2021) [Ray Porter] MP3 64kbps'),
    hit('Andy Weir - Project Hail Mary (Unabridged) M4B'),
    hit('Andy Weir - Project Hail Mary Opus'),
    hit('Andy Weir - Project Hail Mary ABRIDGED mp3'),
    hit('Andy Weir - Project Hail Mary EPUB'),
    hit('Andy Weir - Project Hail Mary m4a AAC'),
    hit('Andy Weir - Project Hail Mary FLAC', 5000 * MB),
    hit('Andy Weir - Project Hail Mary Graphic Novel Companion m4b'),
    hit('Andy Weir - Project Hail Mary m4b', 300 * MB, 'torrent', { seeders: 2 }),
  ]);
  assert.ok(!rows.some(r => /ABRIDGED|EPUB/.test(r.title)), 'no abridged edition, no ebook');
  assert.deepEqual(rows.filter(r => r.confident).map(r => r.format), ['m4b', 'm4a', 'mp3', 'opus']);
  assert.ok(rows[0].why.includes('unabridged'));
  assert.ok(rows.find(r => r.format === 'mp3').why.includes('narrator matches'));
  assert.deepEqual(rows.find(r => r.format === 'flac').doubts, ['too large for one audiobook']);
  assert.match(rows.find(r => /Companion/.test(r.title)).doubts.join(), /other words: graphic companion/);
  assert.deepEqual(rows.find(r => r.protocol === 'torrent').doubts, ['only 2 seeders']);
  assert.ok(rows.every(r => r.kind === 'audio'));
});

test('audiobook folders: author, series, number, title and year', () => {
  assert.equal(folderFor('/a', { title: 'Children of Time', authors: ['Adrian Tchaikovsky'], series: ['Children of Time'], seriesPositions: { 'Children of Time': 1 }, year: 2015 }),
    path.join('/a', 'Adrian Tchaikovsky', 'Children of Time', '01 - Children of Time (2015)'));
  assert.equal(folderFor('/a', { title: 'Becoming: A Memoir?', authors: ['Michelle Obama'], year: '2018' }), path.join('/a', 'Michelle Obama', 'Becoming A Memoir (2018)'));
  const m = bookMapping('usenet', k => ({ books_sab_audio_category: 'abooks', books_sab_audio_local_dir: '/downloads/ab' }[k]), {}, 'audio');
  assert.deepEqual([m.category, m.mount, m.client], ['abooks', '/downloads/ab', '/downloads/audiobooks']);
  assert.equal(bookMapping('torrent', () => null, {}, 'audio').mount, '', 'not chosen: none (no ebook mount for audiobooks)');
});

// A download folder of mp3 parts named out of order (track tags give the order), a cover and junk.
function download(root, { title = 'Project Hail Mary', parts = 3, abridged = false } = {}) {
  const dir = path.join(root, 'client', `Andy Weir - ${title}${abridged ? ' (Abridged)' : ''}`);
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 1; i <= parts; i++) fs.writeFileSync(path.join(dir, `${title}_${[3, 1, 2][i - 1] || i}.mp3`), Buffer.alloc(3 * MB, i));
  fs.writeFileSync(path.join(dir, 'folder.jpg'), 'jpg');
  fs.writeFileSync(path.join(dir, 'readme.nfo'), 'nfo');
  return dir;
}
const probeFile = async p => { const n = Number(/_(\d+)\.mp3$/.exec(p)?.[1] || 1); return { album: /Wrong/.test(p) ? 'The Wrong Book' : 'Project Hail Mary', title: null, track: n, duration: 60, artist: 'Andy Weir', narrator: 'Ray Porter', chapters: [] }; };

test('a downloaded audiobook is filed tidily, in order, with its cover and metadata.json; checks first', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-imp-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const audioRoot = path.join(root, 'audiobooks'); fs.mkdirSync(audioRoot);
  const want = { ...book, id: 'w1~audio', work: 'w1', format: 'audio', series: [], year: 2021, ids: { hardcover: '123' } };
  const r = await importAudiobook({ book: want, completed: download(root), getAudioRoot: () => audioRoot, probeFile });
  assert.equal(path.relative(audioRoot, r.folder), path.join('Andy Weir', 'Project Hail Mary (2021)'));
  assert.deepEqual(fs.readdirSync(r.folder).sort(), ['01 - Project Hail Mary.mp3', '02 - Project Hail Mary.mp3', '03 - Project Hail Mary.mp3', 'cover.jpg', 'metadata.json']);
  assert.equal(fs.readFileSync(path.join(r.folder, '01 - Project Hail Mary.mp3'))[0], 2, 'track 1 is the file named _1 … by its tag, not its name');
  const meta = JSON.parse(fs.readFileSync(path.join(r.folder, 'metadata.json'), 'utf8'));
  assert.deepEqual([meta.title, meta.authors, meta.narrators, meta.abridged, meta.omnibus.wanted], ['Project Hail Mary', ['Andy Weir'], ['Ray Porter'], false, 'w1']);
  await assert.rejects(importAudiobook({book:want,completed:download(root),getAudioRoot:()=>audioRoot,
    probeFile:async p=>({...await probeFile(p), album:p.endsWith('_2.mp3')?'Another Book':'Project Hail Mary'})}),e=>e.review && /Another Book/.test(e.message));
  await assert.rejects(importAudiobook({book:want,completed:download(root),getAudioRoot:()=>audioRoot, language:'en',
    probeFile:async p=>({...await probeFile(p), language:'spa'})}),e=>e.review && /Spanish/.test(e.message));
  // The same book again: a folder of its own; the wrong book or an abridged edition: refused.
  const again = await importAudiobook({ book: want, completed: download(root), getAudioRoot: () => audioRoot, probeFile });
  assert.match(again.folder, /\(2021\) \(2\)$/);
  await assert.rejects(importAudiobook({ book: want, completed: download(root, { title: 'Wrong Book' }), getAudioRoot: () => audioRoot, probeFile }), e => e.review && /not “Project Hail Mary”/.test(e.message));
  await assert.rejects(importAudiobook({ book: want, completed: download(root, { abridged: true }), getAudioRoot: () => audioRoot, probeFile }), e => e.reject && /abridged/.test(e.message));
  const empty = path.join(root, 'client', 'empty'); fs.mkdirSync(empty); fs.writeFileSync(path.join(empty, 'x.nfo'), 'x');
  await assert.rejects(importAudiobook({ book: want, completed: empty, getAudioRoot: () => audioRoot, probeFile }), e => e.reject && /No audio files/.test(e.message));
});

test('wanted as an audiobook: searched, sent, filed, read and attached to the ebook the library has', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-dl-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const audioRoot = path.join(root, 'audiobooks'); fs.mkdirSync(audioRoot);
  const db = new Database(':memory:'); initBooksSchema(db);
  // The library has the ebook.
  db.exec(`INSERT INTO books (id, title, sort_title) VALUES ('bk_phm', 'Project Hail Mary', 'project hail mary');
    INSERT INTO book_people (id, name) VALUES ('p_aw', 'Andy Weir'); INSERT INTO book_credits (book_id, person_id, role, position) VALUES ('bk_phm', 'p_aw', 'author', 0);
    INSERT INTO book_copies (id, book_id, kind, format, path) VALUES ('c_e', 'bk_phm', 'ebook', 'epub', '/books/phm.epub');
    INSERT INTO book_identifiers (book_id, scheme, value) VALUES ('bk_phm', 'hardcover', '123');`);
  const completed = download(root);
  const searched = [], submitted = [], prepared = [];
  const found = { title: 'Project Hail Mary', sourceId: '123', authors: [{ name: 'Andy Weir', role: 'author' }], firstPublished: 2021 };
  const app = express(); app.use(express.json());
  const audioScanner = createAudioScanner({ db, getRoot: () => audioRoot, probeFile });
  const worker = registerBookDownloads({ app, db, startWorker: false, access: (q, s, n) => n(), reviewRoot: path.join(root, 'review'),
    metadata: { lookup: { sources: { hardcover: { search: async () => [found] } } }, afterScan: () => 'started' },
    scanner: { scan: async () => {} }, getRoot: () => path.join(root, 'books'), getAudioRoot: () => audioRoot, audioScanner,
    resolvePath: async (protocol, file, kind) => { assert.equal(kind, 'audio'); return completed; },
    clients: {
      search: async b => { searched.push(b.format); return rankAudioReleases(b, [hit('Andy Weir - Project Hail Mary M4B')]); },
      prepare: async (protocol, kind) => { prepared.push(kind); },
      submit: async release => { submitted.push(release.kind); return 'nzo1'; },
      poll: async () => ({ file: '/client/audiobooks/Andy Weir - Project Hail Mary' }),
      remove: async () => true, cleanup: async () => 'removed' } });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const call = async (suffix, method = 'GET', data, status = 200) => {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/book-downloads' + suffix, { method, headers: data ? { 'Content-Type': 'application/json' } : {}, body: data && JSON.stringify(data) });
    assert.equal(res.status, status); return res.json();
  };
  const [hitRow] = await call('/find?q=Project');
  assert.deepEqual([!!hitRow.owned, hitRow.ownedAudio, hitRow.wantedAudio], [true, null, false], 'the ebook is owned, the audiobook is not');
  // Both asked for: only the audiobook is added (the ebook is there).
  assert.deepEqual((await call('/' + hitRow.id + '/want', 'POST', { formats: ['ebook', 'audio'] })).added, ['audio']);
  await call('/' + hitRow.id + '/want', 'POST', { formats: ['ebook'] }, 409);
  await worker.tick();
  let [job] = await call('');
  assert.equal(job.id, hitRow.id + '~audio'); assert.equal(job.book.format, 'audio');
  assert.deepEqual([searched, prepared, submitted], [['audio'], ['audio'], ['audio']]);
  db.exec('UPDATE book_download_wanted SET due=0'); await worker.tick();
  [job] = await call('');
  assert.equal(job.status, 'imported', job.message);
  const log = (await call('/activity')).map(e => e.message);
  assert.ok(log.some(m => /Imported into the audiobook folder as Andy Weir.Project Hail Mary \(2021\) \(3 files\)/.test(m)), log.join(' | '));
  assert.equal(job.book_id, 'bk_phm', 'attached to the ebook\'s book');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM book_copies WHERE book_id='bk_phm' AND kind='audio'").get().n, 1);
  // Now owned as an audiobook too.
  const [again] = await call('/find?q=Project');
  assert.equal(again.ownedAudio, 'bk_phm');
});

test('a library book\'s missing format: Download (Wanted at once) or Request; the book page sees where it stands', async t => {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`INSERT INTO books (id, title, sort_title, isbn) VALUES ('bk_m', 'The Martian', 'martian', '9780553418026');
    INSERT INTO book_people (id, name) VALUES ('p_aw', 'Andy Weir'); INSERT INTO book_credits (book_id, person_id, role, position) VALUES ('bk_m', 'p_aw', 'author', 0);
    INSERT INTO book_copies (id, book_id, kind, format, path) VALUES ('c_e', 'bk_m', 'ebook', 'epub', '/books/m.epub');`);
  const app = express(); app.use(express.json());
  app.use((req, res, next) => { req.user = { sub: req.headers['x-user'] || 'ann', role: req.headers['x-user'] === 'bob' ? 'user' : 'admin' }; next(); });
  const pass = (q, s, n) => n();
  const dl = registerBookDownloads({ app, db, startWorker: false, access: pass, requireAuth: pass, mayDownload: req => req.user.role === 'admin', reviewRoot: os.tmpdir(),
    metadata: { lookup: { sources: { hardcover: {} } }, afterScan: () => {} }, scanner: { scan: async () => {} }, getRoot: () => '/books',
    clients: { search: async () => [], prepare: async () => {} } });
  require('./bookRequests').registerBookRequests({ app, db, requireAuth: pass, requireAdmin: pass, wantLibrary: dl.wantLibrary });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const call = async (url, method = 'GET', data, user = 'ann', status = 200) => {
    const res = await fetch('http://127.0.0.1:' + server.address().port + url, { method, headers: { 'x-user': user, ...(data ? { 'Content-Type': 'application/json' } : {}) }, body: data && JSON.stringify(data) });
    assert.equal(res.status, status); return res.json();
  };
  assert.deepEqual(await call('/api/bookshelf/books/bk_m/getting'), { ebook: null, audio: null, canDownload: true });
  await call('/api/book-downloads/library/bk_m/want', 'POST', { format: 'ebook' }, 'ann', 409);   // the ebook is there
  const { id } = await call('/api/book-downloads/library/bk_m/want', 'POST', { format: 'audio' });
  assert.match(id, /~audio$/);
  const row = db.prepare('SELECT * FROM book_download_wanted WHERE id = ?').get(id);
  assert.deepEqual([row.status, row.due, JSON.parse(row.book).isbns, JSON.parse(row.book).format], ['wanted', 0, ['9780553418026'], 'audio']);
  assert.equal((await call('/api/bookshelf/books/bk_m/getting')).audio.status, 'wanted');
  // A reader who may not download: Request; the admin's Get wants it from the book.
  assert.equal((await call('/api/bookshelf/books/bk_m/getting', 'GET', null, 'bob')).canDownload, false);
  db.exec('DELETE FROM book_download_wanted; DELETE FROM book_download_reasons');
  await call('/api/bookshelf/requests', 'POST', { bookId: 'bk_m', format: 'audio' }, 'bob');
  assert.equal((await call('/api/bookshelf/requests', 'POST', { bookId: 'bk_m', format: 'audio' }, 'bob')).already, true);
  assert.deepEqual((await call('/api/bookshelf/books/bk_m/getting', 'GET', null, 'bob')).audio, { requested: true });
  const [req] = (await call('/api/admin/bookshelf/requests')).requests;
  assert.deepEqual([req.title, req.author, req.format, req.canGet], ['The Martian', 'Andy Weir', 'audio', true]);
  await call(`/api/admin/bookshelf/requests/${req.id}/get`, 'POST', {});
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM book_download_wanted WHERE id LIKE '%~audio'").get().n, 1);
});

test('Eragon picker explains ambiguous identity, missing format and scene language', () => {
  const { judgeLanguage } = require('./releaseLanguage');
  const wanted = { title: 'Eragon', authors: ['Christopher Paolini'], isbns: [] };
  const ranked = title => rankAudioReleases(wanted, [hit(title, 300 * MB, 'torrent', { seeders: 12 })])[0];
  const other = ranked('Murtagh: The World of Eragon - Christopher Paolini [M4B]');
  assert.ok(other.why.includes('mentions the requested title and author'));
  assert.equal(other.confident, false);
  assert.ok(ranked('Christopher Paolini - Eragon').doubts.includes('audio format not reported'));
  assert.ok(ranked('Eragon - Chrstipher Paolini [MP3]').doubts.some(d => d.includes('surname matches')));
  const swedish = ranked('Christopher Paolini - Eragon-AUDIOBOOK-WEB-SE-2020-GROUP');
  assert.equal(judgeLanguage(swedish, wanted, 'en').otherLanguage, true);
  assert.equal(judgeLanguage(swedish, wanted, 'any').languageName, 'Swedish');
  assert.equal(judgeLanguage({title:'SE'}, {}, 'any').language, null);
});
