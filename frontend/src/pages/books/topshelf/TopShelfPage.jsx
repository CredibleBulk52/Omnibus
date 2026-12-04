import React from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { BookCover } from '../BookCard';
import { Motif } from '../shelfMotifs';
import { BkEmpty, BkError, BkLoading, BkTitle } from '../ui';
import { EntryCard, Suggest } from './EntryCard';
import { useTopShelf } from './useTopShelf';
import './topShelf.css';
import { CategoryBookcase, HonoursAlbum } from './HonoursAlbum';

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
  const [params, setParams] = useSearchParams();
  const heading = <BkTitle eyebrow="Discover" title="Top Shelf" icon="top"
    note={'Prize winners, screen adaptations and critical favourites in ' + (data?.library?.name || 'your library') + '.'} />;
  if (!data) return <div className="bks-wrap bks-top-shelf">{heading}
    {loading ? <BkLoading /> : <BkError onRetry={reload}>{error}</BkError>}</div>;

  const { featured, groups, authors: names, adapted, acclaimed } = data;
  const chapters = groups.filter(g => g.entries.length);
  const caseKey = params.get('case');
  const selected = chapters.find(g => g.key === caseKey);
  if (caseKey) return <div className="bks-wrap bks-top-shelf">{heading}
    {selected ? <CategoryBookcase key={caseKey} group={selected} /> :
      <BkEmpty title="This shelf is empty"><Link to="/books/top-shelf">Return to Top Shelf</Link></BkEmpty>}
  </div>;
  const chapter = chapters.find(g => g.key === params.get('chapter'))
    || chapters.find(g => g.entries.some(e => e.key === featured?.key)) || chapters[0];
  const screen = adapted.entries, coming = adapted.coming, reviews = acclaimed.entries;
  const suggests = isAdmin && !!onSuggest;
  return <div className="bks-wrap bks-top-shelf">
    {heading}
    {chapter ? <HonoursAlbum groups={chapters} group={chapter} featured={featured}
      selectGroup={key => setParams({chapter:key}, {replace:true})} /> :
      <BkEmpty title="Your hall of honours awaits">Explore the books in <Link to="/books/library">your library</Link>.</BkEmpty>}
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

