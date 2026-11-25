'use strict';
// Prepares a copy of the live database for the test instance (deploy-test.ps1 -FreshDb).
//   node backend/tools/sanitizeTestDb.js /appdata/omnibus.db
// - removes stored API keys and passwords (secrets.js SECRET_KEYS, and any other setting named …key, …token,
//   …password or …secret, such as locg_password): the test server has no keys at all;
// - points every service address (Prowlarr, SABnzbd, qBittorrent, FlareSolverr, Komga …) at a closed
//   local port, so nothing is searched, downloaded or sent anywhere;
// - turns off "SSO only" sign-in and the second backup copy;
// - marks the database as a test copy (settings.test_instance).
// Accounts, libraries, reading progress, lists and everything else are kept, so the test server looks
// like the live one. Sign in with your usual username and password.
const path = require('path');
const Database = require('better-sqlite3');
const { SECRET_KEYS } = require(path.join(__dirname, '..', 'secrets'));

const file = process.argv[2];
if (!file) { console.error('usage: node sanitizeTestDb.js <database file>'); process.exit(2); }
const db = new Database(file);
const keys = db.prepare('SELECT key FROM settings').all().map(r => r.key);
const removed = [], pointed = [];
db.transaction(() => {
  for (const k of keys) {
    if (SECRET_KEYS.has(k) || /(key|token|password|secret)$/i.test(k)) { db.prepare('DELETE FROM settings WHERE key = ?').run(k); removed.push(k); continue; }
    if (/(^|_)(url|host)$/i.test(k) || /_url_|_host_/i.test(k)) {
      db.prepare('UPDATE settings SET value = ? WHERE key = ?').run('http://127.0.0.1:9', k); pointed.push(k);
    }
  }
  for (const [k, v] of [['oidc_hide_local_login', 'false'], ['backup_copy_dir', ''], ['test_instance', new Date().toISOString()]]) {
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
  }
})();
db.close();
console.log(`Test database ready: ${removed.length} stored key(s) removed (${removed.join(', ') || 'none'}); ` +
  `${pointed.length} service address(es) pointed at a closed port (${pointed.join(', ') || 'none'}).`);
