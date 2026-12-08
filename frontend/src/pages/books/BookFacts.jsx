import React from 'react';
import { ExtraChips } from './ExtraTags';
import { Link } from 'react-router-dom';
import { fileSize, shelfLabels, shelfOf } from './booksApi';
import ShelvingRow from './ShelvingRow';
import AudioFacts from './AudioFacts';

// The book page's Metadata tab (2026-12-01; user: "sparse and not useful"): what a reader looks for, in groups:
// this edition, who made it, its series, where it is shelved, your reading, the library's copy and its identifiers
// (linked to where they lead). Empty rows are left out; a group with nothing in it is left out.
const languages = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(undefined, { type: 'language', fallback: 'none' }) : null;
const languageName = code => { if (!code) return null; try { return (/^[a-z]{2,3}(-|$)/i.test(code) && languages?.of(code)) || code; } catch { return code; } };
const ROLES = { author: ['Author', 'Authors'], editor: ['Editor', 'Editors'], translator: ['Translator', 'Translators'], illustrator: ['Illustrator', 'Illustrators'],
  narrator: ['Narrator', 'Narrators'], contributor: ['Contributor', 'Contributors'] };
const ID_NAMES = { isbn: 'ISBN', asin: 'ASIN', google: 'Google Books', hardcover: 'Hardcover', openlibrary_work: 'Open Library (work)', openlibrary_edition: 'Open Library (edition)', calibre_uuid: 'Calibre id' };
const ID_LINKS = {
  isbn: v => `https://openlibrary.org/isbn/${encodeURIComponent(v.replace(/-/g, ''))}`, openlibrary_work: v => `https://openlibrary.org/works/${encodeURIComponent(v)}`,
  openlibrary_edition: v => `https://openlibrary.org/books/${encodeURIComponent(v)}`, google: v => `https://books.google.com/books?id=${encodeURIComponent(v)}`,
  hardcover: v => (/^\d+$/.test(v) ? null : `https://hardcover.app/books/${encodeURIComponent(v)}`),
};
const SOURCES = { file: 'Book file', openlibrary: 'Open Library', hardcover: 'Hardcover', google: 'Google Books',
  edit: 'Manual edits', lookup: 'Catalog lookup', review: 'Reviewed match', ai: 'AI review', assistant: 'AI review', web: 'Web research', text: 'Book text' };
const FILE_SOURCES = { 'metadata.opf': 'OPF sidecar', 'metadata.json': 'JSON sidecar', epub: 'EPUB metadata', pdf: 'PDF metadata', kindle: 'Kindle metadata', 'file name': 'Filename' };
export const seriesTitle = entry => entry.position != null && entry.position !== '' ? `Book ${entry.position} · ${entry.title}` : entry.title;
const date = s => (s ? new Date(String(s).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? '' : 'Z')).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }) : null);
const editionDate = s => {
  if (!s) return null;
  const m = String(s).match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/);
  if (!m) return s;
  if (!m[2]) return m[1];
  return new Date(Date.UTC(+m[1], +m[2] - 1, +(m[3] || 1))).toLocaleDateString(undefined, { year: 'numeric', month: 'long', ...(m[3] ? { day: 'numeric' } : {}), timeZone: 'UTC' });
};
// About 1.7 minutes a page at an average reading pace (about 250 words a minute, about 400 words a page).
const readingTime = pages => { if (!pages) return null; const h = pages * 1.7 / 60; return h < 1 ? 'under an hour' : `about ${Math.round(h)} hour${Math.round(h) === 1 ? '' : 's'}`; };

function Group({ title, rows, collapsible = false }) {
  const shown = (rows || []).filter(([, v]) => v != null && v !== '' && v !== false && !(Array.isArray(v) && !v.length));
  if (!shown.length) return null;
  const facts = <dl className="bks-facts">{shown.map(([label, value], i) => <React.Fragment key={i}><dt>{label}</dt><dd>{value}</dd></React.Fragment>)}</dl>;
  return collapsible ? <details className="bks-facts-group bks-facts-identifiers"><summary>{title} ({shown.length})</summary>{facts}</details>
    : <section className="bks-facts-group" aria-label={title}><h3>{title}</h3>{facts}</section>;
}
const list = (items, sep = ', ') => items.map((x, i) => <React.Fragment key={i}>{i > 0 && sep}{x}</React.Fragment>);

export default function BookFacts({ book, mine, admin }) {
  const credits = book.credits?.length ? book.credits : book.authors.map(a => ({ ...a, role: a.role || 'author' }));
  const byRole = new Map();
  for (const c of credits) { if (!byRole.has(c.role)) byRole.set(c.role, []); byRole.get(c.role).push(c); }
  const people = [...byRole].map(([role, ps]) => [(ROLES[role] || [role[0].toUpperCase() + role.slice(1), role])[ps.length === 1 ? 0 : 1],
    list(ps.map(p => <Link key={p.id} to={`/books/author/${encodeURIComponent(p.id)}`}>{p.name}</Link>))]);

  const ids = [];
  const seen = new Set();
  const addId = (scheme, value) => { const k = `${scheme}:${String(value).replace(/-/g, '')}`; if (!value || seen.has(k)) return; seen.add(k); ids.push({ scheme, value }); };
  addId('isbn', book.isbn); addId('asin', book.asin);
  for (const i of book.identifiers || []) if (i.scheme !== 'calibre_uuid' || admin) addId(i.scheme, i.value);

  const place = mine?.place;
  const status = !mine ? null : !place ? 'Not started' : place.finished ? `Finished${place.finishedAt ? ` on ${date(place.finishedAt)}` : ''}`
    : `Reading · ${Math.round((place.fraction || 0) * 100)}%${place.chapter ? ` · ${place.chapter}` : ''}`;
  const marks = mine && [mine.bookmarks && `${mine.bookmarks} bookmark${mine.bookmarks === 1 ? '' : 's'}`, mine.highlights && `${mine.highlights} highlight${mine.highlights === 1 ? '' : 's'}`,
    mine.notes && `${mine.notes} note${mine.notes === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
  const size = book.copies.reduce((n, c) => n + (c.size || 0), 0);
  const sources = [...new Set((book.sources || []).flatMap(s => s.split('+')).map(s => SOURCES[s.trim()] || s.trim()).filter(Boolean))];

  return <div className="bks-facts-grid">
    <Group title="This edition" rows={[
      ...people,
      ['Publisher', book.publisher],
      ['Published', editionDate(book.editionDate) || book.year],
      ['First published', book.firstPublished && book.firstPublished !== book.year ? book.firstPublished : null],
      ['Publisher’s line', book.line && [book.line.name, book.line.number && `#${book.line.number}`].filter(Boolean).join(' ')],
      ['Language', languageName(book.language)],
      ['Pages', book.pages && `${book.pages} · ${readingTime(book.pages)} to read`],
    ]} />
    {book.series.length > 0 && <Group title="Series" rows={book.series.map(s => [s.name,
      <>{s.position != null && s.position !== '' && <>Book {s.position} · </>}<Link to={`/books/series/${encodeURIComponent(s.id)}`}>{s.count ? `${s.count} ${s.count === 1 ? 'title' : 'titles'} in your library` : 'See the series'}</Link>
        {s.next && <div>Next in library · <Link to={`/books/book/${encodeURIComponent(s.next.id)}`}>{seriesTitle(s.next)}</Link></div>}</>])} />}
    <Group title="Shelved under" rows={[
      ['Shelf', shelfLabels[shelfOf(book)]],
      ['Shelved in', (book.shelving || (admin && (book.kind === 'fiction' || book.kind === 'nonfiction'))) && <ShelvingRow key={`${book.id}|${JSON.stringify(book.shelving?.shelves || [])}`} bookId={book.id} kind={book.kind} shelving={book.shelving} admin={admin} />],
      ['Audience', book.audience && book.audience[0].toUpperCase() + book.audience.slice(1)],
      ['Genres', book.genres.length > 0 && <span className="bks-chips">{book.genres.map(g => <Link key={g} className="bks-chip" to={`/books/genre/${encodeURIComponent(g)}`}>{g}</Link>)}</span>],
      ['Tags', book.tags?.length > 0 && <span className="bks-chips">{book.tags.map(t => <Link key={t} className="bks-chip bks-chip-tag" to={`/books/tag/${encodeURIComponent(t)}`}>{t}</Link>)}</span>],
      ['Additional tags', book.extra?.length > 0 && <ExtraChips extra={book.extra} />],
    ]} />
    {mine && <Group title="Your reading" rows={[['Status', status], ['Started', place && !place.finished ? date(place.startedAt) : null],
      ['Last read', place && date(place.updatedAt)], ['Your notes', marks || null]]} />}
    <Group title="In this library" rows={[
      ['Library', book.library],
      ['Added', date(book.addedAt)],
      ['Formats', book.copies.length > 0 && `${book.copies.map(c => `${c.kind === 'audio' ? 'Audiobook, ' : ''}${c.format.toUpperCase()} (${fileSize(c.size)})`).join(', ')}${book.copies.length > 1 ? ` · ${fileSize(size)} in all` : ''}`],
      ['Details from', sources.join(', ')],
      ['Title identified from', admin && (FILE_SOURCES[book.identifiedBy] || book.identifiedBy)],
    ]} />
    <AudioFacts book={book} admin={admin} Group={Group} />
    {ids.length > 0 && <Group title="Identifiers" collapsible rows={ids.map(({ scheme, value }) => {
      const href = ID_LINKS[scheme]?.(value);
      return [ID_NAMES[scheme] || scheme, href ? <a href={href} target="_blank" rel="noopener noreferrer">{value}</a> : value];
    })} />}
  </div>;
}
