'use strict';
// ─── The two server secrets, kept beside the database (2026-12-05; claude/NO_ENV_PLAN.md) ───
// User: "obviate the need for a .env and just have all relevant mounts, paths, APIs and urls in the settings menu".
// JWT_SECRET (signs sign-ins) and OMNIBUS_SECRET (encrypts the API keys stored in the database) cannot live in the
// database they protect, so they are kept in <data>/secrets.json (mode 600, in the omnibus-data volume):
//   • a value in the environment (.env) wins, and is copied into the file, so an existing install moves over with no
//     change: nobody is signed out and every stored key still opens;
//   • with none in the environment, the file's value is used;
//   • with neither (a new install), one is made and kept.
// The sign-in (OIDC) settings and the address Omnibus is reached at are kept the same way (KEPT: copied from .env when
// set there, never made), until they move into Settings (NO_ENV_PLAN stage 2).
// The file is not in the database backups (the secret that protects a backup's keys must not travel with it): keep a
// copy somewhere safe, as with .env before.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KEYS = ['JWT_SECRET', 'OMNIBUS_SECRET'];
const KEPT = ['OIDC_BASE_URL', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'OMNIBUS_URL'];
// Any real value counts, however short (2026-12-06: a short secret from an older .env must never be replaced, or the keys
// saved with it can no longer be read); only an example's placeholder is not one.
const usable = v => typeof v === 'string' && v.trim().length > 0 && !/change.me|your[_-]|placeholder|^x+$/i.test(v.trim());

function loadHostSecrets({ dataDir, env = process.env, logger = null, make = () => crypto.randomBytes(32).toString('hex') } = {}) {
  const file = path.join(dataDir, 'secrets.json');
  let stored = {};
  try { stored = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { stored = {}; }
  const out = { file, fromEnv: [], fromFile: [], made: [], changed: false };
  for (const k of KEYS) {
    const e = env[k] && String(env[k]).trim();
    if (usable(e)) {
      out.fromEnv.push(k);
      if (stored[k] !== e) { if (stored[k]) logger?.warn?.('secrets', `${k} in .env differs from the one kept in ${file}: .env wins and is kept`); stored[k] = e; out.changed = true; }
    } else if (usable(stored[k])) { env[k] = stored[k]; out.fromFile.push(k); }
    else { stored[k] = env[k] = make(); out.made.push(k); out.changed = true; }
  }
  for (const k of KEPT) {
    const e = env[k] && String(env[k]).trim();
    if (e) { if (stored[k] !== e) { stored[k] = e; out.changed = true; } }
    else if (typeof stored[k] === 'string' && stored[k]) env[k] = stored[k];
  }
  if (out.changed) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...stored, note: 'Omnibus server secrets. Keep a private copy: a restored backup needs OMNIBUS_SECRET to read its keys.' }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch { /* Windows */ }
  }
  return out;
}

module.exports = { loadHostSecrets, KEYS, KEPT };
