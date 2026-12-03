'use strict';
// ─── Books: reading Open Library (2026-11-26) ───
// No key; CC0 data. Edition by ISBN (/isbn/<isbn>.json), its work (/works/<id>.json: description, subjects,
// first publish date, authors), author names (/authors/<id>.json), and a title + author search (search.json).
// Covers by cover id (covers.openlibrary.org/b/id/<id>-L.jpg) are not counted against the ISBN cover limit.
// Everything comes back as a candidate in the standard shape (interpret.js).
const BASE = 'https://openlibrary.org';
const COVER = id => `https://covers.openlibrary.org/b/id/${id}-L.jpg`;
const idOf = key => String(key || '').split('/').pop() || null;
const textOf = v => (v == null ? null : typeof v === 'string' ? v : v.value || null);

function createOpenLibrary({ lane, contact = () => '' }) {
  const get = (path, key = path) => lane.request('openlibrary', { url: BASE + path, key, gap: contact() ? 350 : 1100, userAgentContact: contact() });

  async function authorNames(work, edition) {
    const keys = [...(work?.authors || []).map(a => a.author?.key || a.key), ...(edition?.authors || []).map(a => a.key)].filter(Boolean);
    const out = [];
    for (const k of [...new Set(keys)].slice(0, 4)) {
      const r = await get(`${k}.json`);
      if (r.status === 200 && r.body?.name) out.push(r.body.name);
    }
    return out;
  }

  // The edition with this ISBN, its work and author names → a candidate, or null.
  async function byIsbn(isbn) {
    const e = await get(`/isbn/${isbn}.json`);
    if (e.status !== 200 || !e.body) return null;
    const workKey = e.body.works?.[0]?.key;
    const w = workKey ? await get(`${workKey}.json`) : null;
    const work = w?.status === 200 ? w.body : null;
    return fromOpenLibrary({ edition: e.body, work, authors: await authorNames(work, e.body), matchedIsbn: isbn });
  }

  // Up to `limit` works for a title and author → light candidates (no description until one is chosen).
  async function search({ title, author, limit = 5 }) {
    const q = new URLSearchParams({ title: title || '', ...(author ? { author } : {}), limit: String(limit),
      fields: 'key,title,subtitle,author_name,first_publish_year,cover_i,isbn,edition_key,subject,publisher,language,number_of_pages_median,edition_count' });
    const r = await get(`/search.json?${q}`);
    if (r.status !== 200) return [];
    return (r.body?.docs || []).map(d => fromSearchDoc(d));
  }

  // Fill a search candidate with its work (description, subjects).
  async function details(candidate) {
    const w = await get(`/works/${candidate.identifiers.openlibrary_work}.json`);
    if (w.status !== 200) return candidate;
    return { ...candidate, description: textOf(w.body.description) || candidate.description, subjects: (w.body.subjects || []).slice(0, 20), raw: { ...candidate.raw, work: w.body } };
  }
  // A work's editions with a cover (the cover picker, 2026-12-03): publisher, date, format and language.
  async function editionCovers(workKey) {
    const key = String(workKey || '').replace(/^\/works\//, '');
    if (!/^OL\d+W$/.test(key)) return [];
    const r = await get(`/works/${key}/editions.json?limit=60`);
    if (r.status !== 200) return [];
    return (r.body?.entries || []).map(e => ({ e, cover: (e.covers || []).find(c => c > 0) })).filter(x => x.cover).map(({ e, cover }) => ({
      url: COVER(cover), edition: String(e.key || '').replace(/^\/books\//, ''), title: e.title || null, publisher: (e.publishers || [])[0] || null,
      date: e.publish_date || null, format: e.physical_format || null, language: String(e.languages?.[0]?.key || '').replace(/^\/languages\//, '') || null }));
  }
  return { byIsbn, search, details, editionCovers };
}

// "Very short introductions ; 87" or "Dragonriders of Pern (7)" → { name, position }
function seriesFromEdition(list) {
  return (list || []).map(s => { const m = /^(.*?)\s*(?:[;,#]\s*(?:no\.?\s*)?(\d+(?:\.\d+)?)|\(\s*(?:no\.?\s*|#\s*)?(\d+(?:\.\d+)?)\s*\))\s*$/i.exec(String(s)); return m ? { name: m[1].trim(), position: m[2] || m[3] } : { name: String(s).trim(), position: null }; })
    .filter(s => s.name);
}

function fromOpenLibrary({ edition = {}, work = null, authors = [], matchedIsbn = null }) {
  const lang = edition.languages?.[0]?.key ? idOf(edition.languages[0].key) : null;
  const cover = (edition.covers || work?.covers || []).find(c => c > 0);
  return {
    source: 'openlibrary', sourceId: idOf(work?.key || edition.works?.[0]?.key) || idOf(edition.key), url: `https://openlibrary.org${work?.key || edition.key || ''}`,
    title: work?.title || edition.title || null, subtitle: edition.subtitle || work?.subtitle || null,
    authors: authors.map(name => ({ name, role: 'author' })), series: seriesFromEdition(edition.series),
    firstPublished: work?.first_publish_date || null, publisher: edition.publishers?.[0] || null, editionDate: edition.publish_date || null,
    pages: edition.number_of_pages || null, language: lang,
    isbn13: (edition.isbn_13 || [])[0] || null, isbn10: (edition.isbn_10 || [])[0] || null, matchedIsbn,
    identifiers: { openlibrary_work: idOf(work?.key || edition.works?.[0]?.key), openlibrary_edition: idOf(edition.key), asin: edition.identifiers?.amazon?.[0] || null },
    description: textOf(work?.description) || textOf(edition.description) || null,
    subjects: (work?.subjects || edition.subjects || []).slice(0, 20), coverUrl: cover ? COVER(cover) : null,
    raw: { edition, work },
  };
}

function fromSearchDoc(d) {
  return {
    source: 'openlibrary', sourceId: idOf(d.key), url: `https://openlibrary.org${d.key}`, title: d.title || null, subtitle: d.subtitle || null,
    authors: (d.author_name || []).map(name => ({ name, role: 'author' })), series: [], firstPublished: d.first_publish_year || null,
    publisher: d.publisher?.[0] || null, editionDate: null, pages: d.number_of_pages_median || null, language: d.language?.[0] || null,
    isbn13: (d.isbn || []).find(x => /^97[89]\d{10}$/.test(x)) || null, isbn10: null, matchedIsbn: null, isbns: (d.isbn || []).slice(0, 50),
    identifiers: { openlibrary_work: idOf(d.key), openlibrary_edition: d.edition_key?.[0] || null, asin: null },
    description: null, subjects: (d.subject || []).slice(0, 20), coverUrl: d.cover_i ? COVER(d.cover_i) : null, popularity: Number(d.edition_count) || 0, raw: { search: d },
  };
}

module.exports = { createOpenLibrary, fromOpenLibrary, fromSearchDoc, seriesFromEdition };
