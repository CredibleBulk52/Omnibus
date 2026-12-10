'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const zlib = require('zlib');
const express = require('express');
const { jsonGzip } = require('./jsonGzip');

function serve() {
  const app = express();
  app.use(jsonGzip({ minBytes: 1000 }));
  app.get('/big', (req, res) => res.json({ rows: Array.from({ length: 500 }, (_, i) => ({ id: i, name: `Series ${i}` })) }));
  app.get('/small', (req, res) => res.json({ ok: true }));
  return new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
}
const get = (port, path, headers = {}) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path, headers }, res => {
    const parts = []; res.on('data', d => parts.push(d)); res.on('end', () => resolve({ res, body: Buffer.concat(parts) }));
  }).on('error', reject);
});

test('large JSON goes compressed to a browser that accepts gzip; small JSON and other clients get it plain', async t => {
  const server = await serve(); t.after(() => server.close());
  const port = server.address().port;
  const big = await get(port, '/big', { 'Accept-Encoding': 'gzip, deflate, br' });
  assert.equal(big.res.headers['content-encoding'], 'gzip');
  assert.match(big.res.headers['content-type'], /application\/json/);
  assert.match(String(big.res.headers.vary), /Accept-Encoding/);
  const data = JSON.parse(zlib.gunzipSync(big.body).toString());
  assert.equal(data.rows.length, 500);
  assert.ok(big.body.length < JSON.stringify(data).length / 3, 'much smaller');
  // A repeat with its ETag: 304, nothing sent.
  const again = await get(port, '/big', { 'Accept-Encoding': 'gzip', 'If-None-Match': big.res.headers.etag });
  assert.equal(again.res.statusCode, 304);
  const plain = await get(port, '/big');
  assert.equal(plain.res.headers['content-encoding'], undefined);
  assert.equal(JSON.parse(plain.body.toString()).rows.length, 500);
  const small = await get(port, '/small', { 'Accept-Encoding': 'gzip' });
  assert.equal(small.res.headers['content-encoding'], undefined);
  assert.deepEqual(JSON.parse(small.body.toString()), { ok: true });
});
