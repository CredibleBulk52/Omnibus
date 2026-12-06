'use strict';
// The language wanted (2026-12-02): a default, a followed series' or author's own, one book's own; releases in another
// language are never picked on their own, and a file that says another language gives way to the next release.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { once } = require('node:events');
const ZipArchive = require('archiver').ZipArchive;
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { registerBookDownloads } = require('./downloadRoutes');
const { rankReleases } = require('./downloadClients');
const { createBookScanner } = require('./scanner');
const { validateSetting } = require('./downloadSettings');

const book = { id: 'b1', title: 'Moon Library', authors: ['Alex Smith'], isbns: [], ids: { hardcover: '15' } };
const hit = (title, extra = {}) => ({ title, indexer: 'Test', size: 123456, protocol: 'usenet', downloadUrl: 'https://example.invalid/' + encodeURIComponent(title), guid: title, ...extra });

async function setup(t, { hits, settings = {}, files = null }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-lang-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const library = path.join(root, 'library'), received = path.join(root, 'received'); fs.mkdirSync(library); fs.mkdirSync(received);
  const db = new Database(path.join(root, 'test.db')); t.after(() => db.close()); initBooksSchema(db);
  const sent = [], removed = [];
  const app = express(); app.use(express.json());
  const worker = registerBookDownloads({ app, db, startWorker: false, access: (q, s, n) => n(), reviewRoot: path.join(root, 'review'),
    metadata: { afterScan: () => 'started', lookup: { sources: { hardcover: {
      findGroups: async kind => [{ id: '7', name: kind === 'series' ? 'Moon Cycle' : 'Alex Smith' }],
      groupBooks: async () => [{ sourceId: '15', title: 'Moon Library', authors: [{ role: 'author', name: 'Alex Smith' }], releaseDate: new Date().toISOString().slice(0, 10) }] } } } },
    getSetting: k => settings[k] ?? null, scanner: createBookScanner({ db, getRoot: () => library }), getRoot: () => library, resolvePath: async () => received,
    clients: { prepare: async () => {}, search: async b => rankReleases(b, hits()), submit: async release => { sent.push(release.title); return 'c' + sent.length; },
      poll: async () => (files ? { file: '/client/received' } : { active: true, progress: 10 }), remove: async row => { removed.push(row.release_title); return true; } } });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const call = async (url, body) => (await fetch('http://127.0.0.1:' + server.address().port + '/api/book-downloads' + url,
    { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })).json();
  const want = () => db.prepare("INSERT INTO book_download_wanted (id,book,status,due,updated) VALUES ('b1',?,'wanted',0,0)").run(JSON.stringify(book));
  const row = () => db.prepare("SELECT * FROM book_download_wanted WHERE id='b1'").get();
  const again = async () => { db.exec('UPDATE book_download_wanted SET due=0'); await worker.tick(); return row(); };
  async function epub(name, title, language) {
    const out = fs.createWriteStream(path.join(received, name));
    const done = once(out, 'close'), zip = new ZipArchive();
    zip.pipe(out);
    zip.append('<container><rootfiles><rootfile full-path="meta.opf"/></rootfiles></container>', { name: 'META-INF/container.xml' });
    zip.append('<package><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>' + title + '</dc:title><dc:creator>Alex Smith</dc:creator>'
      + (language ? '<dc:language>' + language + '</dc:language>' : '') + '</metadata></package>', { name: 'meta.opf' });
    await zip.finalize(); await done;
  }
  return { db, worker, call, want, row, again, sent, removed, epub, received };
}

test('the scan leaves a Spanish release for a person when English is wanted, and takes the English one', async t => {
  let list = [hit('Alex Smith - Moon Library (Spanish) EPUB')];
  const s = await setup(t, { hits: () => list });
  s.want();
  let r = await s.again();
  assert.equal(r.status, 'review'); assert.match(r.message, /^Only Spanish releases so far; English is wanted\. Choose one in Releases, or wait\./);
  assert.deepEqual(s.sent, []);
  // Releases shows it, marked; a person may still pick it.
  const shown = await s.call('/b1/releases?details=1');
  assert.deepEqual([shown.rows[0].language, shown.rows[0].otherLanguage, shown.rows[0].confident, shown.language.wanted], ['es', true, false, 'en']);
  assert.ok(shown.language.options.some(o => o.code === 'es' && o.name === 'Spanish'));
  assert.equal((await s.call('/b1/releases?details=1&language=any')).rows[0].confident, true);
  list = [hit('Alex Smith - Moon Library (Spanish) EPUB'), hit('Alex Smith - Moon Library EPUB')];
  r = await s.again();
  assert.equal(r.status, 'tracking'); assert.deepEqual(s.sent, ['Alex Smith - Moon Library EPUB']);
});

test('one book, a followed series, or the default may want another language', async t => {
  const list = [hit('Alex Smith - Moon Library (Spanish) EPUB'), hit('Alex Smith - Moon Library EPUB')];
  const s = await setup(t, { hits: () => list });
  s.want();
  // The book's own language: Spanish. The Spanish release is taken; the unnamed one would have waited.
  assert.deepEqual((await s.call('/b1/language', { language: 'es' })).language, { own: 'es', wanted: 'es' });
  assert.equal((await s.call('')).find(j => j.id === 'b1').language.wanted, 'es');
  let r = await s.again();
  assert.deepEqual([r.status, s.sent], ['tracking', ['Alex Smith - Moon Library (Spanish) EPUB']]);
  assert.equal((await s.call('/b1/language', { language: 'xx' })).error, 'Choose a language from the list.');

  // A followed series in Spanish: its wanted book inherits it; back to the default, it is English again.
  const f = await setup(t, { hits: () => [hit('Alex Smith - Moon Library EPUB')] });
  await f.call('/monitor/search?kind=series&q=Moon');
  const follow = await f.call('/monitor', { kind: 'series', external: '7' });
  await f.worker.monitor.refresh(follow.id);
  const job = (await f.call(''))[0];
  assert.equal(job.language.wanted, 'en');
  assert.deepEqual(await f.call('/monitor/' + follow.id + '/language', { language: 'es' }), { ok: true, language: 'es' });
  assert.equal((await f.call(''))[0].language.wanted, 'es');
  assert.equal((await f.call('/monitor')).find(g => g.id === follow.id).language, 'es');
  await f.worker.tick();
  let w = f.db.prepare('SELECT status,message FROM book_download_wanted WHERE id=?').get(job.id);
  assert.equal(w.status, 'review'); assert.deepEqual(f.sent, [], 'an unnamed release is not taken for a Spanish want');
  await f.call('/monitor/' + follow.id + '/language', { language: '' });
  await f.worker.tick();
  assert.deepEqual(f.sent, ['Alex Smith - Moon Library EPUB']);

  // The default in Settings: any language. Nothing is held back for its language.
  const any = await setup(t, { hits: () => [hit('Alex Smith - Moon Library (Spanish) EPUB')], settings: { books_download_language: 'any' } });
  any.want();
  assert.equal((await any.again()).status, 'tracking');
  assert.equal(validateSetting('books_download_language', 'ES'), 'es');
  assert.throws(() => validateSetting('books_download_language', 'klingon'), /Choose a language/);
});

test('a file that says another language gives way to the next release; a file that says none, or a release a person picked, is imported', async t => {
  const list = [hit('Alex Smith - Moon Library EPUB one'), hit('Alex Smith - Moon Library EPUB')];
  const s = await setup(t, { hits: () => list.map(h => ({ ...h, title: h.title.replace(' one', '') , guid: h.guid })), files: true });
  s.want();
  await s.worker.tick();                                   // picked on its own
  assert.equal(s.row().status, 'tracking');
  await s.epub('book.epub', 'Moon Library', 'es-ES');      // the right book, in Spanish
  let r = await s.again();                                 // completed → importing → wrong language
  if (r.status === 'importing') r = await s.again();
  assert.equal(r.status, 'wanted'); assert.match(r.message, /^The file says it is in Spanish; English was wanted\. Removed the job from SABnzbd\. Looking for another release\./);
  assert.equal(s.removed.length, 1);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM book_download_bad').get().n, 1, 'that release is not tried again');
  // The next release: a translation under its own title also gives way (it is not kept for a person).
  await s.worker.tick();
  assert.equal(s.row().status, 'tracking'); assert.equal(s.sent.length, 2);
  fs.rmSync(path.join(s.received, 'book.epub')); await s.epub('libro.epub', 'La biblioteca de la luna', 'es');
  r = await s.again(); if (r.status === 'importing') r = await s.again();
  assert.equal(r.status, 'wanted'); assert.equal(s.removed.length, 2);

  // A file that states no language is imported.
  const ok = await setup(t, { hits: () => [hit('Alex Smith - Moon Library EPUB')], files: true });
  ok.want(); await ok.worker.tick(); await ok.epub('book.epub', 'Moon Library', null);
  r = await ok.again(); if (r.status === 'importing') r = await ok.again();
  assert.equal(r.status, 'imported');

  // A Spanish release a person picked is that person's choice: imported, whatever the file says.
  const picked = await setup(t, { hits: () => [hit('Alex Smith - Moon Library (Spanish) EPUB')], files: true });
  picked.want();
  const { rows } = await picked.call('/b1/releases?details=1');
  await picked.call('/b1/grab', { release: rows[0].id });
  await picked.epub('book.epub', 'Moon Library', 'es');
  r = await picked.again(); if (r.status === 'importing') r = await picked.again();
  assert.equal(r.status, 'imported'); assert.deepEqual(picked.removed, []);
});
