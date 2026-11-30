'use strict';
// ─── Books: reading Google Books (2026-11-26) ───
// volumes?q=isbn:<isbn> and volumes?q=intitle:…+inauthor:…, with the admin's API key when one is saved
// (works without one at a lower quota). Used mainly for descriptions and covers; Google gives an edition's
// date, not the work's first publication, and no series names.
const BASE = 'https://www.googleapis.com/books/v1/volumes';

function createGoogleBooks({ lane, apiKey = () => '' }) {
  const get = async params => {
    const q = new URLSearchParams(params);
    const key = `volumes?${q}`;   // the cache key never holds the API key
    const k = apiKey();
    if (k) q.set('key', k);
    return lane.request('google', { url: `${BASE}?${q}`, key });
  };
  async function byIsbn(isbn) {
    const r = await get({ q: `isbn:${isbn}`, maxResults: '3' });
    const item = r.status === 200 ? r.body?.items?.[0] : null;
    return item ? { ...fromGoogle(item), matchedIsbn: isbn } : null;
  }
  async function search({ title, author, limit = 5 }) {
    const q = [`intitle:"${String(title || '').replace(/"/g, '')}"`, author ? `inauthor:"${String(author).replace(/"/g, '')}"` : ''].filter(Boolean).join('+');
    const r = await get({ q, maxResults: String(limit), printType: 'books' });
    return r.status === 200 ? (r.body?.items || []).map(fromGoogle) : [];
  }
  async function discover(query, isbn) {
    const r = await get({ q: isbn ? 'isbn:' + isbn : query, maxResults: '20', printType: 'books' });
    if (r.status !== 200) throw Error('Google Books answered ' + r.status);
    return (r.body?.items || []).map(fromGoogle);
  }
  return { byIsbn, search, discover, details: async c => c };
}

// The largest cover Google offers, over https, without the curled-page effect.
function coverOf(links = {}) {
  const u = links.extraLarge || links.large || links.medium || links.small || links.thumbnail || links.smallThumbnail;
  return u ? u.replace(/^http:/, 'https:').replace(/&edge=curl/, '') : null;
}
// Search answers carry only a 128 px thumbnail. When the volume has a cover at all, the same picture is asked
// for at 800 px wide first (books/content … fife=w800); apply() checks the size of what comes back.
function coversOf(id, links = {}) {
  const best = coverOf(links);
  if (!best) return [];
  const big = `https://books.google.com/books/content?id=${encodeURIComponent(id)}&printsec=frontcover&img=1&zoom=1&fife=w800`;
  return [...new Set([big, best])];
}

function fromGoogle(item) {
  const v = item.volumeInfo || {};
  const ids = Object.fromEntries((v.industryIdentifiers || []).map(i => [i.type, i.identifier]));
  return {
    source: 'google', sourceId: item.id, url: v.infoLink || `https://books.google.com/books?id=${item.id}`,
    title: v.title || null, subtitle: v.subtitle || null, authors: (v.authors || []).map(name => ({ name, role: 'author' })), series: [],
    firstPublished: null, publisher: v.publisher || null, editionDate: v.publishedDate || null, pages: v.pageCount || null, language: v.language || null,
    isbn13: ids.ISBN_13 || null, isbn10: ids.ISBN_10 || null, matchedIsbn: null,
    identifiers: { google: item.id },
    // "Fiction / Science Fiction / Space Opera" → each part is a subject.
    description: v.description || null, subjects: [...new Set((v.categories || []).flatMap(c => c.split(/\s*\/\s*/)))].slice(0, 20),
    coverUrl: coverOf(v.imageLinks), coverUrls: coversOf(item.id, v.imageLinks), popularity: Number(v.ratingsCount) || 0, raw: { volume: item },
  };
}

module.exports = { createGoogleBooks, fromGoogle, coverOf, coversOf };
