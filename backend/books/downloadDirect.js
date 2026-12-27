'use strict';
const axios = require('axios');
const { publicRequestOptions } = require('../urlSafety');
const { resolveSetting } = require('./downloadSettings');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { norm, formats } = require('./downloadClients');

const LIMIT = 512 * 1024 * 1024;
const plain = html => html.replace(/<(?:[^>'"]|"[^"]*"|'[^']*')*>/g,' ').replace(/&nbsp;/gi,' ').replace(/&amp;/gi,'&').replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/\s+/g,' ').trim();
const { normalizePerson, isbnsInText } = require('./standard');
const names = { libgen:'LibGen' };
const retryDelays = [15000, 60000, 180000];
const retryableNetwork = new Set(['ECONNRESET','ECONNABORTED','ETIMEDOUT','ERR_STREAM_PREMATURE_CLOSE','ERR_CANCELED','EAI_AGAIN','ENOTFOUND','ECONNREFUSED','ENETUNREACH','ERANGE']);
function transient(error) {
  return retryableNetwork.has(error.code) || error.message === 'aborted' || [408,429,500,502,503,504].includes(error.statusCode ?? error.response?.status);
}
function retryAfter(header, time) {
  if (!header) return 0;
  const seconds = Number(header);
  const epoch = Number.isFinite(seconds) ? time + Math.max(0,seconds)*1000 : Date.parse(header);
  return Number.isFinite(epoch) ? epoch : 0;
}

function parseResults(provider, html, book) {
  const items = [];
  const verifiedIsbns = new Set(book.isbns || []);
  const subtitled = [];
  const authors = new Set(book.authors.map(a => norm(normalizePerson(a)?.name)).filter(Boolean));
  function matchesAuthor(name) {
    if (authors.has(name)) return true;
    const parts = name.split(' ');
    return parts.length === 3 && parts.every(p => /^\p{L}+$/u.test(p))
      && parts[1].length === 1 && parts[0].length > 1 && parts[2].length > 1
      && authors.has(parts[0]+' '+parts[2]);
  }
  const chunks = html.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [];
  for (const chunk of chunks) {
    const hash = chunk.match(/(?:\/md5\/|[?&]md5=)([a-f0-9]{32})/i)?.[1]?.toLowerCase();
    const label = plain(chunk).replace(/<\/?span\b[^>]*>/gi, ' ').replace(/\s+/g, ' ').trim();
    const words = ' ' + norm(label) + ' ';
    const format = formats.find(f => words.includes(' '+f+' '));
    if (!hash || !format || !words.includes(' '+norm(book.title)+' ')) continue;
    const fields = [...chunk.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(m => plain(m[1]));
    // LibGen often appends badges and an ID in the same cell as the linked title.
    // Read the visible edition link, keeping unrelated links out of the title evidence.
    const editionTitles = [...chunk.matchAll(/<a\b((?:[^>'"]|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/a>/gi)]
      .filter(m => /\bhref\s*=\s*["'](?:[^"'?#]*\/)?edition\.php\?id=\d+/i.test(m[1])).map(m => plain(m[2]));
    const expected = new Set([norm(book.title), norm([book.title, book.subtitle].filter(Boolean).join(' '))]);
    const titles = editionTitles.length ? editionTitles : fields;
    const matchesTitle = t => {
      if (expected.has(norm(t))) return true;
      const byline = t.match(/:\s*([^:]+)$/);
      return byline && expected.has(norm(t.slice(0,byline.index))) && authors.has(norm(byline[1]));
    };
    const authorMatches = fields.some(field => !expected.has(norm(field))
      && field.split(/\s*[;|]\s*/).some(person => {
        const credit = normalizePerson(person);
        return credit?.role === 'author' && matchesAuthor(norm(credit.name));
      }));
    const confident = titles.some(matchesTitle) && authorMatches;
    const isbns = isbnsInText(label);
    if (confident) for (const isbn of isbns) verifiedIsbns.add(isbn);
    items.push({ id:provider+'-'+hash, hash, protocol:provider, format, title:label.slice(0,400), indexer:names[provider],
      listingTitle:titles.find(matchesTitle) || editionTitles[0] || null, titleEvidence:confident ? 'corroborated' : 'ambiguous',
      confident, score:(confident ? 1100 : 90) + (4-formats.indexOf(format))*12, availability:0 });
    const title = editionTitles[0];
    if (!confident && authorMatches && !book.subtitle && title?.includes(':')
        && norm(title.split(':')[0]) === norm(book.title)) {
      subtitled.push({row:items.at(-1),isbns});
    }
  }
  // Only exact listings seed the ISBN set, regardless of the order of the results.
  for (const {row,isbns} of subtitled) {
    if (!isbns.some(isbn => verifiedIsbns.has(isbn))) continue;
    row.confident = true;
    row.titleEvidence = 'corroborated';
    row.score += 1100 - 90;
    row.why = ['title, author and edition ISBN match'];
  }
  return [...new Map(items.map(r => [r.id,r])).values()];
}

function createDirect({ db, getSetting, env = process.env, http = axios, now = Date.now, lookup }) {
  const root = path.resolve(env.BOOKS_DDL_DIR || '/appdata/book-downloads');
  const value = key => resolveSetting(key, getSetting, env).value;
  const sourceUrl = () => value('books_libgen_url');
  const enabled = () => sourceUrl() ? ['libgen'] : [];
  const active = new Map();
  db.exec('CREATE TABLE IF NOT EXISTS book_download_direct (token TEXT PRIMARY KEY, provider TEXT, hash TEXT, format TEXT, state TEXT, error TEXT)');
  db.exec('CREATE TABLE IF NOT EXISTS book_download_aa_retry (token TEXT PRIMARY KEY, retries INTEGER NOT NULL, due INTEGER NOT NULL)');
  const getRetry = db.prepare('SELECT r.retries,r.due,d.error AS reason FROM book_download_aa_retry r JOIN book_download_direct d USING(token) WHERE r.token=?');
  const clearRetry = db.prepare('DELETE FROM book_download_aa_retry WHERE token=?');
  const opts = { timeout:20000, maxRedirects:0, maxContentLength:4*1024*1024 };
  function origin(p) {
    const u = new URL(sourceUrl());
    if (u.protocol !== 'https:' || u.username || u.password) throw Error('Configure an HTTPS address for '+names[p]+'.');
    return u.origin;
  }
  // A busy file host pauses all LibGen work for this source, including searches.
  // Persist the deadline so restarting the worker cannot shorten Retry-After.
  db.exec('CREATE TABLE IF NOT EXISTS book_download_source_pause (source TEXT PRIMARY KEY, due INTEGER NOT NULL, failures INTEGER NOT NULL)');
  const sourcePause = db.prepare('SELECT due, failures FROM book_download_source_pause WHERE source=?');
  const setPause = db.prepare('INSERT OR REPLACE INTO book_download_source_pause VALUES (?,?,?)');
  const libgenKey = () => origin('libgen');
  function pausedUntil() {
    const due = sourcePause.get(libgenKey())?.due || 0;
    return due > now() ? due : 0;
  }
  const pauseMessage = due => 'LibGen is temporarily unavailable. Next attempt after ' + new Date(due).toISOString() + '.';
  async function libgenGet(url, options, stage = 'file transfer') {
    const key = libgenKey();
    const due = pausedUntil();
    if (due) throw Object.assign(Error(pauseMessage(due)), { sourcePaused: true });
    try {
      return await http.get(url, options);
    } catch (error) {
      if (error.response?.status === 500) {
        error.response.data?.destroy?.();
        error.libgenFailure = 'LibGen ' + stage + ' at ' + new URL(url).hostname + ' returned HTTP 500.';
        throw error;
      }
      if (![429, 503].includes(error.response?.status)) {
        if (transient(error)) {
          const reason = error.response ? 'returned HTTP ' + error.response.status
            : ['ETIMEDOUT','ECONNABORTED'].includes(error.code) ? 'timed out'
            : 'connection failed (' + (error.code || 'interrupted') + ')';
          error.libgenFailure = 'LibGen ' + stage + ' at ' + new URL(url).hostname + ' ' + reason + '.';
          if (stage === 'search') error.message = error.libgenFailure;
        }
        throw error;
      }
      error.response.data?.destroy?.();
      const prior = sourcePause.get(key);
      const time = now();
      const failures = prior && time - prior.due < 3600000 ? Math.min(prior.failures + 1, 4) : 1;
      const deadline = Math.max(prior?.due || 0, time + 300000 * 2 ** (failures - 1),
        retryAfter(error.response.headers?.['retry-after'], time));
      setPause.run(key, deadline, failures);
      throw Object.assign(Error(pauseMessage(deadline)), { sourcePaused: true });
    }
  }
  async function search(provider, book, query = null) {
    if (!enabled().includes(provider)) throw Error('Unknown ebook download source.');
    const q = query || [book.title,book.authors[0]].filter(Boolean).join(' ');
    const base = origin(provider);
    const { data } = await libgenGet(base+'/index.php',{ ...opts, params:{ req:q,res:50 }, responseType:'text' }, 'search');
    if (typeof data !== 'string' || /<title>[^<]*(?:just a moment|access denied|captcha|ddos.guard)/i.test(data)) throw Error(names[provider]+' search is unavailable.');
    return parseResults(provider,data,book).map(row => ({ ...row, listingUrl:base+'/ads.php?md5='+row.hash }));
  }
  function dir(token) {
    if (!/^omnibus-book-[a-f0-9-]{36}$/.test(token)) throw Error('Invalid transfer identifier.');
    return path.join(root,token);
  }
  async function saveFile(row, input, size, offset = 0) {
    const folder = dir(row.token);
    const partial = path.join(folder,'transfer.part');
    let bytes = offset;
    const meter = new Transform({ transform(chunk, encoding, done) {
      bytes += chunk.length;
      if (bytes > LIMIT) return done(Error('The release exceeds the ebook size limit.'));
      active.set(row.token,{phase:'downloading',bytes,total:size > 0 ? size : null});
      done(null,chunk);
    }});
    try {
      if (size > LIMIT) throw Error('The release exceeds the ebook size limit.');
      await fs.promises.mkdir(folder,{recursive:true});
      await pipeline(input,meter,fs.createWriteStream(partial,{flags:offset ? 'a' : 'w'}));
      if (size > 0 && bytes !== size) throw Object.assign(Error('Incomplete file body.'), {code:'ERR_STREAM_PREMATURE_CLOSE'});
      active.set(row.token,{phase:'verifying',bytes,total:bytes});
      const checksum = createHash('md5');
      for await (const chunk of fs.createReadStream(partial)) checksum.update(chunk);
      if (checksum.digest('hex') !== row.hash) {
        await fs.promises.rm(partial,{force:true});
        throw Object.assign(Error('File checksum differs from the selected release.'),offset ? {code:'ERANGE'} : {badRelease:true});
      }
      await fs.promises.rename(partial,path.join(folder,'book.'+row.format));
      state(row.token,'done');
      clearRetry.run(row.token);
    } finally {
      if (!input.destroyed) input.destroy();
    }
  }
  async function download(row) {
    const { provider,hash,token } = row;
    const base = origin(provider);
    let lastError;
    const response = await libgenGet(base+'/ads.php',{ ...opts,timeout:45000,params:{ md5:hash }, responseType:'text' }, 'release page');
    const links = [...String(response.data).matchAll(/href=["']((?:[^"']*\/)?get\.php\?[^"']+)["']/gi)].map(m => m[1].replace(/&amp;/gi,'&'));
    if (!links?.length) throw Error(names[provider]+' did not return a file link.');
    state(token,'fetching');
    for (const raw of [...new Set(links)].slice(0,8)) {
      for (let attempt = 0; attempt < 2; attempt++) {
        active.set(token,{phase:'connecting'});
        try { await fetchFile(row,raw,base); return; }
        catch (error) {
          if (error.sourcePaused || error.response?.status === 500) throw error;
          lastError = error;
          if (!transient(error) || attempt === 1) break;
          await new Promise(resolve => setTimeout(resolve,350));
        }
      }
    }
    throw lastError;
  }
  async function fetchFile(row, raw, base) {
    const partial = path.join(dir(row.token),'transfer.part');
    const offset = await fs.promises.stat(partial).then(stat => stat.size, error => {
      if (error.code !== 'ENOENT') throw error;
      return 0;
    });
    let url = new URL(raw,base);
    for (let hop = 0; hop <= 4; hop++) {
      if (url.protocol !== 'https:' || url.username || url.password) throw Error('The source returned an invalid HTTPS file address.');
      const network = url.origin === base ? {} : await publicRequestOptions(url,lookup);
      const res = await libgenGet(url.href,{ ...opts, ...network, maxContentLength:LIMIT, timeout:60000, signal:AbortSignal.timeout(10*60000),
        headers:{ 'Accept-Encoding':'identity', ...(offset ? {Range:'bytes='+offset+'-'} : {}) }, decompress:false,
        responseType:'stream', validateStatus:s => [200,206,301,302,303,307,308,416].includes(s) });
      if (res.status === 416 || res.status === 206) {
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers['content-range'] || '');
        if (!range || +range[1] !== offset || +range[2] < offset || +range[2] !== +range[3]-1) {
          res.data.destroy();
          await fs.promises.rm(partial,{force:true});
          throw Object.assign(Error('Server could not resume this file.'),{code:'ERANGE'});
        }
      }
      if (res.status !== 200 && res.status !== 206) {
        res.data.destroy();
        if (!res.headers.location) throw Error('The source returned a redirect without a destination.');
        url = new URL(res.headers.location,url);
        continue;
      }
      if (/text\/html/i.test(res.headers['content-type'] || '')) {
        res.data.destroy();
        throw Error(names[row.provider]+' returned a web page instead of an ebook.');
      }
      const start = res.status === 206 ? offset : 0;
      const total = res.status === 206 ? Number(res.headers['content-range'].split('/')[1]) : Number(res.headers['content-length']);
      try {
        await saveFile(row,res.data,total,start);
      } catch (error) {
        if (transient(error) && error.code !== 'ERANGE') {
          error.libgenFailure = 'LibGen file stream at ' + url.hostname + ' was interrupted (' + (error.code || 'aborted') + ').';
        }
        throw error;
      }
      return;
    }
    throw Error('Too many file redirects.');
  }
  const state = (token,status,error=null) => db.prepare('UPDATE book_download_direct SET state=?,error=? WHERE token=?').run(status,error,token);
  function snapshot(token) {
    const retry = getRetry.get(token);
    const stats = {retry:retry?.retries || 0, maxRetries:retryDelays.length};
    if (active.has(token)) return {...stats,...active.get(token)};
    if (retry?.due > now()) return {...stats,phase:'retrying',until:retry.due,reason:retry.reason};
    return null;
  }
  function report(info) {
    const messages = {resolving:'Opening LibGen release page', connecting:'Connecting to file server', downloading:'Downloading', verifying:'Verifying file checksum'};
    const progress = info.total > 0 ? Math.min(99,Math.floor(info.bytes*100/info.total)) : 0;
    return {progress,message:messages[info.phase]};
  }
  function scheduleRetry(row,error) {
    if (!error.libgenFailure) return false;
    const retries = getRetry.get(row.token)?.retries || 0;
    if (retries >= retryDelays.length) return false;
    const due = Math.max(now()+retryDelays[retries],error.retryAt || retryAfter(error.response?.headers?.['retry-after'],now()));
    db.transaction(() => {
      db.prepare('INSERT OR REPLACE INTO book_download_aa_retry VALUES (?,?,?)').run(row.token,retries+1,due);
      const status = error.statusCode ?? error.response?.status;
      state(row.token,'retrying',error.libgenFailure || (status ? 'Server returned HTTP '+status : 'Connection interrupted'));
    })();
    return true;
  }
  let libgenActive = false;
  async function poll(job) {
    const row = db.prepare('SELECT * FROM book_download_direct WHERE token=?').get(job.token);
    if (!row) return job.protocol === 'anna' ? {failed:true,error:'Retired transfer record is missing.'} : null;
    const file = path.join(dir(row.token),'book.'+row.format);
    if (fs.existsSync(file)) return { file };
    if (row.provider !== 'libgen') return {failed:true,error:'This source was retired.'};
    if (active.has(row.token)) return report(active.get(row.token));
    if (row.state === 'failed') return { failed:true, error:row.error };
    if (row.state === 'blocked') return { blocked:true, error:row.error || 'Retry the direct transfer.' };
    if (row.provider === 'libgen') {
      if (!enabled().includes('libgen')) return { blocked:true, error:'LibGen is disabled.' };
      const due = pausedUntil();
      if (due) return { progress:0, message:pauseMessage(due) };
      if (libgenActive) return { progress:0, message:'Waiting for the current LibGen transfer' };
    }
    const pending = snapshot(row.token);
    if (pending) {
      if (row.provider === 'libgen' && pending.phase === 'retrying') return {progress:0,
        message:pending.reason + ' Retry ' + pending.retry + ' of ' + pending.maxRetries + ' after ' + new Date(pending.until).toISOString() + '.'};
      return report(pending);
    }
    if (active.size < 2) {
      const starting = {phase:'resolving'};
      active.set(row.token,starting);
      if (row.state !== 'waiting') state(row.token,'fetching');
      if (row.provider === 'libgen') libgenActive = true;
      download(row).catch(e => {
        if (e.sourcePaused) { state(row.token,'queued'); return; }
        if (scheduleRetry(row,e)) return;
        if (e.libgenFailure) {
          state(row.token,'blocked',e.libgenFailure + ' Three automatic retries finished. Retry later or choose another release.');
          return;
        }
        let message = e.message;
        if (['ECONNRESET','ECONNABORTED','ETIMEDOUT','ERR_STREAM_PREMATURE_CLOSE','ERR_CANCELED'].includes(e.code) || message === 'aborted') {
          message = names[row.provider]+' transfer was interrupted before the file finished. Retry transfer or choose another release.';
        } else if (e.isAxiosError) {
          const status = e.response?.status;
          message = names[row.provider]+(status ? ' returned HTTP '+status+'.' : ' could not reach the download server.')+' Check the connection or choose another release.';
        }
        state(row.token,e.badRelease || e.response?.status===404 ? 'failed' : 'blocked',message);
      })
        .finally(() => {
          active.delete(row.token);
          if (row.provider === 'libgen') libgenActive = false;
        });
      return report(starting);
    }
    return { progress:0, message:'Waiting for a direct download slot' };
  }
  function submit(release,token) {
    if (!enabled().includes(release.protocol) || !formats.includes(release.format) || !/^[a-f0-9]{32}$/.test(release.hash)) throw Error('Invalid direct release.');
    db.prepare('INSERT OR IGNORE INTO book_download_direct VALUES (?,?,?,?,?,?)').run(token,release.protocol,release.hash,release.format,'queued',null);
    return token;
  }
  async function discard(token) {
    if (!token || active.has(token) || !db.prepare('SELECT 1 FROM book_download_direct WHERE token=?').get(token)) return;
    await fs.promises.rm(dir(token),{recursive:true,force:true});
    clearRetry.run(token);
    db.prepare('DELETE FROM book_download_direct WHERE token=?').run(token);
  }
  async function retry(token) {
    if (active.has(token)) throw Error('The direct transfer is already running.');
    clearRetry.run(token);
    state(token,'queued');
  }
  async function reap() {
    // A restart between a successful import (or replacement release) and disk cleanup leaves a private copy.
    const rows = db.prepare(`SELECT token FROM book_download_direct d WHERE NOT EXISTS (
      SELECT 1 FROM book_download_wanted w WHERE w.token=d.token AND w.status IN ('tracking','unconfirmed','importing','import-review','transfer-review')
    )`).all();
    for (const row of rows) await discard(row.token);
  }
  return { get enabled() { return enabled(); }, snapshot, search, submit, poll, retry, discard, reap, handles:p => p === 'libgen' || p === 'anna' };
}
module.exports = { createDirect, parseResults };
