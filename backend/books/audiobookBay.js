'use strict';
const axios = require('axios');
const { publicRequestOptions } = require('../urlSafety');
const { resolveSetting } = require('./downloadSettings');
const { rankAudioReleases } = require('./audioReleases');

function plain(html) {
  const entities = { amp: '&', quot: '"', apos: "'", nbsp: ' ', lt: '<', gt: '>' };
  return html.replace(/<[^>]*>/g, ' ').replace(/&(amp|quot|apos|nbsp|lt|gt|#\d+|#x[\da-f]+);/gi, (_, key) => {
    if (key[0] !== '#') return entities[key.toLowerCase()];
    const value = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return value <= 0x10ffff ? String.fromCodePoint(value) : '';
  }).replace(/\s+/g, ' ').trim();
}

function detailUrl(href, origin) {
  const url = new URL(href, origin);
  if (url.protocol !== 'https:' || url.origin !== new URL(origin).origin || url.username || url.password ||
      !/^\/(?:abss|asbs)\/[^/]+\/?$/.test(url.pathname)) throw Error('Unexpected AudioBookBay listing address.');
  return url;
}

function listings(html, origin) {
  const hits = [];
  for (const post of html.split(/<div\s+class=["']post["']\s*>/i).slice(1)) {
    const link = post.match(/<h2[^>]*>\s*<a\b[^>]*?\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
    if (!link) continue;
    let url;
    try { url = detailUrl(link[1], origin); } catch { continue; }
    const info = plain(post);
    const format = info.match(/\bFormat:\s*(M4B|M4A|AAC|MP3|OPUS|OGG|FLAC)\b/i)?.[1];
    const language = post.match(/\bLanguage:\s*([^<\r\n]+)/i)?.[1]?.trim();
    const size = info.match(/\bFile Size:\s*([\d,.]+)\s*([KMG])I?BS?\b/i);
    const bytes = size && Number(size[1].replace(/,/g, '')) * 1024 ** ('KMG'.indexOf(size[2].toUpperCase()) + 1);
    hits.push({ title: plain(link[2]) + (format ? ' [' + format + ']' : ''), language, size: Math.round(bytes || 0),
      indexer: 'AudioBookBay', guid: url.pathname, infoUrl: url.origin + url.pathname, downloadUrl: url.href, protocol: 'torrent' });
  }
  return hits;
}

async function fetchPage(url) {
  const { data } = await axios.get(url.href, { ...await publicRequestOptions(url), maxRedirects: 0,
    timeout: 15000, maxContentLength: 3 * 1024 * 1024, responseType: 'text' });
  return data;
}

function createAudioBookBay(getSetting, read = fetchPage) {
  const origin = () => resolveSetting('books_abb_url', getSetting).value;
  const details = new Map();
  return {
    async inspect(release) {
      const url = detailUrl(release.url, origin());
      const saved = details.get(url.href);
      if (saved && saved.until > Date.now()) return saved.format;
      const html = await read(url);
      const format = plain(html).match(/\b(?:audio |file )?format:\s*(m4b|m4a|aac|mp3|opus|ogg|flac)\b/i)?.[1]?.toLowerCase() || null;
      if (details.size >= 128) details.delete(details.keys().next().value);
      details.set(url.href,{format,until:Date.now()+15*60*1000});
      return format;
    },
    get enabled() { return Boolean(origin()); },
    async search(book,query = null) {
      const url = new URL('/', origin());
      url.searchParams.set('s', (query || book.title).trim().toLowerCase());
      const html = await read(url);
      if (!/class=["']post["']|no (?:posts|results)|nothing found|not found|sorry,? but/i.test(html))
        throw Error('AudioBookBay returned an unrecognized search page.');
      return rankAudioReleases(book, listings(html, url.origin), { fromAudioBookBay: true })
        .map(row => ({ ...row, provider: 'audiobookbay' }));
    },
    async resolve(release) {
      const html = await read(detailUrl(release.url, origin()));
      const hash = html.match(/<td\b[^>]*>\s*Info\s*Hash:\s*<\/td>\s*<td\b[^>]*>\s*([a-f0-9]{40})\s*<\/td>/i)?.[1];
      if (!hash) throw Error('AudioBookBay did not publish a torrent hash for this listing.');
      return 'magnet:?xt=urn:btih:' + hash.toLowerCase() + '&dn=' + encodeURIComponent(release.title);
    },
  };
}
module.exports = { createAudioBookBay };
