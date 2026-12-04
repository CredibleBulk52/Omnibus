import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { BookCover } from '../BookCard';
import { Motif } from '../shelfMotifs';
import { BkEmpty, BkError, BkLoading, BkTitle } from '../ui';
import { EntryCard, Suggest } from './EntryCard';
import { useTopShelf } from './useTopShelf';
import './topShelf.css';

const emblems = { sf_fantasy: 'rocket', horror: 'bat', crime: 'magnifier', literary: 'quill', nonfiction: 'temple', other: 'book' };

function Group({ label, emblem, children, treatment = '' }) {
  return <section className={'bks-ts-group ' + treatment}>
    <h2><Motif name={emblem} />{label}</h2>{children}
  </section>;
}

function Tickets({ entries, coming }) {
  if (!entries.length) return null;
  return <>{coming && <h3 className="bks-ts-overline">Coming soon</h3>}
    <div className="bks-ts-grid">{entries.map(e => <article className="bks-ts-ticket" key={e.key}>
      <EntryCard entry={e} awards={[]} />
      <footer><small>{e.adaptation.kind === 'tv' ? 'Television' : 'Film'} · {e.adaptation.year ?? (coming ? 'Announced' : 'Released')}</small>
        <strong>{e.adaptation.title}</strong></footer>
    </article>)}</div></>;
}

export function TopShelfPage({ isAdmin = false, onSuggest }) {
  const { data, loading, error, reload } = useTopShelf();
  const [show, setShow] = useState('all');
  const [unread, setUnread] = useState(false);
  const heading = <BkTitle eyebrow="Discover" title="Top Shelf" icon="top"
    note={'Prize winners, screen adaptations and critical favourites in ' + (data?.library?.name || 'your library') + '.'} />;
  if (!data) return <div className="bks-wrap bks-top-shelf">{heading}
    {loading ? <BkLoading /> : <BkError onRetry={reload}>{error}</BkError>}</div>;

  const { stats, featured, groups, authors, adapted, acclaimed } = data;
  const suggests = isAdmin && !!onSuggest;   // the AI suggestions come with the Adapted and Acclaimed backends
  const filtered = unread || show !== 'all';
  const result = show === 'winners' ? 'won' : 'shortlisted';
  const known = new Map();
  for (const group of groups) for (const entry of group.entries) {
    known.set(entry.key, [...(known.get(entry.key) || []), ...entry.awards]);
  }
  function matches(entry, awards = known.get(entry.key) || entry.awards) {
    if (unread && (entry.series ? entry.series.read >= entry.series.count : entry.book.finished)) return false;
    return show === 'all' || awards.some(a => a.result === result) || (show === 'winners' && entry.wins > 0 && !awards.length);
  }
  const sections = groups.map(g => ({ ...g, entries: g.entries.map(entry => ({
    entry, awards: entry.awards.filter(a => (g.key === 'other' || a.group === g.key) && (show === 'all' || a.result === result))
  })).filter(({ entry, awards }) => matches(entry, awards) && (show === 'all' || awards.length)) })).filter(g => g.entries.length);
  const screen = adapted.entries.filter(e => matches(e)), coming = adapted.coming.filter(e => matches(e));
  const reviews = acclaimed.entries.filter(e => matches(e));
  const spotlight = featured && matches(featured) ? featured : null;
  const names = authors.filter(a => (!unread || sections.some(g => g.entries.some(({ entry }) => entry.author?.id === a.id)))
    && (show === 'all' || (show === 'winners' ? a.wins : a.shortlisted) > 0));
  const noAwards = !featured && groups.every(group => !group.entries.length);
  const noMatches = !spotlight && !sections.length && !names.length && !screen.length && !coming.length && !reviews.length;
  return <div className="bks-wrap bks-top-shelf">
    {heading}
    <div className="bks-ts-toolbar">
      <div className="bks-ts-stats">{stats.winners} winners · {stats.shortlisted} shortlisted · {stats.awards} awards</div>
      <div role="group" aria-label="Award result" className="bks-ts-filters">
        {['all','winners','shortlisted'].map(value => <button key={value} type="button" aria-pressed={show === value}
          onClick={() => setShow(value)}>{value}</button>)}
      </div>
      <label><input type="checkbox" checked={unread} onChange={e => setUnread(e.target.checked)} /> Unread only</label>
    </div>
    {spotlight && <EntryCard entry={spotlight} hero />}
    {((!filtered && noAwards) || (filtered && noMatches)) && (filtered ? <BkEmpty title="No matching honours"><button className="bks-btn" onClick={() => {setUnread(false); setShow('all');}}>Clear filters</button></BkEmpty>
      : <BkEmpty title="Your hall of honours awaits">Explore the books in <Link to="/books/library">your library</Link>.</BkEmpty>)}
    {sections.map(g => <Group key={g.key} label={g.label} emblem={emblems[g.key]}>
      <div className="bks-ts-grid">{g.entries.map(({ entry, awards }) => <EntryCard key={entry.key} entry={entry} awards={awards} />)}</div>
    </Group>)}
    {names.length > 0 && <Group label="Acclaimed authors" emblem="quill"><div className="bks-ts-grid">{names.map(a =>
      <Link className="bks-ts-author" key={a.id} to={'/books/author/' + a.id}>
        <div className="bks-ts-fan" aria-hidden="true">{a.books.slice(0,4).map(b => <BookCover key={b.id} book={b} />)}</div>
        <h3>{a.name}</h3><small>{a.wins} wins · {a.shortlisted} shortlisted</small>
      </Link>)}</div></Group>}
    {(screen.length > 0 || coming.length > 0 || suggests) && <Group label="Adapted to screen" emblem="comedy" treatment="bks-ts-marquee">
      <Tickets entries={screen} /><Tickets entries={coming} coming />
      {suggests && <Suggest kind="adapted" onSuggest={onSuggest} />}
    </Group>}
    {(reviews.length > 0 || suggests) && <Group label="Critically acclaimed" emblem="book">
      <div className="bks-ts-grid">{reviews.map(e => <article className="bks-ts-review" key={e.key}><EntryCard entry={e} awards={[]} />
        <div className="bks-ts-clipping"><p>{e.acclaim.note}</p>{e.acclaim.sources.map(source =>
          /^https?:\/\//i.test(source.url) ? <a href={source.url} key={source.url} target="_blank" rel="noopener noreferrer">{source.name}</a> : <span key={source.name}>{source.name}</span>)}</div>
      </article>)}</div>{suggests && <Suggest kind="acclaimed" onSuggest={onSuggest} />}
    </Group>}
  </div>;
}
export default TopShelfPage;
