import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson } from './booksApi';
import { BkEmpty, BkError, BkLoading } from './ui';
import { useConfirm } from '../../components/Confirm';

const api = '/api/book-downloads/monitor';
const post = body => ({ method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) });

export default function BookMonitoring({ kind, groups, refresh, finding, initialQuery, initialGroup, onFollowed }) {
  const confirm = useConfirm();
  const [q,setQ] = useState(initialQuery || ''), [hits,setHits] = useState(null);
  const [open,setOpen] = useState(initialGroup || null), [books,setBooks] = useState(null), [selected,setSelected] = useState([]);
  const [filter,setFilter] = useState('All'), [working,setWorking] = useState(false), [error,setError] = useState('');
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
  function expand(id) { setOpen(id); setBooks(null); setSelected([]); setFilter('All'); }
  async function action(path, body, after, method='POST') {
    setWorking(true); setError('');
    try {
      const result = await getJson(api+path,method === 'DELETE' ? {method} : post(body));
      await refresh(); setRev(n => n+1); if (after) after(result);
    } catch (e) { setError(e.message); } finally { setWorking(false); }
  }
  const button = (text,fn,disabled=false) => <button type="button" className="bks-btn" onClick={fn} disabled={working || disabled}>{text}</button>;
  const fill = ids => action('/'+open+'/fill',{ids},() => setSelected([]));
  async function fillAll() {
    const count = books?.filter(b => !b.owned && !b.status && !b.upcoming).length || 0;
    if (count && await confirm({title:'Fill missing books?',message:'Add '+count+' missing titles from '+current.name+' to Wanted?',confirmLabel:'Add missing books'})) await fill('all');
  }
  async function unfollow(group) {
    if (await confirm({title:'Stop following '+group.name+'?',message:'Existing book requests stay in Wanted.',confirmLabel:'Unfollow',danger:true}))
      await action('/'+group.id,null,() => expand(null),'DELETE');
  }
  const state = b => b.owned ? 'Owned' : b.status ? 'Requested' : b.upcoming ? 'Upcoming' : 'Missing';
  return <section aria-label={kind === 'series' ? 'Monitored series' : 'Monitored authors'}>
    {error && <BkError>{error}</BkError>}
    {finding && <section className="bks-dl-picker"><form className="bks-dl-search" onSubmit={search}>
      <input aria-label={'Search for a '+kind} placeholder={kind === 'series' ? 'Series name' : 'Author name'} value={q} onChange={e => setQ(e.target.value)} maxLength={200} />
      <button className="bks-btn" disabled={working || q.trim().length<2}>Search Hardcover</button></form>
      {hits && (hits.length ? <ul className="bks-dl-list">{hits.map(g => <li key={g.id} className="bks-dl-release">
        <div><strong>{g.name}</strong><small>{g.slug}</small></div>
        {groups.some(item => item.external===g.id) ? <span>Following</span> : button('Follow',() => action('',{kind,external:g.id},added => {
          setHits(null); expand(added.id); onFollowed();
        }))}</li>)}</ul> : <BkEmpty title="No matches" />)}</section>}
    {!groups.length ? <BkEmpty title={kind === 'series' ? 'No series followed yet' : 'No authors followed yet'} /> :
      <ul className="bks-dl-list">{groups.map(g => <li key={g.id}>
        <button className="bks-dl-group" aria-expanded={open===g.id} onClick={() => expand(open===g.id ? null : g.id)}>
          <strong>{g.name}</strong><span>{g.checked ? g.total+' books' : 'Awaiting first check'} · {open===g.id ? 'Collapse' : 'Details'}</span></button>
        {open===g.id && <div className="bks-dl-group-body">
          <div className="bks-dl-actions"><label><input type="checkbox" checked={!!g.future} disabled={working}
            onChange={e => action('/'+g.id+'/future',{enabled:e.target.checked})} /> Want future releases</label>
            {button('Check now',() => action('/'+g.id+'/refresh',{}))}{button('Unfollow',() => unfollow(g))}</div>
          {g.checked && <small>Last checked {new Date(g.checked).toLocaleString()}</small>}{g.error && <BkError>{g.error}</BkError>}
          {!books ? <BkLoading /> : books.length ? <>
            <div className="bks-dl-actions"><label>Show <select value={filter} onChange={e => setFilter(e.target.value)}>
              {['All','Owned','Missing','Upcoming','Requested'].map(x => <option key={x}>{x}</option>)}</select></label>
              {button('Want selected'+(selected.length ? ' ('+selected.length+')' : ''),() => fill(selected),!selected.length)}
              {button('Fill missing',fillAll,!books.some(b => state(b)==='Missing'))}</div>
            <ul className="bks-dl-list">{books.filter(b => filter==='All' || (filter==='Upcoming' ? b.upcoming : state(b)===filter)).map(b =>
              <li className="bks-dl-release" key={b.id}><label><input type="checkbox" aria-label={'Select '+b.title} disabled={!!b.owned || !!b.status}
                checked={selected.includes(b.id)} onChange={e => setSelected(old => e.target.checked ? [...old,b.id] : old.filter(id => id!==b.id))} />
                {b.position != null && '#'+b.position+' · '}{b.title}</label>
                <span>{b.released && b.released+' · '}{b.owned ? <Link to={'/books/book/'+encodeURIComponent(b.owned)}>Owned</Link> : state(b)}</span></li>)}</ul>
          </> : <BkEmpty title={g.checked ? 'No books listed yet' : 'Bibliography pending'} />}</div>}</li>)}</ul>}
  </section>;
}
