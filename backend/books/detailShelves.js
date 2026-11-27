'use strict';
const { position } = require('./standard');

function metadataSet(raw) {
  let values;
  try { values = JSON.parse(raw); } catch { return new Set(); }
  if (!Array.isArray(values)) return new Set();
  return new Set(values.filter(v => typeof v === 'string').map(v => v.trim().toLowerCase()).filter(Boolean));
}

function sharedCount(source, raw) {
  if (!source.size) return 0;
  let shared = 0;
  for (const value of metadataSet(raw)) if (source.has(value)) shared++;
  return shared;
}

function createDetailShelves(db, authorsOf) {
  const candidates = db.prepare(`SELECT id, title, tags, genres, line, line_index, cover_copy_id, cover_file FROM books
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
    for (const candidate of candidates.iterate({ id: book.id, library })) {
      if (line && line === candidate.line?.trim().toLowerCase()) {
        if (!hasSeries) lineBooks.push(candidate);
        continue;
      }
      if (seriesBooks.has(candidate.id)) continue;
      const sameAuthor = authorBooks.has(candidate.id);
      const shared = sharedCount(sourceTags, candidate.tags);
      if (sameAuthor || shared) {
        matches.push({ candidate, sameAuthor, shared });
      } else if (!matches.length) {
        const genres = sharedCount(sourceGenres, candidate.genres);
        if (genres) genreMatches.push({ candidate, genres });
      }
    }
    // Stable sorts keep catalog title order within a tie.
    lineBooks.sort((a, b) => numberInLine(a) - numberInLine(b));
    matches.sort((a, b) => b.sameAuthor - a.sameAuthor || b.shared - a.shared);
    return {
      lineBooks: lineBooks.map(b => ({ ...card(b), position: b.line_index })),
      recommendations: matches.length ? matches.slice(0, 10).map(({ candidate, sameAuthor, shared }) => {
        let matchReason = shared === 1 ? '1 shared tag' : `${shared} shared tags`;
        if (sameAuthor) matchReason = 'Same author';
        else if (shared > 1 && shared === sourceTags.size) matchReason = `All ${shared} tags match`;
        return { ...card(candidate), matchReason };
      }) : genreMatches.sort((a, b) => b.genres - a.genres).slice(0, 10).map(({ candidate, genres }) => ({
        ...card(candidate), matchReason: genres === 1 ? 'Shared genre' : `${genres} shared genres`,
      })),
    };
  };
}

module.exports = { createDetailShelves };
