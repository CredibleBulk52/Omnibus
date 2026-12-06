'use strict';
// ─── Folders from Settings, not .env (2026-12-05; claude/NO_ENV_PLAN.md) ───
// User: "obviate the need for a .env and just have all relevant mounts, paths, APIs and urls in the settings menu …
// for me, i would set d:\". Docker decides what a container can see before the app starts, so the app cannot mount a
// folder itself. Instead:
//   • the whole drive is mounted once, read-only, at /host (HOST_ROOT in docker-compose.yml, D:/ by default), so the
//     folder picker can browse it;
//   • Settings › Folders chooses each folder (comics, downloads, books, audiobooks, the ebook clients' finished folders,
//     the second backup copy). The choice is kept in <data>/storage.json;
//   • deploy.ps1 reads storage.json and writes docker-compose.storage.yml, which mounts each chosen folder at the same
//     place inside the container as before (/comics, /books …). No stored path changes, and nothing is rewritten.
// A new choice takes effect at the next .\deploy.ps1 (the page says so). The first deploy with this version fills
// storage.json from the folders mounted now (the .env values), so .env can then go.
const fs = require('fs');
const path = require('path');

// Each folder Omnibus uses: where it is inside the container, whether it is written to, and what it is for.
// env: the variable that named the host folder in .env; it is still read to show where a file is on the drive.
const ROLES = [
  { id: 'comics', env: 'COMICS_HOST_PATH', target: '/comics', label: 'Comics library', write: true, note: 'Your comics. Omnibus renames and files the issues in it.' },
  { id: 'downloads', env: 'DOWNLOADS_HOST_PATH', target: '/downloads', label: 'Downloads', write: true, note: 'Where SABnzbd, qBittorrent and GetComics leave finished comics.' },
  { id: 'books', env: 'BOOKS_HOST_PATH', target: '/books', label: 'Books library', write: true, note: 'Your ebooks. Omnibus renames and files the books in it.' },
  { id: 'audiobooks', env: 'AUDIOBOOKS_HOST_PATH', target: '/audiobooks', label: 'Audiobooks', write: false, note: 'Your audiobooks. Read only, until the audiobook organiser is turned on.' },
  { id: 'book_sab', env: 'BOOKS_SAB_HOST_DIR', target: '/book-downloads/sab', label: 'Finished ebooks from SABnzbd', write: false, note: 'Where SABnzbd leaves finished ebooks (read only).' },
  { id: 'book_qbt', env: 'BOOKS_QBT_HOST_DIR', target: '/book-downloads/qbt', label: 'Finished ebooks from qBittorrent', write: false, note: 'Where qBittorrent leaves finished ebooks (read only).' },
  { id: 'backup_copy', env: 'BACKUP_COPY_HOST_PATH', target: '/backup-copy', label: 'Second backup copy', write: true, note: 'Optional: another drive or a NAS for a copy of the nightly backups.' },
];
const HOST_MOUNT = '/host';

const fileOf = dataDir => path.join(dataDir, 'storage.json');
function read(dataDir) { try { const j = JSON.parse(fs.readFileSync(fileOf(dataDir), 'utf8')); return j && typeof j === 'object' ? j : null; } catch { return null; } }
function write(dataDir, data) {
  fs.mkdirSync(dataDir, { recursive: true });
  const f = fileOf(dataDir), tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, f);
}

// "D:/" + "/host/Comics/DC" → "D:/Comics/DC"; a path outside /host → null.
function hostPathOf(hostRoot, picked) {
  const p = path.posix.normalize(String(picked || ''));
  if (p !== HOST_MOUNT && !p.startsWith(HOST_MOUNT + '/')) return null;
  const rest = p.slice(HOST_MOUNT.length).replace(/^\/+/, '');
  const root = String(hostRoot || 'D:/').replace(/\\/g, '/').replace(/\/+$/, '');
  return rest ? `${root}/${rest}` : `${root}/`;
}
// A host folder as docker inspect reports it → as compose takes it. Docker Desktop shows a Windows drive as
// "/run/desktop/mnt/host/d/Comics" (WSL 2) or "D:\Comics"; anything else is kept as it is.
function hostFromInspect(source) {
  const s = String(source || '');
  let m = /^\/run\/desktop\/mnt\/host\/([a-z])(\/.*)?$/i.exec(s);
  if (m) return `${m[1].toUpperCase()}:${m[2] || '/'}`;
  m = /^\/mnt\/host\/([a-z])(\/.*)?$/i.exec(s);
  if (m) return `${m[1].toUpperCase()}:${m[2] || '/'}`;
  if (/^[a-z]:\\/i.test(s)) return s.replace(/\\/g, '/');
  return s || null;
}
// The first deploy of this version: storage.json from the folders mounted now (docker inspect's Mounts). A folder
// inside the Omnibus folder itself (the empty ./books … that compose uses when .env has no value) is not a choice.
function seedFromMounts(mounts, { repo = '' } = {}) {
  const inRepo = h => { const r = String(repo || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase(); return !!r && (h.toLowerCase() === r || h.toLowerCase().startsWith(r + '/')); };
  const folders = {};
  for (const r of ROLES) {
    const m = (Array.isArray(mounts) ? mounts : []).find(x => x && x.Type === 'bind' && x.Destination === r.target);
    const host = m && hostFromInspect(m.Source);
    if (host && !inRepo(host)) folders[r.id] = { host };
  }
  return { version: 1, seededAt: new Date().toISOString(), folders };
}
// docker-compose.storage.yml: each chosen folder mounted where Omnibus expects it.
const yamlQuote = s => `"${String(s).replace(/\\/g, '/').replace(/"/g, '\\"')}"`;
function composeOverride(data) {
  const lines = [];
  for (const r of ROLES) {
    const host = data?.folders?.[r.id]?.host;
    if (host) lines.push(`      - ${yamlQuote(`${host.replace(/\\/g, '/').replace(/\/+$/, '') || '/'}:${r.target}${r.write ? '' : ':ro'}`)}`);
  }
  if (!lines.length) return '';
  return ['# Made by deploy.ps1 from Settings > Folders (storage.json in the data volume). Do not edit: change the folders in Settings.',
    'services:', '  omnibus:', '    volumes:', ...lines, ''].join('\n');
}

// The host folders the app shows (where a file is on the drive: server.js hostPathFor, the ebook download folders) were
// read from .env; with no .env they come from storage.json. A folder chosen in Settings wins over .env.
function hostEnvFromStorage(dataDir, env = process.env) {
  const data = read(dataDir), set = [];
  for (const r of ROLES) { const host = data?.folders?.[r.id]?.host; if (host && env[r.env] !== host) { env[r.env] = host; set.push(r.env); } }
  return set;
}

function registerStorage({ app, requireAdmin, dataDir, hostRoot = process.env.HOST_ROOT || 'D:/', logger = null }) {
  const hostSeen = () => { try { return fs.statSync(HOST_MOUNT).isDirectory(); } catch { return false; } };
  const view = () => {
    const data = read(dataDir) || { folders: {} };
    return {
      hostRoot, hostMounted: hostSeen(), seeded: !!data.seededAt, savedAt: data.savedAt || null, applied: data.applied || null,
      roles: ROLES.map(r => {
        const host = data.folders?.[r.id]?.host || null;
        const mounted = (() => { try { return fs.statSync(r.target).isDirectory(); } catch { return false; } })();
        return { ...r, host, picked: data.folders?.[r.id]?.picked || null, mounted };
      }),
    };
  };
  app.get('/api/admin/storage', requireAdmin, (req, res) => res.json(view()));
  // { folders: { comics: "/host/Comics", … } }: each a folder under /host, or "" to leave it unset.
  app.put('/api/admin/storage', requireAdmin, (req, res) => {
    const given = req.body?.folders || {};
    const data = read(dataDir) || { version: 1, folders: {} };
    data.folders ||= {};
    for (const r of ROLES) {
      if (!(r.id in given)) continue;
      const picked = String(given[r.id] || '').trim();
      if (!picked) { delete data.folders[r.id]; continue; }
      const host = hostPathOf(hostRoot, picked);
      if (!host) return res.status(400).json({ error: `${r.label}: choose a folder on the drive (under ${HOST_MOUNT}).` });
      try { if (!fs.statSync(picked).isDirectory()) throw new Error('not a folder'); } catch { return res.status(400).json({ error: `${r.label}: ${picked} is not a folder Omnibus can see.` }); }
      data.folders[r.id] = { host, picked };
    }
    data.savedAt = new Date().toISOString();
    write(dataDir, data);
    logger?.info?.('storage', 'Folders saved; they take effect at the next deploy', { folders: Object.fromEntries(Object.entries(data.folders).map(([k, v]) => [k, v.host])) });
    res.json(view());
  });
}

module.exports = { ROLES, HOST_MOUNT, read, write, hostPathOf, hostFromInspect, seedFromMounts, composeOverride, hostEnvFromStorage, registerStorage };
