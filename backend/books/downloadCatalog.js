'use strict';
const { randomUUID } = require('crypto');
const { isbn13, cleanDescription, isPlaceholderDescription } = require('./standard');
const { norm } = require('./downloadClients');

function createDownloadCatalog(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS book_download_works (id TEXT PRIMARY KEY, fingerprint TEXT, book TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS book_download_fingerprint ON book_download_works(fingerprint);
    CREATE TABLE IF NOT EXISTS book_download_ids (scheme TEXT, value TEXT, work TEXT NOT NULL, PRIMARY KEY(scheme,value));
  `);
  const get = id => {
    const row = db.prepare('SELECT book FROM book_download_works WHERE id=?').get(id);
    return row ? JSON.parse(row.book) : null;
  };
  const lookup = (scheme, value) => db.prepare('SELECT work FROM book_download_ids WHERE scheme=? AND value=?').get(scheme, value)?.work;
  const save = db.transaction((input, existingId) => {
    const { title, authors, ids, isbns } = input;
    const fingerprint = authors.length ? JSON.stringify([norm(title), norm(authors[0])]) : null;
    let id = existingId || Object.entries(ids).map(([scheme,value]) => lookup(scheme,value)).find(Boolean)
      || isbns.map(n => lookup('isbn', n)).find(Boolean);
    if (!id && fingerprint) {
      const matches = db.prepare('SELECT id,book FROM book_download_works WHERE fingerprint=?').all(fingerprint).filter(row => {
        const other = JSON.parse(row.book);
        return !(ids.hardcover && other.ids.hardcover && ids.hardcover !== other.ids.hardcover)
          && !(input.subtitle && other.subtitle && norm(input.subtitle) !== norm(other.subtitle));
      });
      if (matches.length === 1) id = matches[0].id;
    }
    id ||= randomUUID();
    const old = get(id);
    const primary = old?.ids.hardcover && !ids.hardcover ? old : input;
    const book = { ...old, ...input, id, title:primary.title, cover: primary.cover || input.cover || old?.cover || null, year: primary.year || input.year || old?.year || null,
      date: input.date || old?.date || null, subtitle: input.subtitle || old?.subtitle || null,
      authors: primary.authors.length ? primary.authors : authors.length ? authors : old?.authors || [], ids: { ...old?.ids, ...ids },
      isbns: [...new Set([...(old?.isbns || []), ...isbns])] };
    db.prepare('INSERT INTO book_download_works VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET fingerprint=coalesce(excluded.fingerprint,fingerprint),book=excluded.book').run(id,book.authors.length ? JSON.stringify([norm(book.title),norm(book.authors[0])]) : null,JSON.stringify(book));
    const alias = db.prepare('INSERT OR IGNORE INTO book_download_ids VALUES (?,?,?)');
    for (const [scheme,value] of Object.entries(ids)) alias.run(scheme,value,id);
    for (const n of isbns) alias.run('isbn',n,id);
    db.prepare('UPDATE book_download_wanted SET book=? WHERE id=?').run(JSON.stringify(book),id);
    return book;
  });
  // Keep IDs already referenced by jobs, history and in-flight client submissions.
  for (const row of db.prepare('SELECT id,book FROM book_download_wanted WHERE id NOT IN (SELECT id FROM book_download_works)').all()) {
    const book = JSON.parse(row.book);
    save({ ...book, ids: book.ids || { hardcover: row.id } }, row.id);
  }
  function record(source, hit) {
    if (!hit?.title || !hit.sourceId || hit.sourceId === 'undefined') return null;
    const series = (Array.isArray(hit.series) ? hit.series : []).filter(x => typeof (x?.name || x) === 'string').slice(0,3);
    const numbered = series.filter(x => x?.name && x.position != null && String(x.position).trim() && Number.isFinite(Number(x.position)));
    // A short description, shown under a followed book on the Downloads page (2026-12-02); kept when a later record has none.
    const about = hit.description && !isPlaceholderDescription(hit.description) ? cleanDescription(hit.description, 1200) : null;
    return save({ title: hit.title, subtitle: hit.subtitle, ids: { [source]: String(hit.sourceId) }, ...(about ? { description: about } : {}),
      authors: (hit.authors || []).filter(a => !a.role || a.role === 'author').map(a => a.name).filter(Boolean),
      ...((hit.authors || []).some(a => a.role === 'editor') ? {editors:hit.authors.filter(a => a.role === 'editor').map(a => a.name).filter(Boolean)} : {}),
      // Its narrators, where the catalog names any: they help pick an audiobook release (audioReleases.js, 2026-12-06).
      ...((hit.authors || []).some(a => a.role === 'narrator') ? { narrators: [...new Set((hit.authors || []).filter(a => a.role === 'narrator').map(a => a.name).filter(Boolean))].slice(0, 6) } : {}),
      isbns: [...new Set([hit.isbn13, hit.isbn10, ...(hit.isbns || [])].map(isbn13).filter(Boolean))],
      year: hit.firstPublished || hit.editionDate?.slice(0,4), cover: hit.coverUrl, date: hit.releaseDate || null,
      // Shown in Find a book and used by its filters (2026-11-30); Hardcover's search leaves them empty.
      ...(hit.publisher ? { publisher: hit.publisher } : {}), ...(hit.language ? { language: String(hit.language).slice(0, 2).toLowerCase() } : {}),
      // Its series names: a release may carry them ("Red Dragon (Hannibal Lecter 1)") without being another book (2026-12-01).
      ...(series.length ? {series:series.map(x => x.name || x)} : {}),
      ...(numbered.length ? {seriesPositions:Object.fromEntries(numbered.map(x => [x.name,Number(x.position)]))} : {}) });
  }
  // A book the library has, as a work to download in another format (2026-12-06): its own ids, ISBNs and series.
  const put = input => save({ ids: {}, isbns: [], authors: [], ...input });
  return { get, record, put };
}
module.exports = { createDownloadCatalog };
