import React from 'react';
import { Link } from 'react-router-dom';
import { BookCover, clothFor } from '../BookCard';
import { authorLine, seriesJacket } from '../booksApi';

// The Series and Authors views of the Library page (split from BooksHome.jsx, 2026-12 clean-up).
const portraits = import.meta.glob('../assets/author-photos/*.{jpg,jpeg,png,webp}', {
  eager: true, import: 'default',
});
const portraitById = new Map(Object.entries(portraits).map(([path, url]) => [
  path.split('/').pop().replace(/\.[^.]+$/, ''), url,
]));

export function SeriesCatalog({ series, filtered }) {
  const largest = series.reduce((best, item) => item.books > best.books ? item : best);
  const spotlight = !filtered && series.length > 3 && largest.books >= 3;
  return (
    <>
      {spotlight && <SeriesSpotlight series={largest} />}
      {spotlight && <h2 className="bks-series-index-heading">Series A–Z</h2>}
      <ul className="bks-series-grid" aria-label="Series in the library">
        {series.map(item => <li key={item.id}><SeriesCard series={item} /></li>)}
      </ul>
    </>
  );
}

export function SeriesSpotlight({ series }) {
  const lead = seriesJacket(series);
  const companions = (series.entries || []).filter(book => book.hasCover && book.id !== lead.id).slice(0, 2);
  return (
    <Link className="bks-series-spotlight" to={`/books/series/${series.id}`}>
      <div className="bks-series-imprint">
        <span className="bks-series-kicker">Largest series</span>
        <h2>{series.name}</h2>
        <span className="bks-series-holdings">{series.books} books in your library</span>
        <span className="bks-series-open">Explore series <span aria-hidden="true">→</span></span>
      </div>
      <div className="bks-series-display" aria-hidden="true">
        <div className="bks-series-display-books">
          {companions.map((book, i) => <BookCover key={book.id} book={book} className={`bks-display-side side-${i + 1}`} />)}
          <BookCover book={lead} className="bks-display-lead" />
        </div>
      </div>
    </Link>
  );
}

export function SeriesCard({ series }) {
  const lead = seriesJacket(series);
  const authors = authorLine(series.authors);
  return (
    <Link className="bks-series-card" to={`/books/series/${series.id}`} title={series.name}>
      <BookCover book={lead} />
      <div className="bks-series-entry">
        <strong>{series.name}</strong>
        {authors && <span className="bks-series-contributors">{authors}</span>}
        <span className="bks-series-entry-foot">{series.books} {series.books === 1 ? 'book' : 'books'}<span aria-hidden="true">↗</span></span>
      </div>
    </Link>
  );
}

export function authorSortName(author) {
  return author.sort_name || author.name;
}

export function AuthorDirectory({ authors, grouped }) {
  if (!grouped) return <div className="bks-author-grid">{authors.map(author => <AuthorCard key={author.id} author={author} />)}</div>;
  const groups = new Map();
  for (const author of authors) {
    const initial = authorSortName(author).trim().normalize('NFD').replace(/\p{M}/gu, '').toLocaleUpperCase()[0] || '#';
    if (!groups.has(initial)) groups.set(initial, []);
    groups.get(initial).push(author);
  }
  return <>
    {groups.size > 1 && <nav className="bks-alphabet" aria-label="Jump to author initial">{[...groups.keys()].map(letter =>
      <a key={letter} href={`#authors-${letter}`}>{letter}</a>)}</nav>}
    {[...groups].map(([letter, list]) => <section key={letter} className="bks-letter-section" aria-labelledby={`authors-${letter}`}>
      <h2 id={`authors-${letter}`}>{letter}</h2>
      <div className="bks-author-grid">{list.map(author => <AuthorCard key={author.id} author={author} />)}</div>
    </section>)}
  </>;
}

export function AuthorCard({ author }) {
  const [cloth, shade] = clothFor(author.name);
  const words = author.name.trim().split(/\s+/);
  const initials = (words[0][0] + (words.length > 1 ? words.at(-1)[0] : '')).toLocaleUpperCase();
  const photo = portraitById.get(String(author.id));
  return <Link className="bks-author-card" to={`/books/author/${author.id}`}>
    <span className="bks-bookplate" style={{ '--cloth-a': cloth, '--cloth-b': shade }} aria-hidden="true">
      {initials}{photo && <img src={photo} alt="" loading="lazy" onError={e => { e.currentTarget.hidden = true; }} />}
    </span>
    <strong>{author.name}</strong><span className="bks-muted">{author.books} {author.books === 1 ? 'book' : 'books'}</span>
  </Link>;
}
