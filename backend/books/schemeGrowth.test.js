'use strict';
// The Catalog after the retag (2026-12-08; claude/BOOKS_CATALOG_V2.md): Grow the scheme (a series counted once, the
// classifier's requests on the same rows, similar spellings), hidden tags, merges, a tag made a shelf or sub-genre by
// code with Undo, and the shelves a run changed (Keep, Put back).
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const G = require('./genres');
const C = require('./classifier');
const S = require('./scheme');
const ET = require('./extraTags');
const SG = require('./schemeGrowth');

const DESC = 'A long enough description of the book for the classifier to read, about what the book covers and why.';
function library() {
  G.setTaxonomy(null); S.setAdded([]);
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO books (id, title, sort_title, kind, genres, tags, description) VALUES
      ('n1', 'Cold Peace', 'cold peace', 'nonfiction', '["History"]', '["20th century"]', '${DESC}'),
      ('n2', 'Iron Curtain', 'iron curtain', 'nonfiction', '["History"]', '["20th century"]', '${DESC}'),
      ('n3', 'Long Telegram', 'long telegram', 'nonfiction', '["History"]', '["20th century"]', '${DESC}'),
      ('n4', 'Berlin Airlift', 'berlin airlift', 'nonfiction', '["History"]', '["20th century"]', '${DESC}'),
      ('n5', 'Three Shelves', 'three shelves', 'nonfiction', '["History","Politics and Social Sciences"]', '["20th century","Contemporary","International Relations"]', '${DESC}'),
      ('n6', 'Hand Made', 'hand made', 'nonfiction', '["History"]', '["20th century"]', '${DESC}'),
      ('f1', 'Dragon One', 'dragon one', 'fiction', '["Science Fiction"]', '["Planetary Romance"]', '${DESC}'),
      ('f2', 'Dragon Two', 'dragon two', 'fiction', '["Science Fiction"]', '["Planetary Romance"]', '${DESC}'),
      ('f3', 'Dragon Three', 'dragon three', 'fiction', '["Science Fiction"]', '["Planetary Romance"]', '${DESC}');
    UPDATE books SET locked = '["tags"]' WHERE id = 'n6';
    INSERT INTO book_series (id, name) VALUES ('pern', 'Pern');
    INSERT INTO book_series_entries (book_id, series_id, position, sort, main) VALUES ('f1', 'pern', '1', 1, 1), ('f2', 'pern', '2', 2, 1), ('f3', 'pern', '3', 3, 1);`);
  return db;
}
const tag = (db, rows) => { ET.ensure(db); const ins = db.prepare("INSERT OR REPLACE INTO book_extra_tags (book_id, term, weight, source) VALUES (?, ?, ?, 'classifier')"); for (const [b, t, w = 2] of rows) ins.run(b, t, w); };

test('Grow the scheme: one row per term, a series counted once, the requests on the same rows, similar spellings paired', () => {
  const db = library();
  tag(db, [...['n1', 'n2', 'n3', 'n4', 'n5', 'n6'].map(b => [b, 'Cold War']), ['f1', 'Dragonriders'], ['f2', 'Dragonriders'], ['f3', 'Dragonriders'],
    ['n1', 'Pandemic'], ['n2', 'Pandemics'], ['n3', 'Pandemics']]);
  const out = SG.growList(db, { suggested: [{ term: 'Dark Academia', count: 2, why: 'a kind of story', items: ['n1'], books: [{ id: 'n1', title: 'Cold Peace' }] }] });
  assert.deepEqual(out.rows.map(r => r.term), ['Dark Academia', 'Cold War'], 'the requests first; Dragonriders is one series, not three books');
  const cw = out.rows[1];
  assert.deepEqual([cw.items, cw.where.map(w => [w.name, w.n, w.total, w.share, w.eligible])], [6, [['History', 6, 6, 100, true]]], 'n5 alone in Politics does not show; Cold War is on every History book here');
  assert.equal(cw.common, false, 'too few books in History to call it too common');
  assert.deepEqual(out.rows[0].where.map(w => w.name), ['History']);
  assert.deepEqual(out.similar, [{ keep: 'Pandemics', keepItems: 2, other: 'Pandemic', otherItems: 1 }]);
});

test('hidden tags leave every book, are never written again and are named in the question; a merge keeps the stronger weight', async () => {
  const db = library();
  tag(db, [['n1', 'War', 3], ['n2', 'War'], ['n1', 'Pandemic', 1], ['n2', 'Pandemics', 3], ['n1', 'Pandemics', 2]]);
  assert.equal(ET.hide(db, 'war'), 2);
  assert.deepEqual(ET.hiddenList(db), ['war']);
  ET.fromRow(db, 'n3', { extra: JSON.stringify([{ term: 'War', weight: 3 }, { term: 'Spies', weight: 2 }]) });
  assert.deepEqual(ET.termsOf(db, 'n3').map(t => t.term), ['Spies']);
  assert.deepEqual(SG.growList(db).hidden, ['war']);
  const asked = [];
  const K = C.createClassifier({ db, ai: { complete: async ({ prompt }) => { asked.push(prompt); return { text: '{"kind":"nonfiction","subject":"History","shelves":[{"subject":"History","shelf":"20th century"}],"extraTags":[{"term":"War","weight":3}],"confidence":"sure","reason":"x"}', model: 'stub' }; } },
    aiReady: () => true, callCost: () => 0 });
  await K.askItem({ item: 'n4', bookIds: ['n4'], name: 'x' });
  assert.match(asked[0], /Never use these as additional tags \(the librarian hid them\): war/);
  // Merge: Pandemic into Pandemics; n1 had both and keeps 2 (the stronger); an alias keeps later answers merged.
  assert.deepEqual(ET.merge(db, 'Pandemic', 'Pandemics'), { moved: 1 });
  assert.deepEqual(db.prepare("SELECT book_id, weight FROM book_extra_tags WHERE term = 'Pandemics' ORDER BY book_id").all().map(r => [r.book_id, r.weight]), [['n1', 2], ['n2', 3]]);
  ET.fromRow(db, 'n4', { extra: JSON.stringify([{ term: 'Pandemic', weight: 2 }]) });
  assert.deepEqual(ET.termsOf(db, 'n4').map(t => t.term), ['Pandemics']);
  ET.unhide(db, 'War');
  assert.deepEqual(ET.hiddenList(db), []);
});

test('a tag made a shelf: its books on that subject take it by code (not one changed by hand, nor one at three shelves), with Undo', () => {
  const db = library();
  tag(db, [...['n1', 'n2', 'n3', 'n5', 'n6'].map(b => [b, 'Cold War', 3]), ['n4', 'Cold War', 1]]);
  const K = C.createClassifier({ db, ai: null, aiReady: () => false, callCost: () => 0 });
  // The preview: who would take it, the strongest first, nothing written.
  const pre = K.labelWith('Cold War', 'shelf', 'History', { preview: true });
  assert.deepEqual([pre.runId, pre.labelled.map(b => [b.id, b.weight]), pre.atCap.map(b => b.id), pre.locked.map(b => b.id)],
    [null, [['n1', 3], ['n2', 3], ['n3', 3], ['n4', 1]], ['n5'], ['n6']]);
  assert.deepEqual(pre.labelled[0].shelves, [{ subject: 'History', shelf: '20th century' }]);
  assert.deepEqual(JSON.parse(db.prepare("SELECT tags FROM books WHERE id = 'n1'").get().tags), ['20th century']);
  // Cold War is a former topic of History: it may become a shelf. The admin unticked n4 (only "present" in it).
  K.addTerm({ term: 'Cold War', as: 'shelf', parent: 'History' });
  const out = K.labelWith('Cold War', 'shelf', 'History', { only: ['n1', 'n2', 'n3'] });
  assert.deepEqual([out.labelled.map(b => b.id), out.left.map(b => b.id), out.atCap.map(b => b.id), out.locked.map(b => b.id)], [['n1', 'n2', 'n3'], ['n4'], ['n5'], ['n6']]);
  assert.deepEqual(JSON.parse(db.prepare("SELECT tags FROM books WHERE id = 'n4'").get().tags), ['20th century'], 'unticked: left as it was');
  assert.deepEqual(JSON.parse(db.prepare("SELECT tags FROM books WHERE id = 'n1'").get().tags), ['20th century', 'Cold War']);
  assert.deepEqual(K.viewOf('n1').shelves.map(x => x.shelf), ['20th century', 'Cold War']);
  assert.deepEqual(ET.termsOf(db, 'n1'), [], 'no longer an additional tag');
  assert.throws(() => K.addTerm({ term: 'History', as: 'shelf', parent: 'History' }), /already on the lists/);
  K.undoRun(out.runId);
  assert.deepEqual(JSON.parse(db.prepare("SELECT tags FROM books WHERE id = 'n1'").get().tags), ['20th century']);
  S.setAdded([]);
});

test('the shelves a run changed: listed until kept or put back; Put back restores the labels and keeps the new additional tags', async () => {
  const db = library();
  const reply = '{"kind":"nonfiction","subject":"Politics and Social Sciences","shelves":[{"subject":"Politics and Social Sciences","shelf":"Security & Conflict"}],"extraTags":[{"term":"Cold War","weight":3}],"confidence":"likely","reason":"Moved."}';
  const K = C.createClassifier({ db, ai: { complete: async () => ({ text: reply, model: 'stub' }) }, aiReady: () => true, callCost: () => 0.01 });
  db.prepare("UPDATE books SET locked = NULL WHERE id = 'n6'").run();
  db.prepare("DELETE FROM books WHERE kind = 'fiction' OR id IN ('n3','n4','n5','n6')").run();
  K.runRetag(); for (let i = 0; i < 100 && K.job().running; i++) await new Promise(r => setTimeout(r, 10));
  let m = K.moves();
  assert.deepEqual(m.rows.map(r => [r.bookId, r.before.map(x => x.shelf), r.now.map(x => x.shelf), r.reason, r.change, r.changedSince]), [['n1', ['20th century'], ['Security & Conflict'], 'Moved.', 'swapped', false], ['n2', ['20th century'], ['Security & Conflict'], 'Moved.', 'swapped', false]]);
  K.keepMoves(m.run.id, ['n2']);
  K.putBack(m.run.id, 'n1');
  m = K.moves();
  assert.deepEqual([m.rows.length, m.kept, m.putBack], [0, 1, 1]);
  assert.deepEqual(K.viewOf('n1').shelves, [{ subject: 'History', shelf: '20th century' }]);
  assert.deepEqual(ET.termsOf(db, 'n1').map(t => t.term), ['Cold War'], 'the new additional tags stay');
  // The library's count is of books still there.
  db.prepare("DELETE FROM books WHERE id = 'n2'").run();
  assert.equal(K.summary().classified, 1);
});

test('broader tags: Imperial Rome and Roman Republic under Ancient Rome; each keeps its books; the broader one counts them all, in search and on its page', () => {
  const db = library();
  tag(db, [['n1', 'Imperial Rome', 3], ['n2', 'Imperial Rome'], ['n3', 'Roman Republic', 3], ['n4', 'Roman Army']]);
  assert.deepEqual(ET.group(db, 'Imperial Rome', 'Ancient Rome'), { term: 'Imperial Rome', parent: 'Ancient Rome' });
  ET.group(db, 'Roman Republic', 'ancient rome');
  assert.throws(() => ET.group(db, 'Roman Army', 'Imperial Rome'), /itself grouped under "Ancient Rome"/);
  assert.throws(() => ET.group(db, 'Ancient Rome', 'Antiquity'), /already groups other tags/);
  assert.deepEqual(ET.broaderList(db), [{ parent: 'Ancient Rome', books: 3, terms: [{ term: 'Imperial Rome', books: 2 }, { term: 'Roman Republic', books: 1 }] }]);
  assert.deepEqual(ET.withBroader(['Imperial Rome', 'Spies'], ET.parentsMap(db)), ['Imperial Rome', 'Spies', 'Ancient Rome']);
  const { searchAll, suggestBooks } = require('./bookSearch');
  const r = searchAll(db, 'rome');
  // "Rome" is not a word of Roman Republic: its book is found through Ancient Rome.
  assert.deepEqual(r.tags.map(t => [t.name, t.books, t.broader]), [['Ancient Rome', 3, true], ['Imperial Rome', 2, false]]);
  assert.deepEqual(r.tagged.sort(), ['n1', 'n2', 'n3']);
  assert.ok(suggestBooks(db, 'rome').some(x => x.type === 'tag' && x.label === 'Imperial Rome'), 'a word of the tag is enough in the suggestions');
  assert.deepEqual(SG.growList(db).broader.map(b => b.parent), ['Ancient Rome']);
  ET.ungroup(db, 'Roman Republic');
  assert.deepEqual(ET.childrenOf(db, 'Ancient Rome'), ['Imperial Rome']);
});

test('books not classified are named with why; a book changed by hand can be handed back to the classifier', async () => {
  const db = library();
  const reply = '{"kind":"nonfiction","subject":"History","shelves":[{"subject":"History","shelf":"20th century"}],"extraTags":[],"confidence":"sure","reason":"x"}';
  const K = C.createClassifier({ db, ai: { complete: async () => ({ text: reply, model: 'stub' }) }, aiReady: () => true, callCost: () => 0 });
  const nc = K.summary().notClassified;
  assert.deepEqual(nc.find(b => b.id === 'n6'), { id: 'n6', title: 'Hand Made', why: 'hand' });
  assert.equal(nc.find(b => b.id === 'n1').why, 'new');
  const r = await K.handBack('n6', { again: true });
  assert.equal(r.applied, 1);
  assert.deepEqual(JSON.parse(db.prepare("SELECT locked FROM books WHERE id = 'n6'").get().locked), []);
  assert.equal(K.summary().notClassified.find(b => b.id === 'n6'), undefined);
});
