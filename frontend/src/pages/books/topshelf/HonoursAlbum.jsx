import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { BookCover } from '../BookCard';
import { Bookcase } from '../shelves';
import { getJson } from '../booksApi';
import { BkEmpty, BkError, BkLoading } from '../ui';
import { awardText } from './EntryCard';
import './honoursAlbum.css';

const fabrics = {
  sf_fantasy: ['#334459', '✧'], nonfiction: ['#45523b', '❧'],
  other: ['#633841', '✥'], horror: ['#532d40', '☾'],
  literary: ['#553e59', '❦'], crime: ['#285050', '◇'],
};
const fabric = key => fabrics[key] || fabrics.other;
const coverOf = entry => entry.series?.coverBook || entry.book;
const hrefOf = entry => entry.series ? '/books/series/' + entry.series.id : '/books/book/' + entry.book.id;

function Synopsis({ entry }) {
  const [summary, setSummary] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const opts = { signal: controller.signal };
    async function load() {
      const series = entry.series;
      if (series) {
        const metadata = await getJson('/api/bookshelf/series/' + series.id, opts);
        if (metadata.description) return metadata.description;
      }
      const book = coverOf(entry);
      const metadata = await getJson('/api/bookshelf/books/' + book.id, opts);
      if (metadata.description) return (series ? book.title + ' — ' : '') + metadata.description;
      return '';
    }
    load().then(text => {
      if (!controller.signal.aborted) setSummary(text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    }, () => { if (!controller.signal.aborted) setSummary(''); });
    return () => controller.abort();
  }, [entry]);
  const text = summary?.length > 540 ? summary.slice(0,535).replace(/\s+\S*$/, '') + '…' : summary;
  return <p className="hr-synopsis">{text || (summary === null ? 'Loading synopsis…' : 'No synopsis in your library yet.')}</p>;
}

function Spotlight({ entry, group, index }) {
  const awards = entry.awards.filter(a => group.key === 'other' || a.group === group.key);
  const first = awards[0];
  return <div className="hr-spread">
    <div className="hr-mount"><div className="hr-mat">
      <Link className="hr-portrait" to={hrefOf(entry)} aria-label={'Open ' + entry.title}>
        <div className="bks-ts-jackets">
          {entry.series?.stack.slice(0,2).map(b => <BookCover key={b.id} book={b} className="bks-ts-back" />)}
          <BookCover book={coverOf(entry)} className="bks-ts-front" />
          {first && <span className={'bks-ts-seal ' + first.result}>{first.result === 'won' ? 'Winner' : first.result}<b>{first.year}</b></span>}
        </div>
      </Link>
    </div></div>
    <div className="hr-paper"><i className="hr-ribbon" aria-hidden="true" />
      <small className="hr-chapter">{group.label}</small><h3><Link className="hr-title" to={hrefOf(entry)}>{entry.title}</Link></h3>
      <p className="hr-by">{entry.author?.name}</p><Synopsis key={entry.key} entry={entry} />
      {awards.length > 0 && <details key={'awards-' + entry.key} className="hr-register"><summary>Awards &amp; sources</summary>
        <ul className="hr-roll">{awards.map((a,i) => <li key={i}><small>{a.result === 'won' ? 'Winner' : a.result}</small>
          <span>{/^https?:\/\//i.test(a.source) ? <a href={a.source} target="_blank" rel="noreferrer">{awardText(a,entry.series)}</a> : awardText(a,entry.series)}</span></li>)}</ul>
      </details>}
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

export function HonoursAlbum({ groups, featured, group, selectGroup }) {
  const [chosen, setChosen] = useState(featured?.key);
  const index = Math.max(0, group.entries.findIndex(e => e.key === chosen));
  const entry = group.entries[index];
  const strip = useRef(null), touch = useRef(null), lastWheel = useRef(-Infinity);
  const stage = useRef(null), leafHost = useRef(null);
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
      sheet.addEventListener('animationend', () => sheet.remove(), {once:true});
    }
    stage.current.querySelector('.hr-paper').scrollTop = 0;
    setChosen(next.key);
  }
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
  }, [entry, group, slots]);
  return <section className="hr-album" aria-label="The honours album" style={{'--chapter-fabric':fabric(group.key)[0]}}>
    <nav className="hr-tabs" aria-label="Prize chapters">{groups.map(g =>
      <button type="button" key={g.key} style={{'--tab-fabric':fabric(g.key)[0]}} aria-pressed={g.key === group.key}
        onClick={() => { setChosen(g.entries[0].key); selectGroup(g.key); }}>
        <i className="hr-mark" aria-hidden="true">{fabric(g.key)[1]}</i>{g.label}
      </button>)}</nav>
    <div className="hr-stage" ref={stage}><Spotlight entry={entry} group={group} index={index} /><div className="hr-leaf-host" ref={leafHost} aria-hidden="true" /></div>
    <nav className="hr-index" aria-label={'Books in ' + group.label}>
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
        to={'?case=' + encodeURIComponent(group.key)}>{group.label} ›</Link>
    </nav>
  </section>;
}

export function CategoryBookcase({ group }) {
  const [books,setBooks] = useState(null), [error,setError] = useState(''), [attempt,retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    Promise.all(group.entries.map(async entry => {
      if (!entry.series) return [entry.book];
      const data = await getJson('/api/bookshelf/series/' + entry.series.id, {signal:controller.signal});
      return data.books;
    })).then(lists => {
      if (!controller.signal.aborted) setBooks([...new Map(lists.flat().map(b => [b.id,b])).values()]);
    }, err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [group,attempt]);
  return <section><Link className="case-back" to={'?chapter='+encodeURIComponent(group.key)}>‹ Top Shelf</Link>
    <h2 className="case-heading">{group.label}</h2>
    {error ? <BkError onRetry={() => retry(n => n+1)}>{error}</BkError> : !books ? <BkLoading /> :
      books.length ? <Bookcase books={books} label={group.label} showTitles /> : <BkEmpty title="No books on this shelf" />}
  </section>;
}


