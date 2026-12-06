'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { interpret,evaluateRelease,recommend,compareReleases } = require('./releaseMatcher');
const { rankAudioReleases } = require('./audioReleases');
const { rankReleases } = require('./downloadClients');

// Entire searches, including acceptable alternates, negative searches and distinct authors.
const searches = [
 {title:'Eragon',author:'Christopher Paolini',series:'The Inheritance Cycle',pos:1, peers:['Murtagh','Eldest'],releases:[
  ['Murtagh: The World of Eragon - Christopher Paolini [M4B]','other'],
  ['Eragon Inheritance Cycle Book 1 (M4B)','automatic'],
  ['Christopher Paolini - Eragon','review'],
  ['Eragon Book 2 Eldest - Christopher Paolini [MP3]','other'],
  ['Full Eragon Series - Christopher Paolini [MP3]','other']],best:1},
 {title:'Dune',author:'Frank Herbert',peers:['Dune Messiah','Children of Dune'],releases:[
  ['Dune [Messiah] - Frank Herbert [M4B]','other'],['Children of Dune - Frank Herbert [M4B]','other'],
  ['Dune - Frank Herbert [Spanish] [M4B]','review'],['Dune - Frank Herbert [MP3]','automatic']],best:3},
 {title:'Dune',author:'Frank Herbert',releases:[['Dune [Messiah] - Frank Herbert [M4B]','review']],best:null},
 {title:'It',author:'Stephen King',series:'Example Series',pos:1,releases:[['It Example Series Book 1 M4B','review']],best:0},
 {title:'Ambergris',author:'Jeff VanderMeer',ebook:true,series:'Ambergris',pos:1,peers:['City of Saints and Madmen'],
  releases:[['Jeff VanderMeer - [Ambergris 01] - City of Saints and Madmen EPUB','other']],best:null},
 {title:'The Silence of the Lambs',author:'Thomas Harris',ebook:true,series:'Hannibal Lecter',pos:2,releases:[
  ['Thomas Harris - The Silence of the Lambs (Hannibal Lecter Book 3) EPUB','other'],
  ['Thomas Harris - The Silence of the Lambs (Hannibal Lecter Book 2) EPUB','automatic']],best:1},
 {title:'Station Eleven',author:'Emily St. John Mandel',releases:[
  ['Emily St. John Mandel - Station Eleven [M4B]','automatic'],['Emily St. John Mandel - Station Eleven [MP3]','automatic']],best:0},
 {title:'The Fifth Season',author:'N. K. Jemisin',series:'The Broken Earth',pos:1,releases:[
  ['The Fifth Season Broken Earth Book 2 M4B','other'],['The Fifth Season Broken Earth Book 1 M4B','automatic']],best:1}
];
test('Prowlarr retries after final language evaluation and uses reported audio files', async () => {
  const { createClients } = require('./downloadClients');
  const book={title:'Station Eleven', authors:['Emily St. John Mandel'], isbns:[],format:'audio'};
  const context=interpret(book);
  const queries=[];
  const http={get:async (_,opts)=>{
    queries.push(opts.params.query);
    const first=queries.length===1;
    return {data:[{title:'Emily St. John Mandel - Station Eleven'+(first?' [Spanish]':''),
      guid:String(queries.length),protocol:'torrent',indexer:'fixture',size:500*1048576,seeders:12,
      files:['01.m4b'],downloadUrl:'https://example.invalid/r'}]};
  }};
  const clients=createClients(()=> 'https://example.invalid',null,http);
  const rows=await clients.search(book,{eligible:r=>evaluateRelease(r,context,'en').confident});
  assert.equal(queries.length,2);
  const chosen=recommend(rows.map(r=>evaluateRelease(r,context,'en')).sort((a,b)=>compareReleases(a,b,false)));
  assert.equal(chosen.format,'m4b');
  assert.equal(chosen.decision,'automatic');
});

test('ABB second look reads listing format once and retains the search result URL',async()=>{
  const {createAudioBookBay}=require('./audiobookBay');
  let reads=0;
  const abb=createAudioBookBay(()=> 'https://example.org',async()=>{reads++;return '<p>Format: <span>M4B</span></p>';});
  const r={url:'https://example.org/abss/book/'};
  assert.equal(await abb.inspect(r),'m4b');
  assert.equal(await abb.inspect(r),'m4b');
  assert.equal(reads,1);
});
for (const [i,c] of searches.entries()) test('release search replay '+(i+1)+': '+c.title,()=>{
  const book={title:c.title,authors:[c.author],isbns:[],series:c.series?[c.series]:[],seriesPositions:c.series?{[c.series]:c.pos}:{}};
  const context=interpret(book,c.peers);
  const hits=c.releases.map(([title],i)=>({title,guid:String(i),indexer:'fixture',protocol:'torrent',seeders:27,
    size:(c.ebook?2:448)*1048576,downloadUrl:'https://example.invalid/'+i}));
  const rows=(c.ebook?rankReleases:rankAudioReleases)(book,hits).map(r=>evaluateRelease(r,context,'en')).sort((a,b)=>compareReleases(a,b,false));
  for(const [title,decision] of c.releases) assert.equal(rows.find(r=>r.title===title)?.decision,decision,title);
  assert.equal(recommend(rows)?.title ?? null,c.best==null?null:c.releases[c.best][0]);
});
