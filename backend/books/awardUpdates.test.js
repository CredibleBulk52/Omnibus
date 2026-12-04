'use strict';
// Award updates between app updates (awardUpdates.js + topShelf.js loadTable, 2026-12-04).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createAwardUpdates, newStatements, AWARD_ITEMS } = require('./awardUpdates');
const { loadTable } = require('./topShelf');

const lit = value => ({ value });
const E = id => lit(`http://www.wikidata.org/entity/${id}`);

test('only years after the table\'s last count; a person\'s award names the work; a win outranks a nomination of the same work', () => {
  const rows = newStatements([
    { rel: lit('won'), s: E('W1'), human: lit('false'), d: lit('2027-08-01T00:00:00Z') },
    { rel: lit('shortlisted'), s: E('W1'), human: lit('false'), d: lit('2027-06-01T00:00:00Z') },
    { rel: lit('shortlisted'), s: E('P9'), human: lit('true'), work: E('W2'), ed: lit('2027-08-01T00:00:00Z') },
    { rel: lit('won'), s: E('W3'), human: lit('false'), d: lit('2026-08-01T00:00:00Z') },     // the table has 2026
    { rel: lit('won'), s: E('P8'), human: lit('true') },                                       // no work, no year
  ], 2026);
  assert.deepEqual(rows, [{ result: 'won', year: 2027, work: 'W1' }, { result: 'shortlisted', year: 2027, work: 'W2' }]);
});

test('a refresh asks each award and the new works\' titles; Locus keeps winners only; a failure keeps the last list', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awu-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let fail = false;
  const fetchImpl = async url => {
    const q = decodeURIComponent(url);
    if (fail) return { ok: false, status: 503, text: async () => '' };
    if (q.includes('VALUES ?w')) return { ok: true, status: 200, text: async () => JSON.stringify({ results: { bindings: [
      { w: E('Wb'), wLabel: lit('New Booker Winner'), aLabel: lit('Ann Writer') },
      { w: E('Wl'), wLabel: lit('Locus Winner'), aLabel: lit('Lo Cus') },
      { w: E('Wn'), wLabel: lit('Q123'), aLabel: lit('Nameless') } ] } }) };
    const bindings = q.includes(`wd:${AWARD_ITEMS.booker} `) ? [{ rel: lit('won'), s: E('Wb'), human: lit('false'), d: lit('2027-11-01T00:00:00Z') },
      { rel: lit('shortlisted'), s: E('Wn'), human: lit('false'), d: lit('2027-11-01T00:00:00Z') }]
      : q.includes(`wd:${AWARD_ITEMS.locus_sf} `) ? [{ rel: lit('won'), s: E('Wl'), human: lit('false'), d: lit('2027-06-01T00:00:00Z') },
        { rel: lit('shortlisted'), s: E('Wx'), human: lit('false'), d: lit('2027-06-01T00:00:00Z') }] : [];
    return { ok: true, status: 200, text: async () => JSON.stringify({ results: { bindings } }) };
  };
  const U = createAwardUpdates({ dataDir: dir, latest: () => new Map([['booker', 2026], ['locus_sf', 2026]]), fetchImpl, now: () => new Date('2027-12-01') });
  let s = await U.refresh();
  assert.equal(s.lastError, null);
  assert.deepEqual(U.current().map(r => [r.award, r.year, r.result, r.title, r.authors.join()]).sort(),
    [['booker', 2027, 'won', 'New Booker Winner', 'Ann Writer'], ['locus_sf', 2027, 'won', 'Locus Winner', 'Lo Cus']]);
  assert.match(U.current().find(r => r.award === 'booker').source, /wikidata\.org\/wiki\/Wb$/);
  assert.equal(U.due(), false);
  fail = true;
  s = await U.refresh();
  assert.match(s.lastError, /503/);
  assert.equal(U.current().length, 2, 'the last list stays');
});

test('the table takes update rows only for years after its own and never twice', () => {
  const file = path.join(__dirname, '..', 'data', 'book_awards.json');
  const base = loadTable(file);
  const last = base.latest.get('booker');
  const T = loadTable(file, [
    { award: 'booker', year: last + 1, result: 'won', title: 'A Future Winner', authors: ['Ann Writer'], source: 'https://www.wikidata.org/wiki/Q1' },
    { award: 'booker', year: last, result: 'won', title: 'Something Else', authors: ['Ann Writer'], source: 'https://www.wikidata.org/wiki/Q2' },
  ]);
  assert.equal(T.added, 1);
  assert.ok(T.byTitle.get('future winner').some(r => r.year === last + 1 && r.group === 'literary'));
  assert.equal(T.byTitle.get('something else'), undefined, 'a year the table covers is left to the table');
});
