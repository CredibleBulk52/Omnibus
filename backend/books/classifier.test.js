'use strict';
// The classifier (classifier.js, versions 3–4, 2026-12-01: the revised scheme in scheme.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const G = require('./genres');
const C = require('./classifier');
const S = require('./scheme');

test('fiction: one genre and an earned second; science fiction and fantasy never pair; strict tags; a period only for a real past', () => {
  G.setTaxonomy(null);
  // Outlander: Historical Fiction and Romance (the user's example of an earned second genre).
  let a = C.cleanAnswer({ kind: 'fiction', genre: 'Historical Fiction', secondGenre: 'Romance', tags: ['Time Travel', 'Love Story', 'War', 'Adventure'], period: 'Early modern', confidence: 'likely' });
  assert.deepEqual([a.genre, a.second, a.tags], ['Historical Fiction', 'Romance', ['Time Travel', 'Love Story', 'War']], 'at most 3 tags');
  let p = C.proposalOf(a, { description: 'x'.repeat(100), firstYear: 1991 });
  assert.deepEqual([p.home, p.second, p.tags, p.period], [{ genre: 'Historical Fiction' }, { genre: 'Romance' }, ['Time Travel', 'War'], 'Early modern'], 'Love Story is redundant with Romance');
  // Elder Race: Fantasy with a Science Fiction second is not allowed.
  a = C.cleanAnswer({ kind: 'fiction', genre: 'Fantasy', secondGenre: 'Science Fiction', tags: ['Epic Fantasy', 'Space Opera'], confidence: 'likely' });
  assert.deepEqual(a.tags, ['Epic Fantasy', 'Space Opera'], 'tags of either genre may be named…');
  p = C.proposalOf(a, { description: 'x'.repeat(100) });
  assert.equal(p.second, null, '…but science fiction and fantasy never pair (user)');
  assert.ok(p.tags.includes('Science Fantasy'));
  // Masters of Rome: Classics on books from 1990 comes off; the period stays (historical fiction).
  p = C.proposalOf(C.cleanAnswer({ kind: 'fiction', genre: 'Historical Fiction', tags: ['Classics', 'War'], period: 'Ancient', confidence: 'sure' }), { description: 'x'.repeat(100), firstYear: 1990 });
  assert.deepEqual([p.tags, p.period], [['War'], 'Ancient']);
  assert.ok(p.flags.includes('Classics left off: first published 1990'));
  // The Sparrow: science fiction set in the future takes no period.
  p = C.proposalOf(C.cleanAnswer({ kind: 'fiction', genre: 'Science Fiction', tags: ['First Contact'], period: 'Contemporary', confidence: 'sure' }), { description: 'x'.repeat(100) });
  assert.equal(p.period, null);
  // Poetry and Drama are genres; a young-adult book gets a second copy in the Young Adult view.
  a = C.cleanAnswer({ kind: 'fiction', genre: 'Drama', audience: 'young adult', confidence: 'sure' });
  assert.deepEqual(C.proposalOf(a, { description: 'x'.repeat(100) }).copies, [{ view: 'Young Adult' }]);
  assert.equal(C.cleanAnswer({ kind: 'fiction', genre: 'History' }).genre, null, 'a non-fiction subject is no fiction genre');
  // Science Fantasy only on science fiction or fantasy (Outlander, second v3 trial).
  p = C.proposalOf(C.cleanAnswer({ kind: 'fiction', genre: 'Historical Fiction', secondGenre: 'Romance', tags: ['Science Fantasy', 'Time Travel'], confidence: 'sure' }), { description: 'x'.repeat(100) });
  assert.deepEqual(p.tags, ['Time Travel']);
  assert.ok(p.flags.includes('Science Fantasy left off: neither Science Fiction nor Fantasy'));
});

test('replies are read forgivingly: stray quotation marks, line breaks in strings, trailing commas', () => {
  const r = C.firstJson('Here you are:\n{"kind": "nonfiction", "reason": "On "non-pious" Muslims in\nIraqi Kurdistan, "between" faiths.", "propose": [],}');
  assert.equal(r.kind, 'nonfiction');
  assert.equal(r.reason, 'On "non-pious" Muslims in Iraqi Kurdistan, "between" faiths.');
  assert.equal(C.firstJson('no json here'), null);
});

test('non-fiction: a subject and one of its shelves, an earned second subject, Regional Studies from the main place (and a second place), the call number as a check', () => {
  G.setTaxonomy(null);
  // Impossible Exodus: Politics and Social Sciences › Society, mainly about Israel; Regional Studies › Middle East & North Africa.
  let a = C.cleanAnswer({ kind: 'nonfiction', subject: 'Politics and Social Sciences', shelf: 'Society', topics: ['Migration & Diaspora', 'Race & Ethnicity', 'Human Rights'],
    second: { subject: 'History', shelf: '20th century' }, mainPlace: 'Israel & Palestine', secondPlace: null, confidence: 'sure' });
  assert.deepEqual(a.topics, ['Migration & Diaspora', 'Race & Ethnicity'], 'at most 2 topics');
  let p = C.proposalOf(a, { description: 'Between 1949 and 1951, 123,000 Iraqi Jews immigrated to the newly established Israeli state.' });
  assert.deepEqual([p.home, p.second], [{ subject: 'Politics and Social Sciences', shelf: 'Society' }, { subject: 'History', shelf: '20th century' }]);
  assert.deepEqual(p.regions, ['Middle East & North Africa']);
  assert.deepEqual(p.copies, [{ view: 'Regional Studies', shelf: 'Middle East & North Africa' }]);
  // The Israel Lobby: about two places; both regions. LC files US foreign relations under US history (E183.8): no flag.
  a = C.cleanAnswer({ kind: 'nonfiction', subject: 'Politics and Social Sciences', shelf: 'International Relations', mainPlace: 'United States', secondPlace: 'Israel & Palestine', confidence: 'likely' });
  p = C.proposalOf(a, { callNumbers: ['E183.8.I7 M428 2007'], description: 'x'.repeat(100) });
  assert.deepEqual(p.regions, ['North America', 'Middle East & North Africa']);
  assert.ok(!p.flags.some(f => /Call number/.test(f)));
  // A real disagreement is flagged: a history call number on a philosophy answer.
  p = C.proposalOf(C.cleanAnswer({ kind: 'nonfiction', subject: 'Philosophy and Religion', shelf: 'Ethics', confidence: 'sure' }), { callNumbers: ['DS63.18 .I57 2009'], description: 'x'.repeat(100) });
  assert.ok(p.flags.includes('Call number DS63.18 .I57 2009 says History'));
  // Topics of the second subject count (Impossible Exodus as History, with Society second); History › Surveys spans periods.
  a = C.cleanAnswer({ kind: 'nonfiction', subject: 'History', shelf: '20th century', topics: ['Migration & Diaspora'], second: { subject: 'Politics and Social Sciences', shelf: 'Society' } });
  assert.deepEqual(a.topics, ['Migration & Diaspora']);
  assert.equal(C.cleanAnswer({ kind: 'nonfiction', subject: 'History', shelf: 'Surveys' }).shelf, 'Surveys');
  // A call number that agrees with the second subject is no conflict.
  p = C.proposalOf(C.cleanAnswer({ kind: 'nonfiction', subject: 'Politics and Social Sciences', shelf: 'International Relations', second: { subject: 'History', shelf: 'Contemporary' }, confidence: 'sure' }),
    { callNumbers: ['DS63.18 .I57 2009'], description: 'x'.repeat(100) });
  assert.ok(!p.flags.some(f => /Call number/.test(f)));
  // Names off the lists, a shelf of another subject, and a second subject equal to the home are left out.
  a = C.cleanAnswer({ kind: 'nonfiction', subject: 'History', shelf: 'International Relations', topics: ['Cold War', 'Islam'], second: { subject: 'History' }, mainPlace: 'Atlantis' });
  assert.deepEqual([a.shelf, a.topics, a.second, a.mainPlace], [null, ['Cold War'], null, null]);
  assert.deepEqual(a.dropped, ['International Relations', 'Islam', 'Atlantis']);
  assert.ok(C.proposalOf(a, { description: '' }).flags.includes('No shelf in History'));
  assert.equal(S.lccSubject({ cls: 'TX', num: 715 }), 'Food and Drink');
  assert.ok(C.vocabulary().includes('Politics and Social Sciences') && C.vocabulary().includes('bred dragons'), 'the scheme and its notes go to the classifier');
});

test('the trial: a series is one item, each book\'s form by rule; answers kept and reused while nothing changed; nothing applied', async () => {
  const db = new Database(':memory:'); initBooksSchema(db);
  db.exec(`INSERT INTO books (id, title, sort_title, kind, genres, tags, description, first_published, pages) VALUES
      ('e1', 'Leviathan Wakes', 'leviathan wakes', 'fiction', '["Science Fiction"]', '[]', 'A detective and a captain uncover a conspiracy in the solar system.', '2011', 592),
      ('e2', 'The Churn', 'churn', 'fiction', '["Science Fiction"]', '[]', 'A novella of Baltimore.', '2014', 80),
      ('ie', 'Impossible Exodus', 'impossible exodus', 'nonfiction', '["History","Society & Culture"]', '["Judaism"]', 'Between 1949 and 1951, 123,000 Iraqi Jews immigrated to the newly established Israeli state.', '2017', 320);
    INSERT INTO book_series (id, name) VALUES ('exp', 'The Expanse');
    INSERT INTO book_series_entries (book_id, series_id, position, sort, main) VALUES ('e1', 'exp', '1', 1, 1), ('e2', 'exp', '3.5', 3.5, 1);`);
  const calls = [];
  const ai = { complete: async ({ prompt }) => {
    calls.push(prompt);
    const text = /series to classify/.test(prompt)
      ? '{"kind":"fiction","audience":"adult","genre":"Science Fiction","secondGenre":null,"tags":["Space Opera"],"form":"Novella","confidence":"sure","reason":"Space opera.","propose":[]}'
      : '{"kind":"nonfiction","subject":"Politics and Social Sciences","shelf":"Society","topics":["Migration & Diaspora"],"mainPlace":"Israel & Palestine","confidence":"sure","reason":"Iraqi Jews in Israel.","propose":[]}';
    return { text, model: 'stub-model' };
  } };
  const K = C.createClassifier({ db, ai, aiReady: () => true, callCost: () => 0.001 });
  assert.deepEqual(K.pickTrial().map(i => [i.item, i.bookIds]), [['ie', ['ie']], ['series:exp', ['e1', 'e2']]]);
  const wait = async () => { for (let i = 0; i < 100 && K.job().running; i++) await new Promise(r => setTimeout(r, 10)); };
  K.runTrial(); await wait();
  assert.equal(calls.length, 2);
  const rows = K.trialResults();
  const exp = rows.find(r => r.item === 'series:exp').proposal;
  assert.equal(exp.form, null, 'a series answer never decides a form');
  assert.deepEqual(exp.forms, [{ id: 'e2', title: 'The Churn', form: 'Novella' }], 'each book\'s form by rule: The Churn is 80 pages');
  assert.deepEqual(rows.find(r => r.item === 'ie').proposal.regions, ['Middle East & North Africa']);
  assert.deepEqual(JSON.parse(db.prepare("SELECT genres FROM books WHERE id = 'ie'").get().genres), ['History', 'Society & Culture'], 'nothing applied');
  K.runTrial(); await wait();
  assert.equal(calls.length, 2, 'the same facts: the stored answers are used again');
  db.prepare("UPDATE books SET description = 'A new description of the exodus.' WHERE id = 'ie'").run();
  K.runTrial(); await wait();
  assert.equal(calls.length, 3, 'a changed description is asked again');
  // An unreadable reply is asked once more in the same run.
  let bad = 1;
  const ai2 = { complete: async () => ({ text: bad-- > 0 ? '{"kind": ' : '{"kind":"nonfiction","subject":"History","shelf":"20th century","confidence":"sure","reason":"x","propose":[]}', model: 'stub-model' }) };
  const K2 = C.createClassifier({ db, ai: ai2, aiReady: () => true, callCost: () => 0.001 });
  db.prepare("UPDATE books SET description = 'Changed again, so it is asked.' WHERE id = 'ie'").run();
  K2.runTrial(); for (let i = 0; i < 100 && K2.job().running; i++) await new Promise(r => setTimeout(r, 10));
  const ie = K2.trialResults().find(r => r.item === 'ie');
  assert.equal(ie.error, null);
  assert.equal(ie.proposal.home.shelf, '20th century');
});
