import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { fmtCost } from '../../../components/AiInfo';
import { BkLoading } from '../ui';
import { getJson, sqlTime } from '../booksApi';
import ClassifierDryRuns from './ClassifierDryRuns';
import { post, plural, estimate, usePolled, NoKey } from './careShared';

// ── Manage library › Catalog (2026-12-08, after the retag; claude/BOOKS_CATALOG_V2.md) ──
// One name per function: the classifier is the AI that gives a book its labels (genre or subject, shelves, sub-genres,
// places) and its additional tags in one answer; the shelves follow from the labels by code. In order:
//   The library        counts, the switch for new books, Classify the rest, Classify the library again, Stop
//   To review          answers waiting for you (Apply, Skip); shelves changed by the last whole-library run (Keep, Put back)
//   Runs               each run with its answers and Undo run
//   Dry runs           the classifier asked about test sets, nothing written (ClassifierDryRuns.jsx)
//   Grow the scheme    one row per term: what the classifier asked for and tags on 5+ books or series (Add to the
//                      scheme, Hide tag, Dismiss); similar tags (Merge); hidden tags (Unhide)
//   Where books stand  every genre and subject with its books, by their labels; Shelves by labels
// Every list is a table, long ones in a scroll window.

const CONF_LABEL = { sure: 'Sure', likely: 'Likely', unsure: 'Unsure' };
const spot = x => (x ? (x.genre || `${x.subject}${x.shelf ? ` › ${x.shelf}` : ''}`) : '');
const shelfLine = list => (list || []).map(spot).join(' · ') || '—';
// A list of shelves with the ones not in the other list marked (added in Now, removed in Before).
const key = x => `${x.subject}|${x.shelf || ''}`;
function ShelfDiff({ list, other, mark }) {
  const there = new Set((other || []).map(key));
  if (!list?.length) return '—';
  return <span className="bka-shelf-diff">{list.map((x, i) => <React.Fragment key={key(x)}>{i ? ' · ' : ''}
    <span className={there.has(key(x)) ? undefined : mark}>{spot(x)}</span></React.Fragment>)}</span>;
}
const bookLink = (id, title) => <Link to={`/books/book/${encodeURIComponent(id)}?tab=details`}>{title}</Link>;
const Conf = ({ c }) => (c ? <span className={`bka-cls-conf is-${c}`}>{CONF_LABEL[c]}</span> : null);
const Scroll = ({ children, tall = false }) => <div className={`bka-table-scroll${tall ? ' is-tall' : ''}`}>{children}</div>;
// Names of runs, the same as the buttons that start them.
const RUN_NAME = { backlog: 'Classify the rest', review: 'Applied from review', import: 'New books', again: 'Classify again', retag: 'Classify the library again', promote: 'Added to the scheme' };
const RUN_STATUS = { applied: 'Applied', review: 'Waiting for you', kept: 'Not applied: its labels were changed by hand', undone: 'Undone', dismissed: 'Skipped', superseded: 'Replaced by a newer answer' };

// ── An answer and the labels beside it ──
function Proposal({ p }) {
  const copies = (p.copies || []).map(c => (c.shelf ? `${c.view} › ${c.shelf}` : c.view));
  const places = [p.mainPlace, p.secondPlace].filter(Boolean);
  return <div className="bka-cls-labels">
    {p.shelves?.length > 0 ? <span className="bka-cls-home">{p.shelves.map(spot).join(' · ')}</span> : <>
      {p.home && <span className="bka-cls-home">{spot(p.home)}</span>}
      {p.second && <span className="bka-cls-home">{spot(p.second)}</span>}
    </>}
    {copies.length > 0 && <span className="bka-cls-also">Second copy: {copies.join(' · ')}</span>}
    {p.tags?.length > 0 && <span><b>{p.kind === 'fiction' ? 'Sub-genres' : 'Tags'}</b> {p.tags.join(', ')}</span>}
    {p.period && <span><b>Period</b> {p.period}</span>}
    {places.length > 0 && <span><b>{places.length > 1 ? 'Places' : 'Place'}</b> {places.join(', ')}</span>}
    {p.form && <span><b>Form</b> {p.form}</span>}
    {p.forms?.length > 0 && <span><b>Forms</b> {p.forms.map(f => `${f.title}: ${f.form}`).join('; ')}</span>}
    {p.extra?.length > 0 && <span><b>Additional tags</b> {p.extra.map(t => `${t.term} (${t.weight})`).join(', ')}</span>}
    {p.callNumber && <span><b>Call number</b> {p.callNumber}</span>}
  </div>;
}
function Labels({ now }) {
  return <div className="bka-cls-labels">
    {now.shelves?.length > 0 && <span className="bka-cls-home">{shelfLine(now.shelves)}</span>}
    {now.tags?.length > 0 && <span><b>Tags</b> {now.tags.join(', ')}</span>}
    {now.extra?.length > 0 && <span><b>Additional tags</b> {now.extra.join(', ')}</span>}
    {!now.shelves?.length && !now.tags?.length && <span>Not shelved</span>}
  </div>;
}
function AnswerRows({ rows, onApply, onSkip, busy }) {
  const actions = !!onApply;
  return <table className="bka-cls-table">
    <thead><tr><th scope="col">Book</th><th scope="col">Today</th><th scope="col">The classifier's answer</th>{actions && <th scope="col"><span className="bks-sr-only">Actions</span></th>}</tr></thead>
    <tbody>{rows.map(r => {
      const a = r.answer || {}, p = r.proposal || {};
      return <tr key={r.id || r.item}>
        <th scope="row">{bookLink(r.bookId, r.title)}<Conf c={a.confidence} /></th>
        <td data-label="Today"><Labels now={r.now} />{r.status && RUN_STATUS[r.status] && <p className="bka-cls-flags">{RUN_STATUS[r.status]}</p>}</td>
        <td data-label="The classifier's answer">{r.error ? <p className="bka-error">{r.error}</p> : <>
          <Proposal p={p} />
          {a.reason && <p className="bka-cls-reason">{a.reason}</p>}
          {p.flags?.length > 0 && <p className="bka-cls-flags">{p.flags.join(' · ')}</p>}
          {a.propose?.length > 0 && <p className="bka-cls-propose">Asks for: {a.propose.map(x => x.term).join(', ')}</p>}
        </>}</td>
        {actions && <td className="bka-cell-actions">
          <button type="button" className="bks-btn bks-btn-primary bka-small" disabled={busy || !p.home} onClick={() => onApply(r.id)}>Apply</button>
          <button type="button" className="bks-btn bka-small" disabled={busy} onClick={() => onSkip(r.id)} title="Leave the book as it is today">Skip</button>
        </td>}
      </tr>;
    })}</tbody>
  </table>;
}

// ── 1. The library ──
function LibrarySection({ d, busy, act }) {
  const s = d.summary, running = d.job?.running, job = d.job, r = d.retag;
  const [confirm, setConfirm] = useState(false);
  const begun = !!r?.since, left = begun && r.left > 0 ? r.left : r?.items || 0, fresh = begun && r.left === 0;
  const per = r ? r.estimate / Math.max(1, begun && r.left ? r.left : r.items) : 0;
  const againLabel = begun && r.left > 0 && r.left < r.items ? `Continue classifying the library (${r.left} left)` : 'Classify the library again';
  return <>
    <p className="bka-hint">
      The classifier reads each book's description, its call number and the book sites' subjects, and gives its labels (a genre, or a
      subject and up to three of its shelves; sub-genres; places) and 8 to 12 additional tags. The book's shelves follow from its labels.
      Sure and likely answers are applied, the rest wait for you, books changed by hand are left alone, and every run can be undone.
    </p>
    <NoKey ready={d.ready} task="Book Classifier" />
    <p className="bka-cls-count">
      <strong>{plural(s.classified, 'book')}</strong> of {s.total.toLocaleString()} classified
      {s.locked ? ` · ${plural(s.locked, 'book')} changed by hand` : ''}
      {d.backlog.items ? ` · ${plural(d.backlog.books, 'book')} not classified yet` : ''}
    </p>
    <label className="bka-switch">
      <input type="checkbox" checked={d.auto} disabled={busy}
        onChange={e => act(() => getJson('/api/admin/bookshelf/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ books_auto_classify: e.target.checked ? '1' : '0' }) }))} />
      <span className="bka-switch-ui" aria-hidden="true" />
      <span><strong>Classify new books</strong>
        <small>After a scan finds new books, each is looked up, reviewed by the enricher, then classified once. A new book in a series
          already classified takes the series' answer, with no AI call.</small></span>
    </label>
    {confirm ? (
      <div className="bka-actions">
        <span>Classify {plural(fresh || !begun ? r.items : left, 'book or series', 'books or series')} again{d.model ? ` with ${d.model}` : ''}: {estimate(fresh || !begun ? r.items : left, per)}? Each keeps its shelves unless the classifier finds them wrong.</span>
        <button type="button" className="bks-btn bks-btn-primary" disabled={busy || running || !d.ready}
          onClick={() => { setConfirm(false); act(() => post('/api/admin/bookshelf/classify/retag', { fresh })); }}>Start</button>
        <button type="button" className="bks-btn" onClick={() => setConfirm(false)}>Cancel</button>
      </div>
    ) : (
      <div className="bka-actions">
        {d.backlog.items > 0 && <button type="button" className="bks-btn bks-btn-primary" disabled={busy || running || !d.ready}
          onClick={() => act(() => post('/api/admin/bookshelf/classify/backlog'))}>Classify the rest ({d.backlog.items})</button>}
        {r?.items > 0 && <button type="button" className="bks-btn" disabled={busy || running || !d.ready} onClick={() => setConfirm(true)}>{againLabel}</button>}
        {running && <button type="button" className="bks-btn" onClick={() => act(() => post('/api/admin/bookshelf/classify/stop'))}>Stop</button>}
      </div>
    )}
    {job && <p className="bka-job" role="status">
      {running ? `Classifying… ${job.done} of ${job.total}${job.current ? ` · ${job.current}` : ''}` : `Last run (${RUN_NAME[job.kind] || job.kind})`}: applied {plural(job.applied, 'book')},
      {' '}{job.review} waiting for you{job.skipped ? `, ${job.skipped} left as changed by hand` : ''}{job.failed ? `, ${job.failed} failed` : ''} · {fmtCost(job.cost)}
    </p>}
    {job?.errors?.length > 0 && <details><summary>Problems</summary><ul>{job.errors.map(e => <li key={e}>{e}</li>)}</ul></details>}
  </>;
}

// ── 2. To review: answers waiting, and the shelves the last whole-library run changed ──
function MovesTable({ rev, busy, act }) {
  const [m, setM] = useState(null), [error, setError] = useState('');
  useEffect(() => { getJson('/api/admin/bookshelf/classify/moves').then(setM, e => setError(e.message)); }, [rev]);
  if (error) return <p className="bka-error">{error}</p>;
  if (!m) return <BkLoading />;
  if (!m.run) return null;
  const done = m.kept + m.putBack;
  return <>
    <h4 className="bka-sub4">Shelves changed by Classify the library again ({m.rows.length})</h4>
    <p className="bka-hint">
      {sqlTime(m.run.started_at)}. <strong>Keep</strong> accepts the change; <strong>Put back</strong> returns the book to its shelves and labels
      from before the run (its new additional tags stay).{done ? ` Reviewed: ${m.kept} kept, ${m.putBack} put back.` : ''}
    </p>
    {m.rows.length > 0 ? <>
      <div className="bka-actions">
        <button type="button" className="bks-btn bka-small" disabled={busy} onClick={() => act(() => post('/api/admin/bookshelf/classify/moves/keep', { run: m.run.id, books: m.rows.map(r => r.bookId) }))}>
          Keep all {m.rows.length}</button>
      </div>
      <Scroll><table className="bka-cls-table bka-moves">
        <thead><tr><th scope="col">Book</th><th scope="col">Before</th><th scope="col">Now</th><th scope="col">The classifier's reason</th><th scope="col"><span className="bks-sr-only">Actions</span></th></tr></thead>
        <tbody>{m.rows.map(r => <tr key={r.bookId}>
          <th scope="row">{bookLink(r.bookId, r.title)}<Conf c={r.confidence} /></th>
          <td data-label="Before"><ShelfDiff list={r.before} other={r.now} mark="is-removed" /></td>
          <td data-label="Now"><ShelfDiff list={r.now} other={r.before} mark="is-added" /></td>
          <td data-label="Reason" className="bka-cls-reason">{r.reason || '—'}</td>
          <td className="bka-cell-actions">
            <button type="button" className="bks-btn bka-small" disabled={busy} onClick={() => act(() => post('/api/admin/bookshelf/classify/moves/keep', { run: m.run.id, books: [r.bookId] }))}>Keep</button>
            <button type="button" className="bks-btn bka-small" disabled={busy || r.changedSince} title={r.changedSince ? 'Changed again since this run: change it on its page' : undefined}
              onClick={() => act(() => post('/api/admin/bookshelf/classify/moves/put-back', { run: m.run.id, book: r.bookId }))}>Put back</button>
          </td>
        </tr>)}</tbody>
      </table></Scroll>
    </> : <p className="bka-hint">Every change is reviewed.</p>}
  </>;
}

// ── 3. Runs ──
const ANSWER_SHOW = [['all', 'All', () => true], ['moved', 'Shelves changed', r => r.shelvesChanged && r.status === 'applied'],
  ['review', 'Waiting for you', r => r.status === 'review'], ['other', 'Not applied', r => !['applied', 'review'].includes(r.status) || r.error]];
function RunAnswers({ runId }) {
  const [rows, setRows] = useState(null), [error, setError] = useState(''), [show, setShow] = useState('all');
  useEffect(() => { getJson(`/api/admin/bookshelf/classify/runs/${encodeURIComponent(runId)}/answers`).then(d => setRows(d.answers), e => setError(e.message)); }, [runId]);
  if (error) return <p className="bka-error">{error}</p>;
  if (!rows) return <BkLoading />;
  if (!rows.length) return <p className="bka-hint">No answers in this run.</p>;
  const shown = rows.filter(ANSWER_SHOW.find(x => x[0] === show)[2]);
  return <>
    <div className="bka-chips" role="group" aria-label="Show answers">
      {ANSWER_SHOW.map(([k, label, f]) => { const n = rows.filter(f).length; return <button key={k} type="button" className={`bka-chip bka-small${show === k ? ' is-on' : ''}`}
        aria-pressed={show === k} disabled={!n && k !== 'all'} onClick={() => setShow(k)}>{label} <strong>{n}</strong></button>; })}
    </div>
    {shown.length ? <Scroll tall><AnswerRows rows={shown} /></Scroll> : <p className="bka-hint">None.</p>}
  </>;
}
function RunsTable({ runs, busy, running, act }) {
  const [shown, setShown] = useState(null), [confirmUndo, setConfirmUndo] = useState(null);
  if (!runs.length) return <p className="bka-hint">No runs yet.</p>;
  return <Scroll><table className="bka-cls-table bka-runs-table">
    <thead><tr><th scope="col">When</th><th scope="col">What</th><th scope="col" className="is-num">Applied</th><th scope="col" className="is-num">Waiting</th><th scope="col" className="is-num">Cost</th><th scope="col"><span className="bks-sr-only">Actions</span></th></tr></thead>
    <tbody>{runs.map(r => <React.Fragment key={r.id}>
      <tr>
        <th scope="row">{sqlTime(r.started_at)}</th>
        <td data-label="What">{RUN_NAME[r.kind] || r.kind}{r.model ? <small> · {r.model}</small> : null}{r.undone_at ? <small> · undone</small> : null}</td>
        <td data-label="Applied" className="is-num">{r.applied}</td>
        <td data-label="Waiting" className="is-num">{r.review || 0}</td>
        <td data-label="Cost" className="is-num">{r.cost ? fmtCost(r.cost) : '—'}</td>
        <td className="bka-cell-actions">
          {r.finished_at && r.items > 0 && r.kind !== 'promote' && <button type="button" className="bks-btn bka-small" aria-expanded={shown === r.id} onClick={() => setShown(shown === r.id ? null : r.id)}>{shown === r.id ? 'Hide answers' : 'Answers'}</button>}
          {!r.undone_at && r.applied > 0 && r.finished_at && (confirmUndo === r.id ? <>
            <button type="button" className="bks-btn bks-btn-primary bka-small" disabled={busy || running}
              onClick={() => act(async () => { await post(`/api/admin/bookshelf/classify/runs/${r.id}/undo`); setConfirmUndo(null); })}>Yes, undo {plural(r.applied, 'book')}</button>
            <button type="button" className="bks-btn bka-small" onClick={() => setConfirmUndo(null)}>Cancel</button>
          </> : <button type="button" className="bks-btn bka-small" disabled={running} onClick={() => setConfirmUndo(r.id)}>Undo run</button>)}
        </td>
      </tr>
      {shown === r.id && <tr className="bka-run-answers-row"><td colSpan={6}><RunAnswers runId={r.id} /></td></tr>}
    </React.Fragment>)}</tbody>
  </table></Scroll>;
}

// ── 5. Grow the scheme ──
const AS_LABEL = { shelf: 'A shelf in a subject', tag: 'A sub-genre in a fiction genre', subject: 'A new subject (non-fiction)' };
const AS_HELP = {
  shelf: 'Books with this tag that stand in the subject get the shelf, by code with no AI call (books already on three shelves are listed). Undo from Runs.',
  tag: 'Books with this tag in the genre get the sub-genre, by code with no AI call: a filter on the genre\'s page. Undo from Runs.',
  subject: 'Its own section on the Non-fiction page. Books are moved into it only when the classifier is asked again.',
};
function AddForm({ row, scheme, ready, busy, act, onDone }) {
  const fictionWhere = row.where.filter(w => w.kind === 'fiction' || (scheme?.fiction || []).includes(w.name));
  const first = row.where[0];
  const isFiction = first && (scheme?.fiction || []).includes(first.name);
  const [f, setF] = useState({ term: row.term, as: isFiction ? 'tag' : 'shelf', parent: first?.name || '', note: '' });
  const parents = f.as === 'shelf' ? (scheme?.subjects || []).map(x => x.name) : f.as === 'tag' ? (scheme?.fiction || []) : null;
  const near = new Set(row.where.map(w => w.name));
  const ordered = parents ? [...parents.filter(p => near.has(p)), ...parents.filter(p => !near.has(p))] : null;
  const ok = f.term.trim() && (!parents || parents.includes(f.parent));
  const [result, setResult] = useState(null);
  const add = again => act(async () => {
    const out = await post('/api/admin/bookshelf/classify/grow/add', { term: f.term, as: f.as, parent: f.as === 'subject' ? null : f.parent, note: f.note });
    if (again && row.asked?.items?.length) await post('/api/admin/bookshelf/classify/again', { items: row.asked.items, term: out.added.term });
    setResult(out); onDone?.();
  });
  if (result) {
    const l = result.labelled;
    return <div className="bka-grow-done" role="status">
      <strong>{result.added.term}</strong> is now {AS_LABEL[result.added.as]?.toLowerCase()}{result.added.parent ? ` (${result.added.parent})` : ''}.
      {l && ` ${plural(l.labelled.length, 'book')} labelled.`}
      {l?.atCap.length > 0 && <> Already on three shelves: {l.atCap.map((b, i) => <React.Fragment key={b.id}>{i ? ', ' : ''}{bookLink(b.id, b.title)}</React.Fragment>)}.</>}
      {l?.locked.length > 0 && <> Changed by hand, left: {l.locked.map((b, i) => <React.Fragment key={b.id}>{i ? ', ' : ''}{bookLink(b.id, b.title)}</React.Fragment>)}.</>}
    </div>;
  }
  return <form className="bka-term-form" onSubmit={e => { e.preventDefault(); if (ok) add(false); }}>
    <label><span>Name</span><input value={f.term} maxLength={40} onChange={e => setF({ ...f, term: e.target.value })} /></label>
    <label><span>Add it as</span>
      <select value={f.as} onChange={e => setF({ ...f, as: e.target.value, parent: e.target.value === 'tag' ? (fictionWhere[0]?.name || '') : e.target.value === 'shelf' ? (row.where.find(w => !(scheme?.fiction || []).includes(w.name))?.name || '') : '' })}>
        {Object.entries(AS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select></label>
    {ordered && <label><span>{f.as === 'tag' ? 'In the genre' : 'In the subject'}</span>
      <select value={f.parent} onChange={e => setF({ ...f, parent: e.target.value })}>
        <option value="">Choose…</option>
        {ordered.map(p => <option key={p} value={p}>{p}{near.has(p) ? ` (${row.where.find(w => w.name === p).n})` : ''}</option>)}
      </select></label>}
    <p className="bka-hint bka-term-help">{AS_HELP[f.as]}</p>
    <label className="bka-term-note"><span>Note for the classifier <small>(what belongs there; optional)</small></span>
      <input value={f.note} maxLength={160} onChange={e => setF({ ...f, note: e.target.value })} /></label>
    <span className="bka-actions">
      <button type="submit" className="bks-btn bks-btn-primary" disabled={busy || !ok}>Add to the scheme</button>
      {row.asked?.items?.length > 0 && <button type="button" className="bks-btn" disabled={busy || !ok || !ready} onClick={() => add(true)}
        title={`Then ask the classifier again about the ${plural(row.asked.count, 'book or series', 'books or series')} that asked (about 1¢ each)`}>Add and classify its books again</button>}
    </span>
  </form>;
}
const GROW_SHOW = [['all', 'All'], ['asked', 'Asked for'], ['tags', 'Tags on 5+'], ['similar', 'Similar tags'], ['hidden', 'Hidden tags']];
function GrowScheme({ rev, scheme, ready, busy, act }) {
  const [g, setG] = useState(null), [error, setError] = useState(''), [show, setShow] = useState('all'), [open, setOpen] = useState(null), [mine, setMine] = useState(0);
  useEffect(() => { getJson('/api/admin/bookshelf/classify/grow').then(setG, e => setError(e.message)); }, [rev, mine]);
  if (error) return <p className="bka-error">{error}</p>;
  if (!g) return <BkLoading />;
  const counts = { all: g.rows.length, asked: g.rows.filter(r => r.asked).length, tags: g.rows.filter(r => r.eligible).length, similar: g.similar.length, hidden: g.hidden.length };
  const rows = g.rows.filter(r => show === 'all' || (show === 'asked' ? r.asked : show === 'tags' ? r.eligible : false));
  const done = () => setMine(x => x + 1);
  const similarOf = new Map();
  for (const p of g.similar) { similarOf.set(p.keep.toLowerCase(), p.other); similarOf.set(p.other.toLowerCase(), p.keep); }
  return <>
    <p className="bka-hint">
      What could become part of the scheme, one row per term: terms the classifier asked for, and additional tags on {g.min} or more books
      or series in one subject or genre (a series counts once). <strong>Add to the scheme</strong> makes a term a shelf, a sub-genre or a
      subject; <strong>Hide tag</strong> takes a tag off every book and tells the classifier not to use it; <strong>Dismiss</strong> drops a request.
    </p>
    <div className="bka-chips" role="group" aria-label="Show">
      {GROW_SHOW.map(([k, label]) => <button key={k} type="button" className={`bka-chip bka-small${show === k ? ' is-on' : ''}`} aria-pressed={show === k} onClick={() => setShow(k)}>{label} <strong>{counts[k]}</strong></button>)}
    </div>
    {show === 'similar' ? (g.similar.length ? <Scroll><table className="bka-cls-table bka-grow">
      <thead><tr><th scope="col">Keep</th><th scope="col">Merge into it</th><th scope="col"><span className="bks-sr-only">Actions</span></th></tr></thead>
      <tbody>{g.similar.map(p => <tr key={p.other}>
        <th scope="row">{p.keep} <small>({p.keepItems})</small></th>
        <td data-label="Merge into it">{p.other} <small>({p.otherItems})</small></td>
        <td className="bka-cell-actions">
          <button type="button" className="bks-btn bka-small" disabled={busy} onClick={() => act(() => post('/api/admin/bookshelf/classify/grow/merge', { from: p.other, into: p.keep }))}>Merge</button>
          <button type="button" className="bks-btn bka-small" disabled={busy} onClick={() => act(() => post('/api/admin/bookshelf/classify/grow/merge', { from: p.keep, into: p.other }))}>Merge the other way</button>
        </td>
      </tr>)}</tbody></table></Scroll> : <p className="bka-hint">No similar tags.</p>)
      : show === 'hidden' ? (g.hidden.length ? <Scroll><table className="bka-cls-table bka-grow">
        <thead><tr><th scope="col">Hidden tag</th><th scope="col"><span className="bks-sr-only">Actions</span></th></tr></thead>
        <tbody>{g.hidden.map(t => <tr key={t}><th scope="row">{t}</th><td className="bka-cell-actions">
          <button type="button" className="bks-btn bka-small" disabled={busy} onClick={() => act(() => post('/api/admin/bookshelf/classify/grow/unhide', { term: t }))}
            title="The classifier may use it again; books get it back only when classified again">Unhide</button></td></tr>)}</tbody></table></Scroll>
        : <p className="bka-hint">No hidden tags.</p>)
        : rows.length ? <Scroll tall><table className="bka-cls-table bka-grow">
          <thead><tr><th scope="col">Term</th><th scope="col">Where (books or series)</th><th scope="col">From</th><th scope="col"><span className="bks-sr-only">Actions</span></th></tr></thead>
          <tbody>{rows.map(r => <React.Fragment key={r.term}>
            <tr>
              <th scope="row">{r.items >= 2 ? <Link to={`/books/tag/${encodeURIComponent(r.term)}`}>{r.term}</Link> : r.term}</th>
              <td data-label="Where">{r.where.length ? r.where.map(w => <span key={w.name} className={`bka-where${w.eligible ? ' is-eligible' : ''}`}>{w.name} <strong>{w.n}</strong></span>) : '—'}</td>
              <td data-label="From">{r.asked ? <>The classifier asked ({r.asked.count}){r.asked.why ? <small className="bka-grow-why">{r.asked.why}</small> : null}</> : null}
                {r.asked && r.items > 0 ? <br /> : null}{r.items > 0 ? `A tag on ${plural(r.books, 'book')}` : null}
                {similarOf.get(r.term.toLowerCase()) && <small className="bka-grow-similar">Similar: {similarOf.get(r.term.toLowerCase())} (see Similar tags)</small>}</td>
              <td className="bka-cell-actions">
                <button type="button" className="bks-btn bka-small" disabled={busy} aria-expanded={open === r.term} onClick={() => setOpen(open === r.term ? null : r.term)}>{open === r.term ? 'Close' : 'Add to the scheme…'}</button>
                {r.items > 0 && <button type="button" className="bks-btn bka-small" disabled={busy} onClick={() => act(() => post('/api/admin/bookshelf/classify/grow/hide', { term: r.term }))}>Hide tag</button>}
                {r.asked && <button type="button" className="bks-linkbtn" disabled={busy} onClick={() => act(() => post('/api/admin/bookshelf/classify/terms/dismiss', { term: r.term }))}>Dismiss</button>}
              </td>
            </tr>
            {open === r.term && <tr className="bka-run-answers-row"><td colSpan={4}><AddForm row={r} scheme={scheme} ready={ready} busy={busy} act={act} onDone={done} /></td></tr>}
          </React.Fragment>)}</tbody>
        </table></Scroll> : <p className="bka-hint">Nothing here.</p>}
    {g.added?.length > 0 && <details className="bka-grow-added">
      <summary>Added to the scheme before ({g.added.length})</summary>
      <Scroll><table className="bka-cls-table bka-grow">
        <thead><tr><th scope="col">Term</th><th scope="col">As</th><th scope="col"><span className="bks-sr-only">Actions</span></th></tr></thead>
        <tbody>{g.added.map(a => <tr key={a.term}>
          <th scope="row">{a.term}</th>
          <td data-label="As">{AS_LABEL[a.as] || (a.as === 'topic' ? 'A topic (earlier)' : 'A tag for any genre (earlier)')}{a.parent ? `: ${a.parent}` : ''}{a.note ? <small> · {a.note}</small> : null}</td>
          <td className="bka-cell-actions">{a.count > 0 && <button type="button" className="bks-btn bka-small" disabled={busy || !ready}
            onClick={() => act(() => post('/api/admin/bookshelf/classify/again', { items: a.items, term: a.term }))} title="Ask the classifier again about the books that asked for it (about 1¢ each)">Classify its {plural(a.count, 'book')} again</button>}</td>
        </tr>)}</tbody>
      </table></Scroll>
    </details>}
  </>;
}

// ── 6. Where books stand ──
const SOURCE_LABEL = { hand: 'Changed by hand', admin: 'Placed by an admin' };
const VIEW_LINE = v => [v.regional && `${plural(v.regional, 'book')} in Regional Studies`, v.youngAdult && `${v.youngAdult} Young Adult`, v.children && `${v.children} Children's`].filter(Boolean).join(' · ');
function BooksOn({ name, part }) {
  const [rows, setRows] = useState(null), [error, setError] = useState('');
  useEffect(() => { setRows(null); getJson(`/api/admin/bookshelf/classify/on?name=${encodeURIComponent(name)}${part ? `&part=${encodeURIComponent(part)}` : ''}`).then(d => setRows(d.books), e => setError(e.message)); }, [name, part]);
  if (error) return <p className="bka-error">{error}</p>;
  if (!rows) return <BkLoading />;
  if (!rows.length) return <p className="bka-hint">No books here yet.</p>;
  return <Scroll><table className="bka-cls-table">
    <thead><tr><th scope="col">Book ({rows.length})</th><th scope="col">Every shelf it stands on</th><th scope="col">Other labels</th><th scope="col" className="is-num">Additional tags</th></tr></thead>
    <tbody>{rows.map(b => <tr key={b.id}>
      <th scope="row">{bookLink(b.id, b.title)}{SOURCE_LABEL[b.source] ? <span className="bka-cls-conf">{SOURCE_LABEL[b.source]}</span> : <Conf c={b.confidence} />}</th>
      <td data-label="Shelves">{shelfLine(b.shelves)}</td>
      <td data-label="Other labels">{b.tags.join(', ') || '—'}</td>
      <td data-label="Additional tags" className="is-num">{b.extra || '—'}</td>
    </tr>)}</tbody>
  </table></Scroll>;
}
function Standing({ standing, views }) {
  const [pick, setPick] = useState(null);
  const fiction = new Set(standing.fiction.map(g => g.name));
  const group = (label, list) => <div className="bka-cls-homes"><h4>{label}</h4>
    <div className="bka-chips">{list.map(g => <button key={g.name} type="button" className={`bka-chip bka-small${pick?.name === g.name ? ' is-on' : ''}${g.books ? '' : ' is-empty'}`}
      aria-pressed={pick?.name === g.name} title={g.note} onClick={() => setPick(pick?.name === g.name ? null : { name: g.name, part: null })}>{g.name} <strong>{g.books}</strong></button>)}</div></div>;
  const picked = pick && [...standing.fiction, ...standing.subjects].find(g => g.name === pick.name);
  const isFiction = picked && fiction.has(picked.name);
  const inUse = standing.regions.filter(r => r.books);
  return <>
    <p className="bka-hint">Every fiction genre and non-fiction subject with the books on it, by their labels. A book stands on up to three shelves,
      so the counts add up to more than the books. Choose one to see its shelves or sub-genres and its books.</p>
    {group('Fiction', standing.fiction)}
    {group('Non-fiction', standing.subjects)}
    {picked && <div className="bka-standing-pick">
      {picked.note && <p className="bka-hint">{picked.name}: {picked.note}</p>}
      {picked.parts.length > 0 && <div className="bka-chips" role="group" aria-label={isFiction ? 'Sub-genres' : 'Shelves'}>
        <span className="bka-standing-label">{isFiction ? 'Sub-genres' : 'Shelves'}</span>
        {picked.parts.map(x => <button key={x.name} type="button" className={`bka-chip bka-small${pick.part === x.name ? ' is-on' : ''}${x.books ? '' : ' is-empty'}`}
          aria-pressed={pick.part === x.name} onClick={() => setPick({ name: picked.name, part: pick.part === x.name ? null : x.name })}>{x.name} <strong>{x.books}</strong></button>)}
      </div>}
      <BooksOn name={picked.name} part={pick.part} />
    </div>}
    <p className="bka-hint">
      Regional Studies: {inUse.length ? inUse.map(r => `${r.name} ${r.books}`).join(' · ') : 'no books yet'}.
      {standing.countries.length > 0 && <> Countries named: {standing.countries.map(c => `${c.name} ${c.books}`).join(', ')} (of {standing.countryCount} on the list).</>}
      {VIEW_LINE(views) && <> Second copies: {VIEW_LINE(views)}.</>}
    </p>
  </>;
}
// Shelves by labels (tagging v2 step 2): books whose labels place them apart from the classifier's last answer.
function ShelvingCheck({ rev }) {
  const [d, setD] = useState(null), [error, setError] = useState('');
  useEffect(() => { getJson('/api/admin/bookshelf/classify/shelving').then(setD, e => setError(e.message)); }, [rev]);
  if (error) return <p className="bka-error">{error}</p>;
  if (!d) return <BkLoading />;
  return <>
    <p className="bka-hint">{plural(d.same, 'book')} {d.same === 1 ? 'stands' : 'stand'} where the classifier put {d.same === 1 ? 'it' : 'them'}{d.differ.length ? `; ${plural(d.differ.length, 'book')} ${d.differ.length === 1 ? 'differs' : 'differ'} (changed by hand or since):` : '.'}</p>
    {d.differ.length > 0 && <Scroll><table className="bka-cls-table">
      <thead><tr><th scope="col">Book</th><th scope="col">The classifier</th><th scope="col">By its labels (where it stands)</th></tr></thead>
      <tbody>{d.differ.map(b => <tr key={b.id}>
        <th scope="row">{bookLink(b.id, b.title)}{b.edited && <span className="bka-cls-conf">Changed by hand</span>}</th>
        <td data-label="The classifier">{b.classifier ? shelfLine(b.classifier) : 'Not classified'}</td>
        <td data-label="By its labels">{shelfLine(b.labels)}</td>
      </tr>)}</tbody>
    </table></Scroll>}
  </>;
}

export function CatalogPanel() {
  const [d, error, load, setError] = usePolled('/api/admin/bookshelf/classify', useCallback(x => x?.job?.running, []));
  const [busy, setBusy] = useState(false), [rev, setRev] = useState(0);
  const act = async fn => { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(e.message); } setBusy(false); setRev(r => r + 1); load(); };
  // The tables below read again when a run finishes.
  const running = !!d?.job?.running;
  const [wasRunning, setWasRunning] = useState(false);
  useEffect(() => { if (wasRunning && !running) setRev(r => r + 1); setWasRunning(running); }, [running, wasRunning]);
  if (!d) return error ? <p className="bka-error">{error}</p> : <BkLoading />;
  return (
    <div className="bka-classifier">
      <h3 className="bka-sub">The library</h3>
      <LibrarySection d={d} busy={busy} act={act} />
      {error && <p className="bka-error" role="alert">{error}</p>}

      <h3 className="bka-sub" id="bka-catalog-review">To review</h3>
      <h4 className="bka-sub4">Waiting for you ({d.review.length})</h4>
      {d.review.length > 0 ? <>
        <p className="bka-hint">Unsure answers and conflicts. <strong>Apply</strong> writes the answer onto the book (it also settles fiction or non-fiction);
          <strong> Skip</strong> leaves the book as it is today.</p>
        <Scroll tall><AnswerRows rows={d.review} busy={busy || running}
          onApply={id => act(() => post(`/api/admin/bookshelf/classify/review/${id}/apply`))}
          onSkip={id => act(() => post(`/api/admin/bookshelf/classify/review/${id}/dismiss`))} /></Scroll>
      </> : <p className="bka-hint">Nothing waiting.</p>}
      <MovesTable rev={rev} busy={busy || running} act={act} />

      <h3 className="bka-sub">Runs</h3>
      <RunsTable runs={d.runs} busy={busy} running={running} act={act} />

      <h3 className="bka-sub">Dry runs</h3>
      <ClassifierDryRuns classifierRuns={d.runs} classifierBusy={running} />

      <h3 className="bka-sub">Grow the scheme</h3>
      <GrowScheme rev={rev} scheme={d.scheme} ready={d.ready} busy={busy || running} act={act} />

      <h3 className="bka-sub">Where books stand</h3>
      <Standing standing={d.summary.standing} views={d.summary.views} />
      <h4 className="bka-sub4">Shelves by labels</h4>
      <ShelvingCheck rev={rev} />
    </div>
  );
}
