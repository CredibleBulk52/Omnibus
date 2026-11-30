'use strict';
const axios = require('axios');
const { createHash } = require('crypto');
const { isbnsInText } = require('./standard');

const { mapping } = require('./setupConfig');
const formats = ['epub', 'azw3', 'mobi', 'pdf'];
const norm = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const phrase = (text, term) => term && (' ' + text + ' ').includes(' ' + term + ' ');

function rankReleases(book, results) {
  const found = new Map();
  for (const hit of results) {
    const protocol = hit.protocol;
    const url = hit.magnetUrl || hit.downloadUrl;
    if (!['usenet', 'torrent'].includes(protocol) || !url || !/^(https?:\/\/|magnet:\?)/i.test(url)) continue;
    const title = String(hit.title || '');
    const words = norm(title);
    if (/\b(audio\s?books?|mp3|m4b|cbz|cbr)\b/.test(words)) continue;
    const format = formats.find(f => phrase(words, f));
    const isbn = book.isbns.length > 0 && isbnsInText(title).some(n => book.isbns.includes(n));
    const author = book.authors.map(norm).find(name => phrase(words, name));
    const wanted = norm(book.title);
    if (!isbn && !phrase(words, wanted)) continue;
    // Require the whole name once release decorations and the author are removed.
    const remainder = (' ' + words + ' ').replace(' ' + author + ' ', ' ').replace(' ' + wanted + ' ', ' ')
      .replace(/\b(epub|azw3|mobi|pdf|ebook|retail|scan|english|eng|french|german|spanish|italian|portuguese|dutch|russian|japanese|chinese|by|19\d\d|20\d\d)\b/g, '').trim();
    const confident = !!(format && (isbn || (author && !remainder)) && !(protocol === 'torrent' && hit.seeders === 0)
      && Number(hit.size) > 0 && Number(hit.size) <= 512 * 1024 * 1024);
    const id = createHash('sha256').update(JSON.stringify([hit.indexerId || hit.indexer, hit.guid || title, protocol])).digest('hex');
    const score = Number(confident) * 1000 + Number(isbn) * 200 + Number(!!author) * 100
      + (format ? (4 - formats.indexOf(format)) * 12 : 0) + Number(/\b(english|eng)\b/.test(words)) * 6 + Number(phrase(words, 'retail')) * 2;
    found.set(id, { id, title, indexer: hit.indexer, size: hit.size, protocol, url, format, confident, score,
      availability: Number(hit.seeders ?? hit.grabs) || 0 });
  }
  return [...found.values()].sort((a, b) => b.score - a.score || b.availability - a.availability || a.id.localeCompare(b.id));
}

function createClients(getSetting, qbtLogin, http = axios) {
  const setting = (key, env) => getSetting(key) || process.env[env];
  const category = protocol => mapping(protocol,getSetting).category;
  async function search(book) {
    const base = setting('prowlarr_url', 'PROWLARR_URL'), key = setting('prowlarr_api_key', 'PROWLARR_API_KEY');
    if (!base || !key) throw Error('Connect Prowlarr in Settings.');
    const find = async query => (await http.get(base.replace(/\/$/, '') + '/api/v1/search', {
      params: { query, categories: '7020', type: 'search', limit: 100 }, headers: { 'X-Api-Key': key }, timeout: 45000
    })).data;
    const results = await find([book.title, book.authors[0]].filter(Boolean).join(' '));
    if (!rankReleases(book,results).some(r => r.confident)) {
      const alternatives = [...new Set([...(book.isbns || []).slice(0,2), book.authors.length && book.title])].filter(Boolean);
      for (const query of alternatives) {
        results.push(...await find(query));
        if (rankReleases(book,results).some(r => r.confident)) break;
      }
    }
    return rankReleases(book, results);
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
  async function prepare(protocol) {
    const cat = category(protocol);
    if (protocol === 'usenet') {
      if (!(await sab({ mode: 'get_cats' })).categories?.includes(cat)) throw Error('Create the ebook category in SABnzbd: ' + cat);
      return;
    }
    const client = await qbt();
    if (!Object.hasOwn((await client.get('torrents/categories')).data, cat)) throw Error('Create the ebook category in qBittorrent: ' + cat);
  }
  // Read-only client history for the setup wizard. Only sample completed jobs in the ebook category.
  async function completedSample(protocol) {
    const cat = category(protocol);
    if (protocol === 'usenet') {
      const result = await sab({mode:'history',category:cat,limit:50});
      return result.history?.slots?.find(j => j.category === cat && j.status === 'Completed' && j.storage)?.storage || null;
    }
    const client = await qbt();
    const {data} = await client.get('torrents/info',{params:{category:cat,filter:'completed',limit:50}});
    return data.find(t => t.category === cat && t.progress === 1 && t.amount_left === 0 && t.content_path)?.content_path || null;
  }
  async function submit(release, token) {
    if (release.protocol === 'usenet') {
      const data = await sab({ mode: 'addurl', name: release.url, nzbname: token, cat: category('usenet') });
      return data.nzo_ids?.[0] || '';
    }
    const client = await qbt();
    const form = new URLSearchParams({ urls: release.url, category: category('torrent'), tags: token, savepath: mapping('torrent',getSetting).client });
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
      }
      const queued = (await sab({ mode: 'queue', ...params })).queue?.slots.find(matches);
      return queued ? { progress: Number(queued.percentage) || 0, id: queued.nzo_id } : null;
    }
    const client = await qbt();
    const rows = (await client.get('torrents/info', { params: { tag: job.token } })).data;
    const torrent = rows.find(t => String(t.tags).split(',').map(s => s.trim()).includes(job.token));
    if (!torrent) return null;
    if (['error', 'missingFiles'].includes(torrent.state)) return { failed: true };
    if (torrent.progress === 1 && torrent.amount_left === 0 && !/checking|moving/i.test(torrent.state)) return { file: torrent.content_path };
    return { progress: Math.floor(torrent.progress * 100), id: torrent.hash };
  }
  return { search, prepare, completedSample, submit, poll, configured: () => !!(setting('prowlarr_url','PROWLARR_URL') && setting('prowlarr_api_key','PROWLARR_API_KEY')) };
}
module.exports = { createClients, rankReleases, formats, norm };

