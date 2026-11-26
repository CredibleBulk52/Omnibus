import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AiInfo, fmtCost } from '../../../components/AiInfo';
import { BkLoading } from '../ui';
import { getJson, sqlTime } from '../booksApi';

// Library care panels for the Books "Manage library" page (2026-11-26; user: bring the comics Library groups
// over for books). Each is one group's body; a closed group renders nothing, so it asks the server nothing.
//   EnricherPanel        the book enricher (AI): automatic once per new book, the backlog when an admin starts it
//   GenresPanel          the genre list and the AI retag (like comics Library › Genres)
//   WithoutDetailsPanel  books never looked up or missing a description, cover, genres or author
//   DuplicatesPanel      the same book in more than one record

const post = (url, body) => getJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
const estimate = (n, per) => { const c = n * (per || 0); return !c ? 'cost unknown until the first books are done' : c < 0.01 ? 'under 1¢' : `about ${fmtCost(c)}`; };
const RUN_KIND = { enrich: 'Enricher', genres: 'Genres retag' };
const REASON = { import: 'new books', backlog: 'backlog', manual: 'one book', accepted: 'accepted' };

function usePolled(url, running) {
  const [data, setData] = useState(null), [error, setError] = useState('');
  const load = useCallback(() => getJson(url).then(d => { setData(d); setError(''); }, e => setError(e.message)), [url]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!running(data)) return undefined;
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [data, load, running]);
  return [data, error, load, setError];
}

function JobLine({ job, noun = 'book' }) {
  if (!job) return null;
  return (
    <div className="bka-job" role="status">
      {job.running && <progress max={job.total || 1} value={job.done} />}
      <p>{job.running ? `Working: ${job.current || '…'} (${job.done} of ${job.total})` : `Last run ${new Date(job.finishedAt || job.startedAt).toLocaleString()}`}:
        {' '}{plural(job.done, noun)} done, applied {job.applied}, suggested {job.suggested}, nothing to add {job.nothing}{job.failed ? `, failed ${job.failed}` : ''} · {fmtCost(job.cost)}
        {job.aiRunId && <AiInfo run={job.aiRunId} />}</p>
      {job.errors?.length > 0 && <details><summary>Problems</summary><ul>{job.errors.map(e => <li key={e}>{e}</li>)}</ul></details>}
    </div>
  );
}

function NoKey({ ready }) {
  if (ready) return null;
  return <p className="bka-warn">No AI key for the Book Enricher's model. Add one, or choose another model, in <Link to="/books/settings?group=ai">Settings › AI</Link>.</p>;
}

// ── The book enricher ──────────────────────────────────────────────
export function EnricherPanel({ onChanged }) {
  const [d, error, load, setError] = usePolled('/api/admin/bookshelf/enricher', useCallback(x => x?.job?.running, []));
  const [confirmUndo, setConfirmUndo] = useState(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const act = async fn => { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(e.message); } setBusy(false); load(); onChanged?.(); };
  const setFlag = (k, v) => act(() => getJson('/api/admin/bookshelf/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [k]: v }) }));
  if (!d) return error ? <p className="bka-error">{error}</p> : <BkLoading />;
  const c = d.backlog.counts, running = d.job?.running;
  const parts = [[c.never, 'never reviewed'], [c.older, 'reviewed by the earlier version']].filter(([n]) => n);
  const gaps = [[c.pick, 'waiting for review'], [c.identify, 'known only by a file name'], [c.description, 'no description'], [c.cover, 'no cover'], [c.firstPublished, 'no first-published year'], [c.genres, 'no genres']].filter(([n]) => n);
  return (
    <div className="bka-enricher">
      <p className="bka-hint">The Book Enricher reviews each book's record against the evidence: every record the sources return (other editions too) and the book's own
        title and copyright pages. It fills gaps, corrects errors such as the wrong year, tidies descriptions (the publisher's text kept, review quotes and taglines dropped),
        finds covers from other editions, and sorts genres. Every value must be backed by a record or the book's pages; corrections need the pages or two sources.
        Changes are marked <em>Assistant</em> and can be undone; anything less certain waits on <Link to="/books/admin/review">Metadata review</Link>.
        Model: <strong>{d.model || 'none'}</strong> (<Link to="/books/settings?group=ai">Settings › AI</Link>).</p>
      <NoKey ready={d.ready} />
      <div className="bka-switches">
        <label className="bka-switch">
          <input type="checkbox" checked={d.auto} onChange={e => setFlag('books_auto_enrich', e.target.checked ? '1' : '0')} />
          <span className="bka-switch-ui" aria-hidden="true" />
          <span><strong>Review each new book once</strong><small>Like the comic enricher: after a scan finds new books, each is reviewed once on its own. Books already in the library are reviewed only when you start it below.</small></span>
        </label>
        <label className="bka-switch">
          <input type="checkbox" checked={!!d.web?.on} disabled={!d.web?.available} onChange={e => setFlag('books_enricher_web', e.target.checked ? '1' : '0')} />
          <span className="bka-switch-ui" aria-hidden="true" />
          <span><strong>Search the web for what is still missing</strong><small>First published, series and covers the sources and pages left empty; only empty fields are filled, and only with what the pages said.
            Web Search model: {d.web?.model || 'none'}{d.web?.gemini ? ' (Google Search: free up to a monthly allowance)' : ' (a paid search; Gemini is free up to a monthly allowance)'}.</small></span>
        </label>
      </div>
      <h3 className="bka-sub">The backlog</h3>
      {d.backlog.total ? (
        <p className="bka-hint"><strong>{plural(d.backlog.total, 'book')}</strong> to review{parts.length ? ` (${parts.map(([n, w]) => `${n.toLocaleString()} ${w}`).join(', ')})` : ''}{gaps.length ? `; among them ${gaps.map(([n, w]) => `${n.toLocaleString()} ${w}`).join(', ')}` : ''}.
          {' '}All of them: {estimate(d.backlog.total, d.backlog.perBook)}{d.backlog.perBook ? ` (≈ ${fmtCost(d.backlog.perBook)} a book, web searches not counted)` : ''}.</p>
      ) : <p className="bka-hint">Every book has been reviewed ({plural(d.backlog.reviewed || 0, 'book')}).</p>}
      <div className="bka-actions">
        <button type="button" className="bks-btn" disabled={busy || running || !d.ready || !d.backlog.total} onClick={() => act(() => post('/api/admin/bookshelf/enricher/run', { limit: 5 }))}>Try 5 books</button>
        <button type="button" className="bks-btn bks-btn-primary" disabled={busy || running || !d.ready || !d.backlog.total} onClick={() => act(() => post('/api/admin/bookshelf/enricher/run', { limit: 0 }))}>Run on the backlog</button>
        {running && <button type="button" className="bks-btn" onClick={() => act(() => post('/api/admin/bookshelf/enricher/stop'))}>Stop</button>}
        {!running && d.backlog.reviewed > 0 && (confirmAll ? (
          <>
            <button type="button" className="bks-btn bks-btn-primary" disabled={busy || !d.ready} onClick={() => act(async () => { await post('/api/admin/bookshelf/enricher/run', { all: true }); setConfirmAll(false); })}>Yes, review every book again</button>
            <button type="button" className="bks-btn" onClick={() => setConfirmAll(false)}>Cancel</button>
          </>
        ) : <button type="button" className="bks-btn" disabled={busy || !d.ready} onClick={() => setConfirmAll(true)}>Review every book again…</button>)}
      </div>
      {d.job && d.job.kind === 'enrich' && <JobLine job={d.job} />}
      {d.suggestions > 0 && <p className="bka-hint"><Link to="/books/admin/review">{plural(d.suggestions, 'suggestion')}</Link> from the enricher wait for you.</p>}
      {d.runs.length > 0 && (
        <>
          <h3 className="bka-sub">Recent runs</h3>
          <ul className="bka-runs">
            {d.runs.map(r => (
              <li key={r.runId}>
                <span>{sqlTime(r.at)} · {RUN_KIND[r.kind] || r.kind}{r.kind === 'enrich' && REASON[r.reason] ? ` (${REASON[r.reason]})` : ''} · {plural(r.books, 'book')}: applied {r.applied}, suggested {r.suggested}{r.undone ? `, undone ${r.undone}` : ''} · {fmtCost(r.cost)}
                  {r.aiRunId && <AiInfo run={r.aiRunId} />}</span>
                {r.applied > r.undone && (confirmUndo === r.runId ? (
                  <span className="bka-actions">
                    <button type="button" className="bks-btn bks-btn-primary" disabled={busy || running} onClick={() => act(async () => { await post(`/api/admin/bookshelf/enricher/runs/${r.runId}/undo`); setConfirmUndo(null); })}>Yes, undo {plural(r.applied - r.undone, 'book')}</button>
                    <button type="button" className="bks-btn" onClick={() => setConfirmUndo(null)}>Cancel</button>
                  </span>
                ) : <button type="button" className="bks-btn bka-small" disabled={running} onClick={() => setConfirmUndo(r.runId)}>Undo</button>)}
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <p className="bka-error" role="alert">{error}</p>}
    </div>
  );
}

// ── Genres ─────────────────────────────────────────────────────────
export function GenresPanel() {
  const [d, error, load, setError] = usePolled('/api/admin/bookshelf/genres/status', useCallback(x => x?.job?.running, []));
  const [show, setShow] = useState(false);
  const go = async body => { setError(''); try { await post('/api/admin/bookshelf/genres/retag', body); } catch (e) { setError(e.message); } load(); };
  if (!d) return error ? <p className="bka-error">{error}</p> : <BkLoading />;
  const running = d.job?.running;
  return (
    <div className="bka-genrepanel">
      <p className="bka-hint">Books use {d.genres.length} genres (list {d.version}): up to 4 a book, fiction and nonfiction kept apart.{' '}
        <button type="button" className="bka-linkbtn" onClick={() => setShow(s => !s)}>{show ? 'Hide the list' : 'Show the list'}</button>{' '}
        Lookups map the sources' subjects onto it; a retag asks the AI instead, from each book's record (title, authors, description, subjects).</p>
      {show && (
        <div className="bka-genre-list">
          {['fiction', 'nonfiction'].map(k => (
            <div key={k}><h4>{k === 'fiction' ? 'Fiction' : 'Nonfiction'}</h4>
              <ul>{d.genres.filter(g => g.kind === k).map(g => <li key={g.name}><strong>{g.name}</strong> <span>{g.definition}</span></li>)}</ul></div>
          ))}
        </div>
      )}
      <NoKey ready={d.ready} />
      <p className="bka-hint">{d.pending ? `${plural(d.pending, 'book')} not yet tagged by the AI from this list (all: ${estimate(d.pending, d.perBook)}).` : 'Every book is tagged from this list.'}</p>
      <div className="bka-actions">
        <button type="button" className="bks-btn" disabled={running || !d.ready || !d.pending} onClick={() => go({ test: true })}>Retag 30 (test)</button>
        <button type="button" className="bks-btn bks-btn-primary" disabled={running || !d.ready || !d.pending} onClick={() => go({})}>Retag all {d.pending ? d.pending.toLocaleString() : ''}</button>
        {running && <button type="button" className="bks-btn" onClick={() => post('/api/admin/bookshelf/enricher/stop').then(load)}>Stop</button>}
      </div>
      <JobLine job={d.job} />
      <p className="bka-hint">Each retag can be undone from <em>Metadata checks › Recent runs</em>. Genres you set by hand stay.</p>
      {error && <p className="bka-error" role="alert">{error}</p>}
    </div>
  );
}

// ── Books without details ──────────────────────────────────────────
const GAPS = [['notLookedUp', 'Not looked up'], ['review', 'Waiting for review'], ['none', 'No match found'], ['fileName', 'Known only by a file name'],
  ['noDescription', 'No description'], ['noCover', 'No cover'], ['noGenres', 'No genres'], ['noAuthor', 'No author']];
export function WithoutDetailsPanel() {
  const [gap, setGap] = useState(null);
  const [d, setD] = useState(null), [error, setError] = useState('');
  useEffect(() => { getJson(`/api/admin/bookshelf/checks${gap ? `?gap=${gap}` : ''}`).then(setD, e => setError(e.message)); }, [gap]);
  if (!d) return error ? <p className="bka-error">{error}</p> : <BkLoading />;
  return (
    <div className="bka-details">
      <p className="bka-hint">{plural(d.total, 'book')} in the library. Choose a gap to list its books; each opens on its metadata page.</p>
      <div className="bka-chips" role="group" aria-label="Gaps">
        {GAPS.map(([k, label]) => (
          <button key={k} type="button" className={`bka-chip${gap === k ? ' is-on' : ''}`} aria-pressed={gap === k} disabled={!d.counts[k]} onClick={() => setGap(g => (g === k ? null : k))}>
            {label} <strong>{d.counts[k].toLocaleString()}</strong>
          </button>
        ))}
      </div>
      {gap && (d.books.length ? (
        <ul className="bka-booklist">
          {d.books.map(b => <li key={b.id}><Link to={`/books/book/${b.id}/metadata`}>{b.title}</Link> <span className="bks-muted">{b.authors.join(', ') || 'no author'}</span></li>)}
        </ul>
      ) : <p className="bks-muted">None.</p>)}
    </div>
  );
}

// ── Duplicate copies ───────────────────────────────────────────────
const size = n => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n ? `${Math.round(n / 1024)} KB` : '');
export function DuplicatesPanel() {
  const [d, setD] = useState(null), [error, setError] = useState('');
  const load = useCallback(() => getJson('/api/admin/bookshelf/duplicates').then(setD, e => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const dismiss = async key => { try { await post('/api/admin/bookshelf/duplicates/dismiss', { key }); load(); } catch (e) { setError(e.message); } };
  if (!d) return error ? <p className="bka-error">{error}</p> : <BkLoading />;
  return (
    <div className="bka-dupes">
      <p className="bka-hint">Books that look like the same book under two records: the same ISBN, the same Open Library work or Hardcover book, or the same title and author.
        Different editions of a book are often meant to stay; mark those as not duplicates. Joining two records into one comes with file tidying (post-processing).</p>
      {!d.groups.length ? <p className="bks-muted">No duplicates found.{d.dismissed ? ` ${plural(d.dismissed, 'group')} marked as not duplicates.` : ''}</p> : (
        <ol className="bka-dupe-groups">
          {d.groups.map(g => (
            <li key={g.key}>
              <header><span className="bks-muted">{g.reasons.join(' · ')}</span>
                <button type="button" className="bks-btn bka-small" onClick={() => dismiss(g.key)}>Not duplicates</button></header>
              <ul>
                {g.books.map(b => (
                  <li key={b.id}><Link to={`/books/book/${b.id}/metadata`}>{b.title}</Link> <span className="bks-muted">{b.authors.join(', ') || 'no author'}</span>
                    <ul className="bka-copies">{b.copies.map(c => <li key={c.path}><span className="bka-fmt">{c.format}</span> <code>{c.path}</code> <span className="bks-muted">{size(c.size)}</span></li>)}</ul></li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
      {d.dismissed > 0 && d.groups.length > 0 && <p className="bks-muted">{plural(d.dismissed, 'group')} marked as not duplicates are hidden.</p>}
      {error && <p className="bka-error" role="alert">{error}</p>}
    </div>
  );
}
