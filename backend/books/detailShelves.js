'use strict';
const { position } = require('./standard');
const L = require('./libScope');

function metadataSet(raw) {
  let values;
  try { values = JSON.parse(raw); } catch { return new Map(); }
  const labels = new Map();
  for (const v of Array.isArray(values) ? values : []) {
    if (typeof v !== 'string' || !v.trim()) continue;
    const key = v.trim().toLowerCase();
    if (!labels.has(key)) labels.set(key, v.trim());
  }
  return labels;
}

function sharedLabels(source, raw) {
  if (!source.size) return [];
  const candidate = metadataSet(raw);
  return [...source].filter(([key]) => candidate.has(key)).map(([, label]) => label);
}

function createDetailShelves(db, authorsOf) {
  const candidates = db.prepare(`SELECT id, title, tags, genres, line, line_index, cover_copy_id, cover_file, library_id FROM books
    WHERE id <> @id AND (@library IS NULL OR library_id = @library)
    ORDER BY COALESCE(NULLIF(sort_title, ''), title) COLLATE NOCASE, id`);
  const byAuthor = db.prepare(`SELECT DISTINCT other.book_id FROM book_credits source JOIN book_credits other
    ON other.person_id = source.person_id WHERE source.book_id = ? AND source.role = 'author' AND other.role = 'author'`).pluck();
  const inSeries = db.prepare(`SELECT DISTINCT other.book_id FROM book_series_entries source JOIN book_series_entries other
    ON other.series_id = source.series_id WHERE source.book_id = ?`).pluck();
  const card = b => ({ id: b.id, title: b.title, authors: authorsOf.all(b.id), hasCover: !!(b.cover_copy_id || b.cover_file) });
  const numberInLine = b => Number(position(b.line_index) ?? Infinity);

  return function detailShelves(book, hasSeries, library) {
    const line = book.line?.trim().toLowerCase();
    const sourceTags = metadataSet(book.tags);
    const sourceGenres = metadataSet(book.genres);
    const authorBooks = new Set(byAuthor.all(book.id));
    const seriesBooks = hasSeries ? new Set(inSeries.all(book.id)) : new Set();
    const lineBooks = [], matches = [], genreMatches = [];
    // library: one id, or a limited user's ids (libScope.js), checked here.
    for (const candidate of candidates.iterate({ id: book.id, library: L.one(library) })) {
      if (Array.isArray(library) && !L.has(library, candidate.library_id)) continue;
      if (line && line === candidate.line?.trim().toLowerCase()) {
        if (!hasSeries) lineBooks.push(candidate);
        continue;
      }
      if (seriesBooks.has(candidate.id)) continue;
      const sameAuthor = authorBooks.has(candidate.id);
      const shared = sharedLabels(sourceTags, candidate.tags);
      if (sameAuthor || shared.length) {
        matches.push({ candidate, sameAuthor, shared });
      } else if (!matches.length) {
        const genres = sharedLabels(sourceGenres, candidate.genres);
        if (genres.length) genreMatches.push({ candidate, genres });
      }
    }
    // Stable sorts keep catalog title order within a tie.
    lineBooks.sort((a, b) => numberInLine(a) - numberInLine(b));
    matches.sort((a, b) => b.sameAuthor - a.sameAuthor || b.shared.length - a.shared.length);
    return {
      lineBooks: lineBooks.map(b => ({ ...card(b), position: b.line_index })),
      recommendations: matches.length ? matches.slice(0, 10).map(({ candidate, sameAuthor, shared }) => {
        let matchReason = shared.length === 1 ? '1 shared tag' : `${shared.length} shared tags`;
        if (sameAuthor) matchReason = 'Same author';
        else if (shared.length > 1 && shared.length === sourceTags.size) matchReason = `All ${shared.length} tags match`;
        return { ...card(candidate), matchReason, matchLabels: shared };
      }) : genreMatches.sort((a, b) => b.genres.length - a.genres.length).slice(0, 10).map(({ candidate, genres }) => ({
        ...card(candidate), matchReason: genres.length === 1 ? 'Shared genre' : `${genres.length} shared genres`, matchLabels: genres,
      })),
    };
  };
}

module.exports = { createDetailShelves };
