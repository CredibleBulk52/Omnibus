'use strict';
// ─── Books: one-time transfer of the Books records from one Omnibus to another (2026-11-30) ───
// Moving Books to the live server (claude/BOOKS_GO_LIVE.md): the organised test library is copied to the new books
// folder, and its records come with it, so live starts where test is, with no lookups or AI calls.
//
//   export (on the test server):  docker exec omnibus-test node backend/books/transfer.js export /backups/books-transfer
//   import (on live):             docker exec omnibus node backend/books/transfer.js import /backups/books-transfer
//                                 … then again with --apply, then restart Omnibus.
//
// The export holds the Books tables, the cover cache and the Books settings that are not secrets or switches. API
// keys and tokens, the client folders and categories, and the direct-source settings stay behind (entered on live).
// The import refuses when live already has books, when a library folder of the export has no library on live, when
// the books folder is missing files, or when the database shapes differ (deploy the same code on both). Without
// --apply it changes nothing and says what it would do. Libraries are the ones set up on live, matched by folder;
// file paths are rewritten when live's books folder is not where test's was.
const fs = require('fs');
const path = require('path');

const MARK = 'omnibus-books-transfer-1';
const FILE = 'books-transfer.db';
// In the order they go in. book_libraries is not copied: live's own libraries are matched by folder.
// Left out: scan runs and notes (the next scan makes its own), the direct sources' tables.
// Also left out (2026-12-01): readers' own records, which belong to user accounts that are not the same on the other
// server: shelves (book_shelves, book_shelf_items, book_shelf_follows), book requests, reading places, notes and reader
// settings. Database backups (Settings › Backups) copy the whole database, so they hold these.
const TABLES = ['books', 'book_copies', 'book_excluded_copies', 'book_people', 'book_credits', 'book_person_aliases', 'book_person_merges',
  'book_person_dismissed', 'book_series', 'book_series_entries', 'book_series_rules', 'book_identifiers', 'book_lookup_cache', 'book_candidates',
  'book_ai_answers', 'book_moves', 'book_duplicate_dismissed', 'book_download_works', 'book_download_ids', 'book_download_wanted',
  'book_download_events', 'book_download_bad', 'book_download_reasons', 'book_download_follows', 'book_download_members', 'book_download_follow_aliases'];
// Must be empty on live: the transfer is for a Books side that has not been used yet.
const EMPTY = ['books', 'book_copies', 'book_people', 'book_series'];
// Settings that stay behind: what is set on live (switches, folders, clients, keys) and run markers.
const SWITCHES = ['books_auto_lookup', 'books_auto_enrich', 'books_auto_classify', 'books_lookup_nightly', 'books_auto_write'];
const STAY = new Set([...SWITCHES, 'books_path', 'books_lookup_last', 'books_lookup_night', 'books_enricher_since', 'books_classify_since', 'books_sab_client_dir', 'books_qbt_client_dir', 'books_sab_local_dir', 'books_qbt_local_dir',
  'books_sab_category', 'books_qbt_category', 'books_aa_url', 'books_libgen_url', 'books_abb_url', 'books_ddl_file_hosts', 'books_api_key']);
const SECRET = /key|token|secret|password/i;
// Downloads that are somewhere between the client and the library cannot move; finish or remove them first.
const SETTLED = new Set(['wanted', 'review', 'imported', 'failed', 'rejected']);

const has = (db, table, schema = 'main') => !!db.prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE type='table' AND name=?`).get(table);
const columns = (db, table, schema = 'main') => db.prepare(`PRAGMA ${schema}.table_info("${table}")`).all().map(c => c.name);
const setting = (db, key) => { try { return db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value ?? null; } catch { return null; } };
const rootOf = db => setting(db, 'books_path') || process.env.BOOKS_PATH || '/books';

// → { file, counts, settings, switches }
function exportBooks(db, outDir, { dbDir, root = rootOf(db) } = {}) {
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length) throw Error(`${outDir} is not empty. Remove it or choose another folder.`);
  if (has(db, 'book_download_wanted')) {
    const busy = db.prepare('SELECT status, book FROM book_download_wanted').all().filter(r => !SETTLED.has(r.status));
    if (busy.length) throw Error(`Downloads in progress (${busy.map(r => { try { return JSON.parse(r.book).title + ': ' + r.status; } catch { return r.status; } }).join('; ')}). Let them finish or remove them, then export again.`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, FILE);
  const counts = {};
  db.prepare('ATTACH DATABASE ? AS x').run(file);
  try {
    db.transaction(() => {
      for (const t of [...TABLES, 'book_libraries']) {
        if (!has(db, t)) continue;
        db.exec(`CREATE TABLE x."${t}" AS SELECT * FROM main."${t}"`);
        counts[t] = db.prepare(`SELECT COUNT(*) AS n FROM x."${t}"`).get().n;
      }
      db.exec('CREATE TABLE x.transfer_meta (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE x.transfer_settings (key TEXT PRIMARY KEY, value TEXT);');
      const rows = has(db, 'settings') ? db.prepare("SELECT key, value FROM settings WHERE key LIKE 'books\\_%' ESCAPE '\\'").all() : [];
      const carried = rows.filter(r => !STAY.has(r.key) && !SECRET.test(r.key));
      const put = db.prepare('INSERT INTO x.transfer_settings VALUES (?, ?)');
      for (const r of carried) put.run(r.key, r.value);
      const switches = Object.fromEntries(SWITCHES.map(k => [k, setting(db, k)]));
      const meta = db.prepare('INSERT INTO x.transfer_meta VALUES (?, ?)');
      for (const [k, v] of Object.entries({ mark: MARK, root, made: new Date().toISOString(), counts: JSON.stringify(counts), switches: JSON.stringify(switches) })) meta.run(k, v);
    })();
  } finally { db.exec('DETACH DATABASE x'); }
  let covers = 0;
  const from = dbDir && path.join(dbDir, 'book-covers');
  if (from && fs.existsSync(from)) {
    fs.mkdirSync(path.join(outDir, 'book-covers'));
    for (const f of fs.readdirSync(from)) { if (fs.statSync(path.join(from, f)).isFile()) { fs.copyFileSync(path.join(from, f), path.join(outDir, 'book-covers', f)); covers++; } }
  }
  const check = new Database(file, { readonly: true });
  const settings = check.prepare('SELECT key FROM transfer_settings').all().map(r => r.key);
  check.close();
  return { file, counts, covers, settings };
}

// → a report; with apply, the records are written. Throws with every problem found when it cannot go ahead.
function importBooks(db, dir, { dbDir, root = rootOf(db), apply = false, allowMissing = false } = {}) {
  const file = path.join(dir, FILE);
  if (!fs.existsSync(file)) throw Error(`No ${FILE} in ${dir}. Export from the test server first.`);
  const src = new Database(file, { readonly: true });
  let meta;
  try { meta = Object.fromEntries(src.prepare('SELECT key, value FROM transfer_meta').all().map(r => [r.key, r.value])); }
  catch { throw Error(`${file} is not a Books transfer.`); }
  finally { src.close(); }
  if (meta.mark !== MARK) throw Error(`${file} is not a Books transfer this version can read.`);
  const problems = [];
  const report = { from: meta.root, to: root, made: meta.made, tables: {}, libraries: [], missing: [], settings: [], covers: 0, switches: JSON.parse(meta.switches || '{}') };

  db.prepare('ATTACH DATABASE ? AS s').run(file);
  try {
    for (const t of EMPTY) if (has(db, t) && db.prepare(`SELECT COUNT(*) AS n FROM main."${t}"`).get().n) problems.push(`Live already has ${t} rows. The transfer is for a Books side that has not been used yet: restore the backup taken before the move, then run it again.`);
    // Libraries: each folder of the export needs a library on live.
    const liveLibs = has(db, 'book_libraries') ? db.prepare('SELECT * FROM main.book_libraries').all() : [];
    const map = new Map();
    for (const l of has(db, 'book_libraries', 's') ? db.prepare('SELECT * FROM s.book_libraries').all() : []) {
      const live = liveLibs.find(x => x.folder.toLowerCase() === l.folder.toLowerCase());
      if (!live) problems.push(`No library on live for the folder "${l.folder}" (${l.name}${l.kind ? ', ' + l.kind : ''}). Create it, then run this again.`);
      else { map.set(l.id, live.id); report.libraries.push(`${l.name} → ${live.name} (${live.folder})`); if ((l.kind || null) !== (live.kind || null)) report.libraries.push(`  note: ${live.name} takes ${live.kind || 'no kind'} books on live, ${l.kind || 'no kind'} on test`); }
    }
    // Shapes: every column of the export must exist on live.
    for (const t of TABLES) {
      if (!has(db, t, 's')) continue;
      const n = db.prepare(`SELECT COUNT(*) AS n FROM s."${t}"`).get().n;
      report.tables[t] = n;
      if (!has(db, t)) { if (n) problems.push(`Live has no ${t} table. Deploy the same version as the test server first.`); continue; }
      const live = new Set(columns(db, t));
      const extra = columns(db, t, 's').filter(c => !live.has(c));
      if (extra.length) problems.push(`${t} on live lacks ${extra.join(', ')}. Deploy the same version as the test server first.`);
    }
    // Files: every copy where it should be under live's books folder.
    const move = p => (typeof p === 'string' && meta.root !== root && (p === meta.root || p.startsWith(meta.root + '/')) ? root + p.slice(meta.root.length) : p);
    if (has(db, 'book_copies', 's')) {
      for (const c of db.prepare('SELECT path FROM s.book_copies').all()) if (!fs.existsSync(move(c.path))) report.missing.push(move(c.path));
    }
    if (!fs.existsSync(root)) problems.push(`The books folder ${root} is not there. Check the mount.`);
    else if (report.missing.length && !allowMissing) problems.push(`${report.missing.length} book files are not in ${root} (first: ${report.missing[0]}). Check the mount and the copy.`);
    report.settings = db.prepare('SELECT key FROM s.transfer_settings').all().map(r => r.key);
    if (problems.length) { const e = Error(problems.join('\n')); e.report = report; throw e; }
    if (!apply) return report;

    db.transaction(() => {
      for (const t of TABLES) {
        if (!has(db, t, 's') || !report.tables[t]) continue;
        const cols = columns(db, t, 's');
        const ins = db.prepare(`INSERT OR IGNORE INTO main."${t}" (${cols.map(c => `"${c}"`).join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
        let added = 0;
        for (const row of db.prepare(`SELECT * FROM s."${t}"`).all()) {
          const values = cols.map(c => {
            if (t === 'books' && (c === 'library_id' || c === 'library_pin')) return row[c] == null ? null : (map.get(row[c]) ?? null);
            return move(row[c]);
          });
          added += ins.run(...values).changes;
        }
        report.tables[t] = added;
      }
      const put = db.prepare('INSERT OR REPLACE INTO main.settings (key, value) VALUES (?, ?)');
      for (const r of db.prepare('SELECT key, value FROM s.transfer_settings').all()) put.run(r.key, r.value);
      // AI review of new imports counts from now: the transferred books are not new.
      put.run('books_enricher_since', db.prepare("SELECT datetime('now') AS t").get().t);
    })();
  } finally { db.exec('DETACH DATABASE s'); }
  // The cover cache, file by file; covers already on live are kept.
  const from = path.join(dir, 'book-covers'), to = dbDir && path.join(dbDir, 'book-covers');
  if (to && fs.existsSync(from)) {
    fs.mkdirSync(to, { recursive: true });
    for (const f of fs.readdirSync(from)) if (!fs.existsSync(path.join(to, f))) { fs.copyFileSync(path.join(from, f), path.join(to, f)); report.covers++; }
  }
  report.applied = true;
  return report;
}

let Database;
try { Database = require('better-sqlite3'); } catch { /* resolved when used */ }

function print(r, apply) {
  const out = [];
  out.push(`Export made ${r.made}; books folder ${r.from}${r.from !== r.to ? ' → ' + r.to + ' (paths rewritten)' : ''}.`);
  out.push('Libraries:', ...r.libraries.map(l => '  ' + l));
  out.push(apply ? 'Rows added:' : 'Rows to add:', ...Object.entries(r.tables).filter(([, n]) => n).map(([t, n]) => `  ${t}: ${n}`));
  out.push(`Settings: ${r.settings.length ? r.settings.join(', ') : 'none'}; AI review of new imports counts from now.`);
  if (r.missing.length) out.push(`Missing files (${r.missing.length}):`, ...r.missing.slice(0, 10).map(p => '  ' + p));
  if (apply) out.push(`Covers copied: ${r.covers}.`, 'Done. Restart Omnibus (docker restart omnibus).');
  else out.push('Nothing changed. Run again with --apply to transfer.');
  out.push('On test these were: ' + Object.entries(r.switches).map(([k, v]) => `${k}=${v ?? 'default (on)'}`).join(', ') + '. Switch them on live after checking.');
  return out.join('\n');
}

if (require.main === module) {
  const [cmd, dir, ...flags] = process.argv.slice(2);
  const dbPath = process.env.DB_PATH || '/appdata/omnibus.db';
  if (!['export', 'import'].includes(cmd) || !dir) {
    console.log('Usage: node backend/books/transfer.js export <folder>\n       node backend/books/transfer.js import <folder> [--apply] [--allow-missing]');
    process.exit(2);
  }
  const db = new Database(dbPath);
  db.pragma('busy_timeout = 10000');
  try {
    if (cmd === 'export') {
      const r = exportBooks(db, dir, { dbDir: path.dirname(dbPath) });
      console.log(`Exported to ${r.file}`);
      for (const [t, n] of Object.entries(r.counts)) if (n) console.log(`  ${t}: ${n}`);
      console.log(`  covers: ${r.covers}\n  settings: ${r.settings.join(', ') || 'none'}`);
    } else {
      const apply = flags.includes('--apply');
      console.log(print(importBooks(db, dir, { dbDir: path.dirname(dbPath), apply, allowMissing: flags.includes('--allow-missing') }), apply));
    }
  } catch (e) {
    console.error('Stopped, nothing changed:\n' + e.message);
    process.exitCode = 1;
  } finally { db.close(); }
}

module.exports = { exportBooks, importBooks, TABLES };
