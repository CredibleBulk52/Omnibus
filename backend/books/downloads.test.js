'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { once } = require('node:events');
const ZipArchive = require('archiver').ZipArchive;
const Database = require('better-sqlite3');
const express = require('express');
const { rankReleases, createClients } = require('./downloadClients');
const { parseResults } = require('./downloadDirect');
const { completedPath, sameBook, usSpelling } = require('./downloadImport');
const { registerBookDownloads } = require('./downloadRoutes');
const { createBookScanner } = require('./scanner');
const { initBooksSchema } = require('./schema');

const book = { id: '15', title: 'Moon Library', authors: ['Alex Smith'], isbns: [] };
const hit = (title, protocol = 'usenet') => ({ title, indexer: 'Test', size: 123456, protocol, downloadUrl: 'https://example.invalid/release' });

test('rank ebook formats, distinguish sequels and reject audio releases', () => {
  const rows = rankReleases(book, ['Moon Library Alex Smith PDF', 'Moon Library Returns Alex Smith EPUB', 'Moon Library Alex Smith EPUB English', 'Moon Library Alex Smith Audiobook'].map(s => hit(s)));
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(r => r.confident), [true, true, false]);
  assert.equal(rows[0].format, 'epub');
  assert.equal(sameBook(book, { title: 'Moon Library Returns', authors: ['Alex Smith'] }), false);
  assert.equal(sameBook(book, { title: book.title, authors: ['Another Author'] }), false);
});

test('wanted matches catalog initials and numbered anniversary editions without treating sequels or surnames as proof', () => {
  const ranked = (title, author, release) => rankReleases({title, authors:[author], isbns:[]}, [hit(release)])[0].confident;
  assert.equal(ranked('The Silmarillion', 'J.R.R. Tolkien', 'J R R Tolkien - The Silmarillion (illus) (retail) (epub)'), true);
  assert.equal(ranked('The Silmarillion', 'J.R.R. Tolkien', 'Tolkien - The Silmarillion epub'), false);
  assert.equal(ranked('The Silmarillion', 'J.R.R. Tolkien', 'J R T Tolkien - The Silmarillion epub'), false);
  assert.equal(ranked('Silence of the Lambs', 'Thomas Harris', 'Thomas Harris - [Hannibal 02] - The Silence of the Lambs 25th Anniversary Edition (retail) (epub)'), true);
  assert.equal(ranked('Silence of the Lambs', 'Thomas Harris', 'Thomas Harris - Silence of the Lambs Companion 25th Anniversary Edition epub'), false);
});

test('British and US spellings of a title are one book; the authors and the series number still decide', () => {
  // (2026-12-07, user: Masters of Rome did not see Fortune's Favourites in the library.)
  const work = { title: "Fortune's Favorites", authors: ['Colleen McCullough'], isbns: ['9780380710836'], series: ['Masters of Rome'], position: 3 };
  assert.ok(sameBook(work, { title: "Fortune's Favourites", authors: ['Colleen McCullough'], series: 'Masters of Rome', seriesIndex: '3', isbn: '9780099462521' }));
  assert.equal(sameBook(work, { title: "Fortune's Favourites", authors: ['Someone Else'] }), false);
  assert.equal(sameBook(work, { title: "Fortune's Favourites", authors: ['Colleen McCullough'], series: 'Masters of Rome', seriesIndex: 4 }), false);
  assert.equal(usSpelling('the grey centre of civilisation travelled your four hours colours'), 'the gray center of civilization traveled your four hours colors');
});

test('direct search reads visible edition titles and exact catalog subtitles, including inverted author credits', () => {
  const requested = {title:'Diary of an AssCan', subtitle:'A Mark Watney Short Story', authors:['Andy Weir']};
  const direct = (name, author) => parseResults('libgen', '<tr><td><a title="original > filename" href="edition.php?id=42">' + name
    + '</a> b f 42</td><td>' + author + '</td><td>epub</td><td><a href="ads.php?md5=' + 'a'.repeat(32) + '">1</a></td></tr>', requested)[0];
  assert.equal(direct('Diary of an AssCan: A Mark Watney Short Story', 'Weir, Andy').confident, true);
  assert.equal(direct('Diary of an AssCan', 'Andy Weir').confident, true);
  assert.equal(direct('Diary of an AssCan: Study Guide', 'Weir, Andy').confident, false);
  assert.equal(direct('Diary of an AssCan', 'Weir, Andrew').confident, false);
  assert.equal(direct('Diary of an AssCan', 'Andy Weir (Editor)').confident, false);
});

test('release availability preserves reported zeros and leaves missing indexer data unknown', () => {
  const title = 'Moon Library Alex Smith EPUB';
  const ranked = (protocol, fields) => rankReleases(book, [{ ...hit(title, protocol), ...fields }])[0];
  const torrent = ranked('torrent', { seeders: 0, leechers: 5 });
  assert.equal(torrent.seeders, 0);
  assert.equal(torrent.leechers, 5);
  assert.equal(ranked('torrent', {}).leechers, null);
  assert.equal(ranked('usenet', { age: 0 }).ageDays, 0);
  assert.equal(ranked('usenet', { age: 48 }).ageDays, 48);
  assert.equal(ranked('usenet', { publishDate: new Date(Date.now() - 86400000).toISOString() }).ageDays, 1);
  assert.equal(ranked('usenet', {}).ageDays, null);
});

test('SAB cleanup requires a valid inventory and confirms the particular job disappeared', async () => {
  const job = {protocol:'usenet',client_id:'ours',token:'omnibus-book-token'};
  let outcome = 'rejected', exists = true, deletes = 0;
  const http = { get:async (_, {params}) => {
    if (params.name === 'delete') {
      deletes++;
      assert.equal(params.mode,'history');
      assert.equal(params.value,job.client_id);
      if (outcome === 'rejected') return {data:{status:false}};
      if (outcome === 'removed') exists = false;
      return {data:{status:true}};
    }
    if (outcome === 'unavailable') return {data:{}};
    const slots = [{nzo_id:'someone-else'}];
    if (exists && params.mode === 'history') slots.push({nzo_id:job.client_id});
    return {data:{[params.mode]:{slots}}};
  }};
  const clients = createClients(()=>'configured',null,http);
  await assert.rejects(clients.cleanup(job),/rejected/);
  outcome = 'still listed'; await assert.rejects(clients.cleanup(job),/still lists/);
  outcome = 'unavailable'; await assert.rejects(clients.cleanup(job),/confirm/);
  outcome = 'removed'; assert.equal(await clients.cleanup(job),'removed');
  assert.equal(await clients.cleanup(job),'gone');
  assert.equal(deletes,3);
});

test('translate client paths and reject escapes and unrelated siblings', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-mount-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'one.epub'), 'example');
  const env = { BOOKS_QBT_CLIENT_DIR: 'Z:\\books', BOOKS_QBT_MOUNT: root };
  assert.equal(await completedPath('torrent', 'Z:\\books\\one.epub', env), path.join(root, 'one.epub'));
  for (const bad of ['Z:\\books', 'Z:\\books-old\\one.epub', 'Z:\\books\\..\\escape']) await assert.rejects(completedPath('torrent', bad, env));
  if (process.platform !== 'win32') {
    fs.symlinkSync(os.tmpdir(), path.join(root, 'outside'));
    await assert.rejects(completedPath('torrent', 'Z:\\books\\outside', env));
  }
});

test('client adapters submit with book categories and resolve exactly the matching job', async () => {
  const config = { prowlarr_url: 'http://index', prowlarr_api_key: 'example', sabnzbd_url: 'http://sab', sabnzbd_api_key: 'example' };
  const token = 'omnibus-book-fixture';
  const http = {
    async get(url, { params }) {
      if (url.startsWith(config.prowlarr_url)) { assert.equal(params.categories, '7020'); return { data: [hit('Moon Library Alex Smith EPUB')] }; }
      if (params.mode === 'get_cats') return { data: { categories: ['books'] } };
      if (params.mode === 'addurl') { assert.equal(params.cat, 'books'); assert.equal(params.nzbname, token); return { data: { status: true, nzo_ids: ['123'] } }; }
      assert.equal(params.mode, 'history');
      return { data: { history: { slots: [{ nzo_id: 'other', status: 'Completed', storage: '/wrong' }, { nzo_id: '123', status: 'Completed', storage: '/books/one' }] } } };
    },
    create: () => ({
      get: async name => name === 'torrents/categories' ? { data: { books: {} } } :
        { data: [{ tags: 'other', content_path: '/wrong' }, { tags: 'other, ' + token, progress: 1, amount_left: 0, content_path: '/books/two' }] },
      post: async (name, form) => {
        assert.equal(name, 'torrents/add'); assert.equal(form.get('tags'), token); assert.equal(form.get('category'), 'books'); return { data: 'Ok.' };
      }
    })
  };
  const clients = createClients(k => config[k], async () => ({ url: 'http://qbt', qbtHeaders: {} }), http);
  const [release] = await clients.search(book);
  for (const protocol of ['usenet', 'torrent']) {
    await clients.prepare(protocol);
    const client_id = await clients.submit({ ...release, protocol }, token);
    const result = await clients.poll({ protocol, client_id, token });
    assert.equal(result.file, protocol === 'usenet' ? '/books/one' : '/books/two');
  }
});

for (const mode of ['retry','confirm','manual']) test('restart reconciles one submission and imports a completed EPUB via '+mode, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-books-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const library = path.join(root, 'library'), received = path.join(root, 'received');
  fs.mkdirSync(library); fs.mkdirSync(received);
  async function epub(title, author = 'Alex Smith') {
    const out = fs.createWriteStream(path.join(received, 'received.epub'));
    const done = once(out, 'close'), zip = new ZipArchive();
    zip.pipe(out);
    zip.append('<container><rootfiles><rootfile full-path="meta.opf"/></rootfiles></container>', { name: 'META-INF/container.xml' });
    zip.append('<package><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>' + title + '</dc:title>' + (author ? '<dc:creator>'+author+'</dc:creator>' : '') + '</metadata></package>', { name: 'meta.opf' });
    await zip.finalize(); await done;
  }
  const db = new Database(path.join(root, 'test.db')); t.after(() => db.close()); initBooksSchema(db);
  const found = { ...book, sourceId: book.id, authors: [{ name: 'Alex Smith', role: 'author' }] };
  let submits = 0, token, enriched = 0;
  const deps = { db, reviewRoot:path.join(root,'review'), startWorker: false, access: (req, res, next) => next(),
    metadata: { lookup: { sources: { hardcover: { search: async () => [found] } } }, afterScan: () => enriched++ },
    scanner: createBookScanner({ db, getRoot: () => library }), getRoot: () => library, resolvePath: async () => received,
    clients: { search: async () => rankReleases(book, [hit('Moon Library Alex Smith EPUB')]), prepare: async () => {},
      submit: async (release, marker) => { submits++; token = marker; throw Error('Connection closed after acceptance'); },
      poll: async job => { assert.equal(job.token, token); return { file: '/client/books/received' }; } } };
  const app = express(); app.use(express.json());
  let worker = registerBookDownloads({ ...deps, app });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const call = async (suffix, method = 'GET', data, expectedStatus = 200) => {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/book-downloads' + suffix, { method,
      headers:data ? {'Content-Type':'application/json'} : {}, body: data && JSON.stringify(data) });
    assert.equal(res.status, expectedStatus); return res.json();
  };
  const [{id}] = await call('/find?q=Moon');
  const [release] = await call('/'+id+'/releases'); assert.equal(release.url, undefined);
  db.prepare('INSERT INTO book_download_bad VALUES (?,?)').run(id,release.id);
  assert.deepEqual(await call('/'+id+'/releases'),[]);
  const manual = await call('/'+id+'/releases?details=1');
  assert.equal(manual.rows[0].previouslyTried,true);
  db.prepare('DELETE FROM book_download_bad WHERE wanted=?').run(id);
  if (mode === 'manual') await call('/'+id+'/grab','POST',{release:release.id});
  else { await call('/'+id+'/want', 'POST'); await call('/'+id+'/want', 'POST'); await worker.tick(); }
  assert.equal(submits,1);
  worker = registerBookDownloads({ ...deps, app: express() });
  await epub(mode === 'retry' ? 'Another Book' : book.title, mode === 'retry' ? 'Alex Smith' : '');
  db.exec('UPDATE book_download_wanted SET due=0'); await worker.tick();
  const [review] = await call('');
  assert.equal(review.evidence.selection,mode === 'manual' ? 'manual' : 'automatic');
  if (mode !== 'manual') {
    assert.equal(review.status,'import-review');
    if (mode === 'retry') assert.match(review.message,/Another Book by Alex Smith/);
    assert.equal(review.review_files.length,1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM book_download_bad').get().n,0);
    assert.deepEqual(fs.readdirSync(library),[]);
    assert.ok(fs.existsSync(path.join(received,'received.epub')));
    if (mode === 'confirm') {
      fs.unlinkSync(path.join(received,'received.epub'));
      await call('/'+id+'/confirm-file','POST',{release:'stale',file:review.review_files[0].key},409);
      await call('/'+id+'/confirm-file','POST',{release:release.id,file:review.review_files[0].key});
    } else {
      await epub(book.title);
      await call('/'+id+'/retry','POST');
    }
    await worker.tick();
  }
  const [result] = await call('');
  assert.equal(result.status, 'imported', result.message);
  assert.equal(db.prepare('SELECT title FROM books WHERE id=?').get(result.book_id).title, book.title);
  assert.equal((await call('/find?q=Moon'))[0].owned, result.book_id);
  const events = await call('/activity');
  assert.equal(events[0].book_id, result.book_id);
  assert.equal(events.some(event => event.status === 'import-review'),mode !== 'manual');
  await call('/'+id+'/want','POST',undefined,409);
  await call('/'+id+'/grab','POST',{release:release.id},409);
  assert.equal(submits, 1); assert.equal(enriched, 1);
  assert.equal(fs.existsSync(path.join(received, 'received.epub')),mode !== 'confirm');
});


test('work identity accepts catalog and edition variations while distinguishing other books in the series', () => {
  const work = {title:'Silence of the Lambs',subtitle:'Hannibal Lecter series. book 2',authors:['Thomas Harris'],isbns:['9781846570926']};
  for (const title of ['The Silence of the Lambs (Hannibal Lecter)','The Silence of the Lambs (Hannibal Lecter Book 2)',
    'The Silence of the Lambs: 25th Anniversary Edition','Silence of the Lambs, The']) {
    assert.ok(sameBook(work,{title,authors:['Harris, Thomas'],isbn:'9781429957656'}),title);
  }
  for (const title of ['The Silence of the Lambs (Hannibal Lecter Book 3)','The Silence of the Lambs Companion',
    'The Silence of the Lambs: A Study Guide','Black Sunday']) {
    assert.equal(sameBook(work,{title,authors:['Thomas Harris']}),false,title);
  }
  assert.equal(sameBook(work,{title:work.title,authors:[]}),false);
  assert.equal(sameBook({isbns:['9780306406157']},{isbn:'0-306-40615-2'}),true);
});

test('a series name without a catalog position still identifies a distinct titled work', () => {
  const work = {title:'The Silence of the Lambs', authors:['Thomas Harris'], series:['Hannibal Lecter'], subtitle:null};
  const file = {title:'The Silence of the Lambs (Hannibal Lecter Book 2)', authors:[{name:'Thomas Harris'}]};
  assert.ok(sameBook(work,file));
  assert.ok(sameBook(work,{...file,title:'The Silence of the Lambs (Hannibal Lecter #2)'}));
  assert.equal(sameBook(work,{...file,title:'Red Dragon (Hannibal Lecter Book 2)'}),false);
  assert.equal(sameBook(work,{...file,title:'The Silence of the Lambs (Different Series Book 2)'}),false);
  assert.equal(sameBook({...work,title:'Hannibal Lecter'},{...file,title:'Hannibal Lecter (Hannibal Lecter Book 2)'}),false);
  assert.equal(sameBook({...work,title:'The Silence of the Lambs (Hannibal Lecter Book 1)'},file),false);
  assert.equal(sameBook(work,{...file,series:'Hannibal Lecter',seriesIndex:'3'}),false);
  assert.equal(sameBook({...work,seriesPositions:{'Hannibal Lecter':2.5}},file),false);
});

// A series label before the title (user, 2026-12-02: "Chronicles of Nick 05 - Illusion" was not taken for Illusion).
test('a series label before the title is read as one after it is: the book\'s own series and number, or no known series', () => {
  const file = title => ({ title, authors:['Sherrilyn Kenyon'] });
  // The wanted book names no series (a followed book before this change): the label is taken, the title decides.
  const bare = { title:'Illusion', authors:['Sherrilyn Kenyon'], isbns:[] };
  for (const title of ['Chronicles of Nick 05 - Illusion', 'Chronicles of Nick, Book 5: Illusion', '[Chronicles of Nick 5] Illusion', '(Chronicles of Nick #5) Illusion',
    'Chronicles of Nick 5 – Illusion', '05 - Illusion', '5. Illusion']) assert.ok(sameBook(bare,file(title)),title);
  for (const title of ['Chronicles of Nick 05 - Inferno', 'Chronicles of Nick 05 - Illusion Companion', 'Chronicles of Nick 05 Illusion Returns', 'Illusion 2 - The Return'])
    assert.equal(sameBook(bare,file(title)),false,title);
  assert.equal(sameBook(bare,{ title:'Chronicles of Nick 05 - Illusion', authors:['Someone Else'] }),false);
  // The catalog names the series and the number: the label must be that series, with that number.
  const known = { ...bare, series:['Chronicles of Nick'], seriesPositions:{'Chronicles of Nick':5} };
  for (const title of ['Chronicles of Nick 05 - Illusion', 'The Chronicles of Nick, Book 5: Illusion', '05 - Illusion', 'Illusion (Chronicles of Nick Book 5)'])
    assert.ok(sameBook(known,file(title)),title);
  for (const title of ['Chronicles of Nick 06 - Illusion', '06 - Illusion', 'Dark-Hunter 05 - Illusion', 'Chronicles of Nick 05 - Inferno'])
    assert.equal(sameBook(known,file(title)),false,title);
  // Titles that only look like a label stay themselves.
  assert.ok(sameBook({ title:'Catch-22', authors:['Joseph Heller'], isbns:[] },{ title:'Catch-22', authors:['Joseph Heller'] }));
  assert.equal(sameBook({ title:'A Novel', authors:['Joseph Heller'], isbns:[] },{ title:'Catch-22: A Novel', authors:['Joseph Heller'] }),false);
  assert.ok(sameBook({ title:'2001: A Space Odyssey', authors:['Arthur C. Clarke'], isbns:[] },{ title:'2001: A Space Odyssey', authors:['Arthur C. Clarke'] }));
});

test('catalog retains positions alongside the series they belong to for ebook verification', () => {
  const db = new Database(':memory:');
  try {
    initBooksSchema(db);
    db.exec('CREATE TABLE book_download_wanted(id TEXT PRIMARY KEY, book TEXT)');
    const catalog = require('./downloadCatalog').createDownloadCatalog(db);
    const hit = {sourceId:'321',title:'Winter Sea',authors:[{name:'Rae Winter'}],
      series:[{name:'Tides',position:'2'},{name:'Coastal Stories',position:'7'}]};
    const book = catalog.record('hardcover',hit);
    const wanted = catalog.get(book.id);
    assert.deepEqual(wanted.seriesPositions,{'Tides':2,'Coastal Stories':7});
    const file = {authors:['Rae Winter'],title:'Winter Sea (Coastal Stories Book 7)'};
    assert.ok(sameBook(wanted,file));
    assert.equal(sameBook(wanted,{...file,title:'Winter Sea (Coastal Stories Book 2)'}),false);
  } finally { db.close(); }
});

// User, 2026-12-05: two Wheel of Time downloads held for review over the words after their titles.
test('words after a title that name the book\'s own series, with its number in digits or words, or say "The Novel", are not another book', () => {
  const daggers = { title:'The Path of Daggers', authors:['Robert Jordan'], series:['The Wheel of Time'], position:8, isbns:[] };
  const file = title => ({ title, authors:['Robert Jordan'] });
  for (const title of ["The Path of Daggers: Book Eight of 'The Wheel of Time' (Wheel of Time Other 8)", 'The Path of Daggers (Wheel of Time 8)', 'The Path of Daggers: Wheel of Time, Book 8',
    'The Path of Daggers (The Wheel of Time)']) assert.ok(sameBook(daggers,file(title)),title);
  for (const title of ["The Path of Daggers: Book Nine of 'The Wheel of Time'", 'The Path of Daggers (Wheel of Time 9)', 'The Path of Daggers (Shannara 8)', 'The Path of Daggers: A Companion'])
    assert.equal(sameBook(daggers,file(title)),false,title);
  const spring = { title:'New Spring', authors:['Robert Jordan'], series:['The Wheel of Time'], isbns:[] };
  assert.ok(sameBook(spring,file('New Spring: The Novel')));
  assert.ok(sameBook(spring,file('New Spring: A Novel')));
  assert.equal(sameBook(spring,file('New Spring: The Graphic Novel')),false);
});

// Files held for review that were the book (user, 2026-12-06), and one release that was not.
test('import identity: main title only, inverted article, doubled or dated author, plural series, no catalog series, bare number', () => {
  const same = (book, title, authors) => sameBook({ isbns:[], ...book }, { title, authors });
  assert.ok(same({ title:'Babel: Or the Necessity of Violence: An Arcane History of the Oxford Translators’ Revolution', authors:['R.F. Kuang'] }, 'Babel', ['R. F. Kuang']));
  assert.equal(same({ title:'Dune: The Machine Crusade', authors:['Frank Herbert'] }, 'Dune', ['Frank Herbert']), false);
  assert.equal(same({ title:'Mistborn: The Hero of Ages Again Today', authors:['B S'], series:['Mistborn'] }, 'Mistborn', ['B S']), false);
  assert.ok(same({ title:'The New Complete Dog Book, 23rd Edition', authors:['American Kennel Club'] }, 'New Complete Dog Book, The, 23rd Edition', ['American Kennel Club']));
  assert.ok(same({ title:'Citizen Canine', authors:['American Kennel Club'] }, 'Citizen Canine', ['The American Kennel Club The American Kennel Club']));
  assert.ok(same({ title:'Moon', authors:['CHRIS WATFORD'] }, 'Moon', ['Watford, Chris, 1963-']));
  assert.equal(same({ title:'Moon', authors:['Chris Watford'] }, 'Moon', ['Chris Watson']), false);
  const scarlet = { title:'All in Scarlet Uniform', authors:['Adrian Goldsworthy'], series:['Napoleonic Wars'], seriesPositions:{ 'Napoleonic Wars':4 } };
  assert.ok(same(scarlet, 'All in Scarlet Uniform (Napoleonic War 4)', ['Adrian Goldsworthy']));
  assert.equal(same(scarlet, 'All in Scarlet Uniform (Napoleonic War 3)', ['Adrian Goldsworthy']), false);
  assert.ok(same({ title:'The Silence of the Lambs', authors:['Thomas Harris'] }, 'The Silence of the Lambs (Hannibal Lecter Book 2)', ['Thomas Harris']));
  assert.equal(same({ title:'The Silence of the Lambs', authors:['Thomas Harris'] }, 'The Silence of the Lambs: A Study Guide', ['Thomas Harris']), false);
  const sea = { title:'The Encircling Sea', authors:['Adrian Goldsworthy'], series:['Vindolanda'], seriesPositions:{ Vindolanda:2 } };
  assert.ok(same(sea, '02 The Encircling Sea', ['Adrian Goldsworthy']));
  assert.equal(same(sea, '03 The Encircling Sea', ['Adrian Goldsworthy']), false);
  assert.equal(same({ title:'Ambergris', authors:['Jeff VanderMeer'], series:['Ambergris'] }, 'City of Saints and Madmen', ['Jeff VanderMeer']), false);
  // An omnibus whose file lists the books inside, as the catalog's description does.
  const omnibus = { title:'Ambergris', authors:['Jeff VanderMeer'], series:['Ambergris'], description:'Collects City of Saints and Madmen, Shriek: An Afterword, and Finch in one volume.' };
  assert.ok(same(omnibus, 'Ambergris: City of Saints and Madmen ; Shriek ; Finch', ['Jeff VanderMeer']));
  assert.equal(same(omnibus, 'Ambergris: City of Saints and Madmen', ['Jeff VanderMeer']), false);
  assert.equal(same(omnibus, 'Ambergris: City of Saints and Madmen ; Veniss Underground', ['Jeff VanderMeer']), false);
  assert.equal(same({ ...omnibus, description:null }, 'Ambergris: City of Saints and Madmen ; Shriek ; Finch', ['Jeff VanderMeer']), false);
});

test('a release that names the wanted title only as its series label is not picked on its own', () => {
  const ambergris = { title:'Ambergris', subtitle:'City of Saints and Madmen, Shriek, Finch', authors:['Jeff VanderMeer'], series:['Ambergris'], isbns:[] };
  for (const title of ['Jeff VanderMeer - [Ambergris 01] - City of Saints and Madmen (retail) (epub)', 'Jeff VanderMeer - Ambergris 01 - City of Saints and Madmen (epub)']) {
    const [row] = rankReleases(ambergris, [hit(title)]);
    assert.equal(row.confident, false, title); assert.ok(row.doubts.includes('title only as a series label'), title);
  }
  assert.ok(rankReleases(ambergris, [hit('Jeff VanderMeer - Ambergris (retail) (epub)')])[0].confident);
  assert.ok(rankReleases({ title:'Dune', authors:['Frank Herbert'], series:['Dune'], isbns:[] }, [hit('Frank Herbert - Dune 01 - Dune (epub)')])[0].confident);
});

test('ebook and audiobook promotion distinguishes an Eragon single from a full-series release', () => {
  const { rankAudioReleases } = require('./audioReleases');
  const wanted = { title:'Eragon', authors:['Christopher Paolini'], isbns:[] };
  for (const rank of [rankReleases, rankAudioReleases]) {
    const format = rank === rankReleases ? 'EPUB' : 'MP3';
    const rows = rank(wanted, ['Full Eragon Series', 'Eragon [Books 1–4]', 'Eragon'].map(title => ({
      ...hit(title + ' - Christopher Paolini [' + format + ']', 'torrent'), seeders:12, size:100*1024*1024
    })));
    assert.equal(rows.length, 3);
    assert.equal(rows[0].title, 'Eragon - Christopher Paolini [' + format + ']');
    assert.deepEqual(rows.map(r => r.confident), [true,false,false]);
    assert.ok(rows.slice(1).every(r => r.doubts.includes('possible multi-book release')));
  }
  const { packLabel } = require('./releasePack');
  assert.equal(packLabel('The Complete Roman Army - Adrian Goldsworthy', {title:'The Complete Roman Army'}), false);
  assert.equal(packLabel('The Complete Collection [EPUB]', {title:'The Complete Collection'}), false);
});

test('LibGen corroborates an omitted subtitle with a matching edition and middle initial', () => {
  const book = {title:'African Dominion',authors:['Michael Gomez']};
  const row = (id, suffix, isbn, author) => '<tr><td><a href="edition.php?id='+id+'">African Dominion'+suffix+'</a> '+isbn+
    '</td><td>'+author+'</td><td>epub</td><td><a href="ads.php?md5='+String(id).repeat(32)+'">1</a></td></tr>';
  const html = row(1, ': A New History', '9780691177427', 'Michael A. Gomez')
    + row(2, '', '9780691177427', 'Gomez, Michael A.')
    + row(3, ': Another Work', '9780691196824', 'Michael A. Gomez')
    + row(4, '', '9780691177427', 'Matthew A. Gomez');
  assert.deepEqual(parseResults('libgen',html,book).map(r => r.confident),[true,true,false,false]);
});
