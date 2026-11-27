import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson } from '../booksApi';
import './booksAdmin.css';

// What a series is (2026-11-27; backend/books/series.js). Admins only, on the series page: one decision here fixes every
// book in the series — its kind, the world it is part of, the name shown. Omnibus decides the plain cases itself and
// flags the ones it is not sure of (Manage library › Needs you › Series to check).
const KINDS = [
  ['series', 'A series', 'A story read in order: its own shelf, in its own numbers.'],
  ['world', 'A world', 'Holds other series (Pern, Middle Earth): a shelf in its numbers, with the series inside it.'],
  ['line', 'A publisher\'s line', 'Like Very Short Introductions: becomes the books\' line, not a series.'],
  ['none', 'Not a series', 'Taken off its books (a one-book collection, an author\'s name).'],
];
const put = (id, body) => getJson(`/api/admin/bookshelf/series/${encodeURIComponent(id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export default function SeriesSettings({ series, onChanged }) {
  const [worlds, setWorlds] = useState([]);
  const [pending, setPending] = useState(null);
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  useEffect(() => {
    setDraft({ kind: series.kind, parentId: series.parent?.id || '', name: series.name });
    setError(''); setDone('');
  }, [series.id, series.kind, series.parent?.id, series.name]);
  useEffect(() => {
    getJson('/api/bookshelf/series?library=all').then(d => setWorlds((d.series || []).filter(s => s.kind === 'world' && s.id !== series.id)), () => {});
    getJson('/api/admin/bookshelf/series/pending').then(setPending, () => {});
  }, [series.id, series.kind]);
  if (!draft) return null;
  const changed = draft.kind !== series.kind || (draft.parentId || '') !== (series.parent?.id || '') || draft.name.trim() !== series.name;
  const toCheck = series.by === 'auto' && !series.sure;
  const save = async body => {
    setBusy(true); setError(''); setDone('');
    try { const r = await put(series.id, body); setPending(r.pending); setDone('Saved. The books\' files follow on the next write pass.'); onChanged?.(); }
    catch (e) { setError(e.message); }
    setBusy(false);
  };
  const nextCheck = pending?.check.find(x => x.id !== series.id);
  const aside = ['line', 'none'].includes(series.kind);
  const nextAside = aside && pending?.aside.find(x => x.id !== series.id);
  return (
    <section className={`bka-card bka-series-settings${toCheck ? ' is-attention' : ''}`} aria-labelledby="series-settings-h">
      <div className="bka-card-head">
        <h2 id="series-settings-h">What this is</h2>
        {toCheck && <span className="bka-series-flag">To check</span>}
      </div>
      <p className="bka-hint">
        {series.by === 'admin' ? 'Set by you.' : `Omnibus${toCheck ? ' is not sure' : ' decided'}${series.why ? `: ${series.why}` : ''}.`}
        {' '}One change here applies to every book in it.
      </p>
      <div className="bka-series-fields">
        <label className="bka-field"><span>It is</span>
          <select value={draft.kind} onChange={e => setDraft(d => ({ ...d, kind: e.target.value }))} disabled={busy}>
            {KINDS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
          </select>
        </label>
        <label className="bka-field"><span>Part of</span>
          <select value={draft.parentId} onChange={e => setDraft(d => ({ ...d, parentId: e.target.value }))} disabled={busy || draft.kind === 'line' || draft.kind === 'none'}>
            <option value="">No world</option>
            {worlds.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </label>
        <label className="bka-field"><span>Name</span>
          <input value={draft.name} onChange={e => setDraft(d => ({ ...d, name: e.target.value }))} disabled={busy} />
        </label>
      </div>
      <p className="bka-hint">{KINDS.find(k => k[0] === draft.kind)?.[2]}</p>
      <div className="bka-actions">
        <button type="button" className="bks-btn bks-btn-primary" disabled={busy || !changed}
          onClick={() => save({ ...(draft.kind !== series.kind ? { kind: draft.kind } : {}), ...((draft.parentId || '') !== (series.parent?.id || '') ? { parentId: draft.parentId || null } : {}),
            ...(draft.name.trim() !== series.name ? { name: draft.name.trim() } : {}) })}>{busy ? 'Saving…' : 'Save'}</button>
        {toCheck && !changed && <button type="button" className="bks-btn" disabled={busy} onClick={() => save({ confirm: true })}>Looks right</button>}
        {nextCheck && <Link className="bks-btn" to={`/books/series/${nextCheck.id}`}>Next to check: {nextCheck.name} ›</Link>}
        {nextAside && !nextCheck && <Link className="bks-btn" to={`/books/series/${nextAside.id}`}>Next set aside: {nextAside.name} ›</Link>}
      </div>
      {done && <p className="bka-hint" role="status">{done}</p>}
      {error && <p className="bka-error" role="alert">{error}</p>}
    </section>
  );
}
