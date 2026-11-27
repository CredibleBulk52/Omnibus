import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { BkTitle, BkBack, BkLoading, BkError } from './ui';
import { Bookcase, WoodShelf } from './shelves';
import { getJson } from './booksApi';

// A series in reading order on a bookcase, or an author's, a genre's or a tag's books: one shelf per series, then
// the rest (2026-11-25 visual pass; genres and tags 2026-11-27).
const API = { author: 'authors', series: 'series', genre: 'genres', tag: 'tags' };
const BACK = { author: ['/books/authors', 'Authors'], series: ['/books/series', 'Series'], genre: ['/books/shelves', 'My Shelves'], tag: ['/books/shelves', 'My Shelves'] };
export default function BookGroupPage({ kind }) {
  const { id } = useParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => { setData(null); setError(null); getJson(`/api/bookshelf/${API[kind]}/${encodeURIComponent(id)}`).then(setData, e => setError(e.message)); }, [kind, id]);
  useEffect(() => { if (data) document.title = `${data.name} · Books · Omnibus`; }, [data]);
  const back = <BkBack to={BACK[kind][0]} label={BACK[kind][1]} />;
  if (error) return <div className="bks-wrap">{back}<BkError>{error}</BkError></div>;
  if (!data) return <div className="bks-wrap"><BkLoading /></div>;

  let body;
  let note = `${data.books.length} book${data.books.length === 1 ? '' : 's'} here`;
  // A genre: its tags as links; a tag: its genre.
  if (kind === 'genre' && data.tags?.length) note = <>{note} · {data.tags.map((t, i) => <React.Fragment key={t.name}>{i > 0 && ', '}<Link to={`/books/tag/${encodeURIComponent(t.name)}`}>{t.name}</Link> ({t.books})</React.Fragment>)}</>;
  if (kind === 'tag' && data.genre) note = <>{note} · in <Link to={`/books/genre/${encodeURIComponent(data.genre)}`}>{data.genre}</Link></>;
  if (kind === 'series') {
    const who = [...new Map(data.books.flatMap(b => b.authors).map(a => [a.id, a])).values()];
    if (who.length) note = <>by {who.map((a, i) => <React.Fragment key={a.id}>{i > 0 && ', '}<Link to={`/books/author/${a.id}`}>{a.name}</Link></React.Fragment>)} · {note}, in reading order</>;
    body = <Bookcase books={data.books} tags label={`${data.name}, in reading order`} />;
  } else {
    const groups = new Map();
    for (const b of data.books) { const k = b.series?.id || ''; (groups.get(k) || groups.set(k, []).get(k)).push(b); }
    const named = [...groups.keys()].filter(Boolean).sort((a, b) => groups.get(a)[0].series.name.localeCompare(groups.get(b)[0].series.name));
    const num = p => { const n = parseFloat(p); return Number.isFinite(n) ? n : 1e9; };
    body = (
      <div className="bks-stack">
        {named.length > 0 && (
          <div className="bks-series-shelves">
            {named.map(sid => {
              const books = groups.get(sid).sort((a, b) => num(a.series.position) - num(b.series.position));
              return (
                <section key={sid} className="bks-series-shelf" aria-label={books[0].series.name}>
                  <header className="bks-series-head">
                    <Link to={`/books/series/${sid}`} className="bks-plate">{books[0].series.name}</Link>
                    <span className="bks-muted">{books.length} book{books.length === 1 ? '' : 's'} here</span>
                  </header>
                  <WoodShelf books={books} tags label={`${books[0].series.name}, in reading order`} />
                </section>
              );
            })}
          </div>
        )}
        {groups.has('') && (
          <section aria-label="Other books">
            {named.length > 0 && <h2 className="bks-h2 bks-stack-head">Standalones and other books</h2>}
            <Bookcase books={groups.get('')} label={`${data.name}: other books`} />
          </section>
        )}
      </div>
    );
  }
  return (
    <div className="bks-wrap">
      <BkTitle icon={kind === 'author' ? 'authors' : kind === 'series' ? 'series' : 'shelves'} eyebrow={kind === 'genre' ? 'Genre' : kind === 'tag' ? 'Tag' : undefined} back={back} title={data.name} note={note} />
      {body}
    </div>
  );
}
