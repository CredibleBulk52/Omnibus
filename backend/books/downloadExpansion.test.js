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
  db.prepare("UPDATE book_download_wanted SET status='imported',book_id='deleted',token='old-job' WHERE id=?").run(next.id);
  assert.equal((await call('/monitor/'+ids[1]+'/books')).data.find(b=>b.id===next.id).status,null);
  assert.equal((await call('/find?q=Winter&details=1')).data.books.find(b=>b.id===next.id).wanted,false);
  await call('/monitor/'+ids[1]+'/fill',{ids:[next.id]});
  assert.deepEqual(db.prepare('SELECT status,token,book_id FROM book_download_wanted WHERE id=?').get(next.id),
    {status:'wanted',token:null,book_id:null});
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

test('LibGen downloads restrict file hosts, check content hashes and publish complete files',async t => {
  const root=await fs.mkdtemp(path.join(tmpdir(),'book-direct-')); t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const db = new Database(':memory:'); t.after(()=>db.close());
  const data=Buffer.from('fixture epub bytes'), hash=createHash('md5').update(data).digest('hex');
  const env={BOOKS_DDL_DIR:root, BOOKS_LIBGEN_URL:'https://library.test'};
  const book = {title:'Winter Sea',authors:['Rae Winter']};
  let badHost;
  const http = {get:async (raw,opts) => {
    const url=new URL(raw);
    if (url.pathname==='/index.php') return {data:'<tr><td>Winter Sea</td><td>Rae Winter</td><td>epub</td><td><a href="ads.php?md5='+hash+'">Get</a></td></tr>'};
    if (url.pathname==='/ads.php') return {data:'<a href="'+(badHost?'https://127.0.0.1/':'')+'get.php?md5='+hash+'">GET</a>'};
    assert.equal(url.host,'library.test');
    return {status:200,headers:{'content-length':data.length},data:Readable.from([data])};
  }};
  const direct=createDirect({db,env,http});
  assert.deepEqual(direct.enabled,['libgen']);
  await assert.rejects(direct.search('anna',book),/Unknown ebook download source/);
  for (badHost of [false,true]) {
    const [release]=await direct.search('libgen',book); assert.equal(release.hash,hash);
    const token='omnibus-book-'+randomUUID(); direct.submit(release,token);
    let result;
    for (let i=0;i<100;i++) {
      result=await direct.poll({token}); if(result.file || result.failed || result.blocked) break;
      await new Promise(resolve=>setTimeout(resolve,5));
    }
    if (badHost) { assert.equal(result.blocked,true); await direct.retry(token); }
    else assert.deepEqual(await fs.readFile(result.file),data);
    await direct.discard(token);
  }
});

for (const rangeSupported of [true,false]) test('interrupted direct transfer uses a same-release mirror; range supported = '+rangeSupported, async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(),'ebook-resume-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const db = new Database(':memory:'); t.after(()=>db.close());
  const body = Buffer.from('an ebook in two pieces'), split = 8, hash = createHash('md5').update(body).digest('hex');
  const token = 'omnibus-book-'+randomUUID(), requests = [];
  const env = {BOOKS_DDL_DIR:root, BOOKS_LIBGEN_URL:'https://library.test'};
  let phase = 1;
  const http = {get:async (raw,opts) => {
    const url = new URL(raw);
    if (url.pathname === '/ads.php') return {data:'<a href="/one/get.php?id=a">1</a><a href="/two/get.php?id=a">2</a>'};
    requests.push([url.pathname, opts.headers.Range]);
    if (phase === 1 && requests.length === 1) {
      async function* interrupted() {
        yield body.subarray(0,split);
        await new Promise(resolve=>setTimeout(resolve,20));
        throw Object.assign(Error('connection lost'),{code:'ECONNRESET'});
      }
      return {status:200,headers:{'content-length':body.length},data:Readable.from(interrupted())};
    }
    if (phase === 1 || url.pathname.startsWith('/one/')) throw Object.assign(Error('unavailable'),{response:{status:403}});
    assert.equal(opts.headers.Range,'bytes='+split+'-');
    if (rangeSupported) return {status:206,headers:{'content-range':'bytes '+split+'-'+(body.length-1)+'/'+body.length},data:Readable.from([body.subarray(split)])};
    return {status:200,headers:{'content-length':body.length},data:Readable.from([body])};
  }};
  let adapter = createDirect({db,env,http});
  async function settle() {
    for (let n=0; n<400; n++) {
      const result = await adapter.poll({token});
      if (result.blocked || result.failed || result.file) return result;
      await new Promise(resolve=>setTimeout(resolve,5));
    }
    assert.fail('transfer did not settle');
  }
  adapter.submit({protocol:'libgen',hash,format:'epub'},token);
  assert.ok((await settle()).blocked);
  assert.deepEqual(await fs.readFile(path.join(root,token,'transfer.part')),body.subarray(0,split));
  phase = 2;
  adapter = createDirect({db,env,http});
  await adapter.retry(token);
  const result = await settle();
  assert.deepEqual(await fs.readFile(result.file),body);
  assert.deepEqual(requests.map(r => r[0]),['/one/get.php','/one/get.php','/two/get.php','/one/get.php','/two/get.php']);
});

test('legacy AA transfers import finished files and return incomplete requests to Wanted', async t => {
  const root=await fs.mkdtemp(path.join(tmpdir(),'retired-source-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const db=new Database(':memory:'); t.after(()=>db.close());
  const direct=createDirect({db,env:{BOOKS_DDL_DIR:root}});
  const token='omnibus-book-'+randomUUID(), job={protocol:'anna',token};
  assert.equal(direct.handles('anna'),true);
  assert.equal((await direct.poll(job)).failed,true);
  db.prepare('INSERT INTO book_download_direct VALUES (?,?,?,?,?,NULL)').run(token,'anna','0'.repeat(32),'epub','waiting');
  assert.equal((await direct.poll(job)).failed,true);
  await fs.mkdir(path.join(root,token));
  const file=path.join(root,token,'book.epub');
  await fs.writeFile(file,'already downloaded');
  assert.deepEqual(await direct.poll(job),{file});
  assert.throws(()=>direct.submit({protocol:'anna',format:'epub',hash:'0'.repeat(32)},token),/Invalid direct release/);
});

test('AA with only an address searches and resumes the public partner countdown after restart', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(),'book-aa-wait-'));
  t.after(() => fs.rm(root,{ recursive:true,force:true }));
  const db = new Database(':memory:');
  t.after(() => db.close());
  const bytes = Buffer.from('public domain fixture');
  const hash = createHash('md5').update(bytes).digest('hex');
  const env = { BOOKS_DDL_DIR:root, BOOKS_AA_URL:'https://archive.test' };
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
  const options = { db,env,http,now:() => time, lookup:async () => [{address:'8.8.8.8',family:4}] };
  let adapter = createDirect(options);
  assert.deepEqual(adapter.enabled,['anna']);
  const [release] = await adapter.search('anna',{ title:'Winter Sea',authors:[] });
  const token = 'omnibus-book-'+randomUUID();
  adapter.submit(release,token);
  assert.match((await adapter.poll({token})).message,/Finding an archive partner/);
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

test('a free partner that disappeared during the wait falls back within the same archive record',async () => {
  const { freeLink } = require('./annaFreeDownload');
  const base = 'https://archive.test', hash = 'b'.repeat(32), prefix = '/slow_download/'+hash+'/';
  const pages = new Map([
    [base+prefix+'1',{status:410,data:''}],
    [base+'/md5/'+hash,{status:200,data:'<a href="'+prefix+'1">One</a><a href="'+prefix+'2">Two</a>'}],
    [base+prefix+'2',{status:200,data:'<a href="/file" download>Get file</a>'}],
  ]);
  const visits = [];
  const result = await freeLink({base,hash,previous:{url:base+prefix+'1',attempts:3},getPage:async url => {
    visits.push(url); return pages.get(url);
  }});
  assert.equal(result.file,base+'/file');
  assert.deepEqual(visits,[base+prefix+'1',base+'/md5/'+hash,base+prefix+'2']);
});

test('a pasted AA record retries a busy server across restart, respects Retry-After and reports streamed bytes',async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(),'aa-auto-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const db = new Database(':memory:'); t.after(()=>db.close());
  const data = Buffer.from('public domain fixture'), hash = createHash('md5').update(data).digest('hex');
  const base = 'https://archive.test', token = 'omnibus-book-'+randomUUID(), record = base+'/md5/'+hash;
  let time = 1000, calls = 0, finish;
  const streamWait = new Promise(resolve => {finish = resolve;});
  const options = {db,env:{BOOKS_DDL_DIR:root,BOOKS_AA_URL:base},now:()=>time,http:{get:async url => {
    if (url === record) {
      if (++calls === 1) return {status:429,headers:{'retry-after':'40'},data:'Please wait'};
      return {status:200,data:'<a href="/slow_download/'+hash+'/0">Partner</a>'};
    }
    if (url.includes('/slow_download/')) return {status:200,data:'<a href="/book" download>Download now</a>'};
    assert.equal(url,base+'/book');
    async function* chunks() { yield data.subarray(0,5); await streamWait; yield data.subarray(5); }
    return {status:200,headers:{'content-length':data.length},data:Readable.from(chunks())};
  }}};
  let adapter = createDirect(options);
  adapter.submit(adapter.browserRelease({title:'Test'},record,'epub'),token);
  await adapter.poll({token});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(adapter.snapshot(token).phase,'retrying');
  assert.equal(adapter.snapshot(token).reason,'Server returned HTTP 429');
  adapter = createDirect(options);
  time += 39999;
  assert.match((await adapter.poll({token})).message,/retry/);
  assert.equal(calls,1);
  time++;
  await adapter.poll({token});
  for (let i=0;i<100 && adapter.snapshot(token)?.bytes !== 5;i++) await new Promise(resolve=>setTimeout(resolve,5));
  const live = adapter.snapshot(token);
  finish();
  assert.equal(live.retry,1); assert.equal(live.bytes,5); assert.equal(live.total,data.length);
  for (let i=0;i<100;i++) {
    const result = await adapter.poll({token});
    if (result.file) {assert.deepEqual(await fs.readFile(result.file),data); return;}
    await new Promise(resolve=>setTimeout(resolve,5));
  }
  assert.fail('record did not finish automatically');
});

test('AA honors a JSON countdown and reads the public partner copy field',async () => {
  const {freeLink} = require('./annaFreeDownload');
  const base='https://archive.test',hash='a'.repeat(32),url=base+'/slow_download/'+hash+'/1';
  const previous={url,attempts:1};
  const resolve=data => freeLink({base,hash,previous,getPage:async()=>({status:200,data})});
  const wait=await resolve('<script type="application/json">{"countdown_seconds":34}</script><span class="whitespace-normal">https://files.test/file</span>');
  assert.equal(wait.wait,34);
  const file=await resolve('<span class="block whitespace-normal">https://files.test/file?a=1&amp;b=2</span>');
  assert.equal(file.file,'https://files.test/file?a=1&b=2');
});

test('AA stops after three automatic retries',async t => {
  const db = new Database(':memory:'); t.after(()=>db.close());
  let time = 1000, calls = 0;
  const base = 'https://archive.test',token='omnibus-book-'+randomUUID();
  const direct=createDirect({db,env:{BOOKS_AA_URL:base},now:()=>time,http:{get:async () => {calls++;return {status:503,data:'Busy'};}}});
  direct.submit(direct.browserRelease({title:'Test'},base+'/md5/'+'a'.repeat(32),'epub'),token);
  for(let i=1;i<=3;i++){
    await direct.poll({token}); await new Promise(resolve=>setImmediate(resolve));
    const info = direct.snapshot(token);
    assert.equal(info.retry,i); assert.ok(info.until>time); time=info.until;
  }
  await direct.poll({token}); await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await direct.poll({token})).blocked,true);
  assert.equal(calls,4);
});

test('a paused browser handoff accepts only the selected archive record and content', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(),'archive-browser-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const db = new Database(':memory:'); t.after(()=>db.close());
  const bytes = Buffer.from('public domain fixture'), hash = createHash('md5').update(bytes).digest('hex');
  const direct = createDirect({db,env:{BOOKS_DDL_DIR:root,BOOKS_AA_URL:'https://archive.test'},
    http:{get:async () => ({status:403,data:'browser verification'})}});
  const book = {title:'A title',authors:['An Author']};
  assert.equal(new URL(direct.archiveSearch(book)).searchParams.get('q'),'A title An Author');
  assert.throws(()=>direct.browserRelease(book,'https://elsewhere.test/md5/'+hash,'epub'),/configured/);
  const record = 'https://archive.test/md5/'+hash;
  const release = direct.browserRelease(book,record,'epub');
  assert.equal(direct.archiveRecord(release.id),record);
  const token = 'omnibus-book-'+randomUUID();
  direct.submit(release,token);
  await direct.poll({token});
  await new Promise(r=>setImmediate(r));
  assert.match((await direct.poll({token})).error,/verification/);
  await assert.rejects(direct.attach(token,Readable.from([Buffer.from('different file')]),14),/checksum/);
  await direct.attach(token,Readable.from([bytes]),bytes.length);
  assert.deepEqual(await fs.readFile((await direct.poll({token})).file),bytes);
});

test('LibGen follows a public CDN and validates the next redirect before fetching it', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(),'libgen-redirect-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const db = new Database(':memory:'); t.after(()=>db.close());
  const bytes = Buffer.from('book bytes'), hash = createHash('md5').update(bytes).digest('hex');
  let nextHost = 'private.test';
  const lookup = async host => [{address:host === 'private.test' ? '10.0.0.2' : '8.8.8.8', family:4}];
  const direct = createDirect({db,lookup,env:{BOOKS_DDL_DIR:root,BOOKS_LIBGEN_URL:'https://mirror.test'},
    http:{get:async (raw,options) => {
      const url = new URL(raw);
      if (url.host === 'mirror.test') return {data:'<a href="https://cdn.test/get.php?book">GET</a>'};
      assert.notEqual(url.host,'private.test');
      assert.equal(options.proxy,false);
      options.lookup(url.hostname,{all:true},(err,records) => {
        assert.ifError(err); assert.deepEqual(records,[{address:'8.8.8.8',family:4}]);
      });
      if (url.host === 'cdn.test') return {status:302,headers:{location:'https://'+nextHost+'/file'},data:Readable.from([])};
      return {status:200,headers:{},data:Readable.from([bytes])};
    }}});
  const token = 'omnibus-book-'+randomUUID();
  direct.submit({hash,protocol:'libgen',format:'epub'},token);
  async function settle() {
    for (let i=0;i<100;i++) {
      const result = await direct.poll({token});
      if (result.blocked || result.file || result.failed) return result;
      await new Promise(r=>setTimeout(r,5));
    }
    assert.fail('transfer did not settle');
  }
  assert.match((await settle()).error,/public internet/);
  nextHost = 'cdn2.test';
  await direct.retry(token);
  assert.deepEqual(await fs.readFile((await settle()).file),bytes);
});

test('an interrupted direct download stays available for retry', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(),'broken-file-stream-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const db = new Database(':memory:'); t.after(()=>db.close());
  const direct = createDirect({db,env:{BOOKS_DDL_DIR:root,BOOKS_LIBGEN_URL:'https://mirror.test'},
    http:{get:async url => {
      if (url.includes('/ads.php')) return {data:'<a href="get.php?file">GET</a>'};
      const stream = Readable.from((async function* () {
        yield Buffer.from('partial');
        throw Object.assign(Error('aborted'),{code:'ECONNRESET'});
      })());
      return {status:200,headers:{},data:stream};
    }}});
  const token = 'omnibus-book-'+randomUUID();
  direct.submit({hash:'a'.repeat(32),protocol:'libgen',format:'epub'},token);
  for (let i=0;i<100;i++) {
    const result = await direct.poll({token});
    if (result.blocked) {
      assert.match(result.error,/LibGen transfer was interrupted.*Retry transfer/);
      assert.deepEqual(await fs.readdir(path.join(root,token)),['transfer.part']);
      return;
    }
    await new Promise(resolve=>setTimeout(resolve,5));
  }
  assert.fail('Interrupted transfer did not enter review');
});

test('browser-only AA search can queue a record and attach its verified ebook over HTTP', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(),'archive-http-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const db = new Database(':memory:'); t.after(()=>db.close()); initBooksSchema(db);
  const app = express(); app.use(express.json());
  const base = 'https://archive.test', bytes = Buffer.from('fixture downloaded in a browser');
  const hash = createHash('md5').update(bytes).digest('hex');
  const direct = createDirect({db,env:{BOOKS_DDL_DIR:root,BOOKS_AA_URL:base},http:{
    get:async () => ({status:403,data:'<title>Just a moment</title>'})
  }});
  const worker = registerBookDownloads({app,db,direct,startWorker:false,access:(req,res,next)=>next(),
    clients:{configured:()=>false},metadata:{lookup:{sources:{hardcover:{search:async()=>[hit('42','Winter Sea')]}}}}});
  const server = app.listen(0,'127.0.0.1'); await once(server,'listening'); t.after(()=>server.close());
  const api = 'http://127.0.0.1:'+server.address().port+'/api/book-downloads';
  const [{id}] = await (await fetch(api+'/find?q=Winter')).json();
  const book = api+'/'+id;
  const list = await (await fetch(book+'/releases?details=1')).json();
  assert.equal(new URL(list.browserSearch).origin,base); assert.deepEqual(list.rows,[]);
  assert.match(list.warnings.join(' '),/verification/);
  const grab = await fetch(book+'/grab',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({archiveRecord:base+'/md5/'+hash,format:'epub'})});
  assert.equal((await grab.json()).status,'tracking');
  await worker.tick();
  await new Promise(resolve => setImmediate(resolve));
  db.prepare('UPDATE book_download_wanted SET due=0 WHERE id=?').run(id);
  await worker.tick();
  const [job] = await (await fetch(api)).json();
  assert.equal(job.archiveRecord,base+'/md5/'+hash);
  const upload = body => fetch(book+'/archive-file',{method:'POST',headers:{
    'Content-Type':'application/octet-stream','X-Omnibus-Release':job.release_id},body});
  const wrong = await upload('wrong');
  assert.match((await wrong.json()).error,/checksum/);
  assert.equal((await upload(bytes)).status,200);
  assert.equal((await (await fetch(api)).json())[0].status,'tracking');
  const row = db.prepare('SELECT token FROM book_download_wanted WHERE id=?').get(id);
  assert.deepEqual(await fs.readFile((await direct.poll(row)).file),bytes);
});



test('LibGen 500s report the failing stage, persist the pause per book and stop after three retries', async t => {
  const db = new Database(':memory:'); t.after(() => db.close());
  let time = 1000, calls = 0;
  const token = 'omnibus-book-' + randomUUID();
  const make = () => createDirect({db, now:() => time, env:{BOOKS_LIBGEN_URL:'https://library.test'},
    http:{get:async () => {
      calls++;
      throw Object.assign(Error('server error'), {isAxiosError:true,response:{status:500,headers:{'retry-after':'240'}}});
    }}});
  let direct = make();
  direct.submit({protocol:'libgen',format:'epub',hash:'a'.repeat(32)},token);
  for (let i = 1; i <= 3; i++) {
    await direct.poll({token}); await new Promise(resolve => setImmediate(resolve));
    direct = make();
    const waiting = await direct.poll({token});
    assert.match(waiting.message,/release page at library\.test returned HTTP 500/);
    assert.ok(waiting.message.includes('Retry ' + i + ' of 3'));
    assert.equal(direct.snapshot(token).until,time + 240000);
    assert.equal(calls,i);
    time += 240000;
  }
  await direct.poll({token}); await new Promise(resolve => setImmediate(resolve));
  assert.equal((await direct.poll({token})).blocked,true);
  assert.equal(calls,4);
});


test('AA member key resolves a selected record without sharing the key with search or the file request',async t => {
  const db=new Database(':memory:'); t.after(()=>db.close());
  const root=await fs.mkdtemp(path.join(tmpdir(),'aa-member-')); t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const data=Buffer.alloc(5*1024*1024,42), hash=createHash('md5').update(data).digest('hex');
  const base='https://archive.test', key='fixture-member-key', calls=[];
  let apiCalls=0;
  const direct=createDirect({db,env:{BOOKS_AA_URL:base,BOOKS_AA_KEY:key,BOOKS_DDL_DIR:root},
    lookup:async host=>{assert.equal(host,'offline.test'); throw Object.assign(Error('DNS failure'),{code:'ENOTFOUND'});},
    http:{post:async(url,body,opts)=>{
      assert.equal(url,base+'/account/');
      assert.equal(new URLSearchParams(body).get('key'),key);
      assert.equal(opts.maxRedirects,0);
      return {status:302,headers:{'set-cookie':['aa_account_id2=member-session; Secure; HttpOnly']}};
    },get:async(url,opts)=>{
    assert.equal(opts.headers?.Cookie,url===base+'/search' ? 'aa_account_id2=member-session' : undefined);
    calls.push(url);
    if (url===base+'/dyn/api/fast_download.json') {
      assert.equal(opts.maxRedirects,0); assert.deepEqual(opts.params,apiCalls ? {md5:hash,key,domain_index:apiCalls} : {md5:hash,key});
      apiCalls++;
      if(apiCalls===1) return {status:200,data:{download_url:'https://offline.test/signed-file'}};
      return {status:200,data:{download_url:base+'/signed-file'}};
    }
    assert.ok(!JSON.stringify(opts).includes(key));
    if (url===base+'/search') return {status:200,data:'<a href="/md5/'+hash+'"><b>Test Book</b><i>Ada Author</i><span>epub</span></a>'};
    assert.equal(url,base+'/signed-file');
    assert.ok(opts.maxContentLength >= data.length);
    const split=4*1024*1024;
    if(apiCalls===2) return {status:200,headers:{'content-length':String(data.length)},data:Readable.from([data.subarray(0,split)])};
    assert.equal(opts.headers.Range,'bytes='+split+'-');
    return {status:206,headers:{'content-range':'bytes '+split+'-'+(data.length-1)+'/'+data.length},data:Readable.from([data.subarray(split)])};
  }}});
  const [release]=await direct.search('anna',{title:'Test Book',authors:['Ada Author']});
  assert.equal(release.confident,true);
  const token='omnibus-book-'+randomUUID(); direct.submit(release,token);
  for(let i=0;i<80;i++){
    const result=await direct.poll({token});
    if(result.file){assert.deepEqual(await fs.readFile(result.file),data);break;}
    await new Promise(resolve=>setTimeout(resolve,5));
  }
  assert.equal(db.prepare('SELECT state FROM book_download_direct WHERE token=?').get(token).state,'done');
  assert.deepEqual(calls,[base+'/search',base+'/dyn/api/fast_download.json',base+'/dyn/api/fast_download.json',base+'/signed-file',base+'/dyn/api/fast_download.json',base+'/signed-file']);
});
