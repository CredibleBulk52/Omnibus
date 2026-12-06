'use strict';
const path = require('node:path');
const { wantedLanguage } = require('./releaseLanguage');

const definitions = {
  books_sab_category: ['books', 'category'],
  books_sab_client_dir: ['/downloads/books', 'path'],
  books_qbt_category: ['books', 'category'],
  books_qbt_client_dir: ['/downloads/books', 'path'],
  books_abb_url: ['', 'origin'],
  books_libgen_url: ['', 'origin'],
  books_aa_url: ['', 'origin'],
  books_aa_key: ['', 'secret'],
  // After an import (2026-12-01, user: remove the job and its files): 'on' or 'off'.
  books_client_cleanup: ['on', 'switch'],
  // Where Omnibus reads each client's finished downloads (2026-12-02, user: browse instead of a new Docker mount): a
  // folder Omnibus already sees, chosen with Browse (usually inside /downloads). Empty: the read-only Docker mount
  // /book-downloads/sab or /qbt. Omnibus only reads there: it copies the book into the library, and the client itself
  // deletes the job and its files (books_client_cleanup).
  books_sab_local_dir: ['', 'local'],
  books_qbt_local_dir: ['', 'local'],
  // The language of automatic downloads (2026-12-02, releaseLanguage.js): a code, or 'any'. A followed series or
  // author, or one wanted book, may have its own.
  books_download_language: ['en', 'language'],
  // Audiobook downloads (2026-12-06, claude/BOOKS_AUDIOBOOKS_PLAN.md stage 4): their own category in each client, and
  // their own completed folders (Settings › Folders), as for ebooks.
  books_sab_audio_category: ['audiobooks', 'category'],
  books_sab_audio_client_dir: ['/downloads/audiobooks', 'path'],
  books_sab_audio_local_dir: ['', 'local'],
  books_qbt_audio_category: ['audiobooks', 'category'],
  books_qbt_audio_client_dir: ['/downloads/audiobooks', 'path'],
  books_qbt_audio_local_dir: ['', 'local'],
};
// The folders a chosen download folder may be in: the shared downloads folder and the book download mounts.
const LOCAL_ROOTS = ['/downloads', '/book-downloads'];

function resolveSetting(key, getSetting, env = process.env) {
  const saved = getSetting?.(key);
  if (saved) return { value: saved, source: 'Saved in app' };
  const supplied = env[key.toUpperCase()];
  if (supplied) return { value: supplied, source: 'From environment' };
  return { value: definitions[key][0], source: 'Default' };
}

// No folder chosen (2026-12-06, user's imports stopped at "Check the completed books mount": the chosen folders had
// been cleared and the separate ebook mounts were empty): Omnibus works it out from where the client saves.
//   • the client's folder is already a folder Omnibus sees (SABnzbd in Docker with the same /downloads): that folder;
//   • it is inside the Downloads folder on the drive (Settings › Folders, or DOWNLOADS_HOST_PATH): the same place
//     under /downloads (qBittorrent on Windows: D:\Downloads\Complete\shelfmark → /downloads/Complete/shelfmark).
// → a folder inside /downloads or /book-downloads, or null.
function autoLocal(client, env = process.env) {
  const c = String(client || '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (!c || c.split('/').includes('..')) return null;
  if (c.startsWith('/') && LOCAL_ROOTS.some(r => c === r || c.startsWith(r + '/'))) return path.posix.normalize(c);
  const host = String(env.DOWNLOADS_HOST_PATH || '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (host && (c.toLowerCase() === host.toLowerCase() || c.toLowerCase().startsWith(host.toLowerCase() + '/'))) return path.posix.normalize('/downloads' + c.slice(host.length));
  return null;
}

const exists = p => { try { return require('node:fs').statSync(p).isDirectory(); } catch { return false; } };
// kind: 'ebook' (the default) or 'audio' (the audiobook category and folders).
function bookMapping(protocol, getSetting, env = process.env, kind = 'ebook') {
  const type = protocol === 'usenet' ? 'sab' : 'qbt';
  const audio = kind === 'audio';
  const prefix = 'books_' + type + (audio ? '_audio' : '');
  const local = resolveSetting(prefix + '_local_dir', getSetting, env).value;
  const client = resolveSetting(prefix + '_client_dir', getSetting, env).value;
  // A separate ebook mount set up in .env (BOOKS_SAB_HOST_DIR …) still comes first; the worked-out folder only when it is there.
  const explicitMount = audio ? '' : env[prefix.toUpperCase() + '_MOUNT'] || (env[prefix.toUpperCase() + '_HOST_DIR'] ? '/book-downloads/' + type : '');
  const guess = !local && !explicitMount ? autoLocal(client, env) : null;
  const auto = guess && exists(guess) ? guess : null;
  return {
    category: resolveSetting(prefix + '_category', getSetting, env).value,
    client,
    mount: local || explicitMount || auto || (audio ? '' : '/book-downloads/' + type),
    host: local || auto || audio ? '' : env[prefix.toUpperCase() + '_HOST_DIR'] || '',
    chosen: !!local,
    auto: !!auto,
  };
}

function validateSetting(key, raw) {
  if (!Object.hasOwn(definitions, key) || typeof raw !== 'string' || raw.length > 4096 || /[\0\r\n]/.test(raw)) throw Error('Invalid ebook setting.');
  const value = raw.trim();
  if (!value) return '';
  const type = definitions[key][1];
  if (type === 'origin') {
    let url;
    try { url = new URL(value); } catch {}
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw Error('Enter an HTTPS source address without a path or credentials.');
    return url.origin;
  }
  if (type === 'path' && !/^(?:\/|[a-z]:[\\/]|\\\\)/i.test(value)) throw Error('Enter an absolute folder path as reported by the download client.');
  if (type === 'switch' && !['on', 'off'].includes(value)) throw Error('Choose on or off.');
  if (type === 'language') { const code = wantedLanguage(value); if (!code) throw Error('Choose a language from the list.'); return code; }
  if (type === 'local') {
    const p = path.posix.resolve(value);
    if (!value.startsWith('/') || value.split('/').includes('..') || !LOCAL_ROOTS.some(r => p === r || p.startsWith(r + '/')))
      throw Error('Choose a folder inside /downloads or /book-downloads with Browse.');
    return p;
  }
  return value;
}

module.exports = { definitions, resolveSetting, bookMapping, validateSetting, autoLocal };
