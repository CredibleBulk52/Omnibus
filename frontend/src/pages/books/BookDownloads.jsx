import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useConfirm } from '../../components/Confirm';
import { BkEmpty, BkError, BkLoading, BkTitle } from './ui';
import { fileSize, getJson } from './booksApi';
import BookRequests from './BookRequests';
import BookMonitoring from './BookMonitoring';
import { isAdmin } from '../../App';
import SecondOpinion from './assistant/SecondOpinion';
import './bookDownloads.css';

const api = '/api/book-downloads';
const labels = { wanted: 'Wanted', review: 'Choose release', setup: 'Check connection', tracking: 'With client', unconfirmed: 'Check client', importing: 'Importing', 'transfer-review': 'Check transfer', 'import-review': 'Check import', imported: 'In library' };
labels['pick-release'] = 'Choose another release';
const changeable = ['wanted', 'setup', 'review', 'import-review','transfer-review','pick-release'];
const clientName = p => ({ torrent:'qBittorrent', usenet:'SABnzbd', anna:'Direct download', libgen:'Direct download' })[p] || p;
const queueStates = ['tracking','unconfirmed','importing','import-review','transfer-review'];
const needsAttention = new Set(['review','setup','unconfirmed','import-review','transfer-review','pick-release']);
const methodName = { torrent: 'Torrent', usenet: 'NZB', anna: 'Direct download', libgen: 'Direct download' };
const directName = { anna: 'Anna’s Archive', libgen: 'LibGen' };
// Find a book's "More options" (2026-11-30): the fields the server's /find takes besides q.
const OPTION_FIELDS = [['title', 'Title'], ['author', 'Author'], ['isbn', 'ISBN'], ['series', 'Series'], ['publisher', 'Publisher'], ['yearFrom', 'Published from'], ['yearTo', 'Published to']];
const LANGUAGES = [['', 'Any language'], ['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['it', 'Italian'], ['pt', 'Portuguese'], ['nl', 'Dutch'], ['ru', 'Russian'], ['ja', 'Japanese'], ['zh', 'Chinese']];
const LANGUAGE_NAME = Object.fromEntries(LANGUAGES.filter(([code]) => code));
const noOptions = { title: '', author: '', isbn: '', series: '', publisher: '', yearFrom: '', yearTo: '', language: '', hideOwned: false, hideWanted: false };

function Jacket({ book }) {
  return <div className="bks-dl-jacket" aria-hidden="true">{book.cover && <img src={book.cover} alt="" loading="lazy" referrerPolicy="no-referrer" onError={e => { e.currentTarget.hidden = true; }} />}</div>;
}

// A language as the pages say it: a code's name, "Any language", or the default with its name.
const languageLabel = (code, languages) => (code === 'any' ? 'Any language' : languages?.options.find(o => o.code === code)?.name || code);

function ReleaseChoices({ rows, grab, disabled }) {
  const [method, setMethod] = useState('');
  const [source, setSource] = useState('');
  const methods = [...new Set(rows.map(row => methodName[row.protocol]))].filter(Boolean);
  const matchingMethod = method ? rows.filter(row => methodName[row.protocol] === method) : rows;
  const sources = [...new Set(matchingMethod.map(row => row.indexer || directName[row.protocol]).filter(Boolean))].sort();
  const visible = source ? matchingMethod.filter(row => (row.indexer || directName[row.protocol]) === source) : matchingMethod;
  return <>
    {(methods.length > 1 || sources.length > 1) && <div className="bks-dl-methods" role="group" aria-label="Filter releases">
      {methods.length > 1 && ['', ...methods].map(name => <button key={name} type="button" aria-pressed={method === name} onClick={() => { setMethod(name); setSource(''); }}>
        {name || 'All releases'} <small>{name ? rows.filter(row => methodName[row.protocol] === name).length : rows.length}</small>
      </button>)}
      {sources.length > 1 && <select aria-label="Release source" value={source} onChange={e => setSource(e.target.value)}>
        <option value="">All sources</option>{sources.map(name => <option key={name}>{name}</option>)}
      </select>}
    </div>}
    <ul className="bks-dl-choices">{visible.map(r => <li key={r.id}>
      <div className="bks-dl-release-main">
        <small className="bks-dl-source">{[r.indexer || directName[r.protocol], methodName[r.protocol], r.languageName].filter(Boolean).join(' · ')}</small>
        <strong>{r.title}</strong>
        {r.previouslyTried && <small className="bks-dl-doubt">Previously tried</small>}
        {(r.why?.length > 0 || r.doubts?.length > 0) && <details><summary>{r.confident ? 'Match details' : 'Check match'}</summary>
          <small>{[...(r.why || []), ...(r.doubts || [])].join(' · ')}</small></details>}
      </div>
      <div className="bks-dl-stat"><span>{r.format?.toUpperCase() || 'Format unknown'}</span><small>{r.size > 0 ? fileSize(r.size) : 'Size unknown'}</small></div>
      <div className="bks-dl-stat">
        {r.protocol === 'torrent' ? <><span>{r.seeders ?? '—'} seeders</span><small>{r.leechers ?? '—'} leechers</small></> :
          r.protocol === 'usenet' ? <span>{r.ageDays == null ? 'Post age unknown' : r.ageDays === 0 ? 'Posted today' : 'Posted ' + r.ageDays.toLocaleString() + (r.ageDays === 1 ? ' day ago' : ' days ago')}</span> : <span>Direct file</span>}
        {['torrent','usenet'].includes(r.protocol) && <small>{clientName(r.protocol)}</small>}
      </div>
      <button type="button" className="bks-btn" disabled={disabled} onClick={() => grab(r.id)}>Grab release</button>
    </li>)}</ul>
  </>;
}

// A progress bar that moves smoothly between the live readings (2026-12-03; user: like comics). value null: unknown.
function Bar({ value, label }) {
  const known = value != null && Number.isFinite(value);
  return <span className={'bks-dl-bar' + (known ? '' : ' is-unknown')} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100}
    {...(known ? { 'aria-valuenow': value } : {})}><i style={known ? { width: value + '%' } : undefined} /></span>;
}
const rate = n => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB/s' : Math.max(1, Math.round(n / 1024)) + ' kB/s');
const left = s => (s >= 3600 ? Math.floor(s / 3600) + 'h ' + Math.floor(s % 3600 / 60) + 'm' : s >= 60 ? Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's' : s + 's') + ' left';

// live: the client's reading a moment ago (GET /live), when the Queue is open.
function JobStatus({ job, inQueue, live = null }) {
  const attention = needsAttention.has(job.status);
  const tracking = job.status === 'tracking';
  const transfer = tracking && job.transfer;
  if (transfer) {
    const labels = {waiting:'Archive wait', retrying:'Automatic retry scheduled', resolving:'Finding an archive partner',
      connecting:'Connecting to file server', downloading:'Downloading', verifying:'Verifying file checksum'};
    const downloading = transfer.phase === 'downloading';
    const percent = downloading && transfer.total > 0 ? Math.min(100, Math.floor(transfer.bytes*100/transfer.total)) : null;
    const remaining = Math.max(0,Math.ceil((transfer.until - Date.now())/1000));
    return <div className="bks-dl-status">
      <span className="bks-dl-state">{labels[transfer.phase]}</span>
      {percent !== null && <span className="bks-dl-percent">{percent}%</span>}
      {downloading && <progress max="100" value={percent ?? undefined} aria-label={'Transfer progress for '+job.book.title} />}
      {downloading && <small>{transfer.bytes ? fileSize(transfer.bytes) : '0 B'}{transfer.total ? ' of '+fileSize(transfer.total) : ' received'}</small>}
      {transfer.retry > 0 && <small>Retry {transfer.retry} of {transfer.maxRetries}</small>}
      {transfer.reason && <small>{transfer.reason}</small>}
      {transfer.until > 0 && <small>{remaining ? 'Next check in '+Math.floor(remaining/60)+'m '+remaining%60+'s' : 'Checking shortly'}</small>}
    </div>;
  }
  const progress = Math.min(100, Math.max(0, Number(live?.progress ?? job.progress) || 0));
  const message = live?.message || job.message;
  const measured = progress > 0 || (['torrent','usenet'].includes(job.protocol) && message === 'Downloading' && (live?.progress ?? job.progress) != null);
  // Downloaded, the client still unpacking or moving it, or Omnibus importing it: one step, not back to an earlier one.
  const done = tracking && (live?.post || progress >= 100);
  const stage = job.status === 'import-review' ? 'Downloaded · Check import' :
    job.status === 'importing' || done ? 'Downloaded · Importing' : tracking ? message || labels.tracking : labels[job.status];
  return <div className="bks-dl-status">
    <span className={'bks-dl-state' + (attention ? ' needs-attention' : '')}>{stage}</span>
    {tracking && measured && !done && <span className="bks-dl-percent">{progress}%</span>}
    {tracking && !done && (measured || message === 'Downloading') && <Bar value={measured ? progress : null} label={'Transfer progress for ' + job.book.title} />}
    {tracking && !done && (live?.speed || live?.eta) ? <small>{[live.speed && rate(live.speed), live.eta && left(live.eta)].filter(Boolean).join(' · ')}</small> : null}
    {(job.status === 'importing' || done) && <Bar value={100} label={'Transfer progress for ' + job.book.title} />}
    {done && message && message !== 'Downloaded' && <small>{message}</small>}
    {!tracking && job.message && <small>{job.message}</small>}
    {!inQueue && ['wanted','review'].includes(job.status) && job.due > 0 && <small>Next search · <time dateTime={new Date(job.due).toISOString()}>{new Date(job.due).toLocaleString()}</time></small>}
  </div>;
}

export default function BookDownloads() {
  const confirm = useConfirm();
  const [events, setEvents] = useState([]), [notice, setNotice] = useState('');
  const [query, setQuery] = useState(''), [hits, setHits] = useState(null), [searching, setSearching] = useState(false);
  const [more, setMore] = useState(false), [options, setOptions] = useState(noOptions), [found, setFound] = useState(null);
  const option = (key, value) => setOptions(o => ({ ...o, [key]: value }));
  const searchText = [query, options.title, options.author, options.isbn, options.series, options.publisher].some(v => v.trim().length >= 2);
  const [jobs, setJobs] = useState(null), [groups,setGroups] = useState([]);
  const [params,setParams] = useSearchParams();
  // Requests (2026-12-01): books readers asked for from their shelves (BookRequests.jsx), for admins.
  const tabs = ['Series','Authors','Wanted','Queue',...(isAdmin() ? ['Requests','Logs'] : [])];
  const tab = tabs.find(t => t.toLowerCase()===params.get('tab')) || 'Series';
  const setTab = name => { sequence.current++; setParams({tab:name.toLowerCase()}); setPanel(''); setPicker(null); };
  const [panel,setPanel] = useState(params.get('follow') ? 'follow' : '');
  const [logQuery,setLogQuery] = useState('');
  const monitoring = tab === 'Series' || tab === 'Authors';
  const kind = tab === 'Authors' ? 'author' : 'series';
  const [picker, setPicker] = useState(null), [working, setWorking] = useState(false);
  // The languages a download may be wanted in, and the default (Settings › Ebook downloads).
  const [languages, setLanguages] = useState(null);
  useEffect(() => { let live = true; getJson(api + '/languages').then(d => { if (live && Array.isArray(d?.options)) setLanguages(d); }, () => {}); return () => { live = false; }; }, []);
  const [error, setError] = useState(''), [queueError, setQueueError] = useState('');
  const sequence = useRef(0), searchSeq = useRef(0), listSeq = useRef(0);
  const refresh = useCallback(async (queueOnly = false) => {
    const n = ++listSeq.current;
    try {
      const [list, follows, activity] = await Promise.all([getJson(api+'?current=1'),queueOnly === true ? null : getJson(api+'/monitor'),tab === 'Logs' ? getJson(api+'/activity') : []]);
      if (n === listSeq.current) { setJobs(list); if (follows) setGroups(follows); setEvents(activity); setQueueError(''); }
      return tab === 'Queue' && list.some(job => job.protocol === 'anna' && job.status === 'tracking');
    }
    catch (e) { if (n === listSeq.current) setQueueError(e.message); }
  }, [tab]);
  useEffect(() => {
    let stopped = false, timer;
    async function poll(queueOnly = false) {
      const activeArchive = await refresh(queueOnly);
      if (!stopped) timer = setTimeout(() => poll(activeArchive), activeArchive ? 2500 : 10000);
    }
    poll();
    return () => { stopped = true; clearTimeout(timer); listSeq.current++; };
  }, [refresh]);
  useEffect(() => () => { searchSeq.current++; sequence.current++; }, []);
  // Live progress while the Queue is open and a client is downloading (2026-12-03): asked every 2 seconds; the bar
  // eases between readings.
  const [live, setLive] = useState({});
  const downloading = tab === 'Queue' && !!jobs?.some(j => j.status === 'tracking' && ['usenet','torrent'].includes(j.protocol));
  useEffect(() => {
    if (!downloading) { setLive({}); return undefined; }
    let stopped = false, timer;
    async function tickLive() {
      try { const list = await getJson(api + '/live'); if (!stopped) setLive(Object.fromEntries((Array.isArray(list) ? list : []).map(x => [x.id, x]))); } catch { /* the 10-second refresh carries on */ }
      if (!stopped) timer = setTimeout(tickLive, 2000);
    }
    tickLive();
    return () => { stopped = true; clearTimeout(timer); };
  }, [downloading]);
  async function search(e) {
    e.preventDefault(); const n = ++searchSeq.current;
    sequence.current++; setPicker(null); setSearching(true); setError(''); setHits(null);
    const qs = new URLSearchParams({ details: '1' });
    if (query.trim()) qs.set('q', query.trim());
    if (more) {
      for (const [key] of OPTION_FIELDS) if (options[key].trim()) qs.set(key, options[key].trim());
      if (options.language) qs.set('language', options.language);
      if (options.hideOwned) qs.set('hideOwned', '1');
      if (options.hideWanted) qs.set('hideWanted', '1');
    }
    try { const result = await getJson(api + '/find?' + qs.toString()); if (n === searchSeq.current) { setHits(result.books); setFound(result.series || null); setError(result.warnings.join(' ')); } }
    catch (err) { if (n === searchSeq.current) setError(err.message); }
    finally { if (n === searchSeq.current) setSearching(false); }
  }
  // language: look under another language than the book's own (the picker's Language menu).
  async function openPicker(book, language = '') {
    const n = ++sequence.current; setPicker({ book, language }); setError('');
    try {
      const result = await getJson(api + '/' + book.id + '/releases?details=1' + (language ? '&language=' + encodeURIComponent(language) : ''));
      if (sequence.current === n) setPicker({ book, rows:result.rows, browserSearch:result.browserSearch, warnings:result.warnings, language:result.language?.wanted || language, info:result.language });
    }
    catch (err) { if (sequence.current === n) { setPicker(null); setError(err.message); } }
  }
  // The picker's Language menu. A book on Wanted keeps the choice (the automatic search follows it); for any other book
  // it only says which releases to show.
  async function pickLanguage(book, language) {
    setError('');
    try {
      if (byId.has(book.id)) { await getJson(api + '/' + book.id + '/language', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ language }) }); refresh(true); }
      await openPicker(book, language);
    } catch (err) { setError(err.message); }
  }
  async function act(book, action, release, browserChoice) {
    if (action === 'remove' && !await confirm({ title: 'Remove request?', message: 'Stop tracking “' + book.title + '” in Omnibus? ' +
      (byId.get(book.id)?.review_files?.length ? 'Omnibus will discard its retained review copies. ' : '') +
      'Any transfer already in the download client will continue.', confirmLabel: 'Remove request', danger: true })) return;
    setError(''); setNotice(''); setWorking(true);
    try {
      const path = api + '/' + book.id;
      const result = await getJson(action === 'remove' ? path : path + '/' + action, { method: action === 'remove' ? 'DELETE' : 'POST',
        headers: { 'Content-Type': 'application/json' }, body: browserChoice ? JSON.stringify(browserChoice) : release ? JSON.stringify({ release }) : undefined });
      sequence.current++; setPicker(null); await refresh(); setTab(queueStates.includes(result.status) || (action === 'retry' && queueStates.includes(byId.get(book.id)?.status)) ? 'Queue' : 'Wanted');
      const feedback = { want: 'Added to Wanted', grab: 'Release selected', retry: 'Check queued', remove: 'Request removed', 'confirm-file':'Confirmed file queued for import', reject:'Release rejected' };
      setNotice(feedback[action] + ' · ' + book.title + (book.format === 'audio' ? ' (audiobook)' : ''));
    } catch (err) { setError(err.message); }
    finally { setWorking(false); }
  }
  async function confirmFile(job,file) {
    if (await confirm({title:'Import this file?',message:'File: '+file.filename+'\nImport as “'+job.book.title+'” by '+job.book.authors.join(', ')+'?'+
      (file.unreadable ? '\nOmnibus could not read this file’s own title and author, so it cannot check the match. Import it only if you are sure it is this book.' : ''),confirmLabel:'Confirm import'})) {
      await act(job.book,'confirm-file',null,{file:file.key,release:job.release_id});
    }
  }
  // Turn down the release waiting at the import (2026-12-02): it is not tried again for this book.
  async function rejectRelease(job) {
    if (await confirm({title:'Reject this release?',message:'“'+(job.release_title || 'This release')+'” will not be tried again for “'+job.book.title+'”. Omnibus removes its download and '+
      (job.evidence?.selection === 'manual' ? 'waits for you to choose another release.' : 'looks for another release.'),confirmLabel:'Reject release',danger:true})) {
      await act(job.book,'reject',null,{release:job.release_id});
    }
  }
  async function attach(job, file) {
    if (!file) return;
    if (file.size > 512 * 1024 * 1024) { setError('Choose an ebook under the 512 MB transfer limit.'); return; }
    setWorking(true); setError(''); setNotice('');
    try {
      await getJson(api + '/' + job.id + '/archive-file', {method:'POST', body:file,
        headers:{'Content-Type':'application/octet-stream','X-Omnibus-Release':job.release_id}});
      setNotice('File verified. Queued for import.'); await refresh();
    } catch (err) { setError(err.message); }
    finally { setWorking(false); }
  }
  const byId = new Map((jobs || []).map(job => [job.id, job]));
  const active = jobs?.filter(job => job.status !== 'imported') || [];
  const queue = active.filter(job => queueStates.includes(job.status)), wanted = active.filter(job => !queueStates.includes(job.status));
  const list = tab === 'Queue' ? queue : wanted;
  const sections = [
    { title: 'Needs attention', rows: list.filter(job => needsAttention.has(job.status)) },
    { title: tab === 'Queue' ? 'In progress' : 'Waiting for release', rows: list.filter(job => !needsAttention.has(job.status)) },
  ];
  const counts = { Series:groups.filter(g => g.kind==='series').length, Authors:groups.filter(g => g.kind==='author').length,Wanted:wanted.length,Queue:queue.length };
  const followById = new Map(groups.map(group => [group.id,group]));
  const filteredEvents = events.filter(e => [e.title,e.message,e.release_title].join(' ').toLowerCase().includes(logQuery.trim().toLowerCase()));
  const button = (title, fn, primary = false) => <button type="button" className={'bks-btn' + (primary ? ' bks-btn-primary' : '')} disabled={working} onClick={fn}>{title}</button>;
  const view = id => <Link className="bks-btn" to={'/books/book/' + encodeURIComponent(id)}>View book</Link>;
  function releasePicker(book) {
    if (picker?.book.id !== book.id) return null;
    return <section className="bks-dl-picker" aria-label={'Releases for ' + book.title}>
      <div className="bks-dl-subhead"><h3>{book.format === 'audio' ? 'Audiobook releases' : 'Releases'} for {book.title}</h3>{button('Close', () => { sequence.current++; setPicker(null); })}</div>
      {picker.warnings?.map(warning => <p key={warning} className="bks-dl-doubt" role="status">{warning}</p>)}
      {picker.info && <div className="bks-dl-actions bks-dl-language"><label>Language <select value={picker.language || ''} disabled={working} onChange={e => pickLanguage(book, e.target.value)}>
        {picker.info.options.map(o => <option key={o.code} value={o.code}>{o.name}</option>)}<option value="any">Any language</option></select></label>
        <small>{byId.has(book.id) ? 'Kept for this book: the automatic search follows it.' : 'Shows the releases for that language.'}</small></div>}
      {(() => {
        if (!picker.rows) return <BkLoading label="Searching release sources…" />;
        // Out of view unless asked for (user, 2026-12-02): releases in another language than the one chosen above, and
        // torrents with too few seeders. PDFs stand after the other formats.
        const other = picker.rows.filter(r => r.otherLanguage), thin = picker.rows.filter(r => r.fewSeeders && !r.otherLanguage);
        const hidden = other.length + thin.length, count = (n, one, many) => n + ' ' + (n === 1 ? one : many);
        const inView = picker.showOther ? picker.rows : picker.rows.filter(r => !r.otherLanguage && !r.fewSeeders);
        const shown = [...inView.filter(r => r.format !== 'pdf'), ...inView.filter(r => r.format === 'pdf')];
        const what = [other.length && count(other.length, 'release', 'releases') + ' not in ' + languageLabel(picker.language, picker.info),
          thin.length && count(thin.length, 'torrent', 'torrents') + ' with few seeders'].filter(Boolean).join(', ');
        return <>
          {!shown.length ? <BkEmpty title={picker.warnings?.length ? "No releases returned" : other.length && !thin.length ? 'No releases in ' + languageLabel(picker.language, picker.info) : hidden ? 'No releases in view' : "No matching releases"} /> :
            <ReleaseChoices rows={shown} grab={id => act(book, 'grab', id)} disabled={working} />}
          {/* The bookseller's second opinion on the releases (2026-12-05, round 3; admins; advice only): torrent and Usenet releases. */}
          {isAdmin() && shown.some(r => ['torrent', 'usenet'].includes(r.protocol)) && <SecondOpinion subject="release" id={book.id} what={'the releases for ' + book.title}
            releases={shown.filter(r => ['torrent', 'usenet'].includes(r.protocol)).map(({ id, title, format, size, protocol, indexer, seeders, languageName, why, doubts }) => ({ id, title, format, size, protocol, indexer, seeders, languageName, why, doubts }))}
            nameOf={t => shown.find(r => r.id === t)?.title || t} />}
          {hidden > 0 && <p className="bks-muted">{(picker.showOther ? 'Shown too: ' : 'Hidden: ') + what + '.'}{' '}
            <button type="button" className="bks-linkbtn" onClick={() => setPicker(p => ({ ...p, showOther: !p.showOther }))}>{picker.showOther ? 'Hide them' : 'Show them'}</button></p>}
        </>;
      })()}
      {picker.browserSearch && <details open={picker.rows.length === 0 || undefined}><summary>Find a release in your browser</summary>
        <p><a href={picker.browserSearch} target="_blank" rel="noreferrer">Search Anna’s Archive for {book.title} ↗</a></p>
        <form className="bks-dl-actions" onSubmit={e => {
          e.preventDefault();
          const fields = new FormData(e.currentTarget);
          act(book,'grab',null,{archiveRecord:fields.get('record'),format:fields.get('format')});
        }}>
          <label>Archive record URL <input name="record" type="url" required placeholder="https://…/md5/…" /></label>
          <label>File format <select name="format">{['epub','azw3','mobi','pdf'].map(f => <option key={f} value={f}>{f.toUpperCase()}</option>)}</select></label>
          <button className="bks-btn" disabled={working}>Queue archive release</button>
        </form>
      </details>}
    </section>;
  }
  return <div className="bks-wrap bks-dl">
    <BkTitle title="Downloads" icon="library"><div className="bks-dl-actions">
      {monitoring && button('Follow '+kind,() => setPanel(panel==='follow' ? '' : 'follow'))}
      {button('Find a book',() => setPanel(panel==='find' ? '' : 'find'),true)}
    </div></BkTitle>
    <nav className="bks-dl-tabs" aria-label="Download Manager">{tabs.map(name =>
      <button type="button" aria-current={tab===name ? 'page' : undefined} aria-pressed={tab===name} key={name} onClick={() => setTab(name)}>{name}{counts[name] != null && <small>{counts[name]}</small>}</button>)}</nav>
    {error && <BkError>{error}</BkError>}{notice && <p className="bks-muted" role="status">{notice}</p>}
    {panel==='find' &&
    <section aria-labelledby="bks-dl-find"><h2 id="bks-dl-find">Find a book</h2>
      <form className="bks-dl-find" onSubmit={search}>
        <div className="bks-dl-search"><input aria-label="Search books by title, author or ISBN" placeholder="Title, author or ISBN" value={query} maxLength={200} onChange={e => setQuery(e.target.value)} />
          <button className="bks-btn bks-btn-primary" disabled={(more ? !searchText : query.trim().length < 2) || searching}>Search books</button></div>
        <button type="button" className="bks-dl-more" aria-expanded={more} onClick={() => setMore(m => !m)}>{more ? 'Fewer options' : 'More options'}</button>
        {more && <fieldset className="bks-dl-options"><legend className="bks-sr-only">More search options</legend>
          {OPTION_FIELDS.map(([key, label]) => <label key={key} className="bks-dl-field"><span>{label}</span>
            <input value={options[key]} maxLength={200} inputMode={key.startsWith('year') ? 'numeric' : key === 'isbn' ? 'text' : undefined}
              placeholder={key === 'series' ? 'e.g. The Expanse' : key === 'isbn' ? '978…' : key.startsWith('year') ? 'e.g. 1977' : ''} onChange={e => option(key, e.target.value)} /></label>)}
          <label className="bks-dl-field"><span>Language</span><select value={options.language} onChange={e => option('language', e.target.value)}>
            {LANGUAGES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
          <label className="bks-dl-check"><input type="checkbox" checked={options.hideOwned} onChange={e => option('hideOwned', e.target.checked)} />Hide books in my library</label>
          <label className="bks-dl-check"><input type="checkbox" checked={options.hideWanted} onChange={e => option('hideWanted', e.target.checked)} />Hide books already wanted</label>
          <button type="button" className="bks-btn" onClick={() => setOptions(noOptions)}>Clear options</button>
        </fieldset>}
      </form>
      {found && hits && <p className="bks-muted">Series: {found}, in order.</p>}

      {isAdmin() && <Link className="bks-back" to="/books/settings?group=connections">Connection settings</Link>}
      {searching && <BkLoading label="Searching Hardcover…" />}
      {hits && (hits.length ? <ul className="bks-dl-list">{hits.map(book => {
        // The ebook and the audiobook are wanted apart (2026-12-06): each its own state and buttons.
        const audio = { ...book, id: book.id + '~audio', work: book.id, format: 'audio' };
        const job = byId.get(book.id), libraryId = book.owned || job?.book_id;
        const ajob = byId.get(audio.id), audioId = book.ownedAudio || ajob?.book_id;
        return <li key={book.id}><div className="bks-dl-row"><Jacket book={book} /><div className="bks-dl-copy"><strong>{book.title}</strong><small>{[book.position != null && '#' + book.position, book.authors.join(', '), book.year, book.publisher, book.language && (LANGUAGE_NAME[book.language] || book.language)].filter(Boolean).join(' · ')}</small></div>
          <div className="bks-dl-formats">
            <div className="bks-dl-actions"><span className="bks-dl-format">Ebook</span>{libraryId ? view(libraryId) : job ? <span>{labels[job.status]}</span> :
              <>{button('Want ebook', () => act(book, 'want'), true)}{button('Releases', () => openPicker(book))}</>}</div>
            <div className="bks-dl-actions"><span className="bks-dl-format">Audiobook</span>{audioId ? (libraryId === audioId ? <span>In your library</span> : view(audioId)) : ajob ? <span>{labels[ajob.status]}</span> :
              <>{button('Want audiobook', () => act(audio, 'want'))}{button('Releases', () => openPicker(audio))}</>}</div>
          </div></div>
          {!job && releasePicker(book)}{!ajob && releasePicker(audio)}</li>;
      })}</ul> : <BkEmpty title="No books found" />)}
    </section>}
    <section aria-label="Book requests">
      {queueError && <BkError onRetry={refresh}>{queueError}</BkError>}
      {!jobs ? !queueError && <BkLoading /> : monitoring ? <BookMonitoring key={kind} kind={kind} groups={groups.filter(g => g.kind===kind)} refresh={refresh} languages={languages}
        finding={panel==='follow'} initialQuery={params.get('follow')} initialGroup={params.get('group')} onFollowed={() => setPanel('')}
        onOpen={id => setParams(p => { const n = new URLSearchParams(p); if (id) n.set('group', id); else n.delete('group'); n.delete('follow'); return n; }, { replace: true })} /> : tab === 'Requests' ? <BookRequests /> : tab === 'Logs' ? <>
        <input className="bks-dl-log-search" placeholder="Filter log" aria-label="Filter log" value={logQuery} onChange={e => setLogQuery(e.target.value)} />{
        filteredEvents.length ? <ol className="bks-dl-list">{filteredEvents.map(item => <li key={item.seq} className="bks-dl-row"><div className="bks-dl-copy">
          <small><time dateTime={new Date(item.at).toISOString()}>{new Date(item.at).toLocaleString()}</time></small>
          <strong>{item.title}</strong><p>{item.message}</p>{item.release_title && <small>{item.release_title}</small>}</div>
          {item.book_id ? view(item.book_id) : followById.has(item.wanted) ?
            <Link className="bks-btn" to={'?tab='+(followById.get(item.wanted).kind==='series' ? 'series' : 'authors')+'&group='+item.wanted}>View follow</Link> :
            byId.has(item.wanted) && <Link className="bks-btn" to={'?tab='+(queueStates.includes(byId.get(item.wanted).status) ? 'queue' : 'wanted')+'#request-'+item.wanted}>View request</Link>}</li>)}</ol> : <BkEmpty title={logQuery ? 'No matching events' : 'No download activity yet'} />}</>
      : !list.length ? <BkEmpty title={tab==='Queue' ? 'No transfers in the queue' : 'No books waiting'} /> :
        sections.filter(section => section.rows.length).map(section => <section className="bks-dl-section" key={section.title}>
          <h3>{section.title} <small>{section.rows.length}</small></h3>
          <ul className="bks-dl-list">{section.rows.map(job => <li key={job.id} id={'request-'+job.id}><div className="bks-dl-job"><Jacket book={job.book} />
          <div className="bks-dl-copy"><strong>{job.book.title}{job.book.format === 'audio' && <span className="bks-dl-format bks-dl-format-audio">Audiobook</span>}</strong><small>{job.book.authors.join(', ')}</small>
            {tab==='Wanted' && job.reasons?.length > 0 && <small className="bks-dl-origin">{job.reasons.join(' · ')}</small>}
            {job.language?.wanted && languages && job.language.wanted !== languages.default && <small className="bks-dl-origin">Wanted in: {languageLabel(job.language.wanted, languages)}</small>}
            {job.release_title && <small className="bks-dl-origin">{tab === 'Wanted' ? 'Last release · ' : ''}{job.evidence?.source || directName[job.protocol] || clientName(job.protocol)} · {job.release_title}</small>}
            {job.evidence && <small>{job.evidence.selection === 'manual' ? 'Selected by you' : 'Selected automatically'}</small>}</div>
          <JobStatus job={job} inQueue={tab === 'Queue'} live={live[job.id] || null} />
          <div className="bks-dl-actions">{job.book_id && view(job.book_id)}
            {job.archiveRecord && <div>
              <a href={job.archiveRecord} target="_blank" rel="noreferrer">Open release in Anna’s Archive ↗</a>
              <p>Complete the download in your browser, then attach the file to this request.</p>
              <label>Attach downloaded ebook <input type="file" accept=".epub,.pdf,.azw3,.mobi" disabled={working}
                onChange={e => { const file = e.target.files[0]; e.target.value = ''; attach(job,file); }} /></label>
            </div>}
            {changeable.includes(job.status) && button('Releases', () => openPicker(job.book), ['review','pick-release'].includes(job.status))}
            {(changeable.includes(job.status) || job.status === 'unconfirmed') && <>{button(job.status === 'import-review' ? 'Retry import' : job.status === 'transfer-review' ? 'Retry transfer' : job.status === 'pick-release' ? 'Resume automatic search' : 'Check again', () => act(job.book, 'retry'), tab === 'Queue')}
              {job.status === 'import-review' && button('Reject release', () => rejectRelease(job))}
              <button type="button" className="bks-dl-remove" disabled={working} onClick={() => act(job.book, 'remove')}>Remove request</button></>}</div></div>
          {job.status === 'import-review' && job.review_files?.length > 0 && <section className="bks-dl-picker" aria-label="Retained files">
            <h3>Confirm a retained file</h3>{job.review_files.map(file => <div key={file.key} className="bks-dl-release">
              <div><strong>{file.filename}</strong><small>{(file.unreadable ? ['Its own title and author cannot be read'] : [file.title || 'No embedded title', file.authors.join(', ') || 'No embedded author']).concat(file.format.toUpperCase() + (file.misnamed ? ' (named .' + file.misnamed + ')' : '')).join(' · ')}</small></div>
              {button('Import as this book',() => confirmFile(job,file))}</div>)}</section>}
          {releasePicker(job.book)}</li>)}</ul></section>)}
      {tab==='Queue' && jobs?.some(j => j.status==='imported' && j.book_id) && <section><h3>Recent imports</h3>
        <ul className="bks-dl-list">{jobs.filter(j => j.status==='imported' && j.book_id).slice(0,5).map(j =>
          <li className="bks-dl-release" key={j.id}><strong>{j.book.title}</strong>{view(j.book_id)}</li>)}</ul></section>}
    </section>
  </div>;
}
