import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { BookCover } from '../BookCard';
import { LecternShelf, SpotlightReading } from './HonoursAlbum';
import './screeningRoom.css';

function Credit({ credit }) {
  return <li className="screen-credit">
    <span>{credit.year ?? '—'}</span>
    <div><strong>{credit.title}</strong>
      <small>{credit.kind === 'tv' ? 'Television' : 'Film'}
        {(credit.book || credit.basedOn) && <> · Based on {credit.book
          ? <Link to={'/books/book/' + credit.book.id}>{credit.book.title}</Link>
          : credit.basedOn}</>}
      </small>
    </div>
    {/^https?:\/\//i.test(credit.source) && <a href={credit.source} target="_blank" rel="noreferrer"
      aria-label={'Wikidata source for ' + credit.title}>Source ↗</a>}
  </li>;
}

function Credits({ credits }) {
  return <ul className="screen-credits">{credits.map((credit,i) =>
    <Credit key={credit.source || i} credit={credit} />)}</ul>;
}

export default function ScreeningRoom({ group }) {
  const [chosen,setChosen] = useState(null);
  const index = Math.max(0, group.entries.findIndex(entry => entry.key === chosen));
  const entry = group.entries[index];
  const credits = entry.adaptations?.length ? entry.adaptations : [entry.adaptation].filter(Boolean);
  const cover = entry.series?.coverBook || entry.book;
  const href = entry.series ? '/books/series/' + entry.series.id : '/books/book/' + entry.book.id;
  return <section className="hr-album screen-room" aria-label={group.label}>
    <div className="screen-frame">
      <header className="screen-marquee"><h2>{group.label}</h2></header>
      <div className="screen-spread">
        <div className="screen-stage"><Link to={href} aria-label={'Open ' + entry.title}><BookCover book={cover} /></Link></div>
        <div className="screen-paper" key={entry.key} tabIndex={0} role="region" aria-label="Screening program" aria-live="polite">
          <small>Screening program · {entry.series ? 'Series' : 'Book'}</small>
          <h3>{entry.title}</h3>
          {entry.author?.id ? <Link to={'/books/author/' + entry.author.id}>{entry.author.name}</Link> : entry.author?.name}
          <div className="hr-reading screen-reading">
            <SpotlightReading entry={entry} awards={entry.awards} />
          </div>
          <Credits credits={credits.slice(0,2)} />
          {credits.length > 2 && <details><summary>Earlier adaptations ({credits.length - 2})</summary>
            <Credits credits={credits.slice(2)} /></details>}
          <Link className="screen-open" to={href}>Open {entry.series ? 'series' : 'book'} in library →</Link>
        </div>
      </div>
    </div>
    <LecternShelf group={group} index={index} choose={next => { if (next) setChosen(next.key); }} />
  </section>;
}
