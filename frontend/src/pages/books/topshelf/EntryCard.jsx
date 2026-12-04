import React from 'react';
import { Link } from 'react-router-dom';
import { BookCover } from '../BookCard';

export function awardText(award, series) {
  const scope = award.book ? (award.book.position && Number(award.book.position) > 0 ? 'Book ' + award.book.position : award.book.title) : series ? 'Whole series' : '';
  return [scope, award.short + ' ' + award.year, award.category].filter(Boolean).join(' · ');
}

function AwardList({ entry, awards }) {
  return <ul className="bks-ts-honours">{awards.map(a =>
    <li className={a.result} key={[a.award,a.year,a.result,a.category,a.book?.id].join('-')}>
      <span>{a.result === 'won' ? 'Winner' : a.result}</span> {awardText(a, entry.series)}
    </li>)}</ul>;
}

export function EntryCard({ entry, hero = false, awards = entry.awards }) {
  const { series, book, title, author } = entry;
  const first = awards[0];
  const label = [title, author?.name && 'by ' + author.name, series && 'Series · ' + series.count + ' books',
    series && series.read + ' of ' + series.count + ' read',
    ...awards.map(a => [a.result, a.name, a.year, a.category, a.book?.title || (series && 'whole series')].filter(Boolean).join(' '))].filter(Boolean).join(', ');
  const sources = awards.filter(a => /^https?:\/\//i.test(a.source));
  return <div className="bks-ts-record"><Link className={'bks-ts-entry' + (hero ? ' bks-ts-feature' : '')}
    to={series ? '/books/series/' + series.id : '/books/book/' + book.id} aria-label={label}>
    <div className="bks-ts-stage" aria-hidden="true">
      <div className="bks-ts-jackets">
        {series?.stack.slice(0,2).map(b => <BookCover key={b.id} book={b} className="bks-ts-back" />)}
        <BookCover book={series?.coverBook || book} className="bks-ts-front" />
        {first && <span className={'bks-ts-seal ' + first.result}>{first.result === 'won' ? 'Winner' : first.result}<b>{first.year}</b></span>}
        {series && awards.some(a => !a.book) && <span className="bks-ts-sash">Series honour</span>}
      </div>
    </div>
    <div className="bks-ts-caption">
      {hero && <div className="bks-ts-overline">In the spotlight</div>}
      {series && <small>Series · {series.count} books</small>}
      <h3>{title}</h3>{author && <p>{author.name}</p>}
      {series && <small>{series.read} of {series.count} read</small>}
      {awards.length > 0 && <AwardList entry={entry} awards={awards} />}
    </div>
  </Link>
    {sources.length > 0 && <details className="bks-ts-sources">
      <summary>Award sources</summary>
      {sources.map(a => <a key={[a.award,a.year,a.result,a.category,a.book?.id].join('-')} href={a.source} target="_blank" rel="noopener noreferrer">
        {awardText(a, series)} · {a.result}
      </a>)}
    </details>}
  </div>;
}

export function Suggest({ kind, onSuggest }) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  async function suggest() {
    setBusy(true); setError('');
    try { await onSuggest(kind); }
    catch { setError('Suggestions could not be loaded. Please try again.'); }
    finally { setBusy(false); }
  }
  return <div><button className="bks-btn" type="button" disabled={busy || !onSuggest} aria-busy={busy} onClick={suggest}>
    {busy ? 'Finding suggestions…' : 'Suggest more with AI'}</button>{error && <p role="alert">{error}</p>}</div>;
}
