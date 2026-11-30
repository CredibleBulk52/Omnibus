import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useConfirm } from '../../components/Confirm';
import { BkEmpty, BkError, BkLoading, BkTitle } from './ui';
import { fileSize, getJson } from './booksApi';
import './bookDownloads.css';

const api = '/api/book-downloads';
const labels = { wanted: 'Wanted', review: 'Choose release', setup: 'Check connection', tracking: 'With client', unconfirmed: 'Check client', importing: 'Importing', 'import-review': 'Check import', imported: 'In library' };
const changeable = ['wanted', 'setup', 'review', 'import-review'];
const clientName = protocol => protocol === 'torrent' ? 'qBittorrent' : 'SABnzbd';

function Jacket({ book }) {
  return <div className="bks-dl-jacket" aria-hidden="true">{book.cover && <img src={book.cover} alt="" loading="lazy" referrerPolicy="no-referrer" onError={e => { e.currentTarget.hidden = true; }} />}</div>;
}

export default function BookDownloads() {
  const confirm = useConfirm();
  const [events, setEvents] = useState([]), [notice, setNotice] = useState('');
  const [query, setQuery] = useState(''), [hits, setHits] = useState(null), [searching, setSearching] = useState(false);
  const [jobs, setJobs] = useState(null), [tab, setTab] = useState('Wanted');
  const [picker, setPicker] = useState(null), [working, setWorking] = useState(false);
  const [error, setError] = useState(''), [queueError, setQueueError] = useState('');
  const sequence = useRef(0), searchSeq = useRef(0), listSeq = useRef(0);
  const refresh = useCallback(async () => {
    const n = ++listSeq.current;
    try {
      const [list, activity] = await Promise.all([getJson(api), getJson(api + '/activity')]);
      if (n === listSeq.current) { setJobs(list); setEvents(activity); setQueueError(''); }
    }
    catch (e) { if (n === listSeq.current) setQueueError(e.message); }
  }, []);
  useEffect(() => {
    refresh(); const timer = setInterval(refresh, 10000);
    return () => { clearInterval(timer); listSeq.current++; searchSeq.current++; sequence.current++; };
  }, [refresh]);
  async function search(e) {
    e.preventDefault(); const n = ++searchSeq.current;
    sequence.current++; setPicker(null); setSearching(true); setError(''); setHits(null);
    try { const result = await getJson(api + '/find?q=' + encodeURIComponent(query.trim())); if (n === searchSeq.current) setHits(result); }
    catch (err) { if (n === searchSeq.current) setError(err.message); }
    finally { if (n === searchSeq.current) setSearching(false); }
  }
  async function openPicker(book) {
    const n = ++sequence.current; setPicker({ book }); setError('');
    try { const rows = await getJson(api + '/' + book.id + '/releases'); if (sequence.current === n) setPicker({ book, rows }); }
    catch (err) { if (sequence.current === n) { setPicker(null); setError(err.message); } }
  }
  async function act(book, action, release) {
    if (action === 'remove' && !await confirm({ title: 'Remove request?', message: 'Stop tracking “' + book.title + '” in Omnibus? Any transfer already in the download client will continue.', confirmLabel: 'Remove request', danger: true })) return;
    setError(''); setNotice(''); setWorking(true);
    try {
      const path = api + '/' + book.id;
      await getJson(action === 'remove' ? path : path + '/' + action, { method: action === 'remove' ? 'DELETE' : 'POST',
        headers: { 'Content-Type': 'application/json' }, body: release ? JSON.stringify({ release }) : undefined });
      sequence.current++; setPicker(null); await refresh(); setTab('Wanted');
      const feedback = { want: 'Added to Wanted', grab: 'Release selected', retry: 'Check queued', remove: 'Request removed' };
      setNotice(feedback[action] + ' · ' + book.title);
    } catch (err) { setError(err.message); }
    finally { setWorking(false); }
  }
  const byId = new Map((jobs || []).map(job => [job.id, job]));
  const active = jobs?.filter(job => job.status !== 'imported') || [];
  const list = active;
  const button = (title, fn, primary = false) => <button type="button" className={'bks-btn' + (primary ? ' bks-btn-primary' : '')} disabled={working} onClick={fn}>{title}</button>;
  const view = id => <Link className="bks-btn" to={'/books/book/' + encodeURIComponent(id)}>View book</Link>;
  function releasePicker(book) {
    if (picker?.book.id !== book.id) return null;
    return <section className="bks-dl-picker" aria-label={'Releases for ' + book.title}>
      <div className="bks-dl-subhead"><h3>Releases for {book.title}</h3>{button('Close', () => { sequence.current++; setPicker(null); })}</div>
      {!picker.rows ? <BkLoading label="Searching indexers…" /> : !picker.rows.length ? <BkEmpty title="No matching releases" /> :
        picker.rows.map(r => <div className="bks-dl-release" key={r.id}><div><strong>{r.title}</strong>
          <small>{[r.indexer, clientName(r.protocol), r.format?.toUpperCase(), fileSize(r.size)].filter(Boolean).join(' · ')}</small></div>
          {button('Grab release', () => act(book, 'grab', r.id))}</div>)}
    </section>;
  }
  return <div className="bks-wrap bks-dl">
    <BkTitle title="Downloads" icon="library" />
    <section aria-labelledby="bks-dl-find"><h2 id="bks-dl-find">Find a book</h2>
      <form className="bks-dl-search" onSubmit={search}><input aria-label="Search Hardcover by title, author or ISBN" placeholder="Title, author or ISBN" value={query} maxLength={200} onChange={e => setQuery(e.target.value)} />
        <button className="bks-btn bks-btn-primary" disabled={query.trim().length < 2 || searching}>Search Hardcover</button></form>
      {error && <BkError>{error}</BkError>}
      {notice && <p className="bks-muted" role="status">{notice}</p>}
      {searching && <BkLoading label="Searching Hardcover…" />}
      {hits && (hits.length ? <ul className="bks-dl-list">{hits.map(book => {
        const job = byId.get(book.id), libraryId = book.owned || job?.book_id;
        return <li key={book.id}><div className="bks-dl-row"><Jacket book={book} /><div className="bks-dl-copy"><strong>{book.title}</strong><small>{[book.authors.join(', '), book.year].filter(Boolean).join(' · ')}</small></div>
          <div className="bks-dl-actions">{libraryId ? view(libraryId) : job ? <span>{labels[job.status]}</span> :
            <>{button('Want book', () => act(book, 'want'), true)}{button('Releases', () => openPicker(book))}</>}</div></div>
          {!job && releasePicker(book)}</li>;
      })}</ul> : <BkEmpty title="No books found" />)}
    </section>
    <section aria-label="Book requests"><div className="bks-dl-tabs">{['Wanted', 'Activity'].map(name =>
      <button type="button" aria-pressed={tab === name} key={name} onClick={() => setTab(name)}>{name}{name === 'Wanted' && jobs && <small>{active.length}</small>}</button>)}</div>
      {queueError && <BkError onRetry={refresh}>{queueError}</BkError>}
      {!jobs ? !queueError && <BkLoading /> : tab === 'Activity' ? (
        events.length ? <ol className="bks-dl-list">{events.map(item => <li key={item.seq} className="bks-dl-row"><div className="bks-dl-copy">
          <small><time dateTime={new Date(item.at).toISOString()}>{new Date(item.at).toLocaleString()}</time></small>
          <strong>{item.title}</strong><p>{item.message}</p>{item.release_title && <small>{item.release_title}</small>}</div>
          {item.book_id && view(item.book_id)}</li>)}</ol> : <BkEmpty title="No download activity yet" />
      ) : !list.length ? <BkEmpty title="No books waiting" /> :
        <ul className="bks-dl-list">{list.map(job => <li key={job.id}><div className="bks-dl-row"><Jacket book={job.book} />
          <div className="bks-dl-copy"><strong>{job.book.title}</strong><small>{job.book.authors.join(', ')}</small>
            <p>{labels[job.status]} · {job.message}{job.status === 'tracking' && job.progress > 0 ? ' (' + job.progress + '%)' : ''}</p>
            {job.release_title && <small>{clientName(job.protocol)} · {job.release_title}</small>}</div>
          <div className="bks-dl-actions">{job.book_id && view(job.book_id)}
            {changeable.includes(job.status) && button('Releases', () => openPicker(job.book))}
            {(changeable.includes(job.status) || job.status === 'unconfirmed') && <>{button(job.status === 'import-review' ? 'Retry import' : 'Check again', () => act(job.book, 'retry'))}{button('Remove request', () => act(job.book, 'remove'))}</>}</div></div>
          {releasePicker(job.book)}</li>)}</ul>}
    </section>
  </div>;
}

