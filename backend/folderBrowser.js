'use strict';
// ─── Folder picker for settings (2026-11-30) ───
// Admins choose folders (a comics library, the books folder, download and backup folders) from what the container can
// see instead of typing paths. The roots are the folders mounted into the container (docker-compose volumes), read
// from /proc/self/mountinfo with whether each is read-only; the app's own data, logs and the system's folders are left
// out. Browsing stays inside a root, symlinks included (pathSecurity.js), lists folder names only and never files.
//   GET /api/admin/folders              → { roots }
//   GET /api/admin/folders?path=/books  → { roots, path, root, parent, writable, dirs: [{ name, path }], truncated }
const fs = require('node:fs');
const path = require('node:path');
const { resolveExistingWithinRoot } = require('./pathSecurity');

// Top-level folders that are never library or download folders: the system, the app, its database volume and logs.
const HIDDEN = new Set(['proc', 'sys', 'dev', 'etc', 'run', 'tmp', 'var', 'usr', 'lib', 'lib32', 'lib64', 'libx32', 'bin', 'sbin', 'boot',
  'root', 'opt', 'srv', 'snap', 'app', 'appdata', 'logs']);
const MAX = 1000;
// Mount points are written with octal escapes (a space is \040).
const unescape = s => s.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));

// → [{ path, writable }] from the text of /proc/self/mountinfo.
function rootsFromMountinfo(text) {
  const roots = new Map();
  for (const line of String(text || '').split('\n')) {
    const f = line.split(' ');
    if (f.length < 6) continue;
    const mount = unescape(f[4]);
    const top = mount.split('/')[1];
    if (mount === '/' || !top || HIDDEN.has(top)) continue;
    roots.set(mount, { path: mount, writable: !f[5].split(',').includes('ro') });
  }
  return [...roots.values()].sort((a, b) => a.path.localeCompare(b.path));
}

function createFolderBrowser({ fileSystem = fs, mountinfo = () => fs.readFileSync('/proc/self/mountinfo', 'utf8'), fallback = [] } = {}) {
  const writable = p => { try { fileSystem.accessSync(p, fs.constants.W_OK); return true; } catch { return false; } };
  function roots() {
    let list = [];
    try { list = rootsFromMountinfo(mountinfo()); } catch { /* not Linux or no /proc: the known folders below */ }
    // Outside Docker (a developer's machine) nothing is mounted: the app's usual folders, where they exist.
    if (!list.length) list = fallback.filter(p => { try { return fileSystem.statSync(p).isDirectory(); } catch { return false; } }).map(p => ({ path: p, writable: writable(p) }));
    return list.filter(r => { try { return fileSystem.statSync(r.path).isDirectory(); } catch { return false; } });
  }
  // The whole drive (/host, mounted for Settings › Folders; storage.js) is browsed only when asked for: listed among the
  // roots, a library or download folder could be chosen there, read-only and outside the folders Omnibus mounts.
  const listed = all => all.filter(r => r.path !== '/host');
  function browse(requested) {
    const all = roots();
    if (requested == null || requested === '') return { roots: listed(all) };
    if (typeof requested !== 'string') throw Object.assign(Error('Invalid path'), { status: 400 });
    const wanted = path.posix.resolve(requested);
    // The deepest root holding the folder.
    const root = all.filter(r => wanted === r.path || wanted.startsWith(r.path === '/' ? '/' : r.path + '/')).sort((a, b) => b.path.length - a.path.length)[0];
    if (!root) throw Object.assign(Error('That folder is not shared with Omnibus. Pick one of the shared folders.'), { status: 403 });
    const real = resolveExistingWithinRoot(root.path, wanted, { fileSystem });
    const entries = fileSystem.readdirSync(real, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('.'))
      .map(e => e.name).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
    return {
      roots: listed(all), path: wanted, root: root.path, parent: wanted === root.path ? null : path.posix.dirname(wanted),
      writable: root.writable && writable(real),
      dirs: entries.slice(0, MAX).map(name => ({ name, path: path.posix.join(wanted, name) })), truncated: entries.length > MAX,
    };
  }
  return { roots, browse };
}

function registerFolderBrowser({ app, requireAdmin, fallback = [] }) {
  const browser = createFolderBrowser({ fallback });
  app.get('/api/admin/folders', requireAdmin, (req, res) => {
    try { res.json(browser.browse(req.query.path)); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'Unable to open that folder' }); }
  });
  return browser;
}

module.exports = { registerFolderBrowser, createFolderBrowser, rootsFromMountinfo };
