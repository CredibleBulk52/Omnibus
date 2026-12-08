import React, { useEffect, useId, useState } from 'react';
import { getJson } from '../booksApi';
import './booksAdmin.css';

// Additional tags by hand (2026-12-08, user: "additional tag edits for series and books, either choose from existing
// or custom add"). Pick a tag already in use from the list, or type a new one. A book's saved list replaces its
// additional tags and marks them hand-edited: the classifier then leaves them alone until handed back.
export const WEIGHTS = [[3, 'What it is about'], [2, 'Important in it'], [1, 'Present']];
const json = (url, method, body) => getJson(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const WHY = { hidden: 'hidden (Catalog › Grow the scheme › Hidden)', scheme: 'already a genre, shelf or tag' };
export const refusedText = list => list?.length ? `Not added: ${list.map(r => `${r.term} (${WHY[r.why] || r.why})`).join('; ')}.` : '';

let inUseCache = null;
const inUse = () => (inUseCache ||= getJson('/api/admin/bookshelf/extra-tags').then(d => d.terms || [], e => { inUseCache = null; throw e; }));

// The add row: a text box listing the tags in use, the weight, Add. onAdd({ term, weight }).
export function AddTag({ onAdd, taken = [], disabled }) {
  const listId = useId();
  const [terms, setTerms] = useState([]), [text, setText] = useState(''), [weight, setWeight] = useState(2);
  useEffect(() => { inUse().then(setTerms, () => {}); }, []);
  const t = text.trim().replace(/\s+/g, ' ');
  const known = terms.find(x => x.term.toLowerCase() === t.toLowerCase());
  const dupe = taken.some(x => x.toLowerCase() === t.toLowerCase());
  const add = () => { if (!t || dupe) return; onAdd({ term: known?.term || t, weight }); setText(''); };
  return (
    <div className="bka-extra-add">
      <label className="bka-field">
        <span>Tag</span>
        <input list={listId} value={text} disabled={disabled} placeholder="Choose or type a new one"
          onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
        <datalist id={listId}>{terms.map(x => <option key={x.term} value={x.term}>{`${x.books} book${x.books === 1 ? '' : 's'}`}</option>)}</datalist>
      </label>
      <label className="bka-field">
        <span>How much</span>
        <select value={weight} disabled={disabled} onChange={e => setWeight(Number(e.target.value))}>
          {WEIGHTS.map(([w, l]) => <option key={w} value={w}>{l}</option>)}
        </select>
      </label>
      <button type="button" className="bks-btn" disabled={disabled || !t || dupe} onClick={add}>Add</button>
      {t && <p className="bka-hint bka-extra-note">{dupe ? 'Already on the list.' : known ? `In use on ${known.books} book${known.books === 1 ? '' : 's'}.` : 'A new tag.'}</p>}
    </div>
  );
}

// One tag in the list: its name, its weight (changeable), and ×.
function TagRow({ t, note, onWeight, onRemove, disabled }) {
  return (
    <li className="bka-extra-row">
      <span className="bka-extra-term">{t.term}</span>
      {note && <span className="bks-muted">{note}</span>}
      {onWeight && <select aria-label={`How much: ${t.term}`} value={t.weight} disabled={disabled} onChange={e => onWeight(Number(e.target.value))}>
        {WEIGHTS.map(([w, l]) => <option key={w} value={w}>{l}</option>)}
      </select>}
      <button type="button" className="bka-extra-x" aria-label={`Remove ${t.term}`} disabled={disabled} onClick={onRemove}>✕</button>
    </li>
  );
}

// The book page (Manage › Metadata): its additional tags, edited as one list.
export function BookExtraTags({ id }) {
  const [data, setData] = useState(null), [list, setList] = useState(null), [busy, setBusy] = useState(false), [msg, setMsg] = useState(''), [error, setError] = useState('');
  const url = `/api/admin/bookshelf/books/${encodeURIComponent(id)}/extra`;
  useEffect(() => { setData(null); setList(null); getJson(url).then(setData, e => setError(e.message)); }, [url]);
  const act = async fn => { setBusy(true); setError(''); setMsg(''); try { await fn(); } catch (e) { setError(e.message); } setBusy(false); };
  const save = () => act(async () => {
    const r = await json(url, 'PUT', { tags: list });
    setData(r); setList(null); setMsg(['Saved. The classifier leaves these alone until handed back.', refusedText(r.refused)].filter(Boolean).join(' '));
  });
  const handBack = () => act(async () => { setData(await json(url + '/hand-back', 'POST', {})); setMsg('Handed back: the next time the classifier reads this book, its own tags replace these.'); });
  if (!data) return error ? <p className="bka-error" role="alert">{error}</p> : null;
  return (
    <section className="bka-card" aria-labelledby="book-extra-h">
      <div className="bka-card-head">
        <h2 id="book-extra-h">Additional tags</h2>
        <div className="bka-actions">
          {!list && <button type="button" className="bks-btn" onClick={() => { setList(data.terms.map(t => ({ term: t.term, weight: t.weight }))); setMsg(''); }}>Edit</button>}
          {!list && data.edited && <button type="button" className="bks-btn" disabled={busy} onClick={handBack}>Hand back to the classifier</button>}
        </div>
      </div>
      <p className="bka-hint">
        Descriptive tags apart from the shelves: used by search, More like this and the tag pages. {data.edited ? 'Edited by hand: the classifier leaves them alone.' : 'Set by the classifier.'}
      </p>
      {list ? <>
        {list.length ? <ul className="bka-extra-list">{list.map((t, i) => <TagRow key={t.term} t={t} disabled={busy}
          onWeight={w => setList(l => l.map((x, j) => j === i ? { ...x, weight: w } : x))} onRemove={() => setList(l => l.filter((_, j) => j !== i))} />)}</ul>
          : <p className="bka-empty">No additional tags.</p>}
        <AddTag disabled={busy} taken={list.map(t => t.term)} onAdd={t => setList(l => [...l, t])} />
        <div className="bka-actions">
          <button type="button" className="bks-btn bks-btn-primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
          <button type="button" className="bks-btn" disabled={busy} onClick={() => setList(null)}>Cancel</button>
        </div>
      </> : data.terms.length
        ? <ul className="bka-extra-list">{data.terms.map(t => <li key={t.term} className="bka-extra-row"><span className="bka-extra-term">{t.term}</span>
          <span className="bks-muted">{WEIGHTS.find(w => w[0] === t.weight)?.[1]}</span></li>)}</ul>
        : <p className="bka-empty">No additional tags.</p>}
      {msg && <p className="bka-hint" role="status">{msg}</p>}
      {error && <p className="bka-error" role="alert">{error}</p>}
    </section>
  );
}

// The series page: add tags to every book in it, or take tags off every book. Each book keeps its other tags.
export function SeriesExtraTags({ series }) {
  const [data, setData] = useState(null), [open, setOpen] = useState(false), [add, setAdd] = useState([]), [remove, setRemove] = useState([]);
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState(''), [error, setError] = useState('');
  const url = `/api/admin/bookshelf/series/${encodeURIComponent(series.id)}/extra`;
  const [tick, setTick] = useState(0);
  useEffect(() => { getJson(url).then(setData, e => setError(e.message)); }, [url, tick]);
  if (!data?.books) return null;
  const start = () => { setOpen(true); setAdd([]); setRemove([]); setMsg(''); setError(''); };
  const save = async () => {
    setBusy(true); setError('');
    try {
      const r = await json(url, 'PUT', { add, remove });
      setMsg([`Saved on ${r.books} book${r.books === 1 ? '' : 's'}. The classifier leaves their additional tags alone until handed back.`, refusedText(r.refused)].filter(Boolean).join(' '));
      setOpen(false); setTick(n => n + 1);
    } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const gone = new Set(remove.map(t => t.toLowerCase()));
  return (
    <section className="bka-card bka-series-settings" aria-labelledby="series-extra-h">
      <div className="bka-card-head"><h2 id="series-extra-h">Additional tags for the whole series</h2></div>
      <p className="bka-hint">
        The tags on its {data.books} books, with how many have each. Adding a tag puts it on every book; removing one takes it off every book. Each book keeps its other tags.
      </p>
      {data.terms.length
        ? data.terms.some(t => !gone.has(t.term.toLowerCase())) && <ul className="bka-extra-list">{data.terms.filter(t => !gone.has(t.term.toLowerCase())).map(t => open
          ? <TagRow key={t.term} t={t} note={`${t.books} of ${data.books}`} disabled={busy} onRemove={() => setRemove(r => [...r, t.term])} />
          : <li key={t.term} className="bka-extra-row"><span className="bka-extra-term">{t.term}</span><span className="bks-muted">{t.books} of {data.books}</span></li>)}</ul>
        : <p className="bka-empty">No additional tags yet.</p>}
      {open && <>
        {remove.length > 0 && <p className="bka-hint">To take off: {remove.join(', ')} <button type="button" className="bka-linkbtn" onClick={() => setRemove([])}>Keep them</button></p>}
        {add.length > 0 && <ul className="bka-extra-list" aria-label="To add">{add.map((t, i) => <TagRow key={t.term} t={t} note="to add" disabled={busy}
          onWeight={w => setAdd(l => l.map((x, j) => j === i ? { ...x, weight: w } : x))} onRemove={() => setAdd(l => l.filter((_, j) => j !== i))} />)}</ul>}
        <AddTag disabled={busy} taken={add.map(t => t.term)} onAdd={t => setAdd(l => [...l, t])} />
        <div className="bka-actions">
          <button type="button" className="bks-btn bks-btn-primary" disabled={busy || (!add.length && !remove.length)} onClick={save}>{busy ? 'Saving…' : `Save on all ${data.books} books`}</button>
          <button type="button" className="bks-btn" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
        </div>
      </>}
      {!open && <div className="bka-actions"><button type="button" className="bks-btn" onClick={start}>Edit additional tags…</button></div>}
      {msg && <p className="bka-hint" role="status">{msg}</p>}
      {error && <p className="bka-error" role="alert">{error}</p>}
    </section>
  );
}
