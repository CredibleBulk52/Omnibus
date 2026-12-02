'use strict';
// The classifier (classifier.js, 2026-12-01; claude/BOOKS_METADATA_PLAN.md step 2).
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const G = require('./genres');
const C = require('./classifier');

test('answers are held to the lists: one fiction home, tags only from it or for any genre, limits kept', () => {
  G.setTaxonomy(null);
  const a = C.cleanAnswer({ kind: 'fiction', home: 'science fiction', tags: ['Planetary Romance', 'Epic Fantasy', 'Science Fantasy', 'Dragons', 'Ancient'], confidence: 'sure', reason: 'Bred dragons on a colony world.',
    propose: [{ term: 'Dragons', why: 'Readers look for dragon books' }] });
  assert.equal(a.home, 'Science Fiction');
  assert.deepEqual(a.tags, ['Planetary Romance', 'Science Fantasy'], 'Epic Fantasy belongs to another genre: no second genre by the back door');
  assert.deepEqual(a.periods, ['Ancient']);
  assert.deepEqual(a.dropped, ['Epic Fantasy', 'Dragons']);
  assert.deepEqual(a.propose, [{ term: 'Dragons', why: 'Readers look for dragon books' }]);
  const p = C.proposalOf(a, { description: 'x'.repeat(200) });
  assert.deepEqual([p.genres, p.home.section, p.flags], [['Science Fiction'], 'Science Fiction', []]);
  assert.equal(C.cleanAnswer({ kind: 'fiction', home: 'History' }).home, null, 'a non-fiction subject is no fiction home');
  assert.equal(C.cleanAnswer({ kind: 'fiction', home: 'Fantasy', confidence: 'certain' }).confidence, 'unsure');
});

test('non-fiction: the main place decides the region shelf; topics from any subject; a call number that disagrees is flagged', () => {
  G.setTaxonomy(null);
  // Impossible Exodus: tagged History › World History today; its description names Iraq and Israel.
  const a = C.cleanAnswer({ kind: 'nonfiction', subject: 'History', mainPlace: 'Iraq', places: ['Israel & Palestine'], periods: ['20th century'],
    topics: ['Migration & Diaspora', 'Judaism', 'Cold War', 'Space Opera'], confidence: 'sure', reason: 'Iraqi Jews resettled in Israel, 1949–51.' });
  assert.deepEqual(a.places, ['Iraq', 'Israel & Palestine'], 'the main place is first');
  assert.deepEqual(a.topics, ['Migration & Diaspora', 'Cold War'], 'one topic from another subject (Judaism, a second, is left out: version 2); a fiction tag is no topic');
  const p = C.proposalOf(a, { description: 'Between 1949 and 1951, 123,000 Iraqi Jews immigrated to the newly established Israeli state.' });
  assert.deepEqual([p.home.section, p.home.shelf], ['History & World Regions', 'Middle East & North Africa']);
  assert.ok(p.tags.includes('Middle East & North Africa'), 'a country brings its region');
  // A politics answer for a book whose call number says history of a place.
  const q = C.proposalOf(C.cleanAnswer({ kind: 'nonfiction', subject: 'Economics & Business', confidence: 'likely' }), { callNumbers: ['DS119.7 .B173 2018'], description: 'y'.repeat(100) });
  assert.equal(q.home.section, 'History & World Regions', 'the call number decides the section');
  assert.ok(q.flags.includes('Call number says History & World Regions; the classifier says Economics & Business'));
  assert.ok(q.flags.includes('Likely, not sure'));
  assert.ok(C.vocabulary().includes('bred dragons'), 'the scope notes go to the classifier');
});

test('the trial: a series is one item; answers are stored and reused while nothing changed; nothing is applied', async () => {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`INSERT INTO books (id, title, sort_title, kind, genres, tags, description) VALUES
      ('p1', 'Dragonflight', 'dragonflight', 'fiction', '["Science Fiction","Fantasy"]', '["Epic Fantasy"]', 'Lessa and the dragonriders of Pern face Thread.'),
      ('p2', 'Dragonquest', 'dragonquest', 'fiction', '["Science Fiction","Fantasy"]', '[]', 'The weyrs of Pern.'),
      ('ie', 'Impossible Exodus', 'impossible exodus', 'nonfiction', '["History","Society & Culture"]', '["Judaism"]', 'Between 1949 and 1951, 123,000 Iraqi Jews immigrated to the newly established Israeli state.');
    INSERT INTO book_series (id, name) VALUES ('pern', 'Dragonriders of Pern');
    INSERT INTO book_series_entries (book_id, series_id, position, sort, main) VALUES ('p1', 'pern', '1', 1, 1), ('p2', 'pern', '2', 2, 1);`);
  const calls = [];
  const ai = { complete: async ({ prompt }) => {
    calls.push(prompt);
    const text = /series to classify/.test(prompt)
      ? '{"kind":"fiction","home":"Science Fiction","tags":["Planetary Romance","Science Fantasy"],"confidence":"sure","reason":"Pern is science fiction.","propose":[]}'
      : 'Here: {"kind":"nonfiction","subject":"History","mainPlace":"Iraq","places":["Israel & Palestine"],"periods":["20th century"],"topics":["Migration & Diaspora","Judaism"],"confidence":"sure","reason":"Iraqi Jews in Israel.","propose":[]}';
    return { text, model: 'stub-model' };
  } };
  const K = C.createClassifier({ db, ai, aiReady: () => true, callCost: () => 0.001 });
  assert.deepEqual(K.pickTrial().map(i => [i.item, i.bookIds]), [['ie', ['ie']], ['series:pern', ['p1', 'p2']]], 'the named books first; Pern once, for both books');
  K.runTrial();
  for (let i = 0; i < 50 && K.job().running; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(calls.length, 2);
  const rows = K.trialResults();
  assert.equal(rows.find(r => r.item === 'series:pern').title, 'Dragonriders of Pern (series, 2 books)');
  assert.deepEqual(rows.find(r => r.item === 'series:pern').proposal.genres, ['Science Fiction']);
  assert.deepEqual(rows.find(r => r.item === 'ie').proposal.home.shelf, 'Middle East & North Africa');
  assert.deepEqual(JSON.parse(db.prepare("SELECT genres FROM books WHERE id = 'p1'").get().genres), ['Science Fiction', 'Fantasy'], 'nothing applied');
  K.runTrial();
  for (let i = 0; i < 50 && K.job().running; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(calls.length, 2, 'the same facts: the stored answers are used again, nothing asked');
  assert.equal(K.job().reused, 2);
  db.prepare("UPDATE books SET description = 'A new description of the exodus of Iraqi Jews.' WHERE id = 'ie'").run();
  K.runTrial();
  for (let i = 0; i < 50 && K.job().running; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(calls.length, 3, 'a changed description is asked again');
});

test('version 2: relations between places stand in International Relations, with the place as a second spot; one topic from another subject; the home subject first', () => {
  G.setTaxonomy(null);
  // The Israel Lobby and U.S. Foreign Policy (E183.8): the trial put it on US & Canada while the reason said international relations.
  const a = C.cleanAnswer({ kind: 'nonfiction', subject: 'Politics & Government', mainPlace: 'Israel & Palestine', places: ['United States'], periods: ['Contemporary'],
    topics: ['International Relations', 'Religion & Politics', 'Political Economy', 'Migration & Diaspora'], relations: true, also: { place: 'Middle East & North Africa' }, confidence: 'likely', reason: 'How a lobby shapes US policy.' });
  assert.deepEqual(a.topics, ['International Relations', 'Religion & Politics', 'Political Economy'], 'only one topic from another subject: Migration & Diaspora, a second, is left out');
  const p = C.proposalOf(a, { callNumbers: ['E183.8.I7 M428 2007'], description: 'z'.repeat(100) });
  assert.deepEqual([p.home.section, p.home.shelf, p.home.source], ['Politics & Government', 'International Relations', 'classifier']);
  assert.deepEqual([p.also.section, p.also.shelf], ['History & World Regions', 'Middle East & North Africa']);
  assert.equal(p.genres[0], 'Politics & Government');
  assert.ok(p.flags.some(f => /Call number E183\.8.* would shelve it in History & World Regions › United States & Canada/.test(f)));
  // Impossible Exodus: home on its region, a second spot on Religion › Judaism; History first among its genres.
  const b = C.proposalOf(C.cleanAnswer({ kind: 'nonfiction', subject: 'Society & Culture', mainPlace: 'Iraq', places: ['Israel & Palestine'], topics: ['Migration & Diaspora'],
    also: { topic: 'Judaism' }, confidence: 'sure' }), { description: 'w'.repeat(100) });
  assert.deepEqual([b.home.section, b.home.shelf], ['Society & Culture', 'General'], 'no call number and not history or politics: its subject');
  assert.deepEqual([b.also.section, b.also.shelf], ['Religion', 'Judaism']);
  // A second spot that is the home itself is dropped; an also outside the lists is left out.
  const c = C.cleanAnswer({ kind: 'nonfiction', subject: 'Religion', topics: ['Islam'], also: { topic: 'Islam' } });
  assert.equal(c.also, null, 'a topic of its own subject is no second spot');
  assert.deepEqual(C.cleanAnswer({ kind: 'nonfiction', subject: 'History', also: { place: 'Atlantis' } }).dropped, ['Atlantis']);
});
