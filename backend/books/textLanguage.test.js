'use strict';
// The book's text decides its language (textLanguage.js, match.js, lookup.js; 2026-12-01: an English Antony and
// Cleopatra was recorded as a Spanish edition through its file's Spanish ISBN).
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { detectLanguage, createTextLanguage } = require('./textLanguage');
const { createLookupLane } = require('./sources/lane');
const { createBookLookup } = require('./lookup');
const M = require('./match');

const repeat = (s, n) => Array(n).fill(s).join(' ');
const EN = repeat('When Antony left the capital of Bithynia, all of the potentates went with him, and they said that it was the end of the war for them. She watched her son as he bent over his tablets.', 30);
const ES = repeat('Cuando Antonio dejó la capital de Bitinia, todos los potentados se fueron con él, y dijeron que era el fin de la guerra para ellos. Ella miraba a su hijo mientras se inclinaba sobre sus tablillas.', 30);
const FR = repeat('Quand Antoine quitta la capitale de la Bithynie, tous les potentats partirent avec lui, et ils dirent que c\'était la fin de la guerre pour eux. Elle regardait son fils penché sur ses tablettes.', 30);
const RU = repeat('Когда Антоний покинул столицу Вифинии, все властители ушли вместе с ним и сказали, что для них война окончена.', 40);

test('the language of a text: little words for Latin scripts, letters for others; too little text says nothing', () => {
  assert.equal(detectLanguage(EN).language, 'en');
  assert.equal(detectLanguage(ES).language, 'es');
  assert.equal(detectLanguage(FR).language, 'fr');
  assert.equal(detectLanguage(RU).language, 'ru');
  assert.equal(detectLanguage('Antony and Cleopatra. Chapter one.'), null);
  assert.ok(detectLanguage(EN).ratio > 2);
});

test('read once per file: the answer is kept until the file changes', async () => {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`INSERT INTO books (id, title) VALUES ('b', 'Antony and Cleopatra');
    INSERT INTO book_copies (id, book_id, format, path, size, mtime) VALUES ('c', 'b', 'epub', '${__filename}', 10, 1)`);
  let reads = 0;
  const of = createTextLanguage(db, { read: async () => { reads++; return EN; } });
  assert.equal(await of('b'), 'en'); assert.equal(await of('b'), 'en'); assert.equal(reads, 1);
  db.exec("UPDATE book_copies SET mtime = 2");
  assert.equal(await of('b'), 'en'); assert.equal(reads, 2);
  assert.equal(await of('none'), null);
});

test('matching: an edition in another language is never sure; a subtitle in another language is dropped; the record takes the text\'s language and clears the other edition\'s facts', () => {
  const book = { title: 'Antony and Cleopatra', authors: [{ name: 'Colleen McCullough' }], isbns: ['9788408084105'], textLanguage: 'en' };
  const es = { source: 'google', title: 'Antonio y Cleopatra/ Anthony and Cleopatra', authors: [{ name: 'Colleen McCullough' }], language: 'es', isbn13: '9788408084105', matchedIsbn: '9788408084105' };
  const r = M.rank(book, [es]);
  assert.equal(r[0].sure, false); assert.equal(r[0].match.wrongLanguage, 'es'); assert.equal(r[0].match.byIsbn, false);
  const hc = M.rank(book, [{ source: 'hardcover', title: 'Antony and Cleopatra', subtitle: 'Le Serpent d\'Alexandrie', authors: [{ name: 'Colleen McCullough' }] }]);
  assert.equal(hc[0].sure, true); assert.equal(hc[0].subtitle, null);
  assert.equal(M.rank({ ...book, title: 'Les Misérables' }, [{ source: 'hardcover', title: 'Les Misérables', authors: [{ name: 'Colleen McCullough' }] }])[0].match.wrongLanguage, undefined,
    'a book whose own title is in another language keeps candidates with that title');
  // The book as recorded: Spanish edition facts from its file, a French subtitle from an earlier lookup.
  const file = { title: 'Antony and Cleopatra', subtitle: 'Le Serpent d\'Alexandrie', language: 'es', publisher: 'Planeta Mexico', isbn: '9788408084105', year: 2009,
    edition_date: '2009', text_language: 'en', field_sources: { language: 'file', publisher: 'file', isbn: 'file', subtitle: 'hardcover' } };
  const { record, from } = M.merge(file, [{ ...hc[0], firstPublished: 2007 }]);
  assert.equal(record.language, 'en'); assert.equal(from.language, 'text');
  assert.equal(record.subtitle, null);
  for (const k of ['isbn', 'publisher', 'editionDate', 'year']) { assert.equal(record[k], null, k); assert.equal(from[k], 'text'); }
  assert.equal(record.firstPublished, 2007);
  // A book whose record already agrees with its text keeps its own edition facts.
  const ok = M.merge({ ...file, language: 'en', subtitle: null }, [{ ...hc[0], firstPublished: 2007 }]).record;
  assert.equal(ok.publisher, undefined); assert.equal(ok.isbn, undefined);
});

test('lookup: a translation\'s ISBN is set aside, the title found in the right language, and the translation\'s ids removed for good', async () => {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE book_identifiers_removed (book_id TEXT NOT NULL, scheme TEXT NOT NULL, value TEXT NOT NULL, at TEXT, PRIMARY KEY (book_id, scheme, value));
    CREATE TRIGGER book_identifiers_keep_removed BEFORE INSERT ON book_identifiers
      WHEN EXISTS (SELECT 1 FROM book_identifiers_removed r WHERE r.book_id = NEW.book_id AND r.scheme = NEW.scheme AND r.value = NEW.value)
      BEGIN SELECT RAISE(IGNORE); END;
    INSERT INTO books (id, title, subtitle, sort_title, language, publisher, isbn, year, field_sources) VALUES ('ac', 'Antony and Cleopatra', 'Le Serpent d''Alexandrie', 'antony and cleopatra',
      'es', 'Planeta Mexico', '9788408084105', 2009, '{"language":"file","publisher":"file","isbn":"file","subtitle":"hardcover"}');
    INSERT INTO book_people (id, name) VALUES ('cm', 'Colleen McCullough'); INSERT INTO book_credits VALUES ('ac', 'cm', 'author', 0);
    INSERT INTO book_identifiers VALUES ('ac', 'isbn', '9788408084105'), ('ac', 'google', '385APgAACAAJ');
    INSERT INTO book_copies (id, book_id, format, path, size, mtime) VALUES ('c', 'ac', 'epub', '${__filename}', 10, 1);`);
  const lane = createLookupLane({ db, logger: null, version: 't' });
  const L = createBookLookup({ db, lane, getSetting: () => null, dbDir: os.tmpdir(), readText: async () => EN, fetchImpl: async () => ({ ok: false, status: 404 }) });
  const who = [{ name: 'Colleen McCullough', role: 'author' }];
  const none = { byIsbn: async () => null, search: async () => [], details: async () => ({}) };
  L.sources.hardcover = { ...none, search: async () => [{ source: 'hardcover', sourceId: '383213', title: 'Antony and Cleopatra', subtitle: 'Le Serpent d\'Alexandrie', authors: who,
    series: [{ name: 'Masters of Rome', position: '7' }], firstPublished: 2007, description: 'Passion, politics, love and death combine in a novel of the legendary love triangle between three leaders of Rome.', identifiers: { hardcover: '383213' } }] };
  L.sources.openlibrary = none;
  L.sources.google = { ...none,
    byIsbn: async () => ({ source: 'google', sourceId: '385APgAACAAJ', title: 'Antonio y Cleopatra/ Anthony and Cleopatra', authors: who, language: 'es', isbn13: '9788408084105', matchedIsbn: '9788408084105', identifiers: { google: '385APgAACAAJ' } }),
    search: async () => [{ source: 'google', sourceId: 'en1', title: 'Antony and Cleopatra', authors: who, language: 'en', publisher: 'Harper', editionDate: '2007', isbn13: '9780007225798', identifiers: { google: 'en1' } }] };
  const r = await L.lookup('ac');
  assert.equal(r.book.textLanguage, 'en');
  assert.equal(r.status, 'matched');
  assert.match(r.bySource.google.asked.join(' | '), /ISBN 9788408084105 is a es edition; the book's text is en/);
  assert.ok(r.sure.includes('google'), 'the English edition found by title');
  assert.equal(r.record.language, 'en'); assert.equal(r.record.subtitle, null);
  assert.equal(r.record.publisher, null, 'no edition with an ISBN of the book: the Spanish publisher is cleared');
  assert.deepEqual(r.record.dropIdentifiers.map(d => `${d.scheme}:${d.value}`).sort(), ['google:385APgAACAAJ', 'isbn:9788408084105']);
  await L.apply('ac', r.record, r.from, { by: 'lookup' });
  const b = db.prepare('SELECT language, isbn, publisher, subtitle, field_sources FROM books WHERE id = ?').get('ac');
  assert.deepEqual([b.language, b.isbn, b.publisher, b.subtitle], ['en', null, null, null]);
  assert.equal(JSON.parse(b.field_sources).language, 'text');
  const ids = db.prepare('SELECT scheme, value FROM book_identifiers WHERE book_id = ? ORDER BY scheme').all('ac').map(i => `${i.scheme}:${i.value}`);
  assert.ok(!ids.includes('isbn:9788408084105') && !ids.includes('google:385APgAACAAJ'), ids.join(', '));
  db.prepare("INSERT INTO book_identifiers VALUES ('ac', 'isbn', '9788408084105')").run();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM book_identifiers WHERE book_id = 'ac' AND value = '9788408084105'").get().n, 0, 'a scan cannot bring it back');
});
