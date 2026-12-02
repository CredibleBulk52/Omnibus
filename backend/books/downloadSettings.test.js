'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const express = require('express');
const { registerBookConnections } = require('./connectionRoutes');
const { createDirect } = require('./downloadDirect');
const { createClients } = require('./downloadClients');
const { create } = require('../secrets');

test('ebook connections apply overrides, validate a completed path, and fall back without revealing credentials', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ebook-connections-'));
  t.after(() => fs.rm(root, { recursive:true, force:true }));
  await fs.writeFile(path.join(root,'sample.epub'), 'fixture');
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  const secrets = create({ secret:'fixture-only-encryption-key' });
  const stored = key => db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value;
  const getSetting = key => secrets.open(stored(key),key);
  const env = { BOOKS_QBT_CATEGORY:'fromenv', BOOKS_QBT_MOUNT:root };
  const direct = createDirect({db, env, getSetting});
  const app = express();
  app.use(express.json());
  let sample, historyChecks = 0;
  registerBookConnections({app,db,getSetting,secrets,env,
    requireAdmin:(req,res,next) => req.headers['x-admin'] ? next() : res.sendStatus(403),
    clients:{prepare: async () => {}, completedSample: async () => {historyChecks++; return sample;}}
  });
  const server = app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const api = 'http://127.0.0.1:' + server.address().port + '/api/settings/ebook-downloads';
  const call = (method,body,suffix='') => fetch(api+suffix,{method, headers:{'x-admin':'yes','Content-Type':'application/json'}, body:body && JSON.stringify(body)});
  for (const [method,suffix] of [['GET',''],['PUT',''],['POST','/test/torrent']]) assert.equal((await fetch(api+suffix,{method})).status,403);
  const initial = await (await call('GET')).json();
  assert.equal(initial.fields.books_qbt_category.source,'From environment');
  assert.equal(initial.fields.books_sab_category.source,'Default');
  assert.equal(historyChecks,0);
  const changes = {books_qbt_category:'ebooks', books_qbt_client_dir:'D:\\Books', books_libgen_url:'https://fixture.invalid'};
  const saved = await (await call('PUT',changes)).json();
  assert.equal(saved.qbt.category,'ebooks');
  assert.equal(saved.fields.books_aa_key.configured,false);
  assert.equal(saved.fields.books_aa_url.value,'');
  const keyed = await (await call('PUT',{books_aa_key:'fixture-member-key'})).json();
  assert.deepEqual(keyed.fields.books_aa_key,{configured:true,source:'Saved in app'});
  assert.ok(secrets.isSealed(stored('books_aa_key')));
  assert.equal(JSON.stringify(keyed).includes('fixture-member-key'),false);
  assert.deepEqual(direct.enabled,['libgen']);
  assert.equal((await call('PUT',{books_qbt_category:'invalid batch',books_qbt_client_dir:'relative'})).status,400);
  assert.equal(getSetting('books_qbt_category'),'ebooks');
  const check = async () => (await call('POST',undefined,'/test/torrent')).json();
  assert.match((await check()).message,/No completed ebook/);
  sample='D:\\Books\\sample.epub';
  assert.match((await check()).message,/readable at/);
  sample='D:\\Other\\sample.epub';
  assert.equal((await check()).ok,false);
  const reset = await (await call('PUT',{books_qbt_category:'',books_libgen_url:''})).json();
  assert.equal(reset.qbt.category,'fromenv');
  assert.deepEqual(direct.enabled,[]);
});

test('qBittorrent checks and submissions use the same saved book category and path', async () => {
  const settings = {books_qbt_category:'ebooks',books_qbt_client_dir:'D:\\Finished\\Books'};
  const client = {
    get: async (route,options) => {
      if (route === 'torrents/categories') return {data:{ebooks:{}}};
      assert.equal(options.params.category,'ebooks');
      return {data:[{category:'ebooks',progress:1,amount_left:0,content_path:'D:\\Finished\\Books\\one.epub'}]};
    },
    post: async (route,form) => {
      assert.equal(form.get('category'),'ebooks');
      assert.equal(form.get('savepath'),settings.books_qbt_client_dir);
      return {data:'Ok.'};
    }
  };
  const clients = createClients(k => settings[k], async () => ({url:'http://example.invalid',qbtHeaders:{}}), {create:() => client});
  await clients.prepare('torrent');
  await clients.submit({protocol:'torrent',url:'fixture'},'fixture');
  assert.match(await clients.completedSample('torrent'),/one\.epub$/);
});
