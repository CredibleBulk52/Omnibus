'use strict';
// Adapted to screen (adaptations.js + topShelf.js, 2026-12-03).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { createAdaptations, fromBindings, KINDS, isBook } = require('./adaptations');
const { createTopShelf } = require('./topShelf');

const lit = value => ({ value });
const b = (a, aLabel, date, book, bookLabel, author, links = 40, start) => ({ a: lit(`http://www.wikidata.org/entity/${a}`), aLabel: lit(aLabel), ...(date ? { date: lit(date) } : {}),
  ...(start ? { start: lit(start) } : {}), book: lit(`http://www.wikidata.org/entity/${book}`), bookLabel: lit(bookLabel), authorLabel: lit(author), links: lit(String(links)) });

test('Wikidata answers become one row per item and book: first release year, a series\' first airing, untitled and future items left out', () => {
  const rows = fromBindings('film', [
    b('Q1', 'Dune', '2021-09-03T00:00:00Z', 'Q10', 'Dune', 'Frank Herbert'),
    b('Q1', 'Dune', '2021-10-22T00:00:00Z', 'Q10', 'Dune', 'Frank Herbert'),
    b('Q2', 'Q2', '2000-01-01T00:00:00Z', 'Q10', 'Dune', 'Frank Herbert'),            // no title in English or mul
    b('Q3', 'Dune: Part Three', '2027-12-18T00:00:00Z', 'Q10', 'Dune', 'Frank Herbert'),
    b('Q4', 'The Expanse', null, 'Q11', 'The Expanse', 'James S. A. Corey', 60, '2015-12-14T00:00:00Z'),
  ], new Date('2026-12-03'));
  assert.deepEqual(rows.map(r => [r.id, r.title, r.year]), [['Q1', 'Dune', 2021], ['Q4', 'The Expanse', 2015]]);
  assert.deepEqual(rows[0].book, { id: 'Q10', title: 'Dune' });
  assert.deepEqual(rows[0].authors, ['Frank Herbert']);
});

test('a refresh asks each kind, leaves out documentaries, and keeps the last list when an answer is cut short or too small', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const starter = path.join(dir, 'starter.json');
  fs.writeFileSync(starter, JSON.stringify({ fetchedAt: '2026-12-01T00:00:00Z', rows: Array.from({ length: 150 }, (_, i) => ({ id: `Q${i}`, title: `F${i}`, kind: 'film', year: 2000, book: { id: 'Qb', title: 'B' }, authors: ['A B'] })) }));
  let mode = 'ok';
  const asked = [];
  const fetchImpl = async url => {
    const q = decodeURIComponent(url);
    asked.push(q);
    if (q.includes('wd:Q93204')) return { ok: true, status: 200, text: async () => JSON.stringify({ results: { bindings: [{ a: lit('http://www.wikidata.org/entity/Qdoc') }] } }) };
    if (mode === 'cut' && q.includes('wd:Q5398426')) return { ok: true, status: 200, text: async () => '{"results":{"bindings":[' };
    const type = /wdt:P31 wd:(Q\d+)/.exec(q)[1];
    const n = mode === 'small' ? 2 : 40;
    return { ok: true, status: 200, text: async () => JSON.stringify({ results: { bindings: [
      ...Array.from({ length: n }, (_, i) => b(`Q${type}x${i}`, `Film ${type} ${i}`, '2010-01-01T00:00:00Z', 'Qbk', 'Book', 'Ann Author')),
      b('Qdoc', 'A documentary', '2012-01-01T00:00:00Z', 'Qbk', 'Book', 'Ann Author') ] } }) };
  };
  const A = createAdaptations({ dataDir: dir, starterFile: starter, fetchImpl, now: () => new Date('2026-12-03') });
  assert.equal(A.status().source, 'starter');
  assert.equal(A.current().length, 150);
  let s = await A.refresh();
  assert.equal(s.lastError, null);
  assert.equal(s.count, KINDS.length * 40);
  assert.equal(A.current().some(r => r.id === 'Qdoc'), false, 'the documentary is left out');
  assert.equal(asked.filter(q => /wdt:P31 wd:/.test(q)).length, KINDS.length);
  assert.ok(fs.existsSync(path.join(dir, 'book-adaptations.json')));
  mode = 'cut';
  s = await A.refresh();
  assert.match(s.lastError, /cut short/);
  assert.equal(A.current().length, KINDS.length * 40, 'the last good list stays');
  mode = 'small';
  s = await A.refresh();
  assert.match(s.lastError, /Only 12 adaptations/);
  // A new start reads the saved pull (newer than the starter).
  const B = createAdaptations({ dataDir: dir, starterFile: starter, fetchImpl, now: () => new Date('2026-12-03') });
  assert.equal(B.status().source, 'refresh');
  assert.equal(B.due(), false);
});

test('the books behind recent adaptations get their kinds; comics, manga and games are not books (for Discover)', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const starter = path.join(dir, 'starter.json');
  fs.writeFileSync(starter, JSON.stringify({ fetchedAt: '2026-12-01T00:00:00Z', rows: [] }));
  const kinds = { Q901: ['Q7725634'], Q902: ['Q21198342', 'Q7725634'], Q903: ['Q2927074'] };
  const typed = [];
  const fetchImpl = async url => {
    const q = decodeURIComponent(url);
    const json = bindings => ({ ok: true, status: 200, text: async () => JSON.stringify({ results: { bindings } }) });
    if (q.includes('wd:Q93204')) return json([]);
    if (q.includes('wdt:P31 ?t')) {
      const ids = [...q.matchAll(/wd:(Q\w+)/g)].map(m => m[1]);
      typed.push(...ids);
      return json(ids.flatMap(id => (kinds[id] || []).map(t => ({ book: lit(`http://www.wikidata.org/entity/${id}`), t: lit(`http://www.wikidata.org/entity/${t}`) }))));
    }
    if (!q.includes('wd:Q11424')) return json([]);
    return json([...Array.from({ length: 100 }, (_, i) => b(`Qold${i}`, `Old ${i}`, '1990-01-01T00:00:00Z', 'Qold', 'Old', 'Ann Author')),
      b('Qf1', 'Novel Film', '2025-01-01T00:00:00Z', 'Q901', 'Novel', 'Ann Author'), b('Qf2', 'Manga Film', '2025-01-01T00:00:00Z', 'Q902', 'Manga', 'Ann Author'),
      b('Qf3', 'Meme Film', '2026-01-01T00:00:00Z', 'Q903', 'Meme', 'Ann Author')]);
  };
  const A = createAdaptations({ dataDir: dir, starterFile: starter, fetchImpl, now: () => new Date('2026-12-03') });
  const s = await A.refresh();
  assert.equal(s.lastError, null);
  assert.deepEqual(typed.sort(), ['Q901', 'Q902', 'Q903'], 'only the recent books are asked about');
  const of = id => A.current().find(r => r.id === id).book.types;
  assert.deepEqual([isBook(of('Qf1')), isBook(of('Qf2')), isBook(of('Qf3')), isBook(A.current().find(r => r.id === 'Qold0').book.types)], [true, false, false, null]);
});

test('Top Shelf lists adapted books and series once each, every adaptation newest first; a film older than the book is another work', t => {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS book_reading (user_id TEXT, book_id TEXT, finished INTEGER, PRIMARY KEY (user_id, book_id));
    INSERT INTO books (id, title, sort_title, first_published) VALUES ('rd', 'Red Dragon', 'red dragon', 1981), ('sl', 'The Silence of the Lambs', 'silence', 1988),
      ('e1', 'Leviathan Wakes', 'leviathan', 2011), ('e2', 'Caliban''s War', 'caliban', 2012), ('tm', 'The Time Machine', 'time machine', 1895),
      ('new', 'Dracula', 'dracula', 2020);
    INSERT INTO book_people (id, name) VALUES ('th', 'Thomas Harris'), ('jc', 'James S. A. Corey'), ('hw', 'H. G. Wells'), ('x', 'Someone Stoker');
    INSERT INTO book_credits (book_id, person_id, role, position) VALUES ('rd', 'th', 'author', 0), ('sl', 'th', 'author', 0), ('e1', 'jc', 'author', 0), ('e2', 'jc', 'author', 0), ('tm', 'hw', 'author', 0), ('new', 'x', 'author', 0);
    INSERT INTO book_series (id, name) VALUES ('s-hl', 'Hannibal Lecter'), ('s-exp', 'The Expanse');
    INSERT INTO book_series_entries (book_id, series_id, position, sort, main) VALUES ('rd', 's-hl', '1', 1, 1), ('sl', 's-hl', '2', 2, 1), ('e1', 's-exp', '1', 1, 1), ('e2', 's-exp', '2', 2, 1);`);
  const row = (id, title, kind, year, book, authors) => ({ id, title, kind, year, wikis: 30, book: { id: `W${book}`, title: book }, authors });
  const list = [
    row('Q1', 'Manhunter', 'film', 1986, 'Red Dragon', ['Thomas Harris']),
    row('Q2', 'Red Dragon', 'film', 2002, 'Red Dragon', ['Thomas Harris']),
    row('Q3', 'The Silence of the Lambs', 'film', 1991, 'The Silence of the Lambs', ['Thomas Harris']),
    row('Q4', 'The Expanse', 'tv', 2015, 'The Expanse', ['James S. A. Corey']),                // the whole series
    row('Q5', 'The Time Machine', 'film', 1960, 'The Time Machine', ['H. G. Wells']),
    row('Q6', 'Dracula', 'film', 1931, 'Dracula', ['Someone Stoker']),                           // 1931 film, 2020 book: another work
  ];
  const ts = createTopShelf({ db, adaptations: { current: () => list }, file: path.join(__dirname, '..', 'data', 'book_awards.json') });
  const p = ts.page(null, 'ann');
  assert.deepEqual(p.adapted.entries.map(e => [e.key, e.adaptations.map(a => `${a.title} ${a.year}`)]), [
    ['series:s-exp', ['The Expanse 2015']],
    ['series:s-hl', ['Red Dragon 2002', 'The Silence of the Lambs 1991', 'Manhunter 1986']],
    ['book:tm', ['The Time Machine 1960']],
  ]);
  const hl = p.adapted.entries[1];
  assert.deepEqual(hl.adaptation, { title: 'Red Dragon', kind: 'film', year: 2002, upcoming: false });
  assert.deepEqual(hl.adaptations[2].book, { id: 'rd', title: 'Red Dragon', position: '1' });
  assert.equal(p.adapted.entries[0].adaptations[0].book, undefined, 'a series adaptation names no book');
  assert.match(hl.adaptations[0].source, /^https:\/\/www\.wikidata\.org\/wiki\/Q2$/);
  assert.deepEqual(p.adapted.coming, []);
  // A book's page: its own and its series'.
  assert.deepEqual(ts.bookAdaptations('e2').map(a => [a.title, a.series?.name]), [['The Expanse', 'The Expanse']]);
  assert.deepEqual(ts.bookAdaptations('new'), []);
  assert.equal(ts.bookAdaptations('nope'), null);
});

test('the starter list ships with the app and holds well-known adaptations', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'book_adaptations.json'), 'utf8'));
  assert.ok(doc.rows.length > 5000);
  const has = (title, year) => doc.rows.some(r => r.title === title && r.year === year);
  assert.ok(has('The Martian', 2015) && has('Oppenheimer', 2023) && has('The Expanse', 2015));
  for (const r of doc.rows.slice(0, 500)) assert.ok(r.id && r.title && ['film', 'tv'].includes(r.kind) && r.book?.title, JSON.stringify(r));
});
