import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson } from './booksApi';
import { BkEmpty, BkError, BkLoading } from './ui';
import { useConfirm } from '../../components/Confirm';
import SecondOpinion from './assistant/SecondOpinion';

const api = '/api/book-downloads/monitor';
const post = body => ({ method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) });

// A series number whose every record was set aside as an extra (2026-12-02; user: Chronicles of Nick listed only the
// Polish "Nieskończoność" at #1). Hidden with the extras, the series would seem to have no book one: say so.
export function numbersOnlyInExtras(books) {
  const at = new Map();
  for (const b of books || []) { const n = Number(b.position); if (b.position != null && b.position !== '' && Number.isInteger(n)) (at.get(n) || at.set(n, []).get(n)).push(b); }
  return [...at].filter(([, list]) => list.every(b => b.extra)).sort((a, b) => a[0] - b[0]).map(([number, list]) => ({ number, books: list }));
}

// "#0, #7–#21": numbers as runs.
export function numberRuns(nums) {
  const out = [];
  for (const n of [...nums].sort((a, b) => a - b)) {
    const last = out.at(-1);
    if (last && n === last[1] + 1) last[1] = n; else out.push([n, n]);
  }
  return out.map(([a, b]) => (a === b ? '#' + a : b === a + 1 ? '#' + a + ', #' + b : '#' + a + '–#' + b)).join(', ');
}

// Each book's ebook and audiobook, whatever the follow wants (2026-12-06, user: "show … owned and missing for audio books
// and ebooks"; "if one format or the other is missing lets surface a way to grab releases for one or the other").
// → { owned (a library book id) | state ('Requested', 'Upcoming', 'Missing'), want (a missing one that may be wanted now) }
export function formatState(b, format) {
  const owned = format === 'audio' ? b.ownedAudio : b.owned, status = format === 'audio' ? b.audioStatus : b.status;
  if (owned) return { owned };
  if (status) return { state: 'Requested' };
  if (b.upcoming || b.extra === 'Not published yet') return { state: 'Upcoming' };
  return { state: 'Missing', want: true };
}
// "Ebooks 4 of 4 · Audiobooks 1 of 4": what the library has of a follow's books (out now, extras left out).
export function haveLine(have) {
  if (!have?.total) return '';
  return `Ebooks ${have.ebook} of ${have.total} · Audiobooks ${have.audio} of ${have.total}`;
}

// languages: { default, options } (the languages a follow's books may be wanted in; 2026-12-02).
export default function BookMonitoring({ kind, groups, refresh, finding, initialQuery, initialGroup, onFollowed, languages = null, onOpen = null }) {
  const confirm = useConfirm();
  const [q,setQ] = useState(initialQuery || ''), [hits,setHits] = useState(null);
  const [open,setOpen] = useState(initialGroup || null), [books,setBooks] = useState(null), [selected,setSelected] = useState([]);
  const [filter,setFilter] = useState('All'), [working,setWorking] = useState(false), [error,setError] = useState('');
  // Box sets, companion books, other-language titles and duplicate records stay out of the list unless asked for.
  const [extras,setExtras] = useState(false);
  // The book whose description is open (2026-12-02): one at a time, on a click on its title.
  const [about,setAbout] = useState(null);
  const [rev,setRev] = useState(0);
  const seq = useRef(0);
  const current = groups.find(g => g.id === open);
  useEffect(() => {
    if (!open) return;
    let live = true;
    getJson(api+'/'+open+'/books').then(data => { if (live) setBooks(data); }, e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [open,current?.checked,rev]);
  useEffect(() => () => { seq.current++; }, []);
  async function search(e) {
    e.preventDefault(); setError(''); setWorking(true); const n = ++seq.current;
    try { const result = await getJson(api+'/search?kind='+kind+'&q='+encodeURIComponent(q.trim())); if (seq.current === n) setHits(result); }
    catch (e) { if (seq.current === n) setError(e.message); }
    finally { if (seq.current === n) setWorking(false); }
  }
  // The open card is kept in the address (?group=), so the bookseller knows which list "this" is (2026-12-05).
  function expand(id) { setOpen(id); setBooks(null); setSelected([]); setFilter('All'); setExtras(false); setAbout(null); onOpen?.(id); }
  async function action(path, body, after, method='POST') {
    setWorking(true); setError('');
    try {
      const result = await getJson(api+path,method === 'DELETE' ? {method} : post(body));
      await refresh(); setRev(n => n+1); if (after) after(result);
    } catch (e) { setError(e.message); } finally { setWorking(false); }
  }
  const button = (text,fn,disabled=false) => <button type="button" className="bks-btn" onClick={fn} disabled={working || disabled}>{text}</button>;
  // What this follow wants of its books (2026-12-06): ebook, audiobook or both; new releases follow it, and Fill missing
  // and Want selected use it (the menu beside them).
  const formats = String(current?.formats || 'ebook').split(',');
  const wantsAudio = formats.includes('audio'), wantsEbook = formats.includes('ebook');
  const lacking = b => (wantsEbook && !b.owned && !b.status) || (wantsAudio && !b.ownedAudio && !b.audioStatus);
  const fill = ids => action('/'+open+'/fill',{ids,formats},() => setSelected([]));
  const what = wantsAudio && wantsEbook ? 'ebooks and audiobooks' : wantsAudio ? 'audiobooks' : 'titles';
  async function fillAll() {
    const count = books?.filter(b => lacking(b) && !b.upcoming && !b.extra).length || 0;
    if (count && await confirm({title:'Fill missing books?',message:'Add '+count+' missing '+what+' from '+current.name+' to Wanted?',confirmLabel:'Add missing books'})) await fill('all');
  }
  async function unfollow(group) {
    if (await confirm({title:'Stop following '+group.name+'?',message:'Existing book requests stay in Wanted.',confirmLabel:'Unfollow',danger:true}))
      await action('/'+group.id,null,() => expand(null),'DELETE');
  }
  // The Show menu, over the formats wanted.
  const shows = (b, f) => f === 'Upcoming' ? b.upcoming : f === 'Missing' ? lacking(b) && !b.upcoming
    : f === 'Requested' ? (wantsEbook && !!b.status) || (wantsAudio && !!b.audioStatus)
    : f === 'Owned' ? (!wantsEbook || !!b.owned) && (!wantsAudio || !!b.ownedAudio) : true;
  const FORMAT = { ebook: ['Ebook', 'ebook'], audio: ['Audiobook', 'audiobook'] };
  const formatLine = (b, format) => {
    const s = formatState(b, format), [label, noun] = FORMAT[format];
    return <span className={'bks-dl-has is-' + (s.owned ? 'owned' : s.state.toLowerCase())}>{label}{' '}
      {s.owned ? <Link to={'/books/book/'+encodeURIComponent(s.owned)}>Owned</Link>
        : s.want ? <button type="button" className="bks-dl-want" disabled={working} title={'Add the '+noun+' to Wanted: Downloads finds and fetches a release'}
          aria-label={'Want the '+noun+' of '+b.title} onClick={() => action('/'+open+'/fill',{ids:[b.id],formats:[format]})}>Want</button>
        : s.state}</span>;
  };
  return <section aria-label={kind === 'series' ? 'Monitored series' : 'Monitored authors'}>
    {error && <BkError>{error}</BkError>}
    {finding && <section className="bks-dl-picker"><form className="bks-dl-search" onSubmit={search}>
      <input aria-label={'Search for a '+kind} placeholder={kind === 'series' ? 'Series name' : 'Author name'} value={q} onChange={e => setQ(e.target.value)} maxLength={200} />
      <button className="bks-btn" disabled={working || q.trim().length<2}>Search Hardcover</button></form>
      {hits && (hits.length ? <ul className="bks-dl-list">{hits.map((g, i) => <li key={g.id} className="bks-dl-release bks-dl-hit">
        {kind === 'author' && <span className="bks-dl-face" aria-hidden="true">{g.image ? <img src={g.image} alt="" loading="lazy" referrerPolicy="no-referrer" /> : g.name.slice(0, 1)}</span>}
        <div className="bks-dl-copy"><strong>{g.name}</strong>{i === 0 && (g.exact || g.owned > 0) && g.books > 0 && !g.foreign && <span className="bks-dl-best">Best match</span>}
          {g.foreign && <span className="bks-dl-extra">Other language</span>}
          <small>{[kind === 'series' && g.author && 'by ' + g.author, g.personal, !g.books ? 'Empty record on Hardcover'
            : kind === 'author' ? g.books + ' on Hardcover, with translations and editions'
            : g.books + (g.books === 1 ? ' book' : ' books') + (g.listed > g.books ? ' (' + g.listed + ' editions and extras listed)' : ''),
            g.readers ? g.readers + ' readers' : null, g.owned ? 'In your library: ' + g.owned : null].filter(Boolean).join(' · ')}</small>
          {(g.titles?.length > 0 || g.series?.length > 0) && <small>{[g.series?.length ? 'Series: ' + g.series.join(', ') : null, g.titles?.length ? 'Books: ' + g.titles.join(', ') : null].filter(Boolean).join(' · ')}</small>}
          {g.also?.length > 0 && <small className="bks-dl-also">Also on Hardcover as {g.also.map(a => a.name + (a.books ? ' (' + a.books + ')' : '')).join(', ')}. Following includes {g.also.length === 1 ? 'it' : 'them'}; books listed twice count once.</small>}</div>
        {groups.some(item => item.external===g.id) ? <span>Following</span> : button('Follow',() => action('',{kind,external:g.id},added => {
          setHits(null); expand(added.id); onFollowed();
        }))}</li>)}</ul> : <BkEmpty title="No matches" />)}</section>}
    {!groups.length ? <BkEmpty title={kind === 'series' ? 'No series followed yet' : 'No authors followed yet'} /> :
      <ul className="bks-dl-list">{groups.map(g => <li key={g.id}>
        <button className="bks-dl-group" aria-expanded={open===g.id} onClick={() => expand(open===g.id ? null : g.id)}>
          <span className="bks-dl-group-name">{kind === 'author' && <span className="bks-dl-face" aria-hidden="true">
            {g.image ? <img src={g.image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={e => { e.currentTarget.hidden = true; }} /> : g.name.slice(0, 1)}</span>}
            <strong>{g.name}</strong></span><span>{!g.checked ? 'Awaiting first check' : haveLine(g.have) || g.total+' books'}{g.aliases?.length ? ' · with ' + g.aliases.join(', ') : ''} · {open===g.id ? 'Collapse' : 'Details'}</span></button>
        {open===g.id && <div className="bks-dl-group-body">
          <div className="bks-dl-actions"><label><input type="checkbox" checked={!!g.future} disabled={working}
            onChange={e => action('/'+g.id+'/future',{enabled:e.target.checked})} /> Want future releases</label>
            {button('Check now',() => action('/'+g.id+'/refresh',{}))}{button('Unfollow',() => unfollow(g))}
            {languages && <label title="Releases in another language are not downloaded on their own">Language <select value={g.language || ''} disabled={working}
              aria-label={'Language wanted for '+g.name} onChange={e => action('/'+g.id+'/language',{language:e.target.value})}>
              <option value="">Default ({languages.default === 'any' ? 'any language' : languages.options.find(o => o.code === languages.default)?.name || languages.default})</option>
              {languages.options.map(o => <option key={o.code} value={o.code}>{o.name}</option>)}<option value="any">Any language</option></select></label>}</div>
          {g.checked && <small>Last checked {new Date(g.checked).toLocaleString()}</small>}{g.error && <BkError>{g.error}</BkError>}
          {/* The bookseller's second opinion on the book list (2026-12-05, round 3; admins; advice only). */}
          {g.checked && books?.length > 0 && <SecondOpinion subject="follow" id={g.id} what={'the books of ' + g.name} onApplied={() => setRev(n => n+1)}
            nameOf={t => { const b = books.find(x => String(x.id) === t); return b ? (b.position != null ? '#' + b.position + ' · ' : '') + b.title : t; }} />}
          {!books ? <BkLoading /> : books.length ? <>
            <div className="bks-dl-actions"><label>Show <select value={filter} onChange={e => setFilter(e.target.value)}>
              {['All','Owned','Missing','Upcoming','Requested'].map(x => <option key={x}>{x}</option>)}</select></label>
              <label>Want <select value={formats.join(',')} disabled={working} aria-label={'What to want of '+g.name}
                onChange={e => action('/'+g.id+'/formats',{formats:e.target.value.split(',')})}>
                <option value="ebook">Ebooks</option><option value="audio">Audiobooks</option><option value="ebook,audio">Both</option></select></label>
              {button('Want selected'+(selected.length ? ' ('+selected.length+')' : ''),() => fill(selected),!selected.length)}
              {button('Fill missing',fillAll,!books.some(b => lacking(b) && !b.upcoming && !b.extra))}
              {books.some(b => b.extra) && <label><input type="checkbox" checked={extras} onChange={e => setExtras(e.target.checked)} /> Show extras ({books.filter(b => b.extra).length})</label>}</div>
            {kind === 'series' && !extras && (gaps => gaps.length > 3
              // Many numbers (user, Dune: a line for each filled the page): one line for all of them.
              ? <p className="bks-dl-gap">{gaps.length} numbers are listed only as records set aside as extras: {numberRuns(gaps.map(g => g.number))}. Tick Show extras to see or pick them.</p>
              : gaps.map(gap => <p className="bks-dl-gap" key={gap.number}>
                #{gap.number} is listed only as {gap.books.length === 1 ? 'a record' : 'records'} set aside as extras: {gap.books.slice(0, 3).map(b => '“' + b.title + '” (' + b.extra + ')').join(', ')}{gap.books.length > 3 ? ', …' : ''}.
                {' '}Tick Show extras to see or pick {gap.books.length === 1 ? 'it' : 'one'}.</p>))(numbersOnlyInExtras(books))}
            <ul className="bks-dl-list">{books.filter(b => (extras || !b.extra) && (filter==='All' || shows(b, filter))).map(b =>
              <li className="bks-dl-release bks-dl-member" key={b.id}><input type="checkbox" aria-label={'Select '+b.title} disabled={!lacking(b)}
                checked={selected.includes(b.id)} onChange={e => setSelected(old => e.target.checked ? [...old,b.id] : old.filter(id => id!==b.id))} />
                <span className="bks-dl-jacket bks-dl-thumb" aria-hidden="true">{b.cover && <img src={b.cover} alt="" loading="lazy" referrerPolicy="no-referrer" onError={e => { e.currentTarget.hidden = true; }} />}</span>
                <div className="bks-dl-copy">
                  <button type="button" className="bks-dl-title" aria-expanded={about===b.id} onClick={() => setAbout(about===b.id ? null : b.id)}>
                    {b.position != null && '#'+b.position+' · '}{b.title}</button>{b.extra && <small className="bks-dl-extra">{b.extra}</small>}
                  {about===b.id && <p className="bks-dl-about">{b.description || 'No description from Hardcover yet.'}</p>}
                </div>
                <span className="bks-dl-state">{b.released && <span className="bks-dl-date">{b.released}</span>}{formatLine(b, 'ebook')}{formatLine(b, 'audio')}</span></li>)}</ul>
          </> : <BkEmpty title={g.checked ? 'No books listed yet' : 'Bibliography pending'} />}</div>}</li>)}</ul>}
  </section>;
}
