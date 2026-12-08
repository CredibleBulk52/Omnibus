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
//   (Dry runs: the classifier asked about test sets, nothing written, in a window opened from The library)
//   Grow the scheme    shared tags and requested terms that could become shelves or sub-genres (Review and add: the
//                      books that would get it, ticked); very common tags (Hide tag); similar spellings (Merge); broader
//                      tags (Group under…, Take out); hidden tags (Unhide); requests (Dismiss)
//   Where books stand  every genre and subject with its books, by their labels; books changed since the classifier answered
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
// An empty list: one line in the same dark window as the tables (2026-12-08).
const Empty = ({ children }) => <div className="bka-window bka-empty">{children}</div>;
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
function LibrarySection({ d, busy, act, onDryRun }) {
  const s = d.summary, running = d.job?.running, job = d.job, r = d.retag;
  const [confirm, setConfirm] = useState(false);
  const begun = !!r?.since, left = begun && r.left > 0 ? r.left : r?.items || 0, fresh = begun && r.left === 0;
  const per = r ? r.estimate / Math.max(1, begun && r.left ? r.left : r.items) : 0;
  const againLabel = begun && r.left > 0 && r.left < r.items ? `Continue classifying the library (${r.left} left)` : 'Classify the library again';
  return <>
    <p className="bka-hint">
      The classifier reads a book's description, its Library of Congress call number and the book sites' subjects. It gives the book its
      <strong> labels</strong> (a fiction genre with sub-genres, or a non-fiction subject with up to three of its shelves; places) and 8 to 12
      <strong> additional tags</strong> for search and More like this. The book's shelves follow from its labels. Answers it is sure of are applied;
      the rest wait under To review. Books you changed by hand are left alone.
    </p>
    <NoKey ready={d.ready} task="Book Classifier" />
    <p className="bka-cls-count">
      <strong>{plural(s.classified, 'book')}</strong> of {s.total.toLocaleString()} classified
      {s.locked ? ` · ${plural(s.locked, 'book')} changed by hand` : ''}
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
        <button type="button" className="bks-btn" onClick={onDryRun} title="Ask the classifier about a test set or a random draw; nothing on the books changes">Test with a dry run…</button>
        {running && <button type="button" className="bks-btn" onClick={() => act(() => post('/api/admin/bookshelf/classify/stop'))}>Stop</button>}
      </div>
    )}
    {job && <p className="bka-job" role="status">
      {running ? `Classifying… ${job.done} of ${job.total}${job.current ? ` · ${job.current}` : ''}` : `Last run (${RUN_NAME[job.kind] || job.kind})`}: applied {plural(job.applied, 'book')},
      {' '}{job.review} waiting for you{job.skipped ? `, ${job.skipped} left as changed by hand` : ''}{job.failed ? `, ${job.failed} failed` : ''} · {fmtCost(job.cost)}
    </p>}
    {job?.errors?.length > 0 && <details><summary>Problems</summary><ul>{job.errors.map(e => <li key={e}>{e}</li>)}</ul></details>}
    {s.notClassified?.length > 0 && <Scroll><table className="bka-cls-table">
      <thead><tr><th scope="col">Not classified ({s.notClassified.length})</th><th scope="col">Why</th><th scope="col"><span className="bks-sr-only">Actions</span></th></tr></thead>
      <tbody>{s.notClassified.map(b => <tr key={b.id}>
        <th scope="row">{bookLink(b.id, b.title)}</th>
        <td data-label="Why">{b.why === 'hand' ? 'Its genres or tags were changed by hand, so the classifier leaves it alone.'
          : b.why === 'waiting' ? 'Its answer waits for you under To review.' : 'Not asked yet: Classify the rest.'}</td>
        <td className="bka-cell-actions">{b.why === 'hand' && <button type="button" className="bks-btn bka-small" disabled={busy || running || !d.ready}
          onClick={() => act(() => post(`/api/admin/bookshelf/books/${encodeURIComponent(b.id)}/hand-back`, { again: true }))}
          title="Unlock its genres and tags and ask the classifier about it now (about 1¢)">Hand back to the classifier</button>}</td>
      </tr>)}</tbody>
    </table></Scroll>}
  </>;
}

// ── 2. To review: answers waiting, and the shelves the last whole-library run changed ──
// The riskier changes first (user, 2026-12-08): a shelf swapped for another or lost, then shelves only added.
const CHANGE_LABEL = { swapped: 'Swapped a shelf', lost: 'Lost a shelf', added: 'Added a shelf' };
const MOVE_SHOW = [['risky', 'Lost or swapped a shelf', r => r.change !== 'added'], ['added', 'Added a shelf only', r => r.change === 'added'], ['all', 'All', () => true]];
function MovesTable({ rev, busy, act }) {
  const [m, setM] = useState(null), [error, setError] = useState(''), [show, setShow] = useState(null);
  useEffect(() => { getJson('/api/admin/bookshelf/classify/moves').then(setM, e => setError(e.message)); }, [rev]);
  if (error) return <p className="bka-error">{error}</p>;
  if (!m) return <BkLoading />;
  if (!m.run) return null;
  const count = f => m.rows.filter(f).length;
  const current = show || (count(MOVE_SHOW[0][2]) ? 'risky' : 'all');
  const rows = m.rows.filter(MOVE_SHOW.find(x => x[0] === current)[2]);
  const done = m.kept + m.putBack;
  if (!m.rows.length) return <>
    <h4 className="bka-sub4">Shelves changed by Classify the library again (0 to review)</h4>
    <Empty>Every change from the run on {sqlTime(m.run.started_at)} is reviewed: {m.kept} kept, {m.putBack} put back.</Empty>
  </>;
  return <>
    <h4 className="bka-sub4">Shelves changed by Classify the library again ({m.rows.length} to review)</h4>
    <p className="bka-hint">
      The run on {sqlTime(m.run.started_at)} moved these books. <strong>Keep</strong> accepts the new shelves. <strong>Put back</strong> returns
      the book to the shelves it had before the run; its new additional tags stay.{done ? ` Already reviewed: ${m.kept} kept, ${m.putBack} put back.` : ''}
    </p>
    {m.rows.length > 0 ? <>
      <div className="bka-chips" role="group" aria-label="Show">
        {MOVE_SHOW.map(([k, label, f]) => <button key={k} type="button" className={`bka-chip bka-small${current === k ? ' is-on' : ''}`} aria-pressed={current === k}
          onClick={() => setShow(k)}>{label} <strong>{count(f)}</strong></button>)}
        {rows.length > 0 && <button type="button" className="bks-btn bka-small" disabled={busy}
          onClick={() => act(() => post('/api/admin/bookshelf/classify/moves/keep', { run: m.run.id, books: rows.map(r => r.bookId) }))}>Keep these {rows.length}</button>}
      </div>
      {rows.length ? <Scroll><table className="bka-cls-table bka-moves">
        <thead><tr><th scope="col">Book</th><th scope="col">Change</th><th scope="col">Shelves before</th><th scope="col">Shelves now</th><th scope="col">The classifier's reason</th><th scope="col"><span className="bks-sr-only">Actions</span></th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.bookId}>
          <th scope="row">{bookLink(r.bookId, r.title)}<Conf c={r.confidence} /></th>
          <td data-label="Change"><span className={`bka-change is-${r.change}`}>{CHANGE_LABEL[r.change]}</span></td>
          <td data-label="Shelves before"><ShelfDiff list={r.before} other={r.now} mark="is-removed" /></td>
          <td data-label="Shelves now"><ShelfDiff list={r.now} other={r.before} mark="is-added" /></td>
          <td data-label="Reason" className="bka-cls-reason">{r.reason || '—'}</td>
          <td className="bka-cell-actions">
            <button type="button" className="bks-btn bka-small" disabled={busy} onClick={() => act(() => post('/api/admin/bookshelf/classify/moves/keep', { run: m.run.id, books: [r.bookId] }))}>Keep</button>
            <button type="button" className="bks-btn bka-small" disabled={busy || r.changedSince} title={r.changedSince ? 'Changed again since this run: change it on its page' : undefined}
              onClick={() => act(() => post('/api/admin/bookshelf/classify/moves/put-back', { run: m.run.id, book: r.bookId }))}>Put back</button>
          </td>
        </tr>)}</tbody>
      </table></Scroll> : <Empty>None here.</Empty>}
      <p className="bka-hint bka-legend"><span className="bka-shelf-diff"><span className="is-added">Highlighted</span></span>: a shelf the run added. <span className="bka-shelf-diff"><span className="is-removed">Struck through</span></span>: a shelf it took away.</p>
    </> : null}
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
    {shown.length ? <Scroll tall><AnswerRows rows={shown} /></Scroll> : <Empty>None.</Empty>}
  </>;
}
function RunsTable({ runs, busy, running, act }) {
  const [shown, setShown] = useState(null), [confirmUndo, setConfirmUndo] = useState(null);
  if (!runs.length) return <Empty>No runs yet.</Empty>;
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

// ── 5. Grow the scheme: new shelves and sub-genres from the tags books already share ──
// Levels, in the words of the library pages: a subject (a top section of the Non-fiction page) holds shelves; a fiction
// genre holds sub-genres. A shared tag can become a shelf under a subject or a sub-genre under a genre; a term the
// classifier asked for can also become a new subject.
const LEVEL = {
  shelf: { label: 'A shelf under a subject', place: 'Subject', example: 'like 20th century under History', done: 'shelf' },
  tag: { label: 'A sub-genre under a genre', place: 'Genre', example: 'like Space Opera under Science Fiction', done: 'sub-genre' },
  subject: { label: 'A new subject', place: null, example: 'a top section of the Non-fiction page, like History', done: 'subject' },
};
const STRENGTH = { 3: 'What it is about', 2: 'Important in it', 1: 'Present' };
const placeOf = (row, fiction) => {
  const top = row.where.find(w => w.eligible) || row.where[0];
  if (!top) return null;
  return { as: fiction.has(top.name) ? 'tag' : 'shelf', parent: top.name, n: top.n, share: top.share };
};
function AddForm({ row, scheme, ready, busy, act, onDone }) {
  const fiction = new Set(scheme?.fiction || []);
  const top = placeOf(row, fiction);
  const [f, setF] = useState({ term: row.term, as: top?.as || 'shelf', parent: top?.parent || '', note: '' });
  const [pre, setPre] = useState(null), [ticked, setTicked] = useState(null), [result, setResult] = useState(null);
  const parents = f.as === 'shelf' ? (scheme?.subjects || []).map(x => x.name) : f.as === 'tag' ? (scheme?.fiction || []) : null;
  const near = new Map(row.where.map(w => [w.name, w.n]));
  const ordered = parents ? [...parents.filter(p => near.has(p)), ...parents.filter(p => !near.has(p))] : null;
  useEffect(() => {
    setPre(null); setTicked(null);
    if (f.as === 'subject' || !f.parent || !row.items) return;
    post('/api/admin/bookshelf/classify/grow/preview', { term: row.term, as: f.as, parent: f.parent }).then(p => {
      setPre(p); setTicked(new Set(p.labelled.filter(b => b.weight >= 2).map(b => b.id)));
    }, () => setPre({ labelled: [], atCap: [], locked: [] }));
  }, [row.term, row.items, f.as, f.parent]);
  const ok = f.term.trim() && (!parents || parents.includes(f.parent));
  const n = ticked?.size || 0, what = LEVEL[f.as].done;
  const add = again => act(async () => {
    const out = await post('/api/admin/bookshelf/classify/grow/add', { term: f.term, as: f.as, parent: f.as === 'subject' ? null : f.parent, note: f.note, books: ticked ? [...ticked] : [] });
    if (again && row.asked?.items?.length) await post('/api/admin/bookshelf/classify/again', { items: row.asked.items, term: out.added.term });
    setResult(out); onDone?.();
  });
  if (result) {
    const l = result.labelled;
    return <div className="bka-grow-done" role="status">
      Added <strong>{result.added.term}</strong> as a {LEVEL[result.added.as]?.done}{result.added.parent ? ` under ${result.added.parent}` : ''}
      {l ? `, and gave it to ${plural(l.labelled.length, 'book')}.` : '.'} Undo it from Runs (“Added to the scheme”).
    </div>;
  }
  const toggle = id => setTicked(t => { const x = new Set(t); if (x.has(id)) x.delete(id); else x.add(id); return x; });
  return <form className="bka-grow-form" onSubmit={e => { e.preventDefault(); if (ok) add(false); }}>
    <fieldset>
      <legend>Make “{row.term}”…</legend>
      {Object.entries(LEVEL).map(([k, v]) => <label key={k} className="bka-grow-level">
        <input type="radio" name={`as-${row.term}`} checked={f.as === k} onChange={() => setF({ ...f, as: k, parent: k === 'subject' ? '' : (row.where.find(w => (k === 'tag') === fiction.has(w.name))?.name || '') })} />
        <span><strong>{v.label}</strong> <small>{v.example}</small></span>
      </label>)}
    </fieldset>
    {ordered && <label className="bka-grow-parent"><span>{LEVEL[f.as].place}</span>
      <select value={f.parent} onChange={e => setF({ ...f, parent: e.target.value })}>
        <option value="">Choose…</option>
        {ordered.map(p => <option key={p} value={p}>{p}{near.has(p) ? ` (${near.get(p)} with the tag)` : ''}</option>)}
      </select></label>}
    {f.as === 'subject' && <p className="bka-hint">A new subject starts empty: books move into it only when the classifier is asked about them again.</p>}
    {f.as !== 'subject' && f.parent && (!row.items ? <p className="bka-hint">No books have this tag yet. Add it, then ask the classifier again about the books that asked for it.</p>
      : !pre ? <BkLoading /> : <>
        <p className="bka-hint">
          {pre.labelled.length
            ? <>These {plural(pre.labelled.length, 'book')} have the tag and stand in {f.parent}. <strong>Ticked books get the {what} {f.parent} › {f.term}.</strong> Untick any that
              don't belong. Books where the tag is only “present” start unticked.</>
            : <>No books in {f.parent} could take it.</>}
        </p>
        {pre.labelled.length > 0 && <Scroll><table className="bka-cls-table">
          <thead><tr><th scope="col"><span className="bks-sr-only">Give it</span></th><th scope="col">Book</th><th scope="col">Shelves now</th><th scope="col">How the tag fits</th></tr></thead>
          <tbody>{pre.labelled.map(b => <tr key={b.id}>
            <td className="bka-cell-check"><input type="checkbox" aria-label={`Give ${f.term} to ${b.title}`} checked={!!ticked?.has(b.id)} onChange={() => toggle(b.id)} /></td>
            <th scope="row">{bookLink(b.id, b.title)}</th>
            <td data-label="Shelves now">{shelfLine(b.shelves)}</td>
            <td data-label="How the tag fits"><span className={`bka-strength is-${b.weight}`}>{STRENGTH[b.weight] || '—'}</span></td>
          </tr>)}</tbody>
        </table></Scroll>}
        {(pre.atCap.length > 0 || pre.locked.length > 0) && <p className="bka-hint">
          {pre.atCap.length > 0 && <>Left as they are, already on three shelves: {pre.atCap.map((b, i) => <React.Fragment key={b.id}>{i ? ', ' : ''}{bookLink(b.id, b.title)}</React.Fragment>)}. </>}
          {pre.locked.length > 0 && <>Left as they are, changed by hand: {pre.locked.map((b, i) => <React.Fragment key={b.id}>{i ? ', ' : ''}{bookLink(b.id, b.title)}</React.Fragment>)}.</>}
        </p>}
      </>)}
    <div className="bka-grow-names">
      <label><span>Name</span><input value={f.term} maxLength={40} onChange={e => setF({ ...f, term: e.target.value })} /></label>
      <label><span>Note for the classifier <small>(what belongs there; optional)</small></span><input value={f.note} maxLength={160} onChange={e => setF({ ...f, note: e.target.value })} /></label>
    </div>
    <span className="bka-actions">
      <button type="submit" className="bks-btn bks-btn-primary" disabled={busy || !ok}>
        {f.as === 'subject' ? 'Add the subject' : n ? `Add the ${what} and give it to ${plural(n, 'book')}` : `Add the ${what}`}</button>
      {row.asked?.items?.length > 0 && <button type="button" className="bks-btn" disabled={busy || !ok || !ready} onClick={() => add(true)}
        title="About 1¢ each">Add, then ask the classifier again about the {plural(row.asked.count, 'book or series', 'books or series')} that asked</button>}
    </span>
  </form>;
}
const GROW_SHOW = [['all', 'All'], ['asked', 'Asked for by the classifier'], ['common', 'Very common'], ['similar', 'Similar spellings'], ['broader', 'Broader tags'], ['hidden', 'Hidden tags']];
// Group a tag under a broader one (2026-12-08): a name typed or chosen from the broader tags and tags in use.
function GroupForm({ term = null, parent = null, names, broader, busy, act, onDone }) {
  const [t, setT] = useState(term || ''), [p, setP] = useState(parent || '');
  const id = `grow-names-${(term || parent || 'new').replace(/\W+/g, '-')}`;
  const ok = t.trim() && p.trim() && t.trim().toLowerCase() !== p.trim().toLowerCase();
  return <form className="bka-grow-group" onSubmit={e => { e.preventDefault(); if (ok) act(async () => { await post('/api/admin/bookshelf/classify/grow/group', { term: t.trim(), parent: p.trim() }); setT(term || ''); setP(parent || ''); onDone?.(); }); }}>
    <datalist id={id}>{[...broader.map(b => b.parent), ...names].slice(0, 2000).map(n => <option key={n} value={n} />)}</datalist>
    {term ? <span>Put <strong>{term}</strong> under</span> : <label><span>Tag</span><input list={id} value={t} onChange={e => setT(e.target.value)} placeholder="e.g. Roman Britain" /></label>}
    {parent ? <span>under <strong>{parent}</strong></span> : <label><span className={term ? 'bks-sr-only' : undefined}>Broader tag</span><input list={id} value={p} onChange={e => setP(e.target.value)} placeholder="e.g. Ancient Rome" /></label>}
    <button type="submit" className="bks-btn bks-btn-primary bka-small" disabled={busy || !ok}>Group</button>
  </form>;
}
function GrowScheme({ rev, scheme, ready, busy, act }) {
  const [g, setG] = useState(null), [error, setError] = useState(''), [show, setShow] = useState('all'), [open, setOpen] = useState(null), [mine, setMine] = useState(0);
  const [grouping, setGrouping] = useState(null);
  useEffect(() => { getJson('/api/admin/bookshelf/classify/grow').then(setG, e => setError(e.message)); }, [rev, mine]);
  if (error) return <p className="bka-error">{error}</p>;
  if (!g) return <BkLoading />;
  const fiction = new Set(scheme?.fiction || []);
  const counts = { all: g.rows.length, asked: g.rows.filter(r => r.asked).length, common: g.rows.filter(r => r.common).length, similar: g.similar.length, broader: g.broader.length, hidden: g.hidden.length };
  const rows = g.rows.filter(r => show === 'all' || (show === 'asked' ? r.asked : show === 'common' ? r.common : false));
  const done = () => setMine(x => x + 1);
  const similarOf = new Map();
  for (const p of g.similar) { similarOf.set(p.keep.toLowerCase(), p.other); similarOf.set(p.other.toLowerCase(), p.keep); }
  const HINT = {
    all: <>Tags that {g.min} or more books share inside one subject or genre (a series counts once), and terms the classifier asked for. Any of them can
      become a new <strong>shelf</strong> under a subject or a new <strong>sub-genre</strong> under a fiction genre. <strong>Review and add</strong> shows the
      books that would get it before anything changes.</>,
    asked: <>Terms the classifier wanted for a book but could not find in the scheme. Add one, or Dismiss it to stop seeing it.</>,
    common: <>Tags on 40% or more of a subject's or genre's books. They are too broad to tell books apart in a filter or in More like this.
      <strong> Hide tag</strong> takes a tag off every book and tells the classifier not to use it again; Unhide reverses that. Hiding is optional.</>,
    similar: <>Two spellings of what looks like one tag. <strong>Merge</strong> moves the books to the first spelling and remembers it for later answers.</>,
    broader: <>Tags gathered under a broader one, such as Imperial Rome and Roman Republic under Ancient Rome. Each keeps its own books; a book with any of
      them also turns up under the broader tag in search, the Tag filter and the tag's page. <strong>Group</strong> adds a tag; <strong>Take out</strong> removes one.</>,
    hidden: <>Tags you hid. The classifier is told not to use them. <strong>Unhide</strong> lets it use one again; books get it back only when classified again.</>,
  };
  return <>
    <div className="bka-chips" role="group" aria-label="Show">
      {GROW_SHOW.map(([k, label]) => <button key={k} type="button" className={`bka-chip bka-small${show === k ? ' is-on' : ''}`} aria-pressed={show === k} onClick={() => setShow(k)}>{label} <strong>{counts[k]}</strong></button>)}
    </div>
    <p className="bka-hint">{HINT[show]}</p>
    {show === 'similar' ? (g.similar.length ? <Scroll><table className="bka-cls-table bka-grow">
      <thead><tr><th scope="col">Keep this spelling</th><th scope="col">Merge this one into it</th><th scope="col"><span className="bks-sr-only">Actions</span></th></tr></thead>
      <tbody>{g.similar.map(p => <tr key={p.other}>
        <th scope="row">{p.keep} <small>({plural(p.keepItems, 'book')})</small></th>
        <td data-label="Merge into it">{p.other} <small>({plural(p.otherItems, 'book')})</small></td>
        <td className="bka-cell-actions">
          <button type="button" className="bks-btn bka-small" disabled={busy} onClick={() => act(() => post('/api/admin/bookshelf/classify/grow/merge', { from: p.other, into: p.keep }))}>Merge</button>
          <button type="button" className="bks-btn bka-small" disabled={busy} onClick={() => act(() => post('/api/admin/bookshelf/classify/grow/merge', { from: p.keep, into: p.other }))}>Keep the other spelling</button>
        </td>
      </tr>)}</tbody></table></Scroll> : <Empty>None.</Empty>)
      : show === 'broader' ? <>
        <GroupForm names={g.names} broader={g.broader} busy={busy} act={act} onDone={done} />
        {g.broader.length ? <Scroll><table className="bka-cls-table bka-grow">
          <thead><tr><th scope="col">Broader tag</th><th scope="col">Tags under it</th><th scope="col" className="is-num">Books</th><th scope="col"><span className="bks-sr-only">Add a tag</span></th></tr></thead>
          <tbody>{g.broader.map(b => <tr key={b.parent}>
            <th scope="row"><Link to={`/books/tag/${encodeURIComponent(b.parent)}`}>{b.parent}</Link></th>
            <td data-label="Tags under it">{b.terms.map(t => <span key={t.term} className="bka-grow-child">{t.term} <small>{t.books}</small>
              <button type="button" className="bks-linkbtn" disabled={busy} aria-label={`Take ${t.term} out of ${b.parent}`}
                onClick={() => act(() => post('/api/admin/bookshelf/classify/grow/ungroup', { term: t.term }))}>Take out</button></span>)}</td>
            <td data-label="Books" className="is-num">{b.books}</td>
            <td className="bka-cell-actions"><GroupForm parent={b.parent} names={g.names} broader={g.broader} busy={busy} act={act} onDone={done} /></td>
          </tr>)}</tbody>
        </table></Scroll> : null}
      </>
      : show === 'hidden' ? (g.hidden.length ? <Scroll><table className="bka-cls-table bka-grow">
        <thead><tr><th scope="col">Hidden tag</th><th scope="col"><span className="bks-sr-only">Actions</span></th></tr></thead>
        <tbody>{g.hidden.map(t => <tr key={t}><th scope="row">{t}</th><td className="bka-cell-actions">
          <button type="button" className="bks-btn bka-small" disabled={busy} onClick={() => act(() => post('/api/admin/bookshelf/classify/grow/unhide', { term: t }))}>Unhide</button></td></tr>)}</tbody></table></Scroll>
        : <Empty>None.</Empty>)
        : rows.length ? <Scroll tall><table className="bka-cls-table bka-grow">
          <thead><tr><th scope="col">Tag</th><th scope="col">Could become</th><th scope="col">Books with the tag</th><th scope="col"><span className="bks-sr-only">Actions</span></th></tr></thead>
          <tbody>{rows.map(r => {
            const p = placeOf(r, fiction), top = p && r.where.find(w => w.name === p.parent), rest = r.where.filter(w => w !== top);
            const common = r.where.find(w => w.common);
            return <React.Fragment key={r.term}>
              <tr>
                <th scope="row">{r.items >= 2 ? <Link to={`/books/tag/${encodeURIComponent(r.term)}`}>{r.term}</Link> : r.term}
                  {r.asked && <small className="bka-grow-note">Asked for by the classifier ({plural(r.asked.count, 'book')}){r.asked.why ? `: ${r.asked.why}` : ''}</small>}
                  {common && <small className="bka-grow-note is-warn">Very common: on {common.share}% of {common.name}</small>}
                  {similarOf.get(r.term.toLowerCase()) && <small className="bka-grow-note">Also spelled {similarOf.get(r.term.toLowerCase())}</small>}
                  {r.parent && <small className="bka-grow-note">Under the broader tag {r.parent}</small>}</th>
                <td data-label="Could become">{p && r.items ? <>A {p.as === 'tag' ? 'sub-genre' : 'shelf'} under <strong>{p.parent}</strong></> : 'A shelf, sub-genre or subject (you choose)'}</td>
                <td data-label="Books with the tag">{top ? <><strong>{top.n}</strong> in {top.name}{top.total ? ` (${top.share}%)` : ''}</> : r.items ? plural(r.items, 'book') : 'None yet'}
                  {rest.length > 0 && <small className="bka-grow-note">Also: {rest.map(w => `${w.name} ${w.n}`).join(' · ')}</small>}</td>
                <td className="bka-cell-actions">
                  <button type="button" className="bks-btn bka-small" disabled={busy} aria-expanded={open === r.term} onClick={() => setOpen(open === r.term ? null : r.term)}>{open === r.term ? 'Close' : 'Review and add…'}</button>
                  {r.items > 0 && !r.parent && <button type="button" className="bks-btn bka-small" disabled={busy} aria-expanded={grouping === r.term}
                    onClick={() => setGrouping(grouping === r.term ? null : r.term)}>Group under…</button>}
                  {r.items > 0 && <button type="button" className="bks-btn bka-small" disabled={busy} onClick={() => act(() => post('/api/admin/bookshelf/classify/grow/hide', { term: r.term }))}
                    title="Take this tag off every book and tell the classifier not to use it">Hide tag</button>}
                  {r.asked && <button type="button" className="bks-linkbtn" disabled={busy} onClick={() => act(() => post('/api/admin/bookshelf/classify/terms/dismiss', { term: r.term }))}>Dismiss</button>}
                </td>
              </tr>
              {open === r.term && <tr className="bka-run-answers-row"><td colSpan={4}><AddForm row={r} scheme={scheme} ready={ready} busy={busy} act={act} onDone={done} /></td></tr>}
              {grouping === r.term && <tr className="bka-run-answers-row"><td colSpan={4}><GroupForm term={r.term} names={g.names} broader={g.broader} busy={busy} act={act} onDone={() => { setGrouping(null); done(); }} /></td></tr>}
            </React.Fragment>;
          })}</tbody>
        </table></Scroll> : <Empty>None.</Empty>}
    {g.added?.length > 0 && <details className="bka-grow-added">
      <summary>Added to the scheme before ({g.added.length})</summary>
      <Scroll><table className="bka-cls-table bka-grow">
        <thead><tr><th scope="col">Term</th><th scope="col">Added as</th><th scope="col"><span className="bks-sr-only">Actions</span></th></tr></thead>
        <tbody>{g.added.map(a => <tr key={a.term}>
          <th scope="row">{a.term}</th>
          <td data-label="Added as">{LEVEL[a.as] ? `A ${LEVEL[a.as].done}` : a.as === 'topic' ? 'A topic (earlier)' : 'A tag for any genre (earlier)'}{a.parent ? ` under ${a.parent}` : ''}{a.note ? <small> · {a.note}</small> : null}</td>
          <td className="bka-cell-actions">{a.count > 0 && <button type="button" className="bks-btn bka-small" disabled={busy || !ready}
            onClick={() => act(() => post('/api/admin/bookshelf/classify/again', { items: a.items, term: a.term }))} title="About 1¢ each">Ask the classifier again about its {plural(a.count, 'book')}</button>}</td>
        </tr>)}</tbody>
      </table></Scroll>
    </details>}
  </>;
}

// ── 6. Where books stand (2026-12-08, second pass: tables in a window) ──
const SOURCE_LABEL = { hand: 'Changed by hand', admin: 'Placed by an admin' };
function BooksOn({ name, part }) {
  const [rows, setRows] = useState(null), [error, setError] = useState('');
  useEffect(() => { setRows(null); getJson(`/api/admin/bookshelf/classify/on?name=${encodeURIComponent(name)}${part ? `&part=${encodeURIComponent(part)}` : ''}`).then(d => setRows(d.books), e => setError(e.message)); }, [name, part]);
  if (error) return <p className="bka-error">{error}</p>;
  if (!rows) return <BkLoading />;
  if (!rows.length) return <Empty>No books here yet.</Empty>;
  return <Scroll><table className="bka-cls-table">
    <thead><tr><th scope="col">{part ? `${name} › ${part}` : name}: {plural(rows.length, 'book')}</th><th scope="col">Every shelf it stands on</th><th scope="col">Other labels</th><th scope="col" className="is-num">Additional tags</th></tr></thead>
    <tbody>{rows.map(b => <tr key={b.id}>
      <th scope="row">{bookLink(b.id, b.title)}{SOURCE_LABEL[b.source] ? <span className="bka-cls-conf">{SOURCE_LABEL[b.source]}</span> : <Conf c={b.confidence} />}</th>
      <td data-label="Shelves">{shelfLine(b.shelves)}</td>
      <td data-label="Other labels">{b.tags.join(', ') || '—'}</td>
      <td data-label="Additional tags" className="is-num">{b.extra || '—'}</td>
    </tr>)}</tbody>
  </table></Scroll>;
}
// One table per side: each genre or subject, its books, and its sub-genres or shelves with theirs (empty ones last,
// dimmed). Choose a name or a shelf to see the books under it.
function StandingTable({ list, fiction, pick, setPick }) {
  const rows = [...list].sort((a, b) => (b.books > 0) - (a.books > 0));
  return <Scroll><table className="bka-cls-table bka-standing">
    <thead><tr><th scope="col">{fiction ? 'Genre' : 'Subject'}</th><th scope="col" className="is-num">Books</th><th scope="col">{fiction ? 'Sub-genres' : 'Shelves'} (books)</th></tr></thead>
    <tbody>{rows.map(g => {
      const on = pick?.name === g.name, parts = g.parts.filter(x => x.books), empty = g.parts.length - parts.length;
      return <React.Fragment key={g.name}>
        <tr className={g.books ? undefined : 'is-empty'}>
          <th scope="row"><button type="button" className="bks-linkbtn" aria-expanded={on} disabled={!g.books} title={g.note}
            onClick={() => setPick(on && !pick.part ? null : { name: g.name, part: null })}>{g.name}</button></th>
          <td data-label="Books" className="is-num">{g.books}</td>
          <td data-label={fiction ? 'Sub-genres' : 'Shelves'}>{parts.map(x => <button key={x.name} type="button" className={`bka-part${on && pick.part === x.name ? ' is-on' : ''}`}
            onClick={() => setPick(on && pick.part === x.name ? { name: g.name, part: null } : { name: g.name, part: x.name })}>{x.name} <small>{x.books}</small></button>)}
            {empty > 0 && g.books > 0 && <small className="bka-part-empty">{empty} empty</small>}{!parts.length && !empty ? '—' : null}</td>
        </tr>
        {on && <tr className="bka-run-answers-row"><td colSpan={3}><BooksOn name={g.name} part={pick.part} /></td></tr>}
      </React.Fragment>;
    })}</tbody>
  </table></Scroll>;
}
function Standing({ standing, views }) {
  const [pick, setPick] = useState(null);
  const regions = [...standing.regions].sort((a, b) => b.books - a.books);
  return <>
    <p className="bka-hint">How many books stand on each genre and subject now, by their labels. A book can stand on several shelves, so the counts add up
      to more than the books. Choose a name or a shelf to see its books.</p>
    <h4 className="bka-sub4">Fiction</h4>
    <StandingTable list={standing.fiction} fiction pick={pick} setPick={setPick} />
    <h4 className="bka-sub4">Non-fiction</h4>
    <StandingTable list={standing.subjects} pick={pick} setPick={setPick} />
    <h4 className="bka-sub4">Regional Studies and other views</h4>
    <Scroll><table className="bka-cls-table bka-standing">
      <thead><tr><th scope="col">Region</th><th scope="col" className="is-num">Books</th><th scope="col">Countries named (books)</th></tr></thead>
      <tbody>{regions.map(r => <tr key={r.name} className={r.books ? undefined : 'is-empty'}>
        <th scope="row">{r.books ? <Link to={`/books/nonfiction?section=${encodeURIComponent('Regional Studies')}&shelf=${encodeURIComponent(r.name)}`}>{r.name}</Link> : r.name}</th>
        <td data-label="Books" className="is-num">{r.books}</td>
        <td data-label="Countries">{standing.countries.filter(c => c.region === r.name).map(c => `${c.name} ${c.books}`).join(' · ') || '—'}</td>
      </tr>)}
        <tr><th scope="row">Young Adult</th><td className="is-num">{views.youngAdult || 0}</td><td>A second copy in the Young Adult view</td></tr>
        <tr><th scope="row">Children's</th><td className="is-num">{views.children || 0}</td><td>A second copy in the Children's view</td></tr>
      </tbody>
    </table></Scroll>
  </>;
}
// Changed by hand or since the classifier answered (tagging v2 step 2). A book changed by hand stays here until it is
// handed back to the classifier (2026-12-08, user: "i have no way of clearing them").
function ShelvingCheck({ rev, busy, act }) {
  const [d, setD] = useState(null), [error, setError] = useState('');
  useEffect(() => { getJson('/api/admin/bookshelf/classify/shelving').then(setD, e => setError(e.message)); }, [rev]);
  if (error) return <p className="bka-error">{error}</p>;
  if (!d) return <BkLoading />;
  const hand = id => act(() => post(`/api/admin/bookshelf/books/${encodeURIComponent(id)}/hand-back`, { again: true }));
  return <>
    <h4 className="bka-sub4">Changed since the classifier answered ({d.differ.length})</h4>
    {d.differ.length ? <>
      <p className="bka-hint">Books that do not stand where the classifier put them. A book changed by hand is never classified again until you
        <strong> hand it back</strong>: the classifier is then asked about it, with its shelves today, and its labels are no longer locked.
        <span className="bka-shelf-diff"> <span className="is-added">Highlighted</span></span>: shelves the classifier did not give.</p>
      <Scroll><table className="bka-cls-table">
        <thead><tr><th scope="col">Book</th><th scope="col">Where it stands (its labels)</th><th scope="col">The classifier's answer</th><th scope="col"><span className="bks-sr-only">Actions</span></th></tr></thead>
        <tbody>{d.differ.map(b => <tr key={b.id}>
          <th scope="row">{bookLink(b.id, b.title)}<span className="bka-cls-conf">{b.edited ? 'Changed by hand' : b.classifier ? 'Changed since' : 'Not classified yet'}</span></th>
          <td data-label="Where it stands">{b.classifier ? <ShelfDiff list={b.labels} other={b.classifier} mark="is-added" /> : shelfLine(b.labels)}</td>
          <td data-label="The classifier's answer">{b.classifier ? shelfLine(b.classifier) : 'Never classified'}</td>
          <td className="bka-cell-actions">{b.edited && <button type="button" className="bks-btn bka-small" disabled={busy} onClick={() => hand(b.id)}
            title="Unlock its genres and tags and ask the classifier about it now (about 1¢)">Hand back to the classifier</button>}</td>
        </tr>)}</tbody>
      </table></Scroll>
    </> : <Empty>Every book stands where the classifier put it.</Empty>}
  </>;
}

// The dry runs in a window over the page (2026-12-08, user: next to Classify the library again).
function Modal({ title, onClose, children }) {
  useEffect(() => {
    const k = e => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [onClose]);
  return <div className="bka-modal-back" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="bka-modal" role="dialog" aria-modal="true" aria-label={title}>
      <div className="bka-modal-head"><h3 className="bka-sub">{title}</h3>
        <button type="button" className="bks-btn bka-small" autoFocus onClick={onClose}>Close</button></div>
      <div className="bka-modal-body">{children}</div>
    </div>
  </div>;
}

export function CatalogPanel() {
  const [d, error, load, setError] = usePolled('/api/admin/bookshelf/classify', useCallback(x => x?.job?.running, []));
  const [busy, setBusy] = useState(false), [rev, setRev] = useState(0), [dry, setDry] = useState(false);
  const act = async fn => { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(e.message); } setBusy(false); setRev(r => r + 1); load(); };
  // The tables below read again when a run finishes.
  const running = !!d?.job?.running;
  const [wasRunning, setWasRunning] = useState(false);
  useEffect(() => { if (wasRunning && !running) setRev(r => r + 1); setWasRunning(running); }, [running, wasRunning]);
  const closeDry = useCallback(() => setDry(false), []);
  if (!d) return error ? <p className="bka-error">{error}</p> : <BkLoading />;
  return (
    <div className="bka-classifier">
      <h3 className="bka-sub">The library</h3>
      <LibrarySection d={d} busy={busy} act={act} onDryRun={() => setDry(true)} />
      {error && <p className="bka-error" role="alert">{error}</p>}
      {dry && <Modal title="Dry runs: test the classifier, nothing changes" onClose={closeDry}>
        <ClassifierDryRuns classifierRuns={d.runs} classifierBusy={running} />
      </Modal>}

      <h3 className="bka-sub" id="bka-catalog-review">To review</h3>
      <h4 className="bka-sub4">Waiting for you ({d.review.length})</h4>
      {d.review.length > 0 ? <>
        <p className="bka-hint">Answers the classifier was unsure of, or that disagree with the book's call number. <strong>Apply</strong> uses the answer
          (it also settles fiction or non-fiction); <strong>Skip</strong> keeps the book as it is.</p>
        <Scroll tall><AnswerRows rows={d.review} busy={busy || running}
          onApply={id => act(() => post(`/api/admin/bookshelf/classify/review/${id}/apply`))}
          onSkip={id => act(() => post(`/api/admin/bookshelf/classify/review/${id}/dismiss`))} /></Scroll>
      </> : <Empty>Nothing waiting.</Empty>}
      <MovesTable rev={rev} busy={busy || running} act={act} />

      <h3 className="bka-sub">Runs</h3>
      <p className="bka-hint">Every classifier run, newest first. <strong>Answers</strong> shows what it said about each book; <strong>Undo run</strong> puts back every
        book the run changed.</p>
      <RunsTable runs={d.runs} busy={busy} running={running} act={act} />

      <h3 className="bka-sub">Grow the scheme: new shelves and sub-genres</h3>
      <GrowScheme rev={rev} scheme={d.scheme} ready={d.ready} busy={busy || running} act={act} />

      <h3 className="bka-sub">Where books stand</h3>
      <Standing standing={d.summary.standing} views={d.summary.views} />
      <ShelvingCheck rev={rev} busy={busy || running} act={act} />
    </div>
  );
}
