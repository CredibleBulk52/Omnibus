'use strict';
const axios = require('axios');
const { freeLink, checkPage } = require('./annaFreeDownload');
const { resolveSetting } = require('./downloadSettings');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { norm, formats } = require('./downloadClients');

const LIMIT = 512 * 1024 * 1024;
const plain = html => html.replace(/<[^>]*>/g,' ').replace(/&nbsp;/gi,' ').replace(/&amp;/gi,'&').replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/\s+/g,' ').trim();
const names = { libgen:'LibGen', anna:"Anna’s Archive" };

function parseResults(provider, html, book) {
  const items = [];
  const anchors = [...html.matchAll(/<a\b[^>]*href=["']\/md5\/([a-f0-9]{32})["']/gi)];
  const starts = anchors.filter((match,i) => !i || anchors[i-1][1] !== match[1]);
  const chunks = provider === 'libgen' ? html.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [] :
    starts.map((m,i) => html.slice(m.index,Math.min(starts[i+1]?.index ?? html.length,m.index+16000)));
  for (const chunk of chunks) {
    const hash = chunk.match(/(?:\/md5\/|[?&]md5=)([a-f0-9]{32})/i)?.[1]?.toLowerCase();
    const label = plain(chunk);
    const words = ' ' + norm(label) + ' ';
    const format = formats.find(f => words.includes(' '+f+' '));
    if (!hash || !format || !words.includes(' '+norm(book.title)+' ')) continue;
    const cells = [...chunk.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(x => norm(plain(x[1])));
    // Require a title field and a separate matching creator before choosing a release automatically.
    const fields = provider === 'libgen' ? cells : [...chunk.matchAll(/>([^<>]+)</g)].map(match => norm(plain(match[1])));
    const confident = fields.includes(norm(book.title)) && book.authors.some(a => fields.includes(norm(a)));
    items.push({ id:provider+'-'+hash, hash, protocol:provider, format, title:label.slice(0,400), indexer:names[provider],
      confident, score:(confident ? 1100 : 90) + (4-formats.indexOf(format))*12, availability:0 });
  }
  return [...new Map(items.map(r => [r.id,r])).values()];
}

function createDirect({ db, getSetting, env = process.env, http = axios, now = Date.now }) {
  const root = path.resolve(env.BOOKS_DDL_DIR || '/appdata/book-downloads');
  const value = key => resolveSetting(key, getSetting, env).value;
  const sourceUrl = p => value(p === 'anna' ? 'books_aa_url' : 'books_libgen_url');
  const enabled = () => Object.keys(names).filter(p => sourceUrl(p));
  const active = new Map();
  db.exec('CREATE TABLE IF NOT EXISTS book_download_direct (token TEXT PRIMARY KEY, provider TEXT, hash TEXT, format TEXT, state TEXT, error TEXT)');
  db.exec('CREATE TABLE IF NOT EXISTS book_download_aa_wait (token TEXT PRIMARY KEY REFERENCES book_download_direct(token) ON DELETE CASCADE, url TEXT NOT NULL, due INTEGER NOT NULL, attempts INTEGER NOT NULL)');
  const getWait = db.prepare('SELECT url,due,attempts FROM book_download_aa_wait WHERE token=?');
  const clearWait = db.prepare('DELETE FROM book_download_aa_wait WHERE token=?');
  const opts = { timeout:20000, maxRedirects:0, maxContentLength:4*1024*1024 };
  function origin(p) {
    const u = new URL(sourceUrl(p));
    if (u.protocol !== 'https:' || u.username || u.password) throw Error('Configure an HTTPS address for '+names[p]+'.');
    return u.origin;
  }
  async function archivePage(url, params) {
    try {
      const mirror = new URL(url).origin;
      let page = url;
      for (let hop = 0; hop <= 4; hop++) {
        const response = await http.get(page,{ ...opts, params: hop === 0 ? params : undefined, responseType:'text', validateStatus:() => true });
        if (![301,302,303,307,308].includes(response.status)) return { data:response.data, status:response.status, pageUrl:page };
        const location = response.headers?.location;
        if (!location || !URL.canParse(location,page)) throw Error('Anna’s Archive returned an invalid page redirect.');
        const next = new URL(location,page);
        if (next.origin !== mirror || next.username || next.password) throw Error('Anna’s Archive redirected away from the configured HTTPS mirror. Check its current address in Connections.');
        page = next.href;
      }
      throw Error('Anna’s Archive returned too many page redirects.');
    } catch (error) {
      if (['ENOTFOUND','EAI_AGAIN'].includes(error.code)) throw Error('Cannot resolve the Anna’s Archive hostname. Check the mirror address in Connections → Ebook downloads.');
      throw error;
    }
  }
  async function search(provider, book) {
    const anna = provider === 'anna';
    const q = [book.title,book.authors[0]].filter(Boolean).join(' ');
    const base = origin(provider);
    const { data, status = 200 } = anna ? await archivePage(base+'/search',{ q })
      : await http.get(base+'/index.php',{ ...opts, params:{ req:q,res:50 }, responseType:'text' });
    if (anna) checkPage(data,status);
    if (typeof data !== 'string' || /<title>[^<]*(?:just a moment|access denied|captcha|ddos.guard)/i.test(data)) throw Error(names[provider]+' search is unavailable.');
    return parseResults(provider,data,book);
  }
  function dir(token) {
    if (!/^omnibus-book-[a-f0-9-]{36}$/.test(token)) throw Error('Invalid transfer identifier.');
    return path.join(root,token);
  }
  function allowFile(raw,provider) {
    const url = new URL(raw,origin(provider));
    const hosts = value('books_ddl_file_hosts').split(',').map(v => v.trim().toLowerCase()).filter(Boolean);
    if (url.protocol !== 'https:' || url.username || url.password || (url.origin !== origin(provider) && !hosts.includes(url.host))) {
      if (url.protocol === 'https:' && !url.username && !url.password) throw Error(names[provider]+' returned a file on '+url.host+'. Review it in Connections → Ebook downloads → Additional file hosts.');
      throw Error(names[provider]+' returned an invalid file address.');
    }
    return url.href;
  }
  async function download(row) {
    const { provider,hash,token,format } = row;
    const base = origin(provider);
    let raw;
    if (provider === 'anna' && (!value('books_aa_key') || row.state === 'waiting')) {
      const result = await freeLink({ base, hash, previous:getWait.get(token), getPage:archivePage });
      if (result.wait) {
        db.transaction(() => {
          db.prepare('INSERT OR REPLACE INTO book_download_aa_wait (token,url,due,attempts) VALUES (?,?,?,?)')
            .run(token,result.url,now()+result.wait*1000,result.attempts);
          state(token,'waiting');
        })();
        return;
      }
      raw = result.file;
    } else if (provider === 'anna') {
      const response = await http.get(base+'/dyn/api/fast_download.json',{ ...opts,params:{ md5:hash,key:value('books_aa_key') } });
      raw = response.data?.download_url;
    } else {
      const response = await http.get(base+'/ads.php',{ ...opts,params:{ md5:hash }, responseType:'text' });
      raw = String(response.data).match(/href=["']((?:[^"']*\/)?get\.php\?[^"']+)["']/i)?.[1]?.replace(/&amp;/gi,'&');
    }
    if (!raw) throw Error(names[provider]+' did not return a file link.');
    active.set(token,0);
    state(token,'fetching');
    const folder = dir(token);
    await fs.promises.mkdir(folder,{ recursive:true });
    const partial = path.join(folder,'transfer.part'), dest = path.join(folder,'book.'+format);
    let fileUrl = allowFile(raw,provider), bytes = 0;
    const checksum = createHash('md5');
    try {
      for (let redirects=0; redirects<=4; redirects++) {
        const res = await http.get(fileUrl,{ ...opts, timeout:60000, signal:AbortSignal.timeout(10*60000), responseType:'stream', validateStatus:s => s === 200 || [301,302,303,307,308].includes(s) });
        if (res.status !== 200) { res.data.destroy(); fileUrl = allowFile(new URL(res.headers.location,fileUrl).href,provider); continue; }
        if (provider === 'anna' && /text\/html/i.test(res.headers['content-type'] || '')) {
          res.data.destroy();
          throw Error('Anna’s Archive returned a web page instead of an ebook. Check the mirror and retry.');
        }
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
    if (!row) return null;
    const file = path.join(dir(row.token),'book.'+row.format);
    if (fs.existsSync(file)) return { file };
    const waiting = { progress:0, message:'Waiting for Anna’s Archive' };
    if (active.has(row.token)) return active.get(row.token) === 'resolving' ? waiting : { progress:active.get(row.token) };
    if (row.state === 'waiting' && getWait.get(row.token)?.due > now()) return waiting;
    if (row.state === 'failed') return { failed:true, error:row.error };
    if (row.state === 'fetching' || row.state === 'blocked') return { blocked:true, error:row.error || 'Direct download was interrupted. Retry the transfer.' };
    if (active.size < 2) {
      const free = row.provider === 'anna' && (!value('books_aa_key') || row.state === 'waiting');
      active.set(row.token,free ? 'resolving' : 0);
      if (row.state !== 'waiting') state(row.token,'fetching');
      download(row).catch(e => state(row.token,e.badRelease || e.response?.status===404 ? 'failed' : 'blocked',
          e.isAxiosError ? names[row.provider]+' transfer failed. Check the connection and retry.' : e.message))
        .finally(() => active.delete(row.token));
      return free ? waiting : { progress:0 };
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
    clearWait.run(token);
    db.prepare('DELETE FROM book_download_direct WHERE token=?').run(token);
  }
  async function retry(token) {
    if (active.has(token)) throw Error('The direct transfer is already running.');
    await fs.promises.rm(path.join(dir(token),'transfer.part'),{force:true});
    clearWait.run(token);
    state(token,'queued');
  }
  async function reap() {
    // A restart between a successful import (or replacement release) and disk cleanup leaves a private copy.
    const rows = db.prepare(`SELECT token FROM book_download_direct d WHERE NOT EXISTS (
      SELECT 1 FROM book_download_wanted w WHERE w.token=d.token AND w.status IN ('tracking','unconfirmed','importing','import-review','transfer-review')
    )`).all();
    for (const row of rows) await discard(row.token);
  }
  return { get enabled() { return enabled(); }, search, submit, poll, retry, discard, reap, handles:p => Object.hasOwn(names,p) };
}
module.exports = { createDirect, parseResults };
