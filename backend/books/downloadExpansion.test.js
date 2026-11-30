'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { Readable } = require('node:stream');
const { randomUUID, createHash } = require('node:crypto');
const express = require('express');
const Database = require('better-sqlite3');
const { initBooksSchema } = require('./schema');
const { registerBookDownloads } = require('./downloadRoutes');
const { createDownloadCatalog } = require('./downloadCatalog');
const { createDirect } = require('./downloadDirect');
const { createHardcover } = require('./sources/hardcover');

const date = offset => new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
const hit = (sourceId,title,releaseDate) => ({ sourceId,title,releaseDate,authors:[{role:'author',name:'Rae Winter'}] });

test('follow from outside library, overlap, release dates, selective backfill and catalog outages', async t => {
  const db = new Database(':memory:'); t.after(() => db.close()); initBooksSchema(db);
  const works = [hit('21','Old Title',date(-700)),hit('22','New Title',date(0)),hit('23','Next Title',date(20))];
  let offline = false;
  const hardcover = {
    findGroups:async kind => [{id:'101',name:kind==='series'?'Tides':'Rae Winter'}],
    groupBooks:async () => { if (offline) throw Error('Hardcover offline'); return works; },
    search:async () => { if (offline) throw Error('Hardcover offline'); return works; }
  };
  const google = { discover:async () => [hit('google-next','Next Title'),hit('google-only','Hidden Title')] };
  const app = express(); app.use(express.json());
  const worker = registerBookDownloads({app,db,startWorker:false,metadata:{lookup:{sources:{hardcover,google}}},
    access:(req,res,next)=>next(),logAccess:(req,res)=>res.sendStatus(403), clients:{}});
  const server = app.listen(0,'127.0.0.1'); await once(server,'listening'); t.after(()=>server.close());
  async function call(url,body,method) {
    const res = await fetch('http://127.0.0.1:'+server.address().port+'/api/book-downloads'+url,
      {method:method || (body?'POST':'GET'), headers:{'Content-Type':'application/json'}, body: body && JSON.stringify(body)});
    return {status:res.status, data:await res.json().catch(() => null)};
  }
  const ids = [];
  for (const kind of ['series','author']) {
    await call('/monitor/search?kind='+kind+'&q=Tides');
    const {data:g} = await call('/monitor',{kind,external:'101'}); ids.push(g.id);
    await worker.monitor.tick();
  }
  let jobs = (await call('')).data;
  assert.equal(jobs.length,1); assert.equal(jobs[0].book.title,'New Title');
  assert.deepEqual(jobs[0].reasons,['Rae Winter','Tides']);
  const {data:members} = await call('/monitor/'+ids[0]+'/books');
  const next = members.find(b=>b.title==='Next Title'); assert.ok(next.upcoming);
  await call('/monitor/'+ids[0]+'/fill',{ids:'all'});
  assert.equal((await call('')).data.length,2);
  await call('/monitor/'+ids[0]+'/fill',{ids:[next.id]});
  assert.ok((await call('')).data.find(b=>b.id===next.id).due>Date.now());
  const found = (await call('/find?q=Winter&details=1')).data;
  assert.equal(found.books.length,4); assert.equal(found.books.find(b=>b.id===next.id).ids.google,'google-next');
  offline=true;
  const fallback = (await call('/find?q=Winter&details=1')).data;
  assert.equal(fallback.books.length,2); assert.ok(fallback.warnings.length);
  assert.equal((await call('/monitor/'+ids[0]+'/refresh',{})).status,502);
  assert.equal((await call('/monitor/'+ids[0]+'/books')).data.length,3);
  await call('/monitor/'+ids[0],undefined,'DELETE');
  assert.equal((await call('')).data.length,3);
  assert.equal((await call('/activity')).status,403);
});

test('opening an old Wanted database keeps the in-flight ID and attaches Google editions', () => {
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE book_download_wanted(id TEXT PRIMARY KEY,book TEXT,status TEXT,token TEXT)');
    db.prepare('INSERT INTO book_download_wanted VALUES (?,?,?,?)').run('104',JSON.stringify({id:'104',title:'Old Tide',authors:['Rae Winter'],isbns:[]}),'tracking','client-marker');
    const catalog = createDownloadCatalog(db);
    const book = catalog.record('google',hit('vol-5','Old Tide'));
    assert.equal(book.id,'104'); assert.equal(book.ids.hardcover,'104');
    assert.equal(db.prepare('SELECT token FROM book_download_wanted').get().token,'client-marker');
  } finally { db.close(); }
});

test('group discovery uses typed catalog search and author monitoring avoids prohibited name filters', async () => {
  const calls = [];
  const lane = { request: async (_, request) => {
    const { query, variables } = JSON.parse(request.body);
    assert.doesNotMatch(query, /_ilike/i);
    if (query.includes('books(where:')) {
      assert.match(query, /author_id:\{_eq:\$id\}/);
      assert.equal(variables.id, 42);
      return { status: 200, body: { data: { books: [] } } };
    }
    assert.match(query, /search\(query:\$q,query_type:\$t/);
    calls.push([variables.t, variables.q, request.key]);
    return { status: 200, body: { data: { search: { results: { hits: [{ document: { id: 42, name: 'North', slug: 'north' } }] } } } } };
  } };
  const source = createHardcover({ token: () => 'fixture', lane });
  for (const kind of ['series', 'author']) {
    assert.deepEqual(await source.findGroups(kind, 'North 100%'), [{ id: '42', name: 'North', slug: 'north', author: null, books: 0, listed: 0, readers: 0, titles: [], personal: null, image: null, series: [] }]);
  }
  assert.deepEqual(calls.map(c => c.slice(0, 2)), [['Series', 'North 100%'], ['Author', 'North 100%']]);
  assert.notEqual(calls[0][2], calls[1][2]);
  assert.deepEqual(await source.groupBooks('author', '42'), []);
});

test('Hardcover reports the provider reason for a denied request', async () => {
  const lane = { request: async () => ({ status: 403, body: { error: 'Query operation is not permitted.' } }) };
  const source = createHardcover({ token: () => 'fixture', lane });
  await assert.rejects(source.findGroups('author', 'North'), /403: Query operation is not permitted/);
});

test('Hardcover monitoring pages the whole bibliography and refreshes beyond the lookup cache', async () => {
  const seen = [];
  const source = createHardcover({token:()=> 'fixture',lane:{request:async (_,req) => {
    const {variables} = JSON.parse(req.body); seen.push(variables.after);
    assert.equal(req.noCache,true);
    const books = Array.from({length:variables.after ? 1 : 100},(_,i)=>({id:variables.after+i+1,title:'Book '+i,book_series:[{series_id:4,position:i+1}]}));
    return {status:200,body:{data:{books}}};
  }}});
  const books = await source.groupBooks('series','4');
  assert.deepEqual(seen,[0,100]); assert.equal(books.length,101); assert.equal(books[0].position,1);
});

test('direct adapters restrict file hosts, check content hashes and publish complete files',async t => {
  const root=await fs.mkdtemp(path.join(tmpdir(),'book-direct-')); t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const db = new Database(':memory:'); t.after(()=>db.close());
  const data=Buffer.from('fixture epub bytes'), hash=createHash('md5').update(data).digest('hex');
  const env={BOOKS_DDL_DIR:root, BOOKS_LIBGEN_URL:'https://library.test',BOOKS_AA_URL:'https://archive.test',BOOKS_AA_KEY:'test'};
  const book = {title:'Winter Sea',authors:['Rae Winter']};
  let badHost=false;
  const http = {get:async (raw,opts) => {
    const url=new URL(raw);
    if (url.pathname==='/index.php') return {data:'<tr><td>Winter Sea</td><td>Rae Winter</td><td>epub</td><td><a href="ads.php?md5='+hash+'">Get</a></td></tr>'};
    if (url.pathname==='/search') return {data:'<a href="/md5/'+hash+'"><div>Winter Sea</div><div>Rae Winter · EPUB</div></a>'};
    if (url.pathname==='/ads.php') return {data:'<a href="get.php?md5='+hash+'">GET</a>'};
    if (url.pathname==='/dyn/api/fast_download.json') {
      assert.equal(opts.params.key,'test'); return {data:{download_url:badHost?'https://untrusted.test/file':'https://archive.test/file'}};
    }
    assert.ok(['archive.test','library.test'].includes(url.host));
    return {status:200,headers:{'content-length':data.length},data:Readable.from([data])};
  }};
  const direct=createDirect({db,env,http});
  for (const p of ['libgen','anna','anna']) {
    const [release]=await direct.search(p,book); assert.equal(release.hash,hash);
    const token='omnibus-book-'+randomUUID(); direct.submit(release,token);
    let result;
    for (let i=0;i<100;i++) {
      result=await direct.poll({token}); if(result.file || result.failed || result.blocked) break;
      await new Promise(resolve=>setTimeout(resolve,5));
    }
    if (badHost) { assert.equal(result.blocked,true); await direct.retry(token); }
    else assert.deepEqual(await fs.readFile(result.file),data);
    await direct.discard(token);
    if (p==='anna') badHost=true;
  }
});

test('AA with only an address searches and resumes the public partner countdown after restart', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(),'book-aa-wait-'));
  t.after(() => fs.rm(root,{ recursive:true,force:true }));
  const db = new Database(':memory:');
  t.after(() => db.close());
  const bytes = Buffer.from('public domain fixture');
  const hash = createHash('md5').update(bytes).digest('hex');
  const env = { BOOKS_DDL_DIR:root, BOOKS_AA_URL:'https://archive.test', BOOKS_DDL_FILE_HOSTS:'files.test' };
  const base = env.BOOKS_AA_URL, partner = '/slow_download/'+hash+'/0/1';
  let time = 1000, visits = 0, detailVisits = 0;
  const http = { get:async url => {
    if (url === base+'/search') return { status:200,data:'<a href="/md5/'+hash+'">Winter Sea · EPUB</a>' };
    if (url === base+'/md5/'+hash) {
      detailVisits++;
      return { status:200,data:'<a href="https://outside.test'+partner+'">slow partner</a><a href="'+partner+'">Slow partner server</a>' };
    }
    if (url === base+partner) {
      visits++;
      return { status:200,data:visits === 1 ? '<span class="js-partner-countdown">45</span>' : '<a href="https://files.test/file">Download now</a>' };
    }
    assert.equal(url,'https://files.test/file');
    return { status:200,headers:{},data:Readable.from([bytes]) };
  }};
  const options = { db,env,http,now:() => time };
  let adapter = createDirect(options);
  assert.deepEqual(adapter.enabled,['anna']);
  const [release] = await adapter.search('anna',{ title:'Winter Sea',authors:[] });
  const token = 'omnibus-book-'+randomUUID();
  adapter.submit(release,token);
  assert.match((await adapter.poll({token})).message,/Waiting for Anna/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(visits,1);
  adapter = createDirect(options);
  time += 44999;
  assert.match((await adapter.poll({token})).message,/Waiting for Anna/);
  assert.equal(visits,1);
  time++;
  let result;
  for (let i=0; i<100; i++) {
    result = await adapter.poll({token});
    if (result.file || result.failed || result.blocked) break;
    await new Promise(resolve => setTimeout(resolve,5));
  }
  assert.deepEqual(await fs.readFile(result.file),bytes);
  assert.equal(detailVisits,1);
  assert.equal(visits,2);
  await adapter.discard(token);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM book_download_aa_wait').get().n,0);
});

test('AA search follows same-origin redirects and explains verification, off-site redirects and loops', async t => {
  const base = 'https://archive.test', db = new Database(':memory:');
  t.after(() => db.close());
  let destination = '/search?locale=en', status = 403;
  const calls = [];
  const direct = createDirect({ db, env:{BOOKS_AA_URL:base}, http:{ get:async (url,options) => {
    calls.push(url);
    if (url === base+'/search') {
      assert.equal(options.params.q,'Winter Sea');
      return { status:302,headers:{ location:destination } };
    }
    assert.equal(url,base+'/search?locale=en');
    assert.equal(options.params,undefined);
    return { status,data:status === 200 ? '<a href="/md5/'+ 'b'.repeat(32) +'">Winter Sea EPUB</a>' : '<title>Just a moment</title>' };
  }}});
  const search = () => direct.search('anna',{ title:'Winter Sea',authors:[] });
  await assert.rejects(search(),/browser verification/);
  status = 200;
  assert.equal((await search()).length,1);
  destination = 'https://other.test/';
  await assert.rejects(search(),/redirected away/);
  assert.equal(calls.length,5);
  destination = '/search?locale=en';
  const loop = createDirect({ db, env:{BOOKS_AA_URL:base}, http:{get:async () => ({status:302,headers:{location:destination}})} });
  await assert.rejects(loop.search('anna',{title:'Winter Sea',authors:[]}),/too many page redirects/);
});

test('AA free partners report verification and missing releases and prefer an immediately available partner', async () => {
  const { freeLink } = require('./annaFreeDownload');
  const hash = 'b'.repeat(32), base = 'https://archive.test', path = '/slow_download/'+hash+'/';
  const resolve = page => freeLink({ base,hash,getPage:async url => {
    if (url === base+'/md5/'+hash) return page;
    assert.equal(url,base+path+'2');
    return { status:200,data:'<a href="/file" download>Get file</a>' };
  }});
  await assert.rejects(resolve({ status:403,data:'' }),/verification/);
  await assert.rejects(resolve({ status:200,data:'No partners' }),/no available free partner/);
  const result = await resolve({status:200,data:'<a href="'+path+'1">waitlist</a><a href="'+path+'2">no waitlist</a>'});
  assert.equal(result.file,base+'/file');
});
