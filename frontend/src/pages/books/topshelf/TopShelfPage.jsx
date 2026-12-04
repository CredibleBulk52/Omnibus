import React from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { BookCover } from '../BookCard';
import { Motif } from '../shelfMotifs';
import { BkEmpty, BkError, BkLoading, BkTitle } from '../ui';
import ScreeningRoom from './ScreeningRoom';
import { useTopShelf } from './useTopShelf';
import './topShelf.css';
import { CategoryBookcase, HonoursAlbum } from './HonoursAlbum';

function Group({ label, emblem, children, treatment = '' }) {
  return <section className={'bks-ts-group ' + treatment}>
    <h2><Motif name={emblem} />{label}</h2>{children}
  </section>;
}

export function TopShelfPage() {
  const { data, loading, error, reload } = useTopShelf();
  const [params, setParams] = useSearchParams();
  const heading = <BkTitle eyebrow="Discover" title="Top Shelf" icon="top"
    note={'Prize winners and screen adaptations in ' + (data?.library?.name || 'your library') + '.'} />;
  if (!data) return <div className="bks-wrap bks-top-shelf">{heading}
    {loading ? <BkLoading /> : <BkError onRetry={reload}>{error}</BkError>}</div>;

  const { featured, groups, authors: names, adapted } = data;
  const chapters = groups.filter(g => g.entries.length);
  const caseKey = params.get('case');
  const cinema = {key:"adapted", label:"Adapted to screen", entries:adapted.entries};
  const selected = caseKey === cinema.key && cinema.entries.length ? cinema : chapters.find(g => g.key === caseKey);
  if (caseKey) return <div className="bks-wrap bks-top-shelf">{heading}
    {selected ? <CategoryBookcase key={caseKey} group={selected} /> :
      <BkEmpty title="This shelf is empty"><Link to="/books/top-shelf">Return to Top Shelf</Link></BkEmpty>}
  </div>;
  const chapter = chapters.find(g => g.key === params.get('chapter'))
    || chapters.find(g => g.entries.some(e => e.key === featured?.key)) || chapters[0];
  return <div className="bks-wrap bks-top-shelf">
    {heading}
    {chapter ? <HonoursAlbum groups={chapters} group={chapter} featured={featured}
      selectGroup={key => setParams({chapter:key}, {replace:true})} /> :
      <BkEmpty title="Your hall of honours awaits">Explore the books in <Link to="/books/library">your library</Link>.</BkEmpty>}
    {cinema.entries.length > 0 && <ScreeningRoom group={cinema} />}
    {names.length > 0 && <Group label="Acclaimed authors" emblem="quill"><div className="bks-ts-grid">{names.map(a =>
      <Link className="bks-ts-author" key={a.id} to={'/books/author/' + a.id}>
        <div className="bks-ts-fan" aria-hidden="true">{a.books.slice(0,4).map(b => <BookCover key={b.id} book={b} />)}</div>
        <h3>{a.name}</h3><small>{a.wins} wins · {a.shortlisted} shortlisted</small>
      </Link>)}</div></Group>}
  </div>;
}
export default TopShelfPage;

