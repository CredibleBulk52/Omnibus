'use strict';
const axios = require('axios');
const { bookMapping } = require('./downloadSettings');
const { listingUrl } = require('./releaseListing');
const { packLabel } = require('./releasePack');
const { createHash } = require('crypto');
const { isbnsInText } = require('./standard');
const { rankAudioReleases } = require('./audioReleases');

const formats = ['epub', 'azw3', 'mobi', 'pdf'];
// qBittorrent states: downloading (a torrent that should be moving) and stopped at its seeding limit (v4 "paused", v5 "stopped").
const ACTIVE = new Set(['downloading', 'stalledDL', 'metaDL', 'forcedDL', 'forcedMetaDL']);
const SEEDED = new Set(['pausedUP', 'stoppedUP']);
const norm = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const phrase = (text, term) => term && (' ' + text + ' ').includes(' ' + term + ' ');

// What a release name may carry besides the title and the author without being another book (2026-12-01; a release
// with anything else is offered in Releases for a person to pick). The import still checks the file itself.
const EXTRA = new Set(('epub azw3 azw mobi pdf kepub kfx ebook ebooks e book retail scan scanned ocr ocred english eng en multi french german ' +
  'spanish italian portuguese dutch russian japanese chinese by illustrated illus illustrations edition ed revised expanded updated ' +
  'anniversary special deluxe collector collectors s unabridged complete annotated true proper repack hq hd v1 v2 v3 v4 v5 v6 vol volume ' +
  'part book books novel series a an the of and').split(' '));
const MIN_SIZE = 20 * 1024, MAX_SIZE = 512 * 1024 * 1024;   // smaller is a placeholder or a fake; larger is not one ebook
// A torrent is picked without a person only with this many seeders reported by its indexer (user, 2026-12-02); fewer,
// or no count, waits in Releases for a pick.
const MIN_SEEDERS = 5;
const LABEL = { epub: 'EPUB', azw3: 'AZW3', mobi: 'MOBI', pdf: 'PDF' };
const tokens = text => norm(text).split(' ').filter(Boolean);

// → releases, best first, each with why (what speaks for it) and doubts (why it is not picked on its own).
// Is the title named only as a series label (2026-12-06, user: "Jeff VanderMeer - [Ambergris 01] - City of Saints and
// Madmen" was picked for the book "Ambergris")? Only in brackets, or only as "Title 01 - another title". → true or false.
function onlySeriesLabel(title, wanted, brackets = /\[[^\]]*\]|\{[^}]*\}/g) {
  const outside = ' ' + norm(String(title || '').replace(brackets, ' ')) + ' ', at = ' ' + wanted + ' ';
  if (!wanted || !outside.includes(at)) return true;
  for (let i = outside.indexOf(at); i >= 0; i = outside.indexOf(at, i + 1)) {
    const after = outside.slice(i + at.length).trim().split(' ');
    if (!(/^\d{1,3}$/.test(after[0]) && after.length > 1 && after[1])) return false;   // named as the title somewhere
  }
  return true;
}

function rankReleases(book, results, { loose = false } = {}) {
  const found = new Map();
  const wanted = norm(book.title);
  const allowed = new Set([...tokens(book.subtitle), ...(book.series || []).flatMap(tokens)]);
  for (const hit of results) {
    const protocol = hit.protocol;
    const url = hit.magnetUrl || hit.downloadUrl;
    if (!['usenet', 'torrent'].includes(protocol) || !url || !/^(https?:\/\/|magnet:\?)/i.test(url)) continue;
    const title = String(hit.title || '');
    const words = norm(title);
    if (/\b(audio\s?books?|mp3|m4b|cbz|cbr)\b/.test(words)) continue;
    const format = formats.find(f => phrase(words, f));
    const isbn = book.isbns.length > 0 && isbnsInText(title).some(n => book.isbns.includes(n));
    const titled = isbn || phrase(words, wanted);
    if (!titled && !loose) continue;
    // Keep initials as evidence when the catalog credits an author by initials.
    // A title containing the author's surname cannot supply that surname a second time.
    const credit = (' ' + words + ' ').replace(' ' + wanted + ' ', ' ').trim();
    const have = new Set(credit.split(' '));
    const author = book.authors.map(tokens).find(parts => {
      const names = parts.filter(w => w.length > 1);
      if (!names.length || !names.every(w => have.has(w))) return false;
      return names.length > 1 || parts.length === 1 || phrase(credit, parts.join(' '))
        || phrase(credit, [parts.at(-1), ...parts.slice(0, -1)].join(' '));
    });
    // What is left once the title, the author, a release group ("-eBook", "[GROUP]") and the allowed words are taken out.
    const unbracketed = title.replace(/\[[^\]]*\]|\{[^}]*\}/g, ' ');
    const grouped = norm(unbracketed.replace(/(?<=\S)-[A-Za-z0-9]+$/, ' '));   // not when the title itself ends that way ("Spider-Man")
    const bare = phrase(grouped, wanted) ? grouped : norm(unbracketed);
    let rest = (' ' + bare + ' ').replace(' ' + wanted + ' ', ' ')
      .replace(/\b\d{1,3}(?:st|nd|rd|th)(?= anniversary edition\b)/g, ' ').split(' ').filter(Boolean);
    if (author) rest = rest.filter(w => !author.includes(w));
    const unknown = rest.filter(w => !EXTRA.has(w) && !allowed.has(w) && !/^\d{1,4}$/.test(w));
    const size = Number(hit.size) || 0;
    const doubts = [];
    const multiBook = packLabel(title, book);
    const seriesOnly = titled && !isbn && onlySeriesLabel(title, wanted);
    if (multiBook) doubts.push('possible multi-book release');
    if (!format) doubts.push('format not named');
    if (!isbn && !author) doubts.push('author not named');
    if (!isbn && unknown.length) doubts.push('other words: ' + unknown.slice(0, 4).join(' '));
    if (!titled) doubts.push('title differs');
    else if (seriesOnly) doubts.push('title only as a series label');
    if (protocol === 'torrent') {
      const seeders = reportedCount(hit.seeders);
      if (seeders == null) doubts.push('seeders not reported');
      else if (seeders === 0) doubts.push('no seeders');
      else if (seeders < MIN_SEEDERS) doubts.push('only ' + seeders + (seeders === 1 ? ' seeder' : ' seeders'));
    }
    if (!size) doubts.push('size unknown');
    else if (size < MIN_SIZE) doubts.push('too small for a book');
    else if (size > MAX_SIZE) doubts.push('too large for one ebook');
    const titleEvidence = multiBook || !titled || seriesOnly ? 'conflict'
      : !isbn && unknown.length ? 'ambiguous'
      : isbn || author ? 'corroborated' : 'title';
    const confident = !doubts.length;
    const english = /\b(english|eng)\b/.test(words), retail = phrase(words, 'retail');
    const identity = !titled ? (author ? 'author matches' : null) : isbn ? 'ISBN matches'
      : doubts.length && (unknown.length || doubts.includes('possible multi-book release') || doubts.includes('title only as a series label'))
        ? (author ? 'mentions the requested title and author' : 'mentions the requested title')
        : author ? 'title and author match' : 'title matches';
    const why = [identity, format ? LABEL[format] : null, english ? 'English' : null, retail ? 'retail' : null].filter(Boolean);
    const id = createHash('sha256').update(JSON.stringify([hit.indexerId || hit.indexer, hit.guid || title, protocol])).digest('hex');
    const score = Number(confident) * 1000 + Number(isbn) * 200 + Number(!!author) * 100
      + (format ? (4 - formats.indexOf(format)) * 12 : 0) + Number(english) * 6 + Number(retail) * 2;
    found.set(id, { id, title, titleEvidence, listingUrl: listingUrl(hit), indexer: hit.indexer, size: hit.size, protocol, url, format, confident, score, why, doubts,
      ...(protocol === 'torrent'
        // fewSeeders: a count was reported and it is under the least for an automatic pick; Releases hides these
        // unless asked (2026-12-02). A torrent with no count reported stays in view.
        ? { seeders: reportedCount(hit.seeders), leechers: reportedCount(hit.leechers),
          ...(reportedCount(hit.seeders) != null && reportedCount(hit.seeders) < MIN_SEEDERS ? { fewSeeders: true } : {}) }
        : { ageDays: reportedCount(hit.age) ?? daysSincePosting(hit.publishDate) }),
      availability: Number(hit.seeders ?? hit.grabs) || 0,
      // What the indexer says of the language, when it does (releaseLanguage.js judges it against the language wanted).
      ...(hit.languages != null || hit.language != null ? { reportedLanguages: hit.languages ?? hit.language } : {}) });
  }
  return [...found.values()].sort((a, b) => b.score - a.score || b.availability - a.availability || a.id.localeCompare(b.id));
}

function reportedCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function daysSincePosting(date) {
  const posted = Date.parse(date);
  return Number.isFinite(posted) && posted > 0 ? Math.max(0, Math.floor((Date.now() - posted) / 86400000)) : null;
}

function createClients(getSetting, qbtLogin, http = axios) {
  const setting = (key, env) => getSetting(key) || process.env[env];
  // kind: 'ebook' or 'audio' (an audiobook's own category in each client, 2026-12-06).
  const category = (protocol, kind = 'ebook') => bookMapping(protocol, getSetting, process.env, kind).category;
  const what = kind => (kind === 'audio' ? 'audiobook' : 'ebook');
  // query (2026-12-06): the person's own words, searched once; releases whose title differs are kept, doubted (loose).
  async function search(book, { query = null, eligible = row => row.confident } = {}) {
    const base = setting('prowlarr_url', 'PROWLARR_URL'), key = setting('prowlarr_api_key', 'PROWLARR_API_KEY');
    if (!base || !key) throw Error('Connect Prowlarr in Settings.');
    // An audiobook (book.format 'audio'): Prowlarr's audiobook category, ranked for audio (audioReleases.js).
    const audio = book.format === 'audio', rank = audio ? rankAudioReleases : rankReleases;
    const find = async query => (await http.get(base.replace(/\/$/, '') + '/api/v1/search', {
      params: { query, categories: audio ? '3030' : '7020', type: 'search', limit: 100 }, headers: { 'X-Api-Key': key }, timeout: 45000
    })).data;
    if (query) return rank(book, await find(query), { loose: true });
    const results = await find([book.title, book.authors[0]].filter(Boolean).join(' '));
    if (!rank(book,results).some(eligible)) {
      const alternatives = [...new Set([...(audio ? [] : (book.isbns || []).slice(0,2)), book.authors.length && book.title])].filter(Boolean);
      for (const query of alternatives) {
        results.push(...await find(query));
        if (rank(book,results).some(eligible)) break;
      }
    }
    return rank(book, results);
  }
  async function sab(params) {
    const base = setting('sabnzbd_url', 'SABNZBD_URL'), key = setting('sabnzbd_api_key', 'SABNZBD_API_KEY');
    if (!base || !key) throw Error('Connect SABnzbd in Settings.');
    const { data } = await http.get(base.replace(/\/$/, '') + '/api', { params: { ...params, apikey: key, output: 'json' }, timeout: 20000 });
    if (!data || data.error || data.status === false) throw Error('SABnzbd rejected the request. Check its connection and books category.');
    return data;
  }
  async function qbt() {
    const { url, qbtHeaders } = await qbtLogin();
    return http.create({ baseURL: url.replace(/\/$/, '') + '/api/v2/', headers: qbtHeaders, timeout: 20000 });
  }
  async function prepare(protocol, kind = 'ebook') {
    const cat = category(protocol, kind);
    if (protocol === 'usenet') {
      if (!(await sab({ mode: 'get_cats' })).categories?.includes(cat)) throw Error(`Create the ${what(kind)} category in SABnzbd: ` + cat);
      return;
    }
    const client = await qbt();
    if (!Object.hasOwn((await client.get('torrents/categories')).data, cat)) throw Error(`Create the ${what(kind)} category in qBittorrent: ` + cat);
  }
  async function completedSample(protocol, kind = 'ebook') {
    const cat = category(protocol, kind);
    if (protocol === 'usenet') {
      const { history } = await sab({ mode: 'history', category: cat, limit: 50 });
      return history?.slots?.find(job => job.category === cat && job.status === 'Completed' && job.storage)?.storage;
    }
    const client = await qbt();
    const { data } = await client.get('torrents/info', { params: { category: cat, filter: 'completed', limit: 50 } });
    return data.find(job => job.category === cat && job.progress === 1 && job.amount_left === 0 && job.content_path)?.content_path;
  }
  async function submit(release, token) {
    if (release.protocol === 'usenet') {
      const data = await sab({ mode: 'addurl', name: release.url, nzbname: token, cat: category('usenet', release.kind) });
      return data.nzo_ids?.[0] || '';
    }
    const client = await qbt();
    const mapping = bookMapping('torrent', getSetting, process.env, release.kind);
    const form = new URLSearchParams({ urls: release.url, category: mapping.category, tags: token, savepath: mapping.client });
    const { data } = await client.post('torrents/add', form);
    if (String(data).trim() !== 'Ok.') throw Error('qBittorrent did not confirm the download.');
    return '';
  }
  async function poll(job) {
    if (job.protocol === 'usenet') {
      const matches = x => (job.client_id && x.nzo_id === job.client_id) || [x.name, x.filename, x.nzb_name].includes(job.token);
      const params = job.client_id ? { nzo_ids: job.client_id } : { search: job.token };
      const history = (await sab({ mode: 'history', ...params })).history?.slots.find(matches);
      if (history) {
        if (history.status === 'Completed') return { file: history.storage };
        if (history.status === 'Failed') return { failed: true };
        // Downloaded, and SABnzbd is checking, repairing or unpacking it (2026-12-03; user: the job went back to
        // "Waiting for the client" here). Not stuck: the stall clock does not run.
        return { progress: 100, id: history.nzo_id, active: false, post: true, message: 'SABnzbd: ' + (history.status || 'Unpacking') };
      }
      const queue = (await sab({ mode: 'queue', ...params })).queue;
      const queued = queue?.slots.find(matches);
      // active: the client is working on it, so no progress for hours means it is stuck (not waiting its turn or paused).
      // speed (bytes a second, SABnzbd's whole queue) and eta (seconds) for the Downloads page.
      const eta = String(queued?.timeleft || '').split(':').map(Number);
      return queued ? { progress: Number(queued.percentage) || 0, id: queued.nzo_id, active: queued.status === 'Downloading',
        message: queued.status || 'With SABnzbd',
        speed: queued.status === 'Downloading' && Number(queue.kbpersec) > 0 ? Math.round(Number(queue.kbpersec) * 1024) : null,
        eta: eta.length === 3 && eta.every(Number.isFinite) && queued.status === 'Downloading' ? eta[0] * 3600 + eta[1] * 60 + eta[2] : null } : null;
    }
    const client = await qbt();
    const rows = (await client.get('torrents/info', { params: { tag: job.token } })).data;
    const torrent = rows.find(t => String(t.tags).split(',').map(s => s.trim()).includes(job.token));
    if (!torrent) return null;
    if (['error', 'missingFiles'].includes(torrent.state)) return { failed: true };
    if (torrent.progress === 1 && torrent.amount_left === 0 && !/checking|moving/i.test(torrent.state)) return { file: torrent.content_path };
    // All there, and qBittorrent is checking or moving it: downloaded (2026-12-03).
    if (torrent.progress === 1 && torrent.amount_left === 0) return { progress: 100, id: torrent.hash, active: false, post: true, message: 'qBittorrent: ' + (/moving/i.test(torrent.state) ? 'Moving files' : 'Checking files') };
    const states = { queuedDL: 'Queued', pausedDL: 'Paused', stoppedDL: 'Stopped', stalledDL: 'Waiting for peers',
      metaDL: 'Fetching torrent metadata', forcedMetaDL: 'Fetching torrent metadata', checkingDL: 'Checking files',
      checkingResumeData: 'Checking files', checkingUP: 'Checking files', moving: 'Moving files', allocating: 'Allocating space',
      downloading: 'Downloading', forcedDL: 'Downloading' };
    const speed = Number(torrent.dlspeed), eta = Number(torrent.eta);
    return { progress: Math.floor(torrent.progress * 100), id: torrent.hash, active: ACTIVE.has(torrent.state),
      message: states[torrent.state] || 'With qBittorrent', speed: speed > 0 ? speed : null, eta: eta > 0 && eta < 8640000 ? eta : null };
  }
  // The client's own job for a request: SABnzbd's nzo id, or qBittorrent's torrent (found by the request's tag).
  async function torrentOf(job) {
    const client = await qbt();
    const rows = (await client.get('torrents/info', { params: { tag: job.token } })).data;
    return { client, torrent: rows.find(t => String(t.tags).split(',').map(x => x.trim()).includes(job.token)) || null };
  }
  async function sabLocation(job) {
    const query = job.client_id ? { nzo_ids: job.client_id } : { search: job.token };
    for (const mode of ['queue','history']) {
      const slots = (await sab({ mode, ...query }))[mode]?.slots;
      if (!Array.isArray(slots)) throw Error('SABnzbd did not confirm its job list.');
      const found = slots.find(x => job.client_id ? x.nzo_id === job.client_id : [x.name,x.filename,x.nzb_name].includes(job.token));
      if (found?.nzo_id) return { mode, id: found.nzo_id };
    }
    return null;
  }
  // Take a request's job out of the client with its files (a stalled download, a release the import rejected,
  // or one imported). Only jobs Omnibus added (its marker) are ever touched. → true when something was removed
  async function remove(job) {
    if (job.protocol === 'usenet') {
      const found = await sabLocation(job);
      if (!found) return false;
      await sab({ mode: found.mode, name: 'delete', value: found.id, del_files: 1 });
      if (await sabLocation({ ...job, client_id: found.id })) throw Error('SABnzbd still lists the job.');
      return true;
    }
    const { client, torrent } = await torrentOf(job);
    if (!torrent) return false;
    await client.post('torrents/delete', new URLSearchParams({ hashes: torrent.hash, deleteFiles: 'true' }));
    if ((await torrentOf(job)).torrent) throw Error('qBittorrent still lists the torrent.');
    return true;
  }
  // After an import: SABnzbd's job goes at once; a torrent once qBittorrent has stopped it at its own seeding limit
  // (ratio or time, Options › BitTorrent). → 'removed' | 'seeding' | 'gone'
  async function cleanup(job) {
    if (job.protocol === 'usenet') return (await remove(job)) ? 'removed' : 'gone';
    const { torrent } = await torrentOf(job);
    if (!torrent) return 'gone';
    if (!SEEDED.has(torrent.state)) return 'seeding';
    return (await remove(job)) ? 'removed' : 'gone';
  }
  return { search, prepare, submit, poll, remove, cleanup, completedSample, configured: () => !!(setting('prowlarr_url','PROWLARR_URL') && setting('prowlarr_api_key','PROWLARR_API_KEY')) };
}
module.exports = { createClients, rankReleases, formats, norm, onlySeriesLabel };

