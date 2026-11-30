'use strict';
const axios = require('axios');
const { resolveSetting } = require('./downloadSettings');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { norm, formats } = require('./downloadClients');

const LIMIT = 512 * 1024 * 1024;
const plain = html => html.replace(/<[^>]*>/g,' ').replace(/&nbsp;/gi,' ').replace(/&amp;/gi,'&').replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/\s+/g,' ').trim();

function parseResults(html, book) {
  const items = [];
  const chunks = html.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [];
  for (const chunk of chunks) {
    const hash = chunk.match(/(?:\/md5\/|[?&]md5=)([a-f0-9]{32})/i)?.[1]?.toLowerCase();
    const label = plain(chunk);
    const words = ' ' + norm(label) + ' ';
    const format = formats.find(f => words.includes(' '+f+' '));
    if (!hash || !format || !words.includes(' '+norm(book.title)+' ')) continue;
    const cells = [...chunk.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(x => norm(plain(x[1])));
    // Require a title field and a separate matching creator before choosing a release automatically.
    const confident = cells.includes(norm(book.title)) && book.authors.some(a => cells.includes(norm(a)));
    items.push({ id:'libgen-'+hash, hash, protocol:'libgen', format, title:label.slice(0,400), indexer:'LibGen',
      confident, score:(confident ? 1100 : 90) + (4-formats.indexOf(format))*12, availability:0 });
  }
  return [...new Map(items.map(r => [r.id,r])).values()];
}

function createDirect({ db, getSetting, env = process.env, http = axios }) {
  const root = path.resolve(env.BOOKS_DDL_DIR || '/appdata/book-downloads');
  const value = key => resolveSetting(key, getSetting, env).value;
  const enabled = () => value('books_libgen_url') ? ['libgen'] : [];
  const active = new Map();
  db.exec('CREATE TABLE IF NOT EXISTS book_download_direct (token TEXT PRIMARY KEY, provider TEXT, hash TEXT, format TEXT, state TEXT, error TEXT)');
  const opts = { timeout:20000, maxRedirects:0, maxContentLength:4*1024*1024 };
  function origin() {
    const u = new URL(value('books_libgen_url'));
    if (u.protocol !== 'https:' || u.username || u.password) throw Error('Configure an HTTPS address for LibGen.');
    return u.origin;
  }
  async function search(provider, book) {
    if (provider !== 'libgen') throw Error('Unknown ebook download source.');
    const q = [book.title,book.authors[0]].filter(Boolean).join(' ');
    const { data } = await http.get(origin()+'/index.php',{ ...opts, params:{ req:q,res:50 }, responseType:'text' });
    if (typeof data !== 'string' || /<title>[^<]*(?:just a moment|access denied|captcha|ddos.guard)/i.test(data)) throw Error('LibGen search is unavailable.');
    return parseResults(data,book);
  }
  function dir(token) {
    if (!/^omnibus-book-[a-f0-9-]{36}$/.test(token)) throw Error('Invalid transfer identifier.');
    return path.join(root,token);
  }
  function allowFile(raw) {
    const url = new URL(raw,origin());
    const hosts = value('books_ddl_file_hosts').split(',').map(v => v.trim().toLowerCase()).filter(Boolean);
    if (url.protocol !== 'https:' || url.username || url.password || (url.origin !== origin() && !hosts.includes(url.host))) {
      if (url.protocol === 'https:' && !url.username && !url.password) throw Error('LibGen returned a file on '+url.host+'. Review it in Connections → Ebook downloads → Additional file hosts.');
      throw Error('LibGen returned an invalid file address.');
    }
    return url.href;
  }
  async function download(row) {
    const { hash,token,format } = row;
    const base = origin();
    const response = await http.get(base+'/ads.php',{ ...opts,params:{ md5:hash }, responseType:'text' });
    const raw = String(response.data).match(/href=["']((?:[^"']*\/)?get\.php\?[^"']+)["']/i)?.[1]?.replace(/&amp;/gi,'&');
    if (!raw) throw Error('LibGen did not return a file link.');
    active.set(token,0);
    state(token,'fetching');
    const folder = dir(token);
    await fs.promises.mkdir(folder,{ recursive:true });
    const partial = path.join(folder,'transfer.part'), dest = path.join(folder,'book.'+format);
    let fileUrl = allowFile(raw), bytes = 0;
    const checksum = createHash('md5');
    try {
      for (let redirects=0; redirects<=4; redirects++) {
        const res = await http.get(fileUrl,{ ...opts, timeout:60000, signal:AbortSignal.timeout(10*60000), responseType:'stream', validateStatus:s => s === 200 || [301,302,303,307,308].includes(s) });
        if (res.status !== 200) { res.data.destroy(); fileUrl = allowFile(new URL(res.headers.location,fileUrl).href); continue; }
        const size = Number(res.headers['content-length']);
        if (size > LIMIT) { res.data.destroy(); throw Error('The release exceeds the ebook size limit.'); }
        const meter = new Transform({ transform(chunk,encoding,done) {
          bytes += chunk.length;
          if (bytes > LIMIT) return done(Error('The release exceeds the ebook size limit.'));
          checksum.update(chunk);
          active.set(token,size > 0 ? Math.min(99,Math.floor(bytes*100/size)) : 0);
          done(null,chunk);
        }});
        await pipeline(res.data,meter,fs.createWriteStream(partial,{ flags:'wx' }));
        if (checksum.digest('hex') !== hash) throw Object.assign(Error('File checksum differs from the release listing.'),{ badRelease:true });
        await fs.promises.rename(partial,dest);
        state(token,'done');
        return;
      }
      throw Error('Too many file redirects.');
    } finally { await fs.promises.rm(partial,{force:true}); }
  }
  const state = (token,status,error=null) => db.prepare('UPDATE book_download_direct SET state=?,error=? WHERE token=?').run(status,error,token);
  async function poll(job) {
    const row = db.prepare('SELECT * FROM book_download_direct WHERE token=?').get(job.token);
    const retired = { failed:true, error:'Anna’s Archive is no longer available in Omnibus.' };
    if (!row) return job.protocol === 'anna' ? retired : null;
    const file = path.join(dir(row.token),'book.'+row.format);
    if (fs.existsSync(file)) return { file };
    // Earlier versions can leave a completed AA file to import, or a request to re-source.
    if (row.provider === 'anna') return retired;
    if (active.has(row.token)) return { progress:active.get(row.token) };
    if (row.state === 'failed') return { failed:true, error:row.error };
    if (row.state === 'fetching' || row.state === 'blocked') return { blocked:true, error:row.error || 'Direct download was interrupted. Retry the transfer.' };
    if (active.size < 2) {
      active.set(row.token,0);
      state(row.token,'fetching');
      download(row).catch(e => state(row.token,e.badRelease || e.response?.status===404 ? 'failed' : 'blocked',
          e.isAxiosError ? 'LibGen transfer failed. Check the connection and retry.' : e.message))
        .finally(() => active.delete(row.token));
      return { progress:0 };
    }
    return { progress:0, message:'Waiting for a direct download slot' };
  }
  function submit(release,token) {
    if (!enabled().includes(release.protocol) || !formats.includes(release.format) || !/^[a-f0-9]{32}$/.test(release.hash)) throw Error('Invalid direct release.');
    db.prepare('INSERT OR IGNORE INTO book_download_direct VALUES (?,?,?,?,?,NULL)').run(token,release.protocol,release.hash,release.format,'queued');
    return token;
  }
  async function discard(token) {
    if (!token || active.has(token) || !db.prepare('SELECT 1 FROM book_download_direct WHERE token=?').get(token)) return;
    await fs.promises.rm(dir(token),{recursive:true,force:true});
    db.prepare('DELETE FROM book_download_direct WHERE token=?').run(token);
  }
  async function retry(token) {
    if (active.has(token)) throw Error('The direct transfer is already running.');
    await fs.promises.rm(path.join(dir(token),'transfer.part'),{force:true});
    state(token,'queued');
  }
  async function reap() {
    // A restart between a successful import (or replacement release) and disk cleanup leaves a private copy.
    const rows = db.prepare(`SELECT token FROM book_download_direct d WHERE NOT EXISTS (
      SELECT 1 FROM book_download_wanted w WHERE w.token=d.token AND w.status IN ('tracking','unconfirmed','importing','import-review','transfer-review')
    )`).all();
    for (const row of rows) await discard(row.token);
  }
  return { get enabled() { return enabled(); }, search, submit, poll, retry, discard, reap, handles:p => p === 'libgen' || p === 'anna' };
}
module.exports = { createDirect };
