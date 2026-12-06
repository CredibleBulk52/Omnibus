'use strict';
const axios = require('axios');
const { publicRequestOptions } = require('../urlSafety');
const { freeLink, checkPage } = require('./annaFreeDownload');
const { resolveSetting } = require('./downloadSettings');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { norm, formats } = require('./downloadClients');

const LIMIT = 512 * 1024 * 1024;
const plain = html => html.replace(/<(?:[^>'"]|"[^"]*"|'[^']*')*>/g,' ').replace(/&nbsp;/gi,' ').replace(/&amp;/gi,'&').replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/\s+/g,' ').trim();
const { normalizePerson } = require('./standard');
const names = { libgen:'LibGen', anna:"Anna’s Archive" };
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
  const anchors = [...html.matchAll(/<a\b[^>]*href=["']\/md5\/([a-f0-9]{32})["']/gi)];
  const starts = anchors.filter((match,i) => !i || anchors[i-1][1] !== match[1]);
  const chunks = provider === 'libgen' ? html.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [] :
    starts.map((m,i) => html.slice(m.index,Math.min(starts[i+1]?.index ?? html.length,m.index+16000)));
  for (const chunk of chunks) {
    const hash = chunk.match(/(?:\/md5\/|[?&]md5=)([a-f0-9]{32})/i)?.[1]?.toLowerCase();
    const label = plain(chunk).replace(/<\/?span\b[^>]*>/gi, ' ').replace(/\s+/g, ' ').trim();
    const words = ' ' + norm(label) + ' ';
    const format = formats.find(f => words.includes(' '+f+' '));
    if (!hash || !format || !words.includes(' '+norm(book.title)+' ')) continue;
    const fields = provider === 'libgen'
      ? [...chunk.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(m => plain(m[1]))
      : [...chunk.matchAll(/>([^<>]+)</g)].map(m => plain(m[1]));
    // LibGen often appends badges and an ID in the same cell as the linked title.
    // Read the visible edition link, keeping unrelated links out of the title evidence.
    const editionTitles = provider === 'libgen' ? [...chunk.matchAll(/<a\b((?:[^>'"]|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/a>/gi)]
      .filter(m => /\bhref\s*=\s*["'](?:[^"'?#]*\/)?edition\.php\?id=\d+/i.test(m[1])).map(m => plain(m[2])) : [];
    const expected = new Set([norm(book.title), norm([book.title, book.subtitle].filter(Boolean).join(' '))]);
    const titles = editionTitles.length ? editionTitles : fields;
    const authors = new Set(book.authors.map(a => norm(normalizePerson(a)?.name)).filter(Boolean));
    const matchesTitle = t => {
      if (expected.has(norm(t))) return true;
      const byline = t.match(/:\s*([^:]+)$/);
      return byline && expected.has(norm(t.slice(0,byline.index))) && authors.has(norm(byline[1]));
    };
    const confident = titles.some(matchesTitle) && fields.some(field => !expected.has(norm(field))
      && field.split(/\s*[;|]\s*/).some(person => {
        const credit = normalizePerson(person);
        return credit?.role === 'author' && authors.has(norm(credit.name));
      }));
    items.push({ id:provider+'-'+hash, hash, protocol:provider, format, title:label.slice(0,400), indexer:names[provider],
      listingTitle:titles.find(matchesTitle) || editionTitles[0] || null, titleEvidence:confident ? 'corroborated' : 'ambiguous',
      confident, score:(confident ? 1100 : 90) + (4-formats.indexOf(format))*12, availability:0 });
  }
  return [...new Map(items.map(r => [r.id,r])).values()];
}

function createDirect({ db, getSetting, env = process.env, http = axios, now = Date.now, lookup }) {
  const root = path.resolve(env.BOOKS_DDL_DIR || '/appdata/book-downloads');
  const value = key => resolveSetting(key, getSetting, env).value;
  const sourceUrl = p => value(p === 'anna' ? 'books_aa_url' : 'books_libgen_url');
  const enabled = () => Object.keys(names).filter(p => sourceUrl(p));
  const active = new Map();
  db.exec('CREATE TABLE IF NOT EXISTS book_download_direct (token TEXT PRIMARY KEY, provider TEXT, hash TEXT, format TEXT, state TEXT, error TEXT)');
  db.exec('CREATE TABLE IF NOT EXISTS book_download_aa_wait (token TEXT PRIMARY KEY REFERENCES book_download_direct(token) ON DELETE CASCADE, url TEXT NOT NULL, due INTEGER NOT NULL, attempts INTEGER NOT NULL)');
  const getWait = db.prepare('SELECT url,due,attempts FROM book_download_aa_wait WHERE token=?');
  const clearWait = db.prepare('DELETE FROM book_download_aa_wait WHERE token=?');
  db.exec('CREATE TABLE IF NOT EXISTS book_download_aa_retry (token TEXT PRIMARY KEY, retries INTEGER NOT NULL, due INTEGER NOT NULL)');
  const getRetry = db.prepare('SELECT r.retries,r.due,d.error AS reason FROM book_download_aa_retry r JOIN book_download_direct d USING(token) WHERE r.token=?');
  const clearRetry = db.prepare('DELETE FROM book_download_aa_retry WHERE token=?');
  const opts = { timeout:20000, maxRedirects:0, maxContentLength:4*1024*1024 };
  function origin(p) {
    const u = new URL(sourceUrl(p));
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
      if (![429, 503].includes(error.response?.status)) throw error;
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
  let memberSession;
  async function login(base, key) {
    let response;
    try {
      response = await http.post(base+'/account/', new URLSearchParams({key}).toString(), {
        ...opts, headers:{'Content-Type':'application/x-www-form-urlencoded'}, responseType:'text', validateStatus:() => true
      });
    } catch {
      throw Error('Could not reach Anna’s Archive for member sign-in.');
    }
    if (![301,302,303,307,308].includes(response.status)) checkPage(response.data,response.status);
    const cookies = [].concat(response.headers?.['set-cookie'] || []);
    const account = cookies.map(header => header.split(';')[0].trim())
      .find(pair => /^aa_account_id2=[^;\s]+$/.test(pair));
    if (!account) throw Error('Anna’s Archive did not issue a member session. Check the account key and mirror in Connections.');
    return account;
  }

  function searchSession(base, key) {
    const id = createHash('sha256').update(base+'\n'+key).digest('hex');
    if (!memberSession || memberSession.id !== id || memberSession.until <= now()) {
      const entry = { id, until:now()+3600000, cookie:login(base,key) };
      memberSession = entry;
      entry.cookie.catch(() => { if (memberSession === entry) entry.until = now()+60000; });
    }
    return memberSession;
  }

  async function archivePage(url, params, cookie) {
    try {
      const mirror = new URL(url).origin;
      let page = url;
      for (let hop = 0; hop <= 4; hop++) {
        const response = await http.get(page,{ ...opts, ...(cookie ? {headers:{Cookie:cookie}} : {}), params: hop === 0 ? params : undefined, responseType:'text', validateStatus:() => true });
        if ([429,503].includes(response.status) && response.headers?.['retry-after']) {
          checkTemporaryPage(response);
        }
        if (![301,302,303,307,308].includes(response.status)) return { data:response.data, status:response.status, pageUrl:page };
        const location = response.headers?.location;
        if (!location || !URL.canParse(location,page)) throw Error('Anna’s Archive returned an invalid page redirect.');
        const next = new URL(location,page);
        if (next.origin !== mirror || next.username || next.password) throw Error('Anna’s Archive redirected away from the configured HTTPS mirror. Check its current address in Connections.');
        page = next.href;
      }
      throw Error('Anna’s Archive returned too many page redirects.');
    } catch (error) {
      if (['ENOTFOUND','EAI_AGAIN'].includes(error.code)) throw Object.assign(Error('Cannot resolve the Anna’s Archive hostname. Check the mirror address in Connections → Ebook downloads.'),{code:error.code});
      throw error;
    }
  }
  function checkTemporaryPage(response) {
    try { checkPage(response.data,response.status); }
    catch (error) {
      error.retryAt = retryAfter(response.headers['retry-after'],now());
      throw error;
    }
  }
  async function search(provider, book, query = null) {
    if (!enabled().includes(provider)) throw Error('Unknown ebook download source.');
    const anna = provider === 'anna';
    const q = query || [book.title,book.authors[0]].filter(Boolean).join(' ');
    const base = origin(provider);
    const key = anna && value('books_aa_key');
    const session = key && searchSession(base,key);
    const { data, status = 200 } = anna ? await archivePage(base+'/search',{ q },session ? await session.cookie : undefined)
      : await libgenGet(base+'/index.php',{ ...opts, params:{ req:q,res:50 }, responseType:'text' }, 'search');
    if (anna) {
      try { checkPage(data,status); }
      catch (error) {
        if (session && memberSession === session && status === 401) memberSession = null;
        throw error;
      }
    }
    if (typeof data !== 'string' || /<title>[^<]*(?:just a moment|access denied|captcha|ddos.guard)/i.test(data)) throw Error(names[provider]+' search is unavailable.');
    return parseResults(provider,data,book).map(row => ({ ...row, listingUrl: anna
      ? archiveRecord(row.id) : base+'/ads.php?md5='+row.hash }));
  }
  function dir(token) {
    if (!/^omnibus-book-[a-f0-9-]{36}$/.test(token)) throw Error('Invalid transfer identifier.');
    return path.join(root,token);
  }
  function archiveSearch(book) {
    if (!enabled().includes('anna')) return null;
    const url = new URL('/search', origin('anna'));
    url.searchParams.set('q', [book.title, book.authors[0]].filter(Boolean).join(' '));
    return url.href;
  }
  function archiveRecord(releaseId) {
    const hash = /^anna-([a-f0-9]{32})$/.exec(releaseId)?.[1];
    return hash && enabled().includes('anna') ? origin('anna')+'/md5/'+hash : null;
  }
  function browserRelease(book, record, format) {
    if (!enabled().includes('anna') || !formats.includes(format) || !URL.canParse(record)) throw Error('Choose an ebook format and enter the Anna’s Archive record URL.');
    const url = new URL(record);
    const hash = url.pathname.match(/^\/md5\/([a-f0-9]{32})\/?$/i)?.[1]?.toLowerCase();
    if (!hash || url.origin !== origin('anna') || url.username || url.password) throw Error('Use the /md5/ record from your configured Anna’s Archive mirror.');
    return { id:'anna-'+hash, protocol:'anna', title:book.title, hash, format };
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
      clearWait.run(row.token);
      clearRetry.run(row.token);
    } finally {
      if (!input.destroyed) input.destroy();
    }
  }
  async function attach(token, input, size) {
    const row = db.prepare("SELECT * FROM book_download_direct WHERE token=? AND provider='anna' AND state IN ('blocked','failed')").get(token);
    if (!row || active.has(token)) throw Error('Refresh the queue before attaching a file.');
    active.set(token,{phase:'downloading',bytes:0,total:size || null});
    try {
      await fs.promises.rm(path.join(dir(token),'transfer.part'),{force:true});
      await saveFile(row,input,size);
    } finally { active.delete(token); }
  }
  async function download(row) {
    const { provider,hash,token } = row;
    const base = origin(provider);
    const memberKey = provider === 'anna' && value('books_aa_key');
    if (memberKey) {
      for (let partner = 0; partner < 6; partner++) {
        // The account credential goes only to the explicitly configured origin.
        // Never include the request, response body, or signed URL in a queue message.
        const response = await http.get(base + '/dyn/api/fast_download.json', {
          ...opts, params:{md5:hash, key:memberKey, ...(partner ? {domain_index:partner} : {})}, responseType:'json', validateStatus:() => true,
        }).catch(error => { throw Object.assign(Error('Could not reach the Anna’s Archive member API.'), {code:error.code}); });
        const status = response.status;
        const detail = String(response.data?.error || '');
        if (/quota|limit|too_many/i.test(detail) || status === 429)
          throw Error('Anna’s Archive member download allowance or rate limit reached. Retry after the allowance resets.');
        if (/key|member|auth/i.test(detail) || [401,403].includes(status))
          throw Error('Anna’s Archive declined member access. Check the key, membership, and mirror in Connections.');
        if (status >= 500) throw Object.assign(Error('Anna’s Archive member API is temporarily unavailable.'), {
          statusCode:status, retryAt:retryAfter(response.headers?.['retry-after'], now()),
        });
        const link = response.data?.download_url;
        if (status === 404 || /invalid md5|not found|no fast downloads/i.test(detail))
          throw Object.assign(Error('AA has no member download for this edition.'), {badRelease:true});
        if (status !== 200 || detail || typeof link !== 'string' || !URL.canParse(link) || new URL(link).protocol !== 'https:')
          throw Error('Anna’s Archive did not issue a member download link for this record. Check the mirror or choose another release.');
        state(token,'fetching');
        try {
          await fetchFile(row,link,base);
          return;
        } catch (error) {
          const status = error.response?.status;
          const partnerFailure = error.dnsCode || [403,404,502,503,504].includes(status)
            || (!status && transient(error));
          if (!partnerFailure || partner === 5) throw error;
        }
      }
    }
    const tried = new Set();
    let lastError;
    do {
      let links;
      if (provider === 'anna') {
        let result;
        try { result = await freeLink({ base, hash, previous:getWait.get(token), getPage:archivePage, tried }); }
        catch (error) { throw error.message.includes('no available free partner') && lastError ? lastError : error; }
        if (result.wait) {
          db.transaction(() => {
            db.prepare('INSERT OR REPLACE INTO book_download_aa_wait (token,url,due,attempts) VALUES (?,?,?,?)')
              .run(token,result.url,now()+result.wait*1000,result.attempts);
            state(token,'waiting');
          })();
          return;
        }
        links = result.files;
        tried.add(result.partner);
      } else {
        const response = await libgenGet(base+'/ads.php',{ ...opts,params:{ md5:hash }, responseType:'text' }, 'release page');
        links = [...String(response.data).matchAll(/href=["']((?:[^"']*\/)?get\.php\?[^"']+)["']/gi)].map(m => m[1].replace(/&amp;/gi,'&'));
      }
      if (!links?.length) throw Error(names[provider]+' did not return a file link.');
      state(token,'fetching');
      for (const raw of [...new Set(links)].slice(0,8)) {
        for (let attempt = 0; attempt < 2; attempt++) {
          active.set(token,{phase:'connecting'});
          try { await fetchFile(row,raw,base); return; }
          catch (error) {
            if (error.sourcePaused || error.libgenFailure) throw error;
            lastError = error;
            if (provider === 'anna' && (error.response?.status === 429 || error.response?.headers?.['retry-after'])) throw error;
            if (!transient(error) || attempt === 1 || (provider === 'anna' && error.code !== 'ERANGE')) break;
            await new Promise(resolve => setTimeout(resolve,350));
          }
        }
      }
    } while (provider === 'anna' && tried.size < 5);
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
      const get = row.provider === 'libgen' ? libgenGet : (address, options) => http.get(address, options);
      const res = await get(url.href,{ ...opts, ...network, maxContentLength:LIMIT, timeout:60000, signal:AbortSignal.timeout(10*60000),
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
      await saveFile(row,res.data,total,start);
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
    const wait = getWait.get(token);
    if (wait?.due > now()) return {...stats,phase:'waiting',until:wait.due};
    return null;
  }
  function report(info) {
    const messages = {resolving:'Finding an archive partner', connecting:'Connecting to file server', downloading:'Downloading',
      verifying:'Verifying file checksum', waiting:'Waiting for Anna’s Archive', retrying:'Waiting to retry Anna’s Archive'};
    const progress = info.total > 0 ? Math.min(99,Math.floor(info.bytes*100/info.total)) : 0;
    return {progress,message:messages[info.phase]};
  }
  function scheduleRetry(row,error) {
    if (!error.libgenFailure && (row.provider !== 'anna' || !transient(error))) return false;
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
    if (!row) return job.protocol === 'anna' ? {failed:true,error:'Anna’s Archive transfer record is missing.'} : null;
    const file = path.join(dir(row.token),'book.'+row.format);
    if (fs.existsSync(file)) return { file };
    if (row.provider === 'anna' && !enabled().includes('anna')) return {failed:true,error:'Anna’s Archive is disabled.'};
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
      const free = row.provider === 'anna';
      const starting = {phase:free ? 'resolving' : 'connecting'};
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
    clearWait.run(token);
    clearRetry.run(token);
    db.prepare('DELETE FROM book_download_direct WHERE token=?').run(token);
  }
  async function retry(token) {
    if (active.has(token)) throw Error('The direct transfer is already running.');
    clearWait.run(token);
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
  return { get memberDownloads() { return !!(sourceUrl('anna') && value('books_aa_key')); }, get enabled() { return enabled(); }, snapshot, archiveSearch, archiveRecord, browserRelease, attach, search, submit, poll, retry, discard, reap, handles:p => Object.hasOwn(names,p) };
}
module.exports = { createDirect, parseResults };
