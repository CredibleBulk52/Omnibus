'use strict';
// Classifier dry runs (classifierDryRun.js, 2026-12-08): nothing written onto the books; a report against the labels
// now and the set's last dry run, with the cost and tokens; Markdown and JSON in the logs folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const G = require('./genres');
const C = require('./classifier');
const { createDryRuns } = require('./classifierDryRun');

const wait = async D => { for (let i = 0; i < 200 && D.busy(); i++) await new Promise(r => setTimeout(r, 10)); };

test('a dry run asks about a test set and writes nothing onto the books; the report compares with now and with the last dry run', async t => {
  G.setTaxonomy(null);
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-dry-')); t.after(() => fs.rmSync(logDir, { recursive: true, force: true }));
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO books (id, title, sort_title, kind, genres, tags, description, first_published, pages) VALUES
      ('ce', 'Christian Ethics', 'christian ethics', 'nonfiction', '["Philosophy and Religion"]', '["Ethics"]', 'An introduction to Christian moral thought, from the Gospels and the Church Fathers to modern debates on war and life.', '2010', 150),
      ('rd', 'The Road', 'road', 'fiction', '["Literary Fiction"]', '["Adventure"]', 'A father and his son walk alone through burned America after an unnamed catastrophe, carrying only a pistol.', '2006', 280);`);
  let reply = {
    ce: '{"kind":"nonfiction","subject":"Philosophy and Religion","shelves":[{"subject":"Philosophy and Religion","shelf":"Ethics"},{"subject":"Philosophy and Religion","shelf":"Christianity"}],"extraTags":[{"term":"Moral Theology","weight":3},{"term":"Church History","weight":1}],"confidence":"sure","reason":"Christian moral thought.","propose":[]}',
    rd: '{"kind":"fiction","genre":"Literary Fiction","secondGenre":"Science Fiction","subgenres":["Post-Apocalyptic"],"extraTags":[{"term":"Father and Son","weight":3}],"confidence":"likely","reason":"A father and son.","propose":[]}',
  };
  const usage = { input_tokens: 900, output_tokens: 300, cache_read_input_tokens: 2400, cache_creation_input_tokens: 0 };
  const K = C.createClassifier({ db, ai: { complete: async ({ prompt }) => ({ text: /Christian Ethics/.test(prompt) ? reply.ce : reply.rd, model: 'stub-model', usage }) },
    aiReady: () => true, callCost: () => 0.01 });
  db.prepare("INSERT INTO book_extra_tags (book_id, term, weight, source) VALUES ('rd', 'Adventure', 2, 'scheme')").run();
  const D = createDryRuns({ db, classifier: K, logDir, version: C.VERSION });
  K.holdWhile(() => D.busy());
  const before = db.prepare('SELECT id, genres, tags FROM books ORDER BY id').all();

  assert.throws(() => D.saveSet({ name: '', ids: ['ce'] }), /Name the test set/);
  assert.throws(() => D.saveSet({ name: 'x', ids: ['nope'] }), /at least one book/);
  const set = D.saveSet({ name: 'Trial', ids: ['ce', 'rd', 'nope'] });
  assert.deepEqual(set.books.map(b => b.title), ['Christian Ethics', 'The Road'], 'unknown books are left out');

  D.start({ setId: set.id });
  assert.throws(() => K.runBacklog(), /dry run/, 'a real run waits for the dry run');
  await wait(D);
  const r1 = D.runOf(D.runs()[0].id);
  const ce = r1.report.items.find(x => x.item === 'ce'), rd = r1.report.items.find(x => x.item === 'rd');
  assert.deepEqual(ce.vsNow.shelvesAdded, ['Philosophy and Religion › Christianity']);
  assert.deepEqual(ce.dry.extra.map(x => x.term), ['Moral Theology', 'Church History']);
  assert.deepEqual([rd.vsNow.shelvesAdded, rd.vsNow.extraRemoved, rd.dry.subgenres], [['Science Fiction'], ['Adventure'], ['Post-Apocalyptic']]);
  assert.equal(ce.vsPrev, null, 'no earlier dry run');
  const s = r1.report.summary;
  assert.deepEqual([s.items, s.calls, s.shelvesChangedFromNow, s.tokens.cache_read, s.tokens.input_tokens], [2, 2, 2, 4800, 1800]);
  assert.equal(Math.round(s.cost * 100), 2);

  // Nothing written onto the books: labels, rows, answers.
  assert.deepEqual(db.prepare('SELECT id, genres, tags FROM books ORDER BY id').all(), before);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM book_class').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM book_classify_answers').get().n, 0);

  // The files in the logs folder.
  const md = fs.readFileSync(path.join(logDir, r1.file), 'utf8');
  assert.match(md, /# Classifier dry run: Trial/);
  assert.match(md, /Against now: \+ Philosophy and Religion › Christianity; \+ tags Moral Theology, Church History/);
  assert.ok(fs.existsSync(path.join(logDir, r1.file.replace(/\.md$/, '.json'))));

  // Again, after a change: compared with the last dry run of the set.
  reply = { ...reply, ce: reply.ce.replace('{"term":"Church History","weight":1}', '{"term":"Virtue Ethics","weight":2}') };
  await new Promise(r => setTimeout(r, 1100));   // a later start time (seconds)
  D.start({ setId: set.id });
  await wait(D);
  const r2 = D.runOf(D.runs()[0].id);
  const ce2 = r2.report.items.find(x => x.item === 'ce');
  assert.deepEqual([ce2.vsPrev.shelvesAdded, ce2.vsPrev.extraAdded, ce2.vsPrev.extraRemoved], [[], ['Virtue Ethics'], ['Church History']]);
  assert.equal(r2.report.summary.previous.id, r1.id);
  assert.equal(r2.report.summary.previous.shelvesChanged, 0);

  // A random draw, of one kind.
  assert.deepEqual(D.draw({ n: 5, kind: 'fiction' }).map(b => b.id), ['rd']);
  assert.equal(D.draw({ n: 5 }).length, 2);
});
