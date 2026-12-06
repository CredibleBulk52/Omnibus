#!/usr/bin/env node
'use strict';
// ─── docker-compose.storage.yml from Settings › Folders (2026-12-05; backend/storage.js, claude/NO_ENV_PLAN.md) ───
// Run by deploy.ps1 inside the image, with the data volume mounted at /appdata:
//   node scripts/storage-compose.cjs [--seed --repo <folder>]   prints the compose override (nothing when no folder is set)
//     --seed: when storage.json is missing, fill it from the mounts on stdin (docker inspect's .Mounts, JSON), skipping
//             folders inside the Omnibus folder (<folder>)
//   node scripts/storage-compose.cjs --applied                  marks the saved folders as in use (after a good deploy)
const fs = require('fs');
const path = require('path');
const S = require(path.join(__dirname, '..', 'backend', 'storage'));

const args = process.argv.slice(2), has = a => args.includes(a), val = a => { const i = args.indexOf(a); return i >= 0 ? args[i + 1] : null; };
const dataDir = path.dirname(process.env.DB_PATH || '/appdata/omnibus.db');
let data = S.read(dataDir);
if (has('--applied')) {
  if (data) { data.applied = data.savedAt || data.seededAt || new Date().toISOString(); S.write(dataDir, data); }
  process.exit(0);
}
if (!data && has('--seed')) {
  let mounts = [];
  try { mounts = JSON.parse(fs.readFileSync(0, 'utf8') || '[]'); } catch { mounts = []; }
  data = S.seedFromMounts(mounts, { repo: val('--repo') || '' });
  if (Object.keys(data.folders).length) S.write(dataDir, data);
}
process.stdout.write(S.composeOverride(data));
