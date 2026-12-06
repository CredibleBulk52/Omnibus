'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { catalogEvidence } = require('./releaseCatalogEvidence');

test('catalog evidence distinguishes volumes and preserves existing reasons for review', () => {
  const book = {title:'Eragon',seriesPositions:{'The Inheritance Cycle':1}};
  const release = title => ({title,confident:true,score:1100});
  assert.equal(catalogEvidence(release('Eragon - Book 2 - Eldest'), book).confident, false);
  assert.equal(catalogEvidence(release('Eragon (The Inheritance Cycle 1.5)'), book).confident, false);
  const exact = catalogEvidence(release('Eragon [The Inheritance Cycle 01]'),book);
  assert.ok(exact.why.includes('The Inheritance Cycle #1 matches'));
  assert.ok(exact.score > catalogEvidence(release('Eragon'),book).score);
  assert.equal(catalogEvidence({...release('Eragon Book 1'),confident:false},book).confident,false);
  assert.equal(catalogEvidence(release('Eragon Book 2'),{title:'Eragon'}).confident,true);
  assert.equal(catalogEvidence(release('Eragon Book 2'),{...book,seriesPositions:{Cycle:1,Universe:4}}).confident,true);
  assert.ok(catalogEvidence(release('Rome and Persia: The Seven Hundred Year Rivalry'),{title:'Rome and Persia',subtitle:'The Seven Hundred Year Rivalry'}).why.includes('catalog subtitle matches'));
});
