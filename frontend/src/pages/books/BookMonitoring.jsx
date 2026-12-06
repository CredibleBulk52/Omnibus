import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson } from './booksApi';
import { BkEmpty, BkError, BkLoading } from './ui';
import { useConfirm } from '../../components/Confirm';
import SecondOpinion from './assistant/SecondOpinion';
import { Pill, jobState } from './downloadPills';

const api = '/api/book-downloads/monitor';
const post = body => ({ method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) });
// Skip (2026-12-06; comics' Skip): a book set aside by hand. It stays in the list, dimmed, and is never wanted on its own
// (Fill missing, future releases); Un-skip puts it back. Stored as the member's extra (downloadMonitoring.js).
export const SKIP = 'Skipped by you';
const isExtra = b => !!b.extra && b.extra !== SKIP;

// A series number whose every record was set aside as an extra (2026-12-02; user: Chronicles of Nick listed only the
// Polish "Nieskończoność" at #1). Hidden with the extras, the series would seem to have no book one: say so.
export function numbersOnlyInExtras(books) {
  const at = new Map();
  for (const b of books || []) { const n = Number(b.position); if (b.position != null && b.position !== '' && Number.isInteger(n)) (at.get(n) || at.set(n, []).get(n)).push(b); }
  return [...at].filter(([, list]) => list.every(isExtra)).sort((a, b) => a[0] - b[0]).map(([number, list]) => ({ number, books: list }));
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
// → { kind: 'owned', id } | { kind: 'job', status } | { kind: 'upcoming' } | { kind: 'skipped' } | { kind: 'missing' }
export function formatState(b, format) {
  const owned = format === 'audio' ? b.ownedAudio : b.owned, status = format === 'audio' ? b.audioStatus : b.status;
  if (owned) return { kind: 'owned', id: owned };
  if (status) return { kind: 'job', status };
  if (b.extra === SKIP) return { kind: 'skipped' };
  if (b.upcoming || b.extra === 'Not published yet') return { kind: 'upcoming' };
  return { kind: 'missing' };
}
// The share of a follow's books the library has, for the bars on its card.
export const share = (n, total) => (total ? Math.round((n / total) * 100) : 0);
// "Ebooks 4 of 4 · Audiobooks 1 of 4": what the library has of a follow's books (out now, extras left out).
export function haveLine(have) {
  if (!have?.total) return '';
  return `Ebooks ${have.ebook} of ${have.total} · Audiobooks ${have.audio} of ${have.total}`;
}

// languages: { default, options } (the languages a follow's books may be wanted in; 2026-12-02).
// openPicker / releasePicker (2026-12-06): the Downloads page's Releases, for a book of the list in one format, with no
// automatic search (a grab there is "Selected by you").
export default function BookMonitoring({ kind, groups, refresh, finding, initialQuery, initialGroup, onFollowed, languages = null, onOpen = null,
  openPicker = null, releasePicker = () => null }) {
  const confirm = useConfirm();
  const [q,setQ] = useState(initialQuery || ''), [hits,setHits] = useState(null);
  const [open,setOpen] = useState(initialGroup || null), [books,setBooks] = useState(null), [selected,setSelected] = useState([]);
  const [filter,setFilter] = useState('All'), [working,setWorking] = useState(false), [error,setError] = useState('');
  // Box sets, companion books, other-language titles and duplicate records stay out of the list unless asked for.
  const [extras,setExtras] = useState(false);
  // The book whose description is open (2026-12-02): one at a time, on a click on its title.
  const [about,setAbout] = useState(null);
  const [rev,setRev] = useState(0), [find,setFind] = useState('');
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
  function expand(id) { setOpen(id); setBooks(null); setSelected([]); setFilter('All'); setExtras(false); setAbout(null); setFind(''); onOpen?.(id); }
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
  const lacking = b => b.extra !== SKIP && ((wantsEbook && !b.owned && !b.status) || (wantsAudio && !b.ownedAudio && !b.audioStatus));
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
  const shows = (b, f) => f === 'Upcoming' ? b.upcoming && b.extra !== SKIP : f === 'Missing' ? lacking(b) && !b.upcoming
    : f === 'Requested' ? !!b.status || !!b.audioStatus : f === 'Skipped' ? b.extra === SKIP
    : f === 'Owned' ? (!wantsEbook || !!b.owned) && (!wantsAudio || !!b.ownedAudio) : true;
  const found = b => !find.trim() || (b.title + ' ' + (b.position ?? '')).toLowerCase().includes(find.trim().toLowerCase());
  const inView = b => (extras || !isExtra(b)) && found(b);
  const skip = (b, on) => action('/'+open+'/members/'+encodeURIComponent(b.id),{extra:on ? SKIP : null});
  const NOUN = { ebook: 'ebook', audio: 'audiobook' };
  const asFormat = (b, format) => (format === 'audio' ? { ...b, id: b.id + '~audio', work: b.id, format: 'audio' } : b);
  // One format of one book: a pill, and for a missing one Want (automatic) and Releases (your pick).
  const formatCell = (b, format) => {
    const s = formatState(b, format), noun = NOUN[format];
    if (s.kind === 'owned') return <Link className="bks-pill is-ok bks-pill-link" to={'/books/book/'+encodeURIComponent(s.id)}>✓ Owned</Link>;
    if (s.kind === 'job') { const j = jobState(s.status); return <Pill tone={j.tone}>{j.label}</Pill>; }
    if (s.kind === 'skipped') return <Pill tone="skip">Skipped</Pill>;
    if (s.kind === 'upcoming') return <Pill tone="wait">Upcoming</Pill>;
    return <span className="bks-dl-cellacts"><Pill tone="miss">Missing</Pill>
      <button type="button" className="bks-btn bks-btn-primary bks-btn-sm" disabled={working} title={'Add the '+noun+' to Wanted: Omnibus searches and grabs a release on its own'}
        aria-label={'Want the '+noun+' of '+b.title} onClick={() => action('/'+open+'/fill',{ids:[b.id],formats:[format]})}>Want</button>
      {openPicker && <button type="button" className="bks-btn bks-btn-sm" disabled={working} title={'Pick a release for the '+noun+' yourself; nothing is grabbed on its own'}
        aria-label={'Releases for the '+noun+' of '+b.title} onClick={() => openPicker(asFormat(b, format))}>Releases</button>}</span>;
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
      <ul className="bks-dl-list bks-dl-follows">{groups.map(g => <li key={g.id} className={open===g.id ? 'is-open' : undefined}>
        <button className="bks-dl-group" aria-expanded={open===g.id} onClick={() => expand(open===g.id ? null : g.id)}>
          <span className="bks-dl-group-name">{kind === 'author' && <span className="bks-dl-face" aria-hidden="true">
            {g.image ? <img src={g.image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={e => { e.currentTarget.hidden = true; }} /> : g.name.slice(0, 1)}</span>}
            <span><strong>{g.name}</strong><small>{!g.checked ? 'Awaiting first check' : g.total + (g.total === 1 ? ' book' : ' books')}{g.aliases?.length ? ' · with ' + g.aliases.join(', ') : ''}</small></span></span>
          {g.checked && g.have?.total > 0 && <span className="bks-dl-have" aria-label={haveLine(g.have)}>
            {[['Ebooks', g.have.ebook], ['Audiobooks', g.have.audio]].map(([label, n]) => <span key={label} className="bks-dl-have-row" aria-hidden="true">
              <span>{label}</span><span className="bks-dl-have-bar"><i className={n === g.have.total ? 'is-full' : undefined} style={{ width: share(n, g.have.total) + '%' }} /></span>
              <b className={n === g.have.total ? 'is-full' : undefined}>{n} of {g.have.total}</b></span>)}</span>}
          <span className="bks-dl-group-toggle">{open===g.id ? 'Collapse' : 'Details'}</span></button>
        {open===g.id && <div className="bks-dl-group-body">
          {/* What the follow does on its own: settings, apart from the actions (2026-12-06, mockup). */}
          <div className="bks-dl-settings" role="group" aria-label={'Following '+g.name}>
            <span className="bks-dl-kicker">Following</span>
            <label><input type="checkbox" checked={!!g.future} disabled={working} onChange={e => action('/'+g.id+'/future',{enabled:e.target.checked})} /> Want future releases</label>
            <label>Want <select value={formats.join(',')} disabled={working} aria-label={'What to want of '+g.name}
              onChange={e => action('/'+g.id+'/formats',{formats:e.target.value.split(',')})}>
              <option value="ebook">Ebooks</option><option value="audio">Audiobooks</option><option value="ebook,audio">Both</option></select></label>
            {languages && <label title="Releases in another language are not downloaded on their own">Language <select value={g.language || ''} disabled={working}
              aria-label={'Language wanted for '+g.name} onChange={e => action('/'+g.id+'/language',{language:e.target.value})}>
              <option value="">Default ({languages.default === 'any' ? 'any language' : languages.options.find(o => o.code === languages.default)?.name || languages.default})</option>
              {languages.options.map(o => <option key={o.code} value={o.code}>{o.name}</option>)}<option value="any">Any language</option></select></label>}
            <span className="bks-dl-settings-end">{g.checked && <small>Checked {new Date(g.checked).toLocaleString()}</small>}
              {button('Check now',() => action('/'+g.id+'/refresh',{}))}
              <button type="button" className="bks-dl-remove" disabled={working} onClick={() => unfollow(g)}>Unfollow</button></span>
          </div>
          {g.error && <BkError>{g.error}</BkError>}
          {/* The bookseller's second opinion on the book list (2026-12-05, round 3; admins; advice only). */}
          {g.checked && books?.length > 0 && <SecondOpinion subject="follow" id={g.id} what={'the books of ' + g.name} onApplied={() => setRev(n => n+1)}
            nameOf={t => { const b = books.find(x => String(x.id) === t); return b ? (b.position != null ? '#' + b.position + ' · ' : '') + b.title : t; }} />}
          {!books ? <BkLoading /> : books.length ? <>
            <div className="bks-dl-toolbar">
              <input type="search" className="bks-dl-find-in" placeholder="Find in this list" aria-label={'Find in '+g.name} value={find} onChange={e => setFind(e.target.value)} maxLength={100} />
              <div className="bks-chips" role="group" aria-label="Show">
                {['All','Missing','Requested','Upcoming','Owned','Skipped'].map(x => { const n = books.filter(b => inView(b) && (x === 'All' || shows(b, x))).length;
                  return (x === 'All' || n > 0 || filter === x) && <button type="button" key={x} className="bks-chip" aria-pressed={filter===x} onClick={() => setFilter(x)}>{x} <small>{n}</small></button>; })}
              </div>
              {books.some(isExtra) && <label className="bks-dl-check"><input type="checkbox" checked={extras} onChange={e => setExtras(e.target.checked)} /> Show extras ({books.filter(isExtra).length})</label>}
              <span className="bks-dl-toolbar-end">
                {button('Want selected'+(selected.length ? ' ('+selected.length+')' : ''),() => fill(selected),!selected.length)}
                {(n => <button type="button" className="bks-btn bks-btn-primary" disabled={working || !n} onClick={fillAll}>{'Fill missing' + (n ? ' · ' + n : '')}</button>)(books.filter(b => lacking(b) && !b.upcoming && !b.extra).length)}
              </span>
            </div>
            {kind === 'series' && !extras && (gaps => gaps.length > 3
              // Many numbers (user, Dune: a line for each filled the page): one line for all of them.
              ? <p className="bks-dl-gap">{gaps.length} numbers are listed only as records set aside as extras: {numberRuns(gaps.map(g => g.number))}. Tick Show extras to see or pick them.</p>
              : gaps.map(gap => <p className="bks-dl-gap" key={gap.number}>
                #{gap.number} is listed only as {gap.books.length === 1 ? 'a record' : 'records'} set aside as extras: {gap.books.slice(0, 3).map(b => '“' + b.title + '” (' + b.extra + ')').join(', ')}{gap.books.length > 3 ? ', …' : ''}.
                {' '}Tick Show extras to see or pick {gap.books.length === 1 ? 'it' : 'one'}.</p>))(numbersOnlyInExtras(books))}
            <div className="bks-dl-members" role="table" aria-label={'Books in '+g.name}>
              <div className="bks-dl-member bks-dl-member-head" role="row"><span /><span /><span role="columnheader">Book</span><span role="columnheader">Ebook</span><span role="columnheader">Audiobook</span><span /></div>
              {(rows => rows.length ? rows.map(b => <React.Fragment key={b.id}>
                <div className={'bks-dl-member' + (b.extra === SKIP ? ' is-skipped' : '')} role="row">
                  <input type="checkbox" aria-label={'Select '+b.title} disabled={!lacking(b)}
                    checked={selected.includes(b.id)} onChange={e => setSelected(old => e.target.checked ? [...old,b.id] : old.filter(id => id!==b.id))} />
                  <span className="bks-dl-jacket bks-dl-thumb" aria-hidden="true">{b.cover && <img src={b.cover} alt="" loading="lazy" referrerPolicy="no-referrer" onError={e => { e.currentTarget.hidden = true; }} />}</span>
                  <div className="bks-dl-copy" role="cell">
                    <button type="button" className="bks-dl-title" aria-expanded={about===b.id} onClick={() => setAbout(about===b.id ? null : b.id)}>
                      {b.position != null && '#'+b.position+' · '}{b.title}</button>
                    <small>{[b.released, b.extra === SKIP ? 'Skipped by you: not wanted on its own' : b.extra].filter(Boolean).join(' · ')}</small>
                    {about===b.id && <p className="bks-dl-about">{b.description || 'No description from Hardcover yet.'}</p>}
                  </div>
                  <div role="cell" className="bks-dl-cell" data-label="Ebook">{formatCell(b, 'ebook')}</div>
                  <div role="cell" className="bks-dl-cell" data-label="Audiobook">{formatCell(b, 'audio')}</div>
                  <div role="cell" className="bks-dl-cell-end">{b.extra === SKIP
                    ? <button type="button" className="bks-btn bks-btn-sm" disabled={working} onClick={() => skip(b, false)}>Un-skip</button>
                    : !isExtra(b) && (!b.owned || !b.ownedAudio) && <button type="button" className="bks-dl-remove" disabled={working} title="Not wanted on its own: Fill missing and new releases pass it by"
                      aria-label={'Skip '+b.title} onClick={() => skip(b, true)}>Skip</button>}</div>
                </div>
                {releasePicker(b)}{releasePicker(asFormat(b, 'audio'))}
              </React.Fragment>) : <BkEmpty title="No books match" />)(books.filter(b => inView(b) && (filter==='All' || shows(b, filter))))}
            </div>
            <p className="bks-dl-legend"><b>Want</b> adds it to Wanted: Omnibus searches and grabs a release on its own. <b>Releases</b> lets you pick one yourself; nothing is grabbed on its own. <b>Skip</b> keeps a book out of Fill missing and new releases.</p>
          </> : <BkEmpty title={g.checked ? 'No books listed yet' : 'Bibliography pending'} />}</div>}</li>)}</ul>}
  </section>;
}
