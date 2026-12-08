import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { BkTitle, BkBack, BkLoading, BkError } from './ui';
import { Bookcase, SignShelf } from './shelves';
import { getJson } from './booksApi';
import { SaveBooksButton } from './reader/saveOffline';
import ManageMenu from '../../components/ManageMenu';
import { isAdmin, useAppSettings } from '../../App';
import SeriesSettings from './admin/SeriesSettings';
import AddToShelf from './shelf/AddToShelf';

// A series in reading order on a bookcase, or an author's, a genre's or a tag's books: one shelf per series, then
// the rest (2026-11-25 visual pass; genres and tags 2026-11-27).
const API = { author: 'authors', series: 'series', genre: 'genres', tag: 'tags' };
const BACK = { author: ['/books/authors', 'Authors'], series: ['/books/series', 'Series'], genre: ['/books/genres', 'Genres'], tag: ['/books/genres', 'Genres'] };
export default function BookGroupPage({ kind }) {
  const { id } = useParams();
  const settings = useAppSettings();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [rev, setRev] = useState(0), [manageOpen, setManageOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  useEffect(() => { setError(null); getJson(`/api/bookshelf/${API[kind]}/${encodeURIComponent(id)}`).then(setData, e => setError(e.message)); }, [kind, id, rev]);
  useEffect(() => { setData(null); }, [kind, id]);
  useEffect(() => { if (data) document.title = `${data.name} · Books · Omnibus`; }, [data]);
  const back = <BkBack to={BACK[kind][0]} label={BACK[kind][1]} />;
  if (error) return <div className="bks-wrap">{back}<BkError>{error}</BkError></div>;
  if (!data) return <div className="bks-wrap"><BkLoading /></div>;

  let body;
  let note = `${data.books.length} book${data.books.length === 1 ? '' : 's'} here`;
  // A genre: its tags as links; a tag: its genre.
  if (kind === 'genre' && data.tags?.length) note = <>{note} · {data.tags.map((t, i) => <React.Fragment key={t.name}>{i > 0 && ', '}<Link to={`/books/tag/${encodeURIComponent(t.name)}`}>{t.name}</Link> ({t.books})</React.Fragment>)}</>;
  if (kind === 'tag' && data.genre) note = <>{note} · in <Link to={`/books/genre/${encodeURIComponent(data.genre)}`}>{data.genre}</Link></>;
  // A broader tag lists the tags it gathers; a tag under one names it (2026-12-08).
  const tagLink = t => <Link key={t} to={`/books/tag/${encodeURIComponent(t)}`}>{t}</Link>;
  if (kind === 'tag' && data.includes?.length) note = <>{note} · gathers {data.includes.map((t, i) => <React.Fragment key={t}>{i > 0 && ', '}{tagLink(t)}</React.Fragment>)}</>;
  if (kind === 'tag' && data.broader) note = <>{note} · part of {tagLink(data.broader)}</>;
  if (kind === 'series') {
    const who = [...new Map(data.books.flatMap(b => b.authors).map(a => [a.id, a])).values()];
    if (who.length) note = <>by {who.map((a, i) => <React.Fragment key={a.id}>{i > 0 && ', '}<Link to={`/books/author/${a.id}`}>{a.name}</Link></React.Fragment>)} · {note}, in reading order</>;
    // A world and the series inside it; a series and its world (2026-11-27, series.js).
    const links = list => list.map((c, i) => <React.Fragment key={c.id}>{i > 0 && ', '}<Link to={`/books/series/${c.id}`}>{c.name}</Link></React.Fragment>);
    if (data.parent) note = <>{note} · part of {links([data.parent])}</>;
    if (data.children?.length) note = <>{note} · series in it: {links(data.children)}</>;
    if (data.kind === 'line' || data.kind === 'none') note = data.kind === 'line' ? 'Set aside as a publisher\'s line: its books carry it as their line.' : 'Set aside: not a series.';
    body = data.books.length ? <Bookcase books={data.books} tags label={`${data.name}, in reading order`} /> : null;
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
              const books = groups.get(sid).sort((a, b) => num(a.series.position) - num(b.series.position) || (a.year ?? 1e5) - (b.year ?? 1e5));   // unnumbered: by year
              return <SignShelf key={sid} small className="bks-series-shelf" name={books[0].series.name} to={`/books/series/${sid}`}
                aside={<span className="bks-volume-count">{books.length} book{books.length === 1 ? '' : 's'} here</span>}
                books={books} tags label={`${books[0].series.name}, in reading order`} />;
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
  const settings_ = kind === 'series' && isAdmin() ? <SeriesSettings series={data} onChanged={() => setRev(r => r + 1)} /> : null;
  const settingsFirst = data.by === 'auto' && !data.sure;
  return (
    <div className="bks-wrap">
      <BkTitle icon={kind === 'author' ? 'authors' : kind === 'series' ? 'series' : 'shelves'} eyebrow={kind === 'genre' ? 'Genre' : kind === 'tag' ? (data.includes?.length ? 'Broader tag' : 'Tag') : data.kind === 'world' ? 'World' : undefined} back={back} title={data.name} note={note}>
        {/* One row of actions under the title (2026-12 clean-up: loose children each took a grid cell). */}
        <div className="bks-title-actions">
        {['series','author'].includes(kind) && (isAdmin() || settings.download_manager_admin_only !== 'true') &&
          <Link className="bks-btn" to={'/books/downloads?tab='+(kind==='author' ? 'authors' : 'series')+'&follow='+encodeURIComponent(data.name)}>Follow {kind}</Link>}
        {kind === 'series' && data.books.length > 0 && <button type="button" className="bks-btn" onClick={() => setAdding(true)}>＋ Add series to a shelf</button>}
        {/* Manage series (2026-12-06): the series' ebooks on this device, one time. */}
        {kind === 'series' && data.books.length > 0 && <ManageMenu id="series-manage-panel" className="bks-manage" open={manageOpen} setOpen={setManageOpen} label="Manage series">
          <div className="manage-menu-label">On this device</div>
          <SaveBooksButton books={data.books} what="this series" className="" />
        </ManageMenu>}
        </div>
      </BkTitle>
      {adding && <AddToShelf seriesId={id} title={data.name} onClose={() => setAdding(false)} />}
      {/* The admin's "What this is" panel goes under the shelf, unless Omnibus flagged the series to check (2026-12 clean-up). */}
      {settingsFirst && settings_}
      {body}
      {!settingsFirst && settings_}
    </div>
  );
}
