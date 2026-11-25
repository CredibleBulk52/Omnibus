import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import PageHeader from '../../components/PageHeader';
import { Loading, ErrorNote } from '../../components/StateMessage';
import BackLink from '../../components/BackLink';
import BookCard from './BookCard';
import { getJson } from './booksApi';
import './books.css';

// An author's books (grouped by series, then the rest) or a series in order (phase 1a, 2026-11-25).
export default function BookGroupPage({ kind }) {
  const { id } = useParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => { setData(null); setError(null); getJson(`/api/bookshelf/${kind === 'author' ? 'authors' : 'series'}/${encodeURIComponent(id)}`).then(setData, e => setError(e.message)); }, [kind, id]);
  const back = <BackLink to={`/books?tab=${kind === 'author' ? 'authors' : 'series'}`} label={kind === 'author' ? 'Authors' : 'Series'} follow />;
  if (error) return <div className="bks-page curated-page">{back}<ErrorNote>{error}</ErrorNote></div>;
  if (!data) return <div className="bks-page curated-page"><Loading /></div>;

  let body;
  if (kind === 'series') {
    body = <div className="bks-grid">{data.books.map(b => <BookCard key={b.id} book={b} showSeries={false} position={b.position} />)}</div>;
  } else {
    const groups = new Map();
    for (const b of data.books) { const k = b.series?.name || ''; (groups.get(k) || groups.set(k, []).get(k)).push(b); }
    const named = [...groups.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b));
    const num = p => { const n = parseFloat(p); return Number.isFinite(n) ? n : 1e9; };
    body = (
      <>
        {named.map(name => (
          <section key={name} className="bks-section">
            <h2 className="bks-h2">{name}</h2>
            <div className="bks-grid">{groups.get(name).sort((a, b) => num(a.series.position) - num(b.series.position)).map(b => <BookCard key={b.id} book={b} showSeries={false} position={b.series.position} />)}</div>
          </section>
        ))}
        {groups.has('') && (
          <section className="bks-section">
            {named.length > 0 && <h2 className="bks-h2">Other books</h2>}
            <div className="bks-grid">{groups.get('').map(b => <BookCard key={b.id} book={b} showSeries={false} />)}</div>
          </section>
        )}
      </>
    );
  }
  return (
    <div className="bks-page">
      <PageHeader title={data.name} note={`${data.books.length} book${data.books.length === 1 ? '' : 's'}`} />
      <div className="curated-page">{back}{body}</div>
    </div>
  );
}
