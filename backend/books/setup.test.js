'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const Database = require('better-sqlite3');
const express = require('express');
const { registerSetup } = require('./setupRoutes');
const { createDirect } = require('./downloadDirect');
const { create } = require('../secrets');

test('admin setup keeps credentials private, applies saved values and checks a real mapped file on request', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'omnibus-setup-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root,'sample.epub'), 'fixture');
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  const secrets = create({secret:'fixture-only-encryption-key'});
  const row = key => db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value;
  const getSetting = key => secrets.open(row(key),key);
  const env = {BOOKS_PATH:root, BOOKS_QBT_MOUNT:root, BOOKS_QBT_CLIENT_DIR:'/old', BOOKS_SAB_HOST_DIR:'SAB host', OMNIBUS_TEST_INSTANCE:'1'};
  const direct = createDirect({db,env,getSetting});
  const app = express();
  app.use(express.json());
  let samples = 0, reported = '/client/sample.epub';
  registerSetup({app,db,getSetting,secrets,env,
    requireAdmin:(req,res,next) => req.headers['x-admin'] === 'yes' ? next() : res.sendStatus(403),
    clients:{prepare:async () => {}, completedSample:async () => { samples++; return reported; }}
  });
  const server = app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:'+server.address().port+'/api/admin/setup';
  const send = (method, body, suffix='', admin=true) => fetch(base+suffix,{method,headers:{'Content-Type':'application/json','x-admin':admin?'yes':''},body:body && JSON.stringify(body)});
  for (const [method,suffix] of [['GET',''],['POST',''],['POST','/check/torrent']]) {
    assert.equal((await send(method,undefined,suffix,false)).status,403);
  }
  let info = await (await send('GET')).json();
  assert.equal(samples,0);
  assert.equal(info.mappings.torrent.client,'/old');
  assert.equal(info.folders.find(f => f.name==='Books').ok,true);
  assert.deepEqual(direct.enabled,[]);
  assert.equal((await send('POST',{books_qbt_client_dir:'/client', books_aa_url:'https://fixture.invalid', books_aa_key:'secret-for-fixture'})).status,200);
  assert.deepEqual(direct.enabled,['anna']);
  assert.ok(secrets.isSealed(row('books_aa_key')));
  info = await (await send('GET')).json();
  assert.equal(JSON.stringify(info).includes('secret-for-fixture'),false);
  assert.equal(info.mappings.torrent.client,'/client');
  assert.equal(info.sections.flatMap(s=>s.fields).find(f=>f.key==='books_aa_key').configured,true);
  assert.equal((await send('POST',{books_qbt_client_dir:'/other',books_aa_url:'http://invalid'})).status,400);
  assert.equal(row('books_qbt_client_dir'),'/client');
  assert.equal((await send('POST',{books_path:'/unknown'})).status,400);
  async function lastCheck() { return (await (await send('POST',undefined,'/check/torrent')).json()).checks.at(-1); }
  assert.equal((await lastCheck()).local,path.join(root,'sample.epub'));
  reported='/elsewhere/sample.epub';
  assert.equal((await lastCheck()).ok,false);
  reported=null;
  assert.equal((await lastCheck()).ok,null);
  assert.equal(samples,3);
  assert.equal((await send('POST',{books_aa_key:''})).status,200);
  assert.deepEqual(direct.enabled,[]);
});
