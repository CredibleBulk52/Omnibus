import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import ReadButton, { canReadBook } from '../reader/ReadButton';
import NightstandButton from '../shelf/NightstandButton';
import NominateButton from '../club/NominateButton';
import ListenButton, { canListenBook } from '../reader/ListenButton';
import GetFormat from '../reader/GetFormat';
import { SHELVES_CHANGED } from '../shelf/AddToShelf';
import { BookCover } from '../BookCard';
import { Bookcase } from '../shelves';
import { getJson } from '../booksApi';
import { BkEmpty, BkError, BkLoading } from '../ui';
import { awardText } from './EntryCard';
import { withEdition } from './useTopShelf';
import './honoursAlbum.css';

const fabrics = {
  sf_fantasy: ['#334459', '✧'], nonfiction: ['#45523b', '❧'],
  other: ['#633841', '✥'], horror: ['#532d40', '☾'],
  literary: ['#553e59', '❦'], crime: ['#285050', '◇'],
};
const fabric = key => fabrics[key] || fabrics.other;
const coverOf = entry => entry.series?.coverBook || entry.book;
const hrefOf = entry => entry.series ? '/books/series/' + entry.series.id : '/books/book/' + entry.book.id;

export function SpotlightReading({ entry, awards = [] }) {
  const volume = coverOf(entry);
  const [metadata, setMetadata] = useState(null);
  const [seriesDescription, setSeriesDescription] = useState('');
  const [shelves, setShelves] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const url = '/api/bookshelf/books/' + encodeURIComponent(volume.id);
  useEffect(() => {
    const controller = new AbortController();
    const opts = {signal:controller.signal};
    getJson(url, opts).then(setMetadata, () => setMetadata({}));
    if (entry.series) {
      getJson('/api/bookshelf/series/' + encodeURIComponent(entry.series.id), opts)
        .then(data => setSeriesDescription(data.description || ''), () => {});
    }
    let request = 0;
    function loadShelves() {
      const current = ++request;
      getJson(url + '/shelves', opts).then(data => {
        if (current === request && !controller.signal.aborted) setShelves(data);
      }, () => {});
    }
    loadShelves();
    window.addEventListener(SHELVES_CHANGED, loadShelves);
    return () => {
      controller.abort();
      window.removeEventListener(SHELVES_CHANGED, loadShelves);
    };
  }, [url, entry.series]);
  const description = seriesDescription || metadata?.description;
  // A series without its own description shows its first volume's, named only when it differs from the series name.
  const named = entry.series && !seriesDescription && volume.title.trim().toLowerCase() !== entry.title.trim().toLowerCase();
  const summary = description ? ((named ? volume.title + ' — ' : '') + description)
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : metadata ? '' : null;
  // Read and Listen first; the Nightstand and the book club second (user, 2026-12-05).
  const secondary = <div className="bks-read-secondary"><NightstandButton bookId={volume.id} info={shelves} /><NominateButton bookId={volume.id} title={volume.title} /></div>;
  const long = summary?.length > 340;
  const text = long && !expanded ? summary.slice(0, 335).replace(/\s+\S*$/, '') + '…' : summary;
  return <>
    {(canReadBook(metadata) || canListenBook(metadata) || shelves?.shelves?.some(s => s.kind === 'nightstand')) && <div className="hr-book-actions">
      <div className="bks-read-row">
        {canReadBook(metadata) ? <ReadButton book={volume}>{canListenBook(metadata) ? <ListenButton book={{ ...metadata, id: volume.id }} /> : <GetFormat book={volume} format="audio" />}</ReadButton>
          : <><ListenButton book={{ ...metadata, id: volume.id }} /><GetFormat book={volume} format="ebook" /></>}
        {secondary}</div>
    </div>}
    <p className="hr-synopsis">{text || (summary === null ? 'Loading synopsis…' : 'No synopsis in your library yet.')}</p>
    {long && <button className="hr-read-more" type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? 'Show less' : 'Read full summary'}
    </button>}
      {awards.length > 0 && <details className="hr-register"><summary>Awards &amp; sources</summary>
        <ul className="hr-roll">{awards.map((a,i) => <li key={i}><small>{a.result === 'won' ? 'Winner' : a.result}</small>
          <span>{/^https?:\/\//i.test(a.source) ? <a href={a.source} target="_blank" rel="noreferrer">{awardText(a,entry.series)}</a> : awardText(a,entry.series)}</span></li>)}</ul>
      </details>}
  </>;
}
function Spotlight({ entry, group, index }) {
  const awards = entry.awards.filter(a => group.key === 'other' || a.group === group.key);
  const first = awards[0];
  const volumes = [coverOf(entry), ...(entry.series?.stack || [])]
    .filter((book, i, all) => book && all.findIndex(b => b?.id === book.id) === i)
    .slice(0, 3);
  return <div className="hr-spread">
    <div className="hr-mount"><div className="hr-mat">
      <Link className={'hr-gallery hr-volumes-' + volumes.length} to={hrefOf(entry)} aria-label={'Open ' + entry.title}>
        {volumes.map((book, i) => <span className="hr-volume" key={book.id} title={book.title}>
          <BookCover book={book} />
          {i === 0 && first && <span className={'bks-ts-seal ' + first.result}>{first.result === 'won' ? 'Winner' : first.result}<b>{first.year}</b></span>}
        </span>)}
      </Link>
    </div></div>
    <div className="hr-paper"><i className="hr-ribbon" aria-hidden="true" />
      <small className="hr-chapter">{group.label}</small><h3><Link className="hr-title" to={hrefOf(entry)}>{entry.title}</Link></h3>
      <p className="hr-by">{entry.author?.name}</p>
      <div key={entry.key} className="hr-reading" tabIndex={0} role="region" aria-label="Synopsis and awards">
        <SpotlightReading entry={entry} awards={awards} />
      </div>
      <div className="hr-foot"><span>Folio {String(index+1).padStart(2,'0')}</span></div>
    </div>
  </div>;
}

function Lectern({ entry, selected, choose }) {
  return <button type="button" aria-pressed={selected} title={entry.title} aria-label={'Show ' + entry.title} onClick={choose}>
    <span className="dt-easel"><i className="lectern-cheek" /><i className="lectern-desk" />
      <span className="dt-jacket"><BookCover book={coverOf(entry)} className="bks-ts-front" /></span>
      <span className="lectern-base"><span className="lectern-plate">{entry.title}</span></span>
    </span>
  </button>;
}

export function LecternShelf({ group, index, choose }) {
  const [params] = useSearchParams();
  const entry = group.entries[index];
  const strip = useRef(null), touch = useRef(null), lastWheel = useRef(-Infinity);
  const [slots, setSlots] = useState(6);
  useLayoutEffect(() => {
    const measure = () => {
      const w = strip.current.clientWidth;
      if (w) setSlots(Math.max(1, Math.floor(w / Math.min(245, Math.max(108, w * .16)))));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(strip.current);
    return () => ro.disconnect();
  }, []);
  const start = Math.floor(index / slots) * slots;
  function turn(direction) {
    choose(group.entries[start + direction * slots]);
  }
  useEffect(() => {
    const el = strip.current;
    function wheel(e) {
      const delta = e.shiftKey ? e.deltaX || e.deltaY : e.deltaX;
      if (!delta || (!e.shiftKey && Math.abs(delta) < Math.abs(e.deltaY))) return;
      e.preventDefault();
      const now = performance.now();
      if (now - lastWheel.current > 180) turn(Math.sign(delta));
      lastWheel.current = now;
    }
    el.addEventListener('wheel', wheel, {passive:false});
    return () => el.removeEventListener('wheel', wheel);
  }, [choose, group, start, slots]);
  return <nav className="hr-index" aria-label={'Books in ' + group.label}>
      <div className="dt-furniture" aria-hidden="true">{['leg left','leg rear','leg right','surface','apron','end'].map(part => <i key={part} className={'dt-'+part} />)}</div>
      <button className="hr-step" aria-label="Previous books" disabled={!start} onClick={() => turn(-1)}>‹</button>
      <div className="hr-mini" ref={strip} style={{'--slots':slots}}
        onTouchStart={e => {touch.current = e.touches[0];}}
        onTouchEnd={e => {
          if (!touch.current) return;
          const dx = e.changedTouches[0].clientX - touch.current.clientX;
          const dy = e.changedTouches[0].clientY - touch.current.clientY;
          if (Math.abs(dx) > 35 && Math.abs(dx) > Math.abs(dy)) turn(dx < 0 ? 1 : -1);
          touch.current = null;
        }}>
        {group.entries.slice(start,start+slots).map(item => <Lectern key={item.key} entry={item} selected={item.key === entry.key} choose={() => choose(item)} />)}
      </div>
      <button className="hr-step" aria-label="Next books" disabled={start+slots >= group.entries.length} onClick={() => turn(1)}>›</button>
      <Link className="bks-banner-plaque lectern-category" aria-label={'Open the full ' + group.label + ' bookcase'}
        to={withEdition(params, {case: group.key})}>{group.label} ›</Link>
    </nav>;
}

export function HonoursAlbum({ groups, featured, group, selectGroup }) {
  const [chosen, setChosen] = useState(featured?.key);
  const index = Math.max(0, group.entries.findIndex(e => e.key === chosen));
  const entry = group.entries[index];
  const stage = useRef(null), leafHost = useRef(null);
  function choose(next) {
    if (!next || next.key === entry.key) return;
    const host = leafHost.current;
    host.replaceChildren();
    if (window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches) {
      const paper = stage.current.querySelector('.hr-paper');
      const sheet = paper.cloneNode(true);
      const bounds = paper.getBoundingClientRect();
      const frame = stage.current.getBoundingClientRect();
      sheet.classList.add('hr-turning-leaf');
      Object.assign(sheet.style, {
        left: (bounds.left - frame.left) + 'px', top: (bounds.top - frame.top) + 'px',
        width: bounds.width + 'px', height: bounds.height + 'px'
      });
      sheet.inert = true;
      host.append(sheet);
      sheet.scrollTop = paper.scrollTop;
      sheet.querySelector('.hr-reading').scrollTop = paper.querySelector('.hr-reading').scrollTop;
      sheet.addEventListener('animationend', () => sheet.remove(), {once:true});
    }
    stage.current.querySelector('.hr-paper').scrollTop = 0;
    setChosen(next.key);
  }
  return <section className="hr-album" aria-label="The honours album" style={{'--chapter-fabric':fabric(group.key)[0]}}>
    <nav className="hr-tabs" aria-label="Prize chapters">{groups.map(g =>
      <button type="button" key={g.key} style={{'--tab-fabric':fabric(g.key)[0]}} aria-pressed={g.key === group.key}
        onClick={() => { setChosen(g.entries[0].key); selectGroup(g.key); }}>
        <i className="hr-mark" aria-hidden="true">{fabric(g.key)[1]}</i>{g.label}
      </button>)}</nav>
    <div className="hr-stage" ref={stage}><Spotlight entry={entry} group={group} index={index} /><div className="hr-leaf-host" ref={leafHost} aria-hidden="true" /></div>
    <LecternShelf group={group} index={index} choose={choose} />
  </section>;
}

export function CategoryBookcase({ group }) {
  const [params] = useSearchParams();
  const [books,setBooks] = useState(null), [error,setError] = useState(''), [attempt,retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    Promise.all(group.entries.map(async entry => {
      if (!entry.series) return [entry.book];
      const data = await getJson('/api/bookshelf/series/' + entry.series.id, {signal:controller.signal});
      return data.books;
    })).then(lists => {
      // Audiobooks only: a series' other books leave too.
      const all = [...new Map(lists.flat().map(b => [b.id,b])).values()];
      if (!controller.signal.aborted) setBooks(params.get('edition') === 'audiobook' ? all.filter(canListenBook) : all);
    }, err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [group,attempt]);
  return <section><Link className="case-back" to={withEdition(params, {chapter: group.key})}>‹ Top Shelf</Link>
    <h2 className="case-heading">{group.label}</h2>
    {error ? <BkError onRetry={() => retry(n => n+1)}>{error}</BkError> : !books ? <BkLoading /> :
      books.length ? <Bookcase books={books} label={group.label} showTitles /> : <BkEmpty title="No books on this shelf" />}
  </section>;
}




