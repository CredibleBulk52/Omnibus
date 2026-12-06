'use strict';
// ─── Books: audiobook releases, ranked (2026-12-06; claude/BOOKS_AUDIOBOOKS_PLAN.md stage 4) ───
// Prowlarr's audiobook category (3030). The same tests as an ebook release (downloadClients.js rankReleases): the title,
// the author, nothing else in the name, size, seeders; then what an audiobook needs. User: "m4b, then mp3"; opus and AAC
// too. Ranking: m4b → m4a/AAC → mp3 → opus/ogg → FLAC; unabridged first; an abridged edition is never picked.
const { listingUrl } = require('./releaseListing');
const { packLabel } = require('./releasePack');
const { createHash } = require('crypto');
const { isbnsInText } = require('./standard');
const onlySeriesLabel = (...a) => require('./downloadClients').onlySeriesLabel(...a);   // (required late: downloadClients requires this file)

const AUDIO_FORMATS = ['m4b', 'm4a', 'aac', 'mp3', 'opus', 'ogg', 'flac'];
const FORMAT_SCORE = { m4b: 60, m4a: 50, aac: 50, mp3: 40, opus: 30, ogg: 30, flac: 20 };
const LABEL = { m4b: 'M4B', m4a: 'M4A', aac: 'AAC', mp3: 'MP3', opus: 'Opus', ogg: 'Ogg', flac: 'FLAC' };
const EBOOK = /\b(epub|azw3|azw|mobi|kfx|pdf|cbz|cbr)\b/;
const MIN_SIZE = 20 * 1024 * 1024, MAX_SIZE = 4 * 1024 * 1024 * 1024;
const MIN_SEEDERS = 5;
// What an audiobook release name may carry besides the title, the author and the narrator.
const EXTRA = new Set(('audiobook audiobooks audio book books abook unabridged complete full cast dramatized dramatised retail chapterized ' +
  'chapterised chapters chapter narrated read by narrator narrators performed m4b m4a aac mp3 opus ogg flac vbr cbr kbps kbit k bitrate mono stereo ' +
  'english eng en edition ed series book part vol volume novel a an the of and with remastered proper repack v1 v2 v3 audible ' +
  'graphicaudio collection cd cds disc discs').split(' '));
const norm = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const phrase = (text, term) => term && (' ' + text + ' ').includes(' ' + term + ' ');
const tokens = text => norm(text).split(' ').filter(Boolean);
const count = v => (Number.isSafeInteger(v) && v >= 0 ? v : null);

// → releases, best first, each with why and doubts (as rankReleases), and kind 'audio'.
function rankAudioReleases(book, results, { fromAudioBookBay = false, loose = false } = {}) {
  const found = new Map();
  const wanted = norm(book.title);
  const allowed = new Set([...tokens(book.subtitle), ...(book.series || []).flatMap(tokens), ...(book.narrators || []).flatMap(tokens)]);
  for (const hit of results) {
    const protocol = hit.protocol, url = hit.magnetUrl || hit.downloadUrl;
    if (!['usenet', 'torrent'].includes(protocol) || !url || !/^(https?:\/\/|magnet:\?)/i.test(url)) continue;
    const title = String(hit.title || ''), words = norm(title);
    if (EBOOK.test(words)) continue;
    // Abridged editions are never wanted ("unabridged" is fine).
    if (/\babridged\b/.test(words.replace(/\bunabridged\b/g, ' '))) continue;
    const isbn = (book.isbns || []).length > 0 && isbnsInText(title).some(n => book.isbns.includes(n));
    // loose (2026-12-06): the person's own search words; a release whose title differs is kept, doubted.
    const titled = isbn || phrase(words, wanted);
    if (!titled && !loose) continue;
    // Some indexers supply a file list even when the release title omits the codec.
    const filenames = (Array.isArray(hit.files) ? hit.files : []).map(f => typeof f === 'string' ? f : f?.name).filter(Boolean);
    const fileFormat = AUDIO_FORMATS.find(f => filenames.some(name => name.toLowerCase().endsWith('.' + f)));
    const format = fileFormat || AUDIO_FORMATS.find(f => phrase(words, f) || new RegExp(`\\b\\d{2,3}\\s?k(bps)?\\s?${f}\\b`).test(words)) || null;
    const credit = (' ' + words + ' ').replace(' ' + wanted + ' ', ' ').trim(), have = new Set(credit.split(' '));
    const author = (book.authors || []).map(tokens).find(parts => {
      const names = parts.filter(w => w.length > 1);
      return names.length && names.every(w => have.has(w));
    });
    const narrator = (book.narrators || []).map(tokens).find(parts => parts.length && parts.filter(w => w.length > 1).every(w => have.has(w)));
    const unbracketed = title.replace(/\[[^\]]*\]|\{[^}]*\}|\([^)]*\)/g, ' ');
    let rest = (' ' + norm(unbracketed.replace(/(?<=\S)-[A-Za-z0-9]+$/, ' ')) + ' ').replace(' ' + wanted + ' ', ' ').split(' ').filter(Boolean);
    if (author) rest = rest.filter(w => !author.includes(w));
    const unknown = rest.filter(w => !EXTRA.has(w) && !allowed.has(w) && !/^\d{1,4}$/.test(w) && !/^\d{2,3}k(bps)?$/.test(w));
    const size = Number(hit.size) || 0;
    const doubts = [];
    const multiBook = packLabel(title, book);
    const seriesOnly = titled && !isbn && onlySeriesLabel(title, wanted, /\[[^\]]*\]|\{[^}]*\}|\([^)]*\)/g);
    if (multiBook) doubts.push('possible multi-book release');
    if (!format) doubts.push('audio format not reported');
    if (!isbn && !author) {
      const surname = (book.authors || []).map(tokens).some(parts => parts.length > 1 && have.has(parts.at(-1)));
      doubts.push(surname ? 'author surname matches; full credit unconfirmed' : 'author not named');
    }
    if (!isbn && unknown.length) doubts.push('other words: ' + unknown.slice(0, 4).join(' '));
    if (!titled) doubts.push('title differs');
    else if (seriesOnly) doubts.push('title only as a series label');
    if (protocol === 'torrent') {
      const seeders = count(hit.seeders);
      if (seeders == null) {
        if (!fromAudioBookBay || !author || !format || !hit.language) doubts.push('seeders not reported');
      }
      else if (seeders === 0) doubts.push('no seeders');
      else if (seeders < MIN_SEEDERS) doubts.push('only ' + seeders + (seeders === 1 ? ' seeder' : ' seeders'));
    }
    if (!size) doubts.push('size unknown');
    else if (size < MIN_SIZE) doubts.push('too small for an audiobook');
    else if (size > MAX_SIZE) doubts.push('too large for one audiobook');
    // Only use a similar byline to order releases that still need review.
    const possibleByline = (book.authors || []).map(tokens).some(parts => parts.length >= 2 && unknown.length === parts.length
      && unknown.at(-1) === parts.at(-1) && unknown.slice(0,-1).every((w,i) => w.length >= 3 && w[0] === parts[i][0] && Math.abs(w.length-parts[i].length) <= 2));
    const titleEvidence = multiBook || !titled || seriesOnly ? 'conflict'
      : !isbn && unknown.length ? (possibleByline ? 'possible' : 'ambiguous')
      : isbn || author ? 'corroborated' : 'title';
    const confident = !doubts.length;
    const english = /\b(english|eng)\b/.test(words), unabridged = phrase(words, 'unabridged');
    const identity = !titled ? (author ? 'author matches' : null) : isbn ? 'ISBN matches'
      : doubts.length && (unknown.length || doubts.includes('possible multi-book release') || doubts.includes('title only as a series label'))
        ? (author ? 'mentions the requested title and author' : 'mentions the requested title')
        : author ? 'title and author match' : 'title matches';
    const why = [identity, format ? LABEL[format] : null, narrator ? 'narrator matches' : null,
      unabridged ? 'unabridged' : null, english ? 'English' : null].filter(Boolean);
    const id = createHash('sha256').update(JSON.stringify([hit.indexerId || hit.indexer, hit.guid || title, protocol, 'audio'])).digest('hex');
    const score = Number(confident) * 1000 + Number(isbn) * 200 + Number(!!author) * 100 + (FORMAT_SCORE[format] || 0)
      + Number(!!narrator) * 4 + Number(unabridged) * 5 + Number(english) * 6;
    found.set(id, { id, title, titleEvidence, listingUrl: listingUrl(hit), indexer: hit.indexer, size: hit.size, protocol, url, format, kind: 'audio', confident, score, why, doubts,
      ...(protocol === 'torrent'
        ? { seeders: count(hit.seeders), leechers: count(hit.leechers), ...(count(hit.seeders) != null && count(hit.seeders) < MIN_SEEDERS ? { fewSeeders: true } : {}) }
        : { ageDays: count(hit.age) }),
      availability: Number(hit.seeders ?? hit.grabs) || 0,
      ...(hit.languages != null || hit.language != null ? { reportedLanguages: hit.languages ?? hit.language } : {}) });
  }
  return [...found.values()].sort((a, b) => b.score - a.score || b.availability - a.availability || a.id.localeCompare(b.id));
}

module.exports = { rankAudioReleases, AUDIO_FORMATS };
