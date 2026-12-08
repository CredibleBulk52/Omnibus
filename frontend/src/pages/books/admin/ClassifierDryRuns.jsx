import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { fmtCost } from '../../../components/AiInfo';
import { BkLoading } from '../ui';
import { getJson, sqlTime } from '../booksApi';

// ── Classifier dry runs (2026-12-08; backend/books/classifierDryRun.js, claude/BOOKS_TAGGING_V2.md) ──
// User: "since we're changing how the classifier works and testing and retesting a lot … a dry run with a report we
// can both see". The classifier is asked about a test set (saved by name) or a random draw, and nothing is written onto
// the books. Each report sets the answers beside the books' labels now and the set's last dry run, with the cost and
// tokens; it is also written to the logs folder (logs/classifier) as Markdown and JSON.

const BASE = '/api/admin/bookshelf/classify/dry';
const send = (url, method, body) => getJson(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const plural = (n, w) => `${n} ${n === 1 ? w : `${w}s`}`;
const spot = s => `${s.subject}${s.shelf ? ` › ${s.shelf}` : ''}`;
const pct = x => `${Math.round((x || 0) * 100)}%`;

// One line of what a report found.
function summaryLine(s) {
  if (!s) return '';
  const done = s.items - s.failed;
  return [`shelves as now for ${s.shelvesSameAsNow} of ${done}`, s.kindChanged ? `${s.kindChanged} change fiction or non-fiction` : null,
    s.previous ? `against the last dry run: shelves changed for ${s.previous.shelvesChanged} of ${s.previous.compared}, tags kept ${pct(s.previous.extraKept)}` : null,
    `${s.extraPerItem.toFixed(1)} additional tags an item`, s.failed ? `${s.failed} failed` : null].filter(Boolean).join(' · ');
}

// Gained and lost names, marked.
function Changes({ c, label }) {
  if (!c) return null;
  const add = [...(c.shelvesAdded || []), ...(c.placesAdded || []).map(p => `place ${p}`)], del = [...(c.shelvesRemoved || []), ...(c.placesRemoved || []).map(p => `place ${p}`)];
  const tagsAdd = c.extraAdded || [], tagsDel = c.extraRemoved || [];
  const none = !c.kind && !add.length && !del.length && !tagsAdd.length && !tagsDel.length;
  return <div className="bka-dry-changes">
    <b>{label}</b>{' '}
    {none ? <span className="bka-dry-same">no change</span> : <>
      {c.kind && <span className="bka-dry-del">{c.kind}</span>}
      {add.map(x => <span key={`a${x}`} className="bka-dry-add">+ {x}</span>)}
      {del.map(x => <span key={`d${x}`} className="bka-dry-del">− {x}</span>)}
      {tagsAdd.length > 0 && <span className="bka-dry-tags">+ {tagsAdd.join(', ')}</span>}
      {tagsDel.length > 0 && <span className="bka-dry-tags is-lost">− {tagsDel.join(', ')}</span>}
    </>}
  </div>;
}

function Report({ id }) {
  const [r, setR] = useState(null), [error, setError] = useState('');
  useEffect(() => { getJson(`${BASE}/runs/${encodeURIComponent(id)}`).then(setR, e => setError(e.message)); }, [id]);
  if (error) return <p className="bka-error">{error}</p>;
  if (!r) return <BkLoading />;
  if (!r.report) return <p className="bka-hint">This dry run did not finish.</p>;
  const s = r.report.summary, t = s.tokens;
  return <div className="bka-dry-report">
    <p className="bka-hint">
      {fmtCost(s.cost)} for {plural(s.calls, 'call')} ({fmtCost(s.perCall)} a call) · tokens: {t.input_tokens.toLocaleString()} in, {t.cache_read.toLocaleString()} read from the cache,
      {' '}{t.cache_write.toLocaleString()} written to it, {t.output_tokens.toLocaleString()} out · {r.model || ''}{r.version ? `, classifier version ${r.version}` : ''}
      {r.file && <> · file: <code>{r.file}</code> in the logs folder</>}
    </p>
    <div className="bka-table-scroll is-tall"><table className="bka-cls-table">
      <thead><tr><th scope="col">Book</th><th scope="col">Now</th><th scope="col">Dry run</th><th scope="col">Changes</th></tr></thead>
      <tbody>{r.report.items.map(x => <tr key={x.item}>
        <th scope="row">
          <Link to={`/books/book/${encodeURIComponent(x.books[0].id)}?tab=details`}>{x.name}</Link>
          {x.books.length > 1 && <small> ({x.books.length} books)</small>}
          {x.dry?.confidence && <span className={`bka-cls-conf is-${x.dry.confidence}`}>{x.dry.confidence}</span>}
        </th>
        <td data-label="Now"><div className="bka-cls-labels">
          <span className="bka-cls-home">{x.now.shelves.map(spot).join(' · ') || '—'}</span>
          {x.now.places.length > 0 && <span><b>Places</b> {x.now.places.join(', ')}</span>}
          {x.now.extra.length > 0 && <span><b>Additional tags</b> {x.now.extra.join(', ')}</span>}
        </div></td>
        <td data-label="Dry run">{x.error ? <p className="bka-error">{x.error}</p> : <div className="bka-cls-labels">
          <span className="bka-cls-home">{x.dry.shelves.map(spot).join(' · ')}</span>
          {x.dry.subgenres.length > 0 && <span><b>Sub-genres</b> {x.dry.subgenres.join(', ')}</span>}
          {x.dry.period && <span><b>Period</b> {x.dry.period}</span>}
          {x.dry.places.length > 0 && <span><b>Places</b> {x.dry.places.join(', ')}</span>}
          {x.dry.extra.length > 0 && <span><b>Additional tags</b> {x.dry.extra.map(e => `${e.term} (${e.weight})`).join(', ')}</span>}
          {x.dry.reason && <p className="bka-cls-reason">{x.dry.reason}</p>}
          {x.dry.flags.length > 0 && <p className="bka-cls-flags">{x.dry.flags.join(' · ')}</p>}
          {x.dry.dropped.length > 0 && <p className="bka-cls-dropped">Left out: {x.dry.dropped.join(', ')}</p>}
        </div>}</td>
        <td data-label="Changes">
          <Changes c={x.vsNow} label="Against now" />
          {x.vsPrev && <Changes c={x.vsPrev} label="Against the last dry run" />}
          <small className="bka-dry-cost">{fmtCost(x.cost)}</small>
        </td>
      </tr>)}</tbody>
    </table></div>
  </div>;
}

// A test set: a name and its books, found by title or taken from a recent classifier run.
function SetEditor({ initial, classifierRuns, onSaved, onCancel }) {
  const [name, setName] = useState(initial.name || ''), [books, setBooks] = useState(initial.books || []);
  const [q, setQ] = useState(''), [found, setFound] = useState([]), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => {
    if (q.trim().length < 2) { setFound([]); return undefined; }
    const c = new AbortController();
    const t = setTimeout(() => getJson(`/api/bookshelf/suggest?q=${encodeURIComponent(q)}&limit=12`, { signal: c.signal })
      .then(d => setFound((d.results || []).filter(x => x.type === 'book')), () => {}), 200);
    return () => { clearTimeout(t); c.abort(); };
  }, [q]);
  const add = list => setBooks(b => [...b, ...list.filter(x => !b.some(y => y.id === x.id))]);
  async function fromRun(runId) {
    if (!runId) return;
    try { const d = await getJson(`/api/admin/bookshelf/classify/runs/${encodeURIComponent(runId)}/answers`); add(d.answers.flatMap(a => (a.bookIds || [a.bookId]).map((id, i) => ({ id, title: i ? `${a.title} (${i + 1})` : a.title })))); }
    catch (e) { setError(e.message); }
  }
  async function save(e) {
    e.preventDefault(); setError(''); setBusy(true);
    try { const s = await send(initial.id ? `${BASE}/sets/${encodeURIComponent(initial.id)}` : `${BASE}/sets`, initial.id ? 'PUT' : 'POST', { name, ids: books.map(b => b.id) }); onSaved(s); }
    catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  return <form className="bka-dry-editor" onSubmit={save}>
    <label><span>Name</span><input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Hard cases" /></label>
    <div className="bka-chips">{books.map(b => <span key={b.id} className="bka-chip">{b.title}
      <button type="button" className="bks-linkbtn" aria-label={`Remove ${b.title}`} onClick={() => setBooks(list => list.filter(x => x.id !== b.id))}>×</button></span>)}</div>
    <label><span>Add a book by its title</span><input value={q} onChange={e => setQ(e.target.value)} placeholder="Search the library…" /></label>
    {found.length > 0 && <ul className="bka-dry-found">{found.map(f => <li key={f.id}>
      <button type="button" className="bks-linkbtn" onClick={() => { add([{ id: f.id, title: f.label }]); setQ(''); }}>{f.label}</button> {f.sub && <small>{f.sub}</small>}</li>)}</ul>}
    {classifierRuns?.length > 0 && <label><span>Or add the books of a recent classifier run</span>
      <select value="" onChange={e => fromRun(e.target.value)}>
        <option value="">Choose a run…</option>
        {classifierRuns.filter(r => r.items > 0).map(r => <option key={r.id} value={r.id}>{sqlTime(r.started_at)} · {plural(r.items, 'item')}</option>)}
      </select></label>}
    <div className="bka-actions">
      <button type="submit" className="bks-btn bks-btn-primary" disabled={busy}>Save · {plural(books.length, 'book')}</button>
      <button type="button" className="bks-btn" onClick={onCancel}>Cancel</button>
    </div>
    {error && <p className="bka-error" role="alert">{error}</p>}
  </form>;
}

export default function ClassifierDryRuns({ classifierRuns, classifierBusy = false }) {
  const [d, setD] = useState(null), [error, setError] = useState('');
  const [editing, setEditing] = useState(null), [drawn, setDrawn] = useState(null), [n, setN] = useState(20), [kind, setKind] = useState('any');
  const [open, setOpen] = useState(null), [confirmDelete, setConfirmDelete] = useState(null);
  const load = useCallback(() => getJson(BASE).then(x => { setD(x); setError(''); }, e => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const running = !!d?.job?.running;
  useEffect(() => { if (!running) return undefined; const t = setTimeout(load, 2500); return () => clearTimeout(t); }, [running, d, load]);
  const act = async fn => { setError(''); try { await fn(); } catch (e) { setError(e.message); } await load(); };
  const runSet = setId => act(() => send(`${BASE}/run`, 'POST', { setId }));
  async function edit(id) { setError(''); try { setEditing(await getJson(`${BASE}/sets/${encodeURIComponent(id)}`)); } catch (e) { setError(e.message); } }
  if (!d) return error ? <p className="bka-error">{error}</p> : <BkLoading />;
  const off = running || classifierBusy;
  return <div className="bka-dry">
    <p className="bka-hint">
      Ask the classifier about a test set or a random draw without changing anything. Each report puts the answers beside the books' labels now and
      beside the set's last dry run, with the cost and tokens{d.folder && <>; it is also saved as a file in the logs folder (<code>{d.folder}</code>)</>}.
    </p>
    {d.job && (running || d.job.done > 0) && <p className="bka-job" role="status">
      {running ? `Dry run "${d.job.name}": ${d.job.done} of ${d.job.total}${d.job.current ? ` · ${d.job.current}` : ''} · ${fmtCost(d.job.cost)}` : `Last dry run "${d.job.name}": done · ${fmtCost(d.job.cost)}${d.job.failed ? ` · ${d.job.failed} failed` : ''}`}
      {running && <button type="button" className="bks-btn bka-small" onClick={() => act(() => send(`${BASE}/stop`, 'POST'))}>Stop</button>}
    </p>}
    {classifierBusy && !running && <p className="bka-hint">The classifier is running; dry runs wait until it is done.</p>}

    <h4>Test sets</h4>
    {d.sets.length === 0 && !editing && <p className="bka-hint">No test sets yet.</p>}
    <ul className="bka-runs">{d.sets.map(s => <li key={s.id}>
      <span><strong>{s.name}</strong> · {plural(s.books, 'book')}</span>
      <span className="bka-actions">
        <button type="button" className="bks-btn bks-btn-primary bka-small" disabled={off} onClick={() => runSet(s.id)}>Dry run</button>
        <button type="button" className="bks-btn bka-small" onClick={() => edit(s.id)}>Edit</button>
        {confirmDelete === s.id
          ? <><button type="button" className="bks-btn bka-small" onClick={() => act(async () => { await send(`${BASE}/sets/${encodeURIComponent(s.id)}`, 'DELETE'); setConfirmDelete(null); })}>Yes, delete it</button>
            <button type="button" className="bks-btn bka-small" onClick={() => setConfirmDelete(null)}>Cancel</button></>
          : <button type="button" className="bks-btn bka-small" onClick={() => setConfirmDelete(s.id)}>Delete</button>}
      </span>
    </li>)}</ul>
    {editing ? <SetEditor key={editing.id || 'new'} initial={editing} classifierRuns={classifierRuns} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />
      : <button type="button" className="bks-btn bka-small" onClick={() => setEditing({ name: '', books: drawn?.books || [] })}>New test set</button>}

    <h4>A random draw</h4>
    <div className="bka-dry-draw">
      <label><span>Books</span><input type="number" min="1" max="60" value={n} onChange={e => setN(e.target.value)} /></label>
      <label><span>Of</span><select value={kind} onChange={e => setKind(e.target.value)}>
        <option value="any">Fiction and non-fiction</option><option value="fiction">Fiction</option><option value="nonfiction">Non-fiction</option></select></label>
      <button type="button" className="bks-btn bka-small" onClick={() => act(async () => setDrawn({ books: (await send(`${BASE}/draw`, 'POST', { n, kind })).books }))}>Draw</button>
    </div>
    {drawn && <>
      <div className="bka-chips">{drawn.books.map(b => <span key={b.id} className="bka-chip">{b.title}</span>)}</div>
      <div className="bka-actions">
        <button type="button" className="bks-btn bks-btn-primary bka-small" disabled={off || !drawn.books.length}
          onClick={() => act(() => send(`${BASE}/run`, 'POST', { ids: drawn.books.map(b => b.id), name: `Random ${drawn.books.length}` }))}>Dry run these</button>
        <button type="button" className="bks-btn bka-small" onClick={() => setEditing({ name: `Random ${drawn.books.length}`, books: drawn.books })}>Save as a test set</button>
        <button type="button" className="bks-btn bka-small" onClick={() => setDrawn(null)}>Clear</button>
      </div>
    </>}

    <h4>Reports</h4>
    {d.runs.length === 0 && <p className="bka-hint">No dry runs yet.</p>}
    <ul className="bka-runs">{d.runs.map(r => <li key={r.id}>
      <span>{sqlTime(r.started_at)} · <strong>{r.name}</strong> · {plural(r.items, 'item')} · {fmtCost(r.cost)}{r.stopped ? ' · stopped' : ''}{!r.finished_at ? ' · going' : ''}
        {r.summary && <><br /><small>{summaryLine(r.summary)}</small></>}</span>
      {r.finished_at && r.summary && <button type="button" className="bks-btn bka-small" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? 'Hide report' : 'Report'}</button>}
      {open === r.id && <div className="bka-run-answers"><Report id={r.id} /></div>}
    </li>)}</ul>
    {error && <p className="bka-error" role="alert">{error}</p>}
  </div>;
}
