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

test('Eragon manual choices rank the individual audiobook before related titles and packs', () => {
  const { rankAudioReleases } = require('./audioReleases');
  const { compareReleases } = require('./releaseCatalogEvidence');
  const book = {title:'Eragon', authors:['Christopher Paolini'], series:['The Inheritance Cycle'], seriesPositions:{'The Inheritance Cycle':1}};
  const titles = ['Murtagh: The World of Eragon - Christopher Paolini [M4B]', 'Full Eragon Series - Christopher Paolini [MP3]',
    'Christopher Paolini - Eragon', 'Eragon Inheritance Cycle Book 1 (M4B)', 'The Fork, the Witch, and the Worm Volume 1: Eragon By Christopher Paolini (MP3)',
    'Christopher Paolini - Eragon - Book 2 - Eldest', 'Eragon - Chrstipher Paolini [MP3]', 'Eragon Series Audio Books'];
  const releases = rankAudioReleases(book,titles.map((title,i) => ({title, protocol:'torrent', seeders:i === 3 ? 27 : 12,
    indexer:'test', size:448*1024*1024,downloadUrl:'https://example.invalid/'+i}))).map(r => catalogEvidence(r,book)).sort(compareReleases);
  assert.deepEqual(releases.slice(0,3).map(r=>r.title),[titles[3],titles[2],titles[6]]);
  assert.ok(releases.every(r=>!r.confident));
  assert.ok(!releases.find(r=>r.title===titles[4]).why.some(w=>w.includes('#1 matches')));
  assert.equal(releases.find(r=>r.title===titles[7]).titleEvidence,'conflict');
});
