'use strict';
// The server secrets beside the database (hostSecrets.js, 2026-12-05).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { loadHostSecrets } = require('./hostSecrets');

const A = 'a1'.repeat(32), B = 'b2'.repeat(32);
test('an install with .env moves over unchanged; then .env can go; a new install makes its own', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-'));
  let env = { JWT_SECRET: A, OMNIBUS_SECRET: B };
  let r = loadHostSecrets({ dataDir: dir, env });
  assert.deepEqual([r.fromEnv, r.made], [['JWT_SECRET', 'OMNIBUS_SECRET'], []]);
  const kept = JSON.parse(fs.readFileSync(path.join(dir, 'secrets.json'), 'utf8'));
  assert.deepEqual([kept.JWT_SECRET, kept.OMNIBUS_SECRET], [A, B]);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'secrets.json')).mode & 0o777, 0o600);
  // .env gone: the same secrets, from the file.
  env = {};
  r = loadHostSecrets({ dataDir: dir, env });
  assert.deepEqual([env.JWT_SECRET, env.OMNIBUS_SECRET, r.fromFile.length, r.changed], [A, B, 2, false]);
  // A new install: made once, then kept.
  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-'));
  const e1 = {}; loadHostSecrets({ dataDir: fresh, env: e1 });
  assert.ok(e1.JWT_SECRET.length >= 64 && e1.OMNIBUS_SECRET.length >= 64 && e1.JWT_SECRET !== e1.OMNIBUS_SECRET);
  const e2 = {}; loadHostSecrets({ dataDir: fresh, env: e2 });
  assert.deepEqual([e2.JWT_SECRET, e2.OMNIBUS_SECRET], [e1.JWT_SECRET, e1.OMNIBUS_SECRET]);
  // A placeholder in .env is not used.
  const e3 = { JWT_SECRET: 'change-me-in-production-use-long-random-string' }; loadHostSecrets({ dataDir: fresh, env: e3 });
  assert.equal(e3.JWT_SECRET, e1.JWT_SECRET);
});

test('the sign-in settings and address are kept from .env, and used when .env is gone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-'));
  loadHostSecrets({ dataDir: dir, env: { JWT_SECRET: A, OMNIBUS_SECRET: B, OIDC_CLIENT_ID: 'omnibus', OMNIBUS_URL: 'https://x.example' } });
  const env = {}; loadHostSecrets({ dataDir: dir, env });
  assert.deepEqual([env.OIDC_CLIENT_ID, env.OMNIBUS_URL, env.OIDC_CLIENT_SECRET], ['omnibus', 'https://x.example', undefined]);
});

test('a short secret from an older .env is kept, never replaced', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-'));
  const env = { JWT_SECRET: 'shortjwt', OMNIBUS_SECRET: 'short-but-real' };
  const r = loadHostSecrets({ dataDir: dir, env });
  assert.deepEqual([env.OMNIBUS_SECRET, r.made], ['short-but-real', []]);
  const again = {}; loadHostSecrets({ dataDir: dir, env: again });
  assert.equal(again.OMNIBUS_SECRET, 'short-but-real');
});
