'use strict';
// A PDF's chapters from its outline (pdf.js, 2026-12-10; The autumn of dictatorship).
const test = require('node:test');
const assert = require('node:assert/strict');
const { outlineOf, sectionsByOutline } = require('./pdf');
const { chaptersFrom } = require('./chapterSummaries');

const XML = `<?xml version="1.0"?><pdf2xml><page number="1"></page>
<outline>
<item page="3">Contents</item>
<item page="4">Introduction</item>
<outline><item page="5">The Importance of State Finance</item></outline>
<item page="6">1. Growth of the State Under Mubarak: Follow the Revenue Trail</item>
<item page="8">2. Changes in the Distribution of State Expenditures &amp; Security</item>
<item page="10">Notes</item>
<item page="11">Index</item>
</outline>
</pdf2xml>`;

test('the outline: its top level, in page order, entities read', () => {
  assert.deepEqual(outlineOf(XML).map(o => [o.title, o.page]), [['Contents', 3], ['Introduction', 4],
    ['1. Growth of the State Under Mubarak: Follow the Revenue Trail', 6], ['2. Changes in the Distribution of State Expenditures & Security', 8], ['Notes', 10], ['Index', 11]]);
  assert.deepEqual(outlineOf('<pdf2xml><page number="1"></page></pdf2xml>'), []);
});

test('pages cut at the outline\'s entries; the summaries leave out contents, notes and index', () => {
  const pages = Array.from({ length: 11 }, (_, i) => `Page ${i + 1} text.`);
  const s = sectionsByOutline(pages, outlineOf(XML));
  assert.deepEqual(s.map(x => [x.label, x.text.replace(/\n+/g, ' ')]), [
    [null, 'Page 1 text. Page 2 text.'], ['Contents', 'Page 3 text.'], ['Introduction', 'Page 4 text. Page 5 text.'],
    ['1. Growth of the State Under Mubarak: Follow the Revenue Trail', 'Page 6 text. Page 7 text.'],
    ['2. Changes in the Distribution of State Expenditures & Security', 'Page 8 text. Page 9 text.'], ['Notes', 'Page 10 text.'], ['Index', 'Page 11 text.']]);
  const parts = s.filter(x => x.label).map((x, i) => ({ label: x.label, notes: `Notes on ${x.label}, a long enough account of its argument.`, first: i, cont: false, storyless: false }));
  assert.deepEqual(chaptersFrom(parts).map(c => c.label), ['Introduction', '1. Growth of the State Under Mubarak: Follow the Revenue Trail', '2. Changes in the Distribution of State Expenditures & Security']);
  assert.equal(sectionsByOutline(pages, [{ title: 'A', page: 2 }]), null, 'too short an outline: headings instead');
});
