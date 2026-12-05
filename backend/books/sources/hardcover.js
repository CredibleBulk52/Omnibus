'use strict';
// ─── Books: reading Hardcover (2026-11-26) ───
// GraphQL at https://api.hardcover.app/v1/graphql with the user's token ("Bearer …" from hardcover.app's
// account settings; it expires after a year). 60 requests a minute. Hardcover is the best source for series
// and positions, and good for descriptions, genres and covers.
// Its published docs are thin (2026-11-26), so each question has a full query and a smaller one made only of
// fields the docs show; when Hardcover refuses the full one (an unknown field), the smaller one is asked and
// the refusal is kept for the metadata lab to show.
const { looksForeign } = require('../language');
const ENDPOINT = 'https://api.hardcover.app/v1/graphql';

const BOOK_FULL = `id title subtitle description release_year release_date pages slug cached_contributors cached_tags image { url }
  book_series { position series { id name } }`;
const BOOK_SMALL = `id title subtitle description release_year release_date pages slug contributions { author { name } contribution }`;
const ED_FULL = `id isbn_13 isbn_10 asin title subtitle pages release_date publisher { name } image { url }`;
const ED_SMALL = `id title pages release_date isbn_10 isbn_13 publisher { name }`;

function createHardcover({ lane, token = () => '' }) {
  const auth = () => { const t = String(token() || '').trim(); return t ? (/^bearer\s/i.test(t) ? t : `Bearer ${t}`) : ''; };
  const problems = [];
  // A failed search comes back as 200 with search.error: not kept in the lookup cache (lane.js keep).
  const keep = body => !body?.data?.search?.error;
  async function gql(query, variables, key, noCache = false) {
    const a = auth();
    if (!a) return { error: 'No Hardcover token saved (Settings › Connections)' };
    const r = await lane.request('hardcover', { url: ENDPOINT, method: 'POST', key, noCache, keep, headers: { 'Content-Type': 'application/json', authorization: a },
      body: JSON.stringify({ query, variables }) });
    if (r.status === 401) return { error: 'Hardcover refused the token (expired or wrong)' };
    // Left alone after refusals, or its daily allowance spent (lane.js): say until when.
    if (r.status === 429 && r.resting) {
      const until = lane.stats?.bySource?.hardcover?.restingUntil, d = lane.dailyOf?.('hardcover');
      const when = until && Date.parse(until) > Date.now() ? new Date(until).toLocaleString() : d ? new Date(d.resetAt).toLocaleString() : null;
      return { error: `Hardcover answered 429: ${r.reserved ? 'the rest of today\'s requests are kept for your own lookups' : d && d.remaining <= 0 ? 'today\'s requests are used up' : 'too many requests'}${when ? `; Omnibus asks again after ${when}` : ''}` };
    }
    if (r.status !== 200) {
      const reason = r.body?.error;
      return { error: `Hardcover answered ${r.status}${typeof reason === 'string' ? ': ' + reason.slice(0, 300) : ''}` };
    }
    if (r.body?.errors?.length) return { error: r.body.errors.map(e => e.message).join('; ') };
    return { data: r.body?.data };
  }
  // The full query first, then the small one.
  async function ask(name, full, small, variables) {
    let r = await gql(full, variables, `${name}:full:${JSON.stringify(variables)}`);
    if (r.error && !/token|No Hardcover|answered 429/.test(r.error)) { problems.push(`${name}: ${r.error}`); r = await gql(small, variables, `${name}:small:${JSON.stringify(variables)}`); }
    return r;
  }

  async function byIsbn(isbn) {
    const full = `query($isbn: String!) { editions(where: {isbn_13: {_eq: $isbn}}, limit: 1) { ${ED_FULL} book { ${BOOK_FULL} } } }`;
    const small = `query($isbn: String!) { editions(where: {isbn_13: {_eq: $isbn}}, limit: 1) { ${ED_SMALL} book { ${BOOK_SMALL} } } }`;
    const r = await ask('isbn', full, small, { isbn });
    const ed = r.data?.editions?.[0];
    return ed?.book ? { ...fromHardcover(ed.book, ed), matchedIsbn: isbn } : (r.error ? { error: r.error } : null);
  }
  async function catalogSearch(type, q, limit) {
    const key = type === 'Book' ? `search:${q}:${limit}` : `search:${type}:${q}:${limit}`;
    const r = await gql('query($q:String!,$t:String!,$n:Int!){search(query:$q,query_type:$t,per_page:$n,page:1){results error}}',
      { q, t: type, n: limit }, key);
    const error = r.error || r.data?.search?.error;
    if (error) return { error };
    const hits = r.data?.search?.results?.hits;
    if (!Array.isArray(hits)) return { error: 'Hardcover returned an incomplete search response.' };
    return { documents: hits.map(h => h.document || h) };
  }
  async function search({ title, author, limit = 5 }) {
    const q = [title, author].filter(Boolean).join(' ');
    const r = await catalogSearch('Book', q, limit);
    return r.error ? [{ error: r.error }] : r.documents.map(fromSearchHit);
  }
  async function details(candidate) {
    const id = Number(candidate.sourceId);
    if (!id) return candidate;
    const r = await ask('book', `query($id: Int!) { books(where: {id: {_eq: $id}}) { ${BOOK_FULL} } }`, `query($id: Int!) { books(where: {id: {_eq: $id}}) { ${BOOK_SMALL} } }`, { id });
    const b = r.data?.books?.[0];
    // lookup.js fills the search candidate with this (match.fill), so what the search had is kept.
    return b ? fromHardcover(b, null) : candidate;
  }
  async function findGroups(kind, query) {
    const r = await catalogSearch(kind === 'series' ? 'Series' : 'Author', query, 30);
    if (r.error) throw Error(r.error);
    // What tells one "Hannibal" from another (2026-11-30, user: results did not show which was relevant): the author,
    // how many books, how many readers, a few titles; for authors the full name, photo and series. Other-language
    // titles and series (Hardcover lists translations as their own: "Pán prstenů", "Il Signore degli Anelli") are left
    // out of the samples, and a series record in another language is marked (2026-11-30).
    const titles = list => [...new Set((list || []).map(t => String(t).replace(/\s+by\s+[^,]+,\s*[^,]+$/i, '').trim())
      .filter(t => t && !looksForeign(t) && !t.includes(' / ')))].slice(0, 3);
    return r.documents.filter(g => g.name && /^\d+$/.test(g.id)).map(g => ({ id: String(g.id), name: g.name, slug: g.slug,
      author: g.author_name || g.author?.name || null, books: Number(g.primary_books_count ?? g.books_count) || 0, listed: Number(g.books_count) || 0,
      readers: Number(g.readers_count) || 0, titles: titles(g.books), personal: g.name_personal && g.name_personal !== g.name ? g.name_personal : null,
      image: g.image?.url || g.author?.image?.url || null, series: [...new Set((g.series_names || []).filter(n => n && !looksForeign(n)))].slice(0, 3),
      ...(kind === 'series' && looksForeign(g.name) ? { foreign: true } : {}) }));
  }
  async function groupBooks(kind, id) {
    const relation = kind === 'series' ? 'book_series:{series_id:{_eq:$id}}' :
      'contributions:{author_id:{_eq:$id},_or:[{contribution:{_is_null:true}},{contribution:{_in:["","Author","author"]}}]}';
    // description: shown under a book on the Downloads page (2026-12-02).
    // series { name }: a followed book keeps its series' names, so a file titled "Chronicles of Nick 05 - Illusion" is
    // known for Illusion at the import (2026-12-02; the same shape the lookup's query asks for).
    const fields = 'id title subtitle description release_date release_year cached_contributors image { url } book_series { series_id position series { name } }';
    // compilation (box sets, omnibuses), canonical_id (a duplicate of another record) and users_count tell the
    // author's own books from the extras (2026-11-30); asked for when Hardcover accepts them.
    const extra = ' compilation canonical_id users_count';
    // Each record's editions' languages (2026-12-04, user: following The Wheel of Time listed Finnish volumes as books
    // 15–25). Hardcover keeps a translation as a book of its own; its editions say the language. Asked when accepted.
    const langs = ' editions(limit:40){ language { code2 } }';
    const query = f => 'query($id:Int!,$after:Int!){books(where:{id:{_gt:$after},' + relation + '},limit:100,order_by:{id:asc}){' + f + '}}';
    // The fullest query Hardcover accepts: with languages, without, then the documented fields only.
    const tiers = [[fields + extra + langs, 'follow-books++:'], [fields + extra, 'follow-books+:'], [fields, 'follow-books:']];
    let tier = 0;
    const out = [];
    let after = 0;
    for (;;) {
      let r;
      for (;;) {
        const [f, key] = tiers[tier];
        r = await gql(query(f), { id: Number(id), after }, key + kind + ':' + id + ':' + after, true);
        if (!r.error || /token|No Hardcover|401|403/.test(r.error) || tier === tiers.length - 1) break;
        problems.push('follow-books: ' + r.error);
        tier++;
      }
      if (r.error) throw Error(r.error);
      const batch = r.data?.books;
      if (!Array.isArray(batch)) throw Error('Hardcover returned an incomplete bibliography.');
      for (const b of batch) out.push({ ...fromHardcover(b, null), releaseDate: b.release_date || null,
        position: b.book_series?.find(s => String(s.series_id) === String(id))?.position ?? null,
        compilation: b.compilation === true, duplicateOf: b.canonical_id || null, readers: b.users_count == null ? null : Number(b.users_count),
        // [code2 or null, …] of its editions (null: an edition with no language); undefined when not asked.
        editionLanguages: Array.isArray(b.editions) ? b.editions.map(e => String(e?.language?.code2 || '').toLowerCase() || null) : undefined });
      if (batch.length < 100) return out;
      const last = Number(batch.at(-1).id);
      if (!(last > after)) throw Error('Hardcover could not finish paging through this list.');
      after = last;
    }
  }
  // A followed author's photo, for the author's card on the Downloads page (2026-12-02). Never fails a refresh.
  async function groupInfo(kind, id) {
    if (kind !== 'author' || !/^\d+$/.test(String(id))) return {};
    const r = await gql('query($id:Int!){authors(where:{id:{_eq:$id}},limit:1){image{url}}}', { id: Number(id) }, 'follow-author:' + id, true);
    if (r.error) { problems.push('follow-author: ' + r.error); return {}; }
    const url = r.data?.authors?.[0]?.image?.url;
    return typeof url === 'string' && /^https:\/\//.test(url) ? { image: url } : {};
  }
  // Every edition of a book with a cover (2026-12-03, the cover picker: user wanted covers apart from a lookup, to
  // match a series' art): its publisher, date, format, readers and language, when Hardcover accepts those fields.
  async function editionCovers(bookId) {
    const id = Number(bookId);
    if (!id) return [];
    const base = 'id title release_date publisher { name } image { url }';
    const q = f => `query($id: Int!) { editions(where: {book_id: {_eq: $id}}, limit: 150) { ${f} } }`;
    const r = await ask('edition-covers', q(base + ' edition_format users_count language { code2 language }'), q(base), { id });
    if (r.error) throw Error(r.error);
    return (r.data?.editions || []).filter(e => /^https:\/\//.test(e.image?.url || '')).map(e => ({ url: e.image.url, edition: String(e.id), title: e.title || null,
      publisher: e.publisher?.name || null, date: e.release_date || null, format: e.edition_format || null, readers: e.users_count ?? null,
      language: e.language?.code2 || e.language?.language || null }));
  }
  // Hardcover's most read books (Discover's "Hardcover Most Read", 2026-12-04): a page of books by how many readers
  // marked them read, with what a card needs. Not kept in the lookup cache (the list is pulled again each month).
  async function mostRead({ limit = 100, offset = 0, min = 1000 } = {}) {
    const base = 'id title subtitle slug description release_year users_read_count cached_contributors image { url } book_series { position series { name } }';
    const q = f => 'query($n:Int!,$o:Int!,$min:Int!){books(where:{users_read_count:{_gte:$min}},order_by:{users_read_count:desc},limit:$n,offset:$o){' + f + '}}';
    let r = await gql(q(base + ' cached_tags compilation'), { n: limit, o: offset, min }, null, true);
    if (r.error && !/token|No Hardcover|401|403/.test(r.error)) { problems.push('most-read: ' + r.error); r = await gql(q(base), { n: limit, o: offset, min }, null, true); }
    if (r.error) throw Error(r.error);
    if (!Array.isArray(r.data?.books)) throw Error('Hardcover returned an incomplete list.');
    return r.data.books.map(b => ({ ...fromHardcover(b, null), readers: Number(b.users_read_count) || 0, moods: moodsOf(b), compilation: b.compilation === true }));
  }
  // resting(): Hardcover refused and Omnibus is leaving it alone for now (lane.js); background work skips its turn.
  return { byIsbn, search, details, problems, findGroups, groupBooks, groupInfo, editionCovers, mostRead, resting: () => !!lane.isResting?.('hardcover') };
}

const ROLE = c => { const s = String(c || '').toLowerCase(); return !s || s === 'author' ? 'author' : /editor/.test(s) ? 'editor' : /translat/.test(s) ? 'translator' : /illustrat/.test(s) ? 'illustrator' : /narrat|reader/.test(s) ? 'narrator' : 'other'; };
const parseJson = v => { if (v == null) return null; if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return null; } };

// cached_contributors: [{ author: { name }, contribution }]; contributions: the same shape.
function peopleOf(b) {
  const list = parseJson(b.cached_contributors) || b.contributions || [];
  return list.map(c => ({ name: c.author?.name || c.name, role: ROLE(c.contribution) })).filter(p => p.name);
}
// cached_tags: { Genre: [{ tag }], Mood: […], Tag: […] } → the Genre group only. "Tag" holds what readers type
// for themselves ("kindle-import", "owned", "to-read"), which says nothing about the book.
function tagsOf(b) {
  const t = parseJson(b.cached_tags) || {};
  return [...new Set((t.Genre || t.genre || []).map(x => x.tag || x).filter(x => typeof x === 'string'))].slice(0, 20);
}

// cached_tags' Mood group ("dark", "hopeful", "adventurous"): Discover's search (2026-12-04).
function moodsOf(b) {
  const t = parseJson(b.cached_tags) || {};
  return [...new Set((t.Mood || t.mood || []).map(x => x.tag || x).filter(x => typeof x === 'string'))].slice(0, 12);
}

function fromHardcover(b, edition) {
  return {
    source: 'hardcover', sourceId: String(b.id), url: b.slug ? `https://hardcover.app/books/${b.slug}` : null,
    title: b.title || null, subtitle: b.subtitle || null, authors: peopleOf(b),
    series: (b.book_series || []).map(s => ({ name: s.series?.name, position: s.position == null ? null : String(s.position) })).filter(s => s.name),
    firstPublished: b.release_year || b.release_date || null,
    publisher: edition?.publisher?.name || null, editionDate: edition?.release_date || null, pages: edition?.pages || b.pages || null, language: null,
    isbn13: edition?.isbn_13 || null, isbn10: edition?.isbn_10 || null, matchedIsbn: null,
    identifiers: { hardcover: String(b.id), asin: edition?.asin || null },
    description: b.description || null, subjects: tagsOf(b), coverUrl: edition?.image?.url || b.image?.url || null, raw: { book: b, edition },
  };
}
// A search hit's document (Hardcover's search index): author_names, isbns, series_names, featured_series …
function fromSearchHit(d) {
  const fs = d.featured_series;
  return {
    source: 'hardcover', sourceId: String(d.id), url: d.slug ? `https://hardcover.app/books/${d.slug}` : null, title: d.title || null, subtitle: d.subtitle || null,
    authors: (d.author_names || []).map(name => ({ name, role: 'author' })),
    series: fs?.series?.name ? [{ name: fs.series.name, position: fs.position == null ? null : String(fs.position) }] : (d.series_names || []).map(name => ({ name, position: null })),
    firstPublished: d.release_year || null, publisher: null, editionDate: null, pages: d.pages || null, language: null,
    isbn13: (d.isbns || []).find(x => /^97[89]\d{10}$/.test(x)) || null, isbn10: null, matchedIsbn: null, isbns: (d.isbns || []).slice(0, 50),
    identifiers: { hardcover: String(d.id) }, description: d.description || null, subjects: (d.genres || []).slice(0, 20), coverUrl: d.image?.url || null,
    popularity: Number(d.users_count ?? d.users_read_count ?? d.ratings_count) || 0, raw: { search: d },
  };
}

module.exports = { createHardcover, fromHardcover, fromSearchHit, peopleOf, tagsOf, moodsOf };
