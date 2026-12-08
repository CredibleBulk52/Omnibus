import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AiInfo, fmtCost } from '../../../components/AiInfo';
import { BkLoading } from '../ui';
import { BookCover } from '../BookCard';
import { getJson, sqlTime } from '../booksApi';
import { FolderPicker } from '../../../components/FolderPicker';
import ClassifierDryRuns from './ClassifierDryRuns';

// Library care panels for the Books "Manage library" page (2026-11-26; user: bring the comics Library groups
// over for books). Each is one group's body; a closed group renders nothing, so it asks the server nothing.
//   EnricherPanel        the book enricher (AI): automatic once per new book, the backlog when an admin starts it
//   GenresPanel          the genre and tag lists (shown, edited) and the AI retag (like comics Library › Genres)
//   WithoutDetailsPanel  books never looked up or missing a description, cover, genres or author
//   DuplicatesPanel      the same book in more than one record

const post = (url, body) => getJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
const plural = (n, w, many = null) => `${n.toLocaleString()} ${n === 1 ? w : many || `${w}s`}`;
const estimate = (n, per) => { const c = n * (per || 0); return !c ? 'cost unknown until the first books are done' : c < 0.01 ? 'under 1¢' : `about ${fmtCost(c)}`; };
const RUN_KIND = { enrich: 'Enricher', genres: 'Genres retag' };
// Tag groups as the lists show them (2026-12-01b: periods, for any book).
const GROUP_NAME = { Region: 'Regions', Country: 'Countries', Period: 'Periods' };
const REASON = { import: 'new books', backlog: 'backlog', manual: 'one book', accepted: 'accepted' };

function usePolled(url, running) {
  const [data, setData] = useState(null), [error, setError] = useState('');
  const load = useCallback(() => getJson(url).then(d => { setData(d); setError(''); }, e => setError(e.message)), [url]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    // One request at a time: the next is asked 2.5 s after the last answer (2026-11-27: overlapping polls slowed a write).
    if (!running(data)) return undefined;
    const t = setTimeout(load, 2500);
    return () => clearTimeout(t);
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

function NoKey({ ready, task = 'Book Enricher' }) {
  if (ready) return null;
  return <p className="bka-warn">No AI key for the {task}'s model. Add one, or choose another model, in <Link to="/books/settings?group=ai">Settings › AI</Link>.</p>;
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
  const gaps = [
    [c.pick, 'waiting for review'],
    [c.identify, 'known only by a file name'],
    [c.description, 'no description'],
    [c.cover, 'no cover'],
    [c.firstPublished, 'no first-published year'],
    [c.genres, 'no genres'],
  ].filter(([n]) => n);
  return (
    <div className="bka-enricher">
      <p className="bka-hint">
        The Book Enricher reviews each book's record against the evidence: every record the sources return (other editions too) and the
        book's own title and copyright pages. It fills gaps, corrects errors such as the wrong year, tidies descriptions (the publisher's
        text kept, review quotes and taglines dropped), and finds covers from other editions (genres and tags are the Classifier's). Every
        value must be backed by a record or the book's pages; corrections need the pages or two sources. Changes are marked{' '}
        <em>Assistant</em> and can be undone; anything less certain waits on <Link to="/books/admin/review">Metadata review</Link>. Model:{' '}
        <strong>{d.model || 'none'}</strong> (<Link to="/books/settings?group=ai">Settings › AI</Link>).
      </p>
      <NoKey ready={d.ready} />
      <div className="bka-switches">
        <label className="bka-switch">
          <input type="checkbox" checked={d.auto} onChange={e => setFlag('books_auto_enrich', e.target.checked ? '1' : '0')} />
          <span className="bka-switch-ui" aria-hidden="true" />
          <span>
            <strong>Review each new book once</strong>
            <small>
              Like the comic enricher: after a scan finds new books, each is reviewed once on its own. Books already in the library are
              reviewed only when you start it below.
            </small>
          </span>
        </label>
        <label className="bka-switch">
          <input
            type="checkbox"
            checked={!!d.web?.on}
            disabled={!d.web?.available}
            onChange={e => setFlag('books_enricher_web', e.target.checked ? '1' : '0')}
          />
          <span className="bka-switch-ui" aria-hidden="true" />
          <span>
            <strong>Search the web for what is still missing</strong>
            <small>
              First published, series and covers the sources and pages left empty; only empty fields are filled, and only with what the
              pages said. Web Search model: {d.web?.model || 'none'}
              {d.web?.gemini
                ? ' (Google Search: free up to a monthly allowance)'
                : ' (a paid search; Gemini is free up to a monthly allowance)'}
              .
            </small>
          </span>
        </label>
      </div>
      <h3 className="bka-sub">The backlog</h3>
      {d.backlog.total ? (
        <p className="bka-hint">
          <strong>{plural(d.backlog.total, 'book')}</strong> to review
          {parts.length ? ` (${parts.map(([n, w]) => `${n.toLocaleString()} ${w}`).join(', ')})` : ''}
          {gaps.length ? `; among them ${gaps.map(([n, w]) => `${n.toLocaleString()} ${w}`).join(', ')}` : ''}. All of them:{' '}
          {estimate(d.backlog.total, d.backlog.perBook)}
          {d.backlog.perBook ? ` (≈ ${fmtCost(d.backlog.perBook)} a book, web searches not counted)` : ''}.
        </p>
      ) : (
        <p className="bka-hint">Every book has been reviewed ({plural(d.backlog.reviewed || 0, 'book')}).</p>
      )}
      <div className="bka-actions">
        <button
          type="button"
          className="bks-btn"
          disabled={busy || running || !d.ready || !d.backlog.total}
          onClick={() => act(() => post('/api/admin/bookshelf/enricher/run', { limit: 5 }))}
        >
          Try 5 books
        </button>
        <button
          type="button"
          className="bks-btn bks-btn-primary"
          disabled={busy || running || !d.ready || !d.backlog.total}
          onClick={() => act(() => post('/api/admin/bookshelf/enricher/run', { limit: 0 }))}
        >
          Run on the backlog
        </button>
        {running && (
          <button type="button" className="bks-btn" onClick={() => act(() => post('/api/admin/bookshelf/enricher/stop'))}>
            Stop
          </button>
        )}
        {!running &&
          d.backlog.reviewed > 0 &&
          (confirmAll ? (
            <>
              <button
                type="button"
                className="bks-btn bks-btn-primary"
                disabled={busy || !d.ready}
                onClick={() =>
                  act(async () => {
                    await post('/api/admin/bookshelf/enricher/run', { all: true });
                    setConfirmAll(false);
                  })
                }
              >
                Yes, review every book again
              </button>
              <button type="button" className="bks-btn" onClick={() => setConfirmAll(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className="bks-btn" disabled={busy || !d.ready} onClick={() => setConfirmAll(true)}>
              Review every book again…
            </button>
          ))}
      </div>
      {d.job && d.job.kind === 'enrich' && <JobLine job={d.job} />}
      {d.suggestions > 0 && (
        <p className="bka-hint">
          <Link to="/books/admin/review">{plural(d.suggestions, 'suggestion')}</Link> from the enricher wait for you.
        </p>
      )}
      {d.runs.length > 0 && (
        <>
          <h3 className="bka-sub">Recent runs</h3>
          <ul className="bka-runs">
            {d.runs.map(r => (
              <li key={r.runId}>
                <span>
                  {sqlTime(r.at)} · {RUN_KIND[r.kind] || r.kind}
                  {r.kind === 'enrich' && REASON[r.reason] ? ` (${REASON[r.reason]})` : ''} · {plural(r.books, 'book')}: applied {r.applied}
                  , suggested {r.suggested}
                  {r.undone ? `, undone ${r.undone}` : ''} · {fmtCost(r.cost)}
                  {r.aiRunId && <AiInfo run={r.aiRunId} />}
                </span>
                {r.applied > r.undone &&
                  (confirmUndo === r.runId ? (
                    <span className="bka-actions">
                      <button
                        type="button"
                        className="bks-btn bks-btn-primary"
                        disabled={busy || running}
                        onClick={() =>
                          act(async () => {
                            await post(`/api/admin/bookshelf/enricher/runs/${r.runId}/undo`);
                            setConfirmUndo(null);
                          })
                        }
                      >
                        Yes, undo {plural(r.applied - r.undone, 'book')}
                      </button>
                      <button type="button" className="bks-btn" onClick={() => setConfirmUndo(null)}>
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button type="button" className="bks-btn bka-small" disabled={running} onClick={() => setConfirmUndo(r.runId)}>
                      Undo
                    </button>
                  ))}
              </li>
            ))}
          </ul>
        </>
      )}
      {error && (
        <p className="bka-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

// ── Genres and tags (2026-11-27: two lists; user: broad genres, the specific ones as tags) ──
const GKIND = { fiction: 'Fiction', nonfiction: 'Non-fiction' };
// The lists, read-only (2026-12-02); suggested terms can be added to them since 2026-12-05 (Suggested terms, above).
// Books get their genres and tags from the classifier (Classifier, above); the AI retag is retired.
export function GenresPanel({ defaultShow = true }) {
  const [d, error] = usePolled('/api/admin/bookshelf/genres/status', useCallback(() => false, []));
  const [show, setShow] = useState(defaultShow);
  if (!d) return error ? <p className="bka-error">{error}</p> : <BkLoading />;
  const tagsOf = g => d.tags.filter(t => t.genre === g);
  const chip = t => <li key={t.name}><Link to={`/books/tag/${encodeURIComponent(t.name)}`}>{t.name}</Link> <span>{t.books}</span></li>;
  return (
    <div className="bka-genrepanel">
      <p className="bka-hint">
        The lists are the Omnibus scheme: {d.genres.filter(g => g.kind === 'fiction').length} fiction genres and{' '}
        {d.genres.filter(g => g.kind === 'nonfiction').length} non-fiction subjects, each with its shelves and topics. A book's genres are
        its home and at most one second that earns its place; the classifier gives them. The built-in lists are fixed; terms the classifier
        suggests (above) can be added to them.{' '}
        <button type="button" className="bka-linkbtn" onClick={() => setShow(s => !s)}>
          {show ? 'Hide the lists' : 'Show the lists'}
        </button>
      </p>
      {show && (
        <div className="bka-genre-list">
          {Object.entries(GKIND).map(([k, label]) => (
            <div key={k}>
              <h4>{label}</h4>
              <ul>
                {d.genres
                  .filter(g => g.kind === k)
                  .map(g => (
                    <li key={g.name}>
                      <Link to={`/books/genre/${encodeURIComponent(g.name)}`}>
                        <strong>{g.name}</strong>
                      </Link>{' '}
                      <span>
                        {g.books} · {g.definition}
                      </span>
                      {tagsOf(g.name).length > 0 && <ul className="bka-tag-list">{tagsOf(g.name).map(chip)}</ul>}
                    </li>
                  ))}
              </ul>
            </div>
          ))}
          <div>
            <h4>Tags for any genre</h4>
            <ul className="bka-tag-list">
              {tagsOf(null)
                .filter(t => !t.group)
                .map(chip)}
            </ul>
          </div>
          {[...new Set(d.tags.filter(t => !t.genre && t.group).map(t => t.group))].map(g => (
            <div key={g}>
              <h4>
                {GROUP_NAME[g] || g}{' '}
                <span className="bka-hint">
                  ({d.tags.find(t => t.group === g)?.kind === 'nonfiction' ? 'non-fiction only' : 'any book'}
                  {g === 'Country' ? '; a country brings its region' : ''})
                </span>
              </h4>
              <ul className="bka-tag-list">{d.tags.filter(t => !t.genre && t.group === g).map(chip)}</ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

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
  const [choice, setChoice] = useState({});      // group key → the book to keep
  const [asking, setAsking] = useState(null);    // the group whose "Keep" waits for a yes
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState('');
  const load = useCallback(() => getJson('/api/admin/bookshelf/duplicates').then(setD, e => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const dismiss = async key => { try { await post('/api/admin/bookshelf/duplicates/dismiss', { key }); load(); } catch (e) { setError(e.message); } };
  const keep = async g => {
    const id = choice[g.key] || g.suggest || g.books[0].id;
    setBusy(g.key); setError(''); setNotice('');
    try {
      const r = await post('/api/admin/bookshelf/duplicates/keep', { key: g.key, keep: id });
      setNotice(`Kept "${g.books.find(b => b.id === id)?.title}". ${plural(r.moved.length, 'file')} moved to ${r.holding}.${r.errors.length ? ` Not moved: ${r.errors.join('; ')}` : ''}`);
      setAsking(null); load();
    } catch (e) { setError(e.message); }
    setBusy(null);
  };
  if (!d) return error ? <p className="bka-error">{error}</p> : <BkLoading />;
  return (
    <div className="bka-dupes">
      <p className="bka-hint">Books that look like the same book under two records: the same ISBN, the same Open Library work or Hardcover book, or the same title and author.
        Choose the one to keep: the others' files move to the holding folder (<code>{d.holding || 'not set up'}</code>), nothing is deleted, and their records go.
        Different editions you want to keep both of: mark them as not duplicates.</p>
      {notice && <p className="bka-job" role="status">{notice}</p>}
      {!d.groups.length ? <p className="bks-muted">No duplicates found.{d.dismissed ? ` ${plural(d.dismissed, 'group')} marked as not duplicates.` : ''}</p> : (
        <ol className="bka-dupe-groups">
          {d.groups.map(g => {
            const picked = choice[g.key] || g.suggest || g.books[0].id;
            const others = g.books.length - 1;
            return (
              <li key={g.key} className="bka-dupe-group">
                <header>
                  <span className="bks-muted">{g.reasons.join(' · ')}</span>
                </header>
                <div className="bka-dupe-cards" role="radiogroup" aria-label="The copy to keep">
                  {g.books.map(b => (
                    <label key={b.id} className={`bka-dupe-card${picked === b.id ? ' is-kept' : ''}`}>
                      <input
                        type="radio"
                        name={`keep-${g.key}`}
                        checked={picked === b.id}
                        onChange={() => {
                          setChoice(c => ({ ...c, [g.key]: b.id }));
                          setAsking(null);
                        }}
                      />
                      <span className="bka-dupe-cover">
                        <BookCover book={{ id: b.id, title: b.title, hasCover: b.hasCover, author: b.authors[0] }} />
                      </span>
                      <span className="bka-dupe-text">
                        <strong>
                          {picked === b.id ? 'Keep' : 'Move'}
                          {g.suggest === b.id ? ' · suggested' : ''}
                        </strong>
                        <Link to={`/books/book/${b.id}/metadata`} onClick={e => e.stopPropagation()}>
                          {b.title}
                          {b.subtitle ? `: ${b.subtitle}` : ''}
                        </Link>
                        <span className="bks-muted">{b.authors.join(', ') || 'no author'}</span>
                        <span className="bks-muted">
                          {[
                            b.status ? STATUS_TEXT[b.status] || b.status : 'not looked up',
                            b.publisher,
                            b.year || b.firstPublished,
                            b.language?.toUpperCase(),
                            b.pages && `${b.pages} pages`,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                        <span className="bks-muted">
                          {[
                            b.hasDescription ? 'description' : 'no description',
                            b.hasCover ? 'cover' : 'no cover',
                            b.isbn ? `ISBN ${b.isbn}` : 'no ISBN',
                          ].join(' · ')}
                        </span>
                        <ul className="bka-copies">
                          {b.copies.map(c => (
                            <li key={c.path}>
                              <span className="bka-fmt">{c.format}</span> <span className="bks-muted">{size(c.size)}</span>{' '}
                              <code>{c.rel || c.path}</code>
                            </li>
                          ))}
                        </ul>
                      </span>
                    </label>
                  ))}
                </div>
                {g.suggest && (
                  <p className="bka-hint">
                    Suggested: {g.books.find(b => b.id === g.suggest)?.title} ({g.suggestWhy}).
                  </p>
                )}
                <div className="bka-actions">
                  {asking === g.key ? (
                    <>
                      <button type="button" className="bks-btn bks-btn-primary" disabled={busy === g.key} onClick={() => keep(g)}>
                        {busy === g.key ? 'Moving…' : `Yes: keep it, move ${others === 1 ? 'the other' : `the ${others} others`}`}
                      </button>
                      <button type="button" className="bks-btn" disabled={busy === g.key} onClick={() => setAsking(null)}>
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="bks-btn bks-btn-primary"
                      disabled={!d.holding || !!busy}
                      onClick={() => setAsking(g.key)}
                    >
                      Keep the chosen one…
                    </button>
                  )}
                  <button type="button" className="bks-btn" disabled={!!busy} onClick={() => dismiss(g.key)}>
                    Not duplicates
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {d.dismissed > 0 && d.groups.length > 0 && <p className="bks-muted">{plural(d.dismissed, 'group')} marked as not duplicates are hidden.</p>}
      {error && <p className="bka-error" role="alert">{error}</p>}
    </div>
  );
}
const STATUS_TEXT = { settled: 'settled', edited: 'edited by hand', review: 'waiting for review', none: 'no match' };

// ── Renaming & folders (post-processing, 2026-11-27) ─────────────────
// Settled books' files are renamed and filed by their record: Author / Series / ## - Title (Year). It clears the
// scan notes that come from file names disagreeing with the record, and the old Calibre and Audiobookshelf
// labels (user, 2026-11-27).
const TEMPLATE_FIELDS = [['books_folder_series', 'Folder, series books'], ['books_file_series', 'File name, series books'], ['books_folder_single', 'Folder, other books'], ['books_file_single', 'File name, other books']];
const putSettings = body => getJson('/api/admin/bookshelf/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
export function FilingPanel({ onChanged }) {
  const [d, setD] = useState(null), [error, setError] = useState('');
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState('');
  const [asking, setAsking] = useState('');
  const [notice, setNotice] = useState('');
  const load = useCallback(() => getJson('/api/admin/bookshelf/organize').then(x => { setD(x); setDraft(t => t || x.templates); }, e => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const act = async (key, fn) => { setBusy(key); setError(''); try { await fn(); } catch (e) { setError(e.message); } setBusy(''); setAsking(''); load(); onChanged?.(); };
  if (!d) return error ? <p className="bka-error">{error}</p> : <BkLoading />;
  const changed = draft && Object.keys(d.templates).some(k => (draft[k] || '') !== d.templates[k]);
  return (
    <div className="bka-filing">
      <p className="bka-hint">
        Once a book is settled, its files are renamed and moved to the place its record names, and its metadata is written there. File names
        that disagree with the record (most scan notes) and old Calibre labels go with it. Nothing is overwritten; an old folder that held
        only the book's metadata and cover goes to <code>{d.holding || 'the holding folder'}</code>; each run can be undone. Formats are not
        converted.
      </p>
      <label className="bka-switch">
        <input
          type="checkbox"
          checked={d.on}
          onChange={e => act('switch', () => putSettings({ books_auto_rename: e.target.checked ? '1' : '0' }))}
        />
        <span className="bka-switch-ui" aria-hidden="true" />
        <span>
          <strong>Rename and file books automatically</strong>
          <small>When a settled book is written: after scans, overnight, after an AI review run, or from a book's page.</small>
        </span>
      </label>

      <h3 className="bka-sub">Names</h3>
      <div className="bka-templates">
        {TEMPLATE_FIELDS.map(([k, label]) => (
          <label key={k} className="bka-field">
            <span>{label}</span>
            <input
              value={draft?.[k] ?? ''}
              onChange={e => setDraft(x => ({ ...x, [k]: e.target.value }))}
              placeholder={d.defaults[k]}
              spellCheck={false}
            />
          </label>
        ))}
      </div>
      <p className="bka-hint">
        Words: {d.tokens.join(' ')}. $Year is the first-published year (else this edition's); $Index is the series number (02). Empty parts
        drop out with their brackets.
      </p>
      <div className="bka-actions">
        <button
          type="button"
          className="bks-btn bks-btn-primary"
          disabled={!changed || !!busy}
          onClick={() => act('save', () => putSettings(draft))}
        >
          Save names
        </button>
        <button
          type="button"
          className="bks-btn"
          disabled={!!busy}
          onClick={() => {
            setDraft(d.defaults);
            act('save', () => putSettings(Object.fromEntries(Object.keys(d.defaults).map(k => [k, '']))));
          }}
        >
          Back to the standard names
        </button>
      </div>

      <h3 className="bka-sub">To file now</h3>
      {d.due ? (
        <>
          <p className="bka-hint">
            <strong>{plural(d.due, 'settled book')}</strong> {d.due === 1 ? 'is' : 'are'} not where {d.due === 1 ? 'its' : 'their'} record
            says{d.due > d.preview.length ? ` (the first ${d.preview.length} below)` : ''}.
          </p>
          <ul className="bka-filing-list">
            {d.preview.map(p => (
              <li key={p.bookId}>
                <Link to={`/books/book/${p.bookId}/metadata`}>{p.title}</Link>
                {p.moves.map(m => (
                  <span key={m.from} className="bka-move">
                    <code>{m.from}</code>
                    <span aria-hidden="true"> → </span>
                    <code>{m.to}</code>
                  </span>
                ))}
              </li>
            ))}
          </ul>
          <div className="bka-actions">
            {asking === 'run' ? (
              <>
                <button
                  type="button"
                  className="bks-btn bks-btn-primary"
                  disabled={!!busy}
                  onClick={() =>
                    act('run', async () => {
                      await post('/api/admin/bookshelf/organize/run');
                      setNotice('Filing started: progress shows under Metadata checks.');
                    })
                  }
                >
                  {busy === 'run' ? 'Starting…' : `Yes, file ${plural(d.due, 'book')}`}
                </button>
                <button type="button" className="bks-btn" onClick={() => setAsking('')}>
                  Cancel
                </button>
              </>
            ) : (
              <button type="button" className="bks-btn bks-btn-primary" disabled={!!busy} onClick={() => setAsking('run')}>
                File {plural(d.due, 'book')} now…
              </button>
            )}
          </div>
        </>
      ) : (
        <p className="bka-hint">Every settled book is where its record says.</p>
      )}
      {notice && (
        <p className="bka-job" role="status">
          {notice}
        </p>
      )}

      {d.batches.length > 0 && (
        <>
          <h3 className="bka-sub">Recent filing</h3>
          <ul className="bka-runs">
            {d.batches.map(b => (
              <li key={b.batch}>
                <span>
                  {sqlTime(b.at)} · {plural(b.books, 'book')}, {plural(b.files || 0, 'file')} moved
                  {b.undone ? ` · ${b.undone === b.files ? 'undone' : `${b.undone} undone`}` : ''}
                </span>
                {b.undone !== b.files &&
                  (asking === b.batch ? (
                    <span className="bka-actions">
                      <button
                        type="button"
                        className="bks-btn bka-small bks-btn-primary"
                        disabled={!!busy}
                        onClick={() =>
                          act(b.batch, async () => {
                            const r = await post(`/api/admin/bookshelf/organize/batches/${b.batch}/undo`);
                            setNotice(
                              `Put back ${plural(r.back, 'file')}.${r.errors.length ? ` Not put back: ${r.errors.join('; ')}` : ''}`
                            );
                          })
                        }
                      >
                        Yes, put them back
                      </button>
                      <button type="button" className="bks-btn bka-small" onClick={() => setAsking('')}>
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button type="button" className="bks-btn bka-small" disabled={!!busy} onClick={() => setAsking(b.batch)}>
                      Undo…
                    </button>
                  ))}
              </li>
            ))}
          </ul>
        </>
      )}
      {error && (
        <p className="bka-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

// ── Authors: one name per person (2026-11-27) ─────────────────────────
// Spellings of one author are joined on their own when Omnibus is sure ("J.R.R." / "J. R. R.", accents, "Last,
// First") or nearly so (a middle initial left out, with a publisher, series or source record in common); the
// rest wait here. Joined books are written and filed under the kept name.
export function AuthorsPanel({ onChanged }) {
  const [d, setD] = useState(null), [error, setError] = useState('');
  const [choice, setChoice] = useState({});
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const load = useCallback(() => getJson('/api/admin/bookshelf/people/same').then(setD, e => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const act = async (key, fn) => { setBusy(key); setError(''); try { await fn(); } catch (e) { setError(e.message); } setBusy(''); load(); onChanged?.(); };
  if (!d) return error ? <p className="bka-error">{error}</p> : <BkLoading />;
  const join = g => {
    const to = choice[g.key] || g.keep, from = g.people.find(p => p.id !== to);
    return act(g.key, async () => { const r = await post('/api/admin/bookshelf/people/merge', { from: from.id, to }); setNotice(`"${r.from}" is now "${r.to}" on ${plural(r.books, 'book')}.`); });
  };
  return (
    <div className="bka-authors">
      <p className="bka-hint">
        Books are filed by author, so one person spelled two ways makes two folders. Omnibus joins the spellings it is sure of on its own
        (the same name written differently) and the near-certain ones (a middle initial left out or written out, with a publisher, series or
        source record in common). The rest wait below. The kept spelling goes on every book, which is then written and filed under it; a
        join can be undone.
      </p>
      <label className="bka-switch">
        <input
          type="checkbox"
          checked={d.on}
          onChange={e =>
            act('switch', () =>
              getJson('/api/admin/bookshelf/settings', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ books_auto_merge_people: e.target.checked ? '1' : '0' }),
              })
            )
          }
        />
        <span className="bka-switch-ui" aria-hidden="true" />
        <span>
          <strong>Join spellings of one author on their own</strong>
          <small>After each scan and each lookup or writing run.</small>
        </span>
      </label>
      {d.sure.length > 0 && (
        <div className="bka-actions">
          <button
            type="button"
            className="bks-btn bks-btn-primary"
            disabled={!!busy}
            onClick={() =>
              act('auto', async () => {
                const r = await post('/api/admin/bookshelf/people/auto');
                setNotice(`${plural(r.joined, 'spelling')} joined.`);
              })
            }
          >
            Join the {plural(d.sure.length, 'sure pair')} now
          </button>
        </div>
      )}
      {notice && (
        <p className="bka-job" role="status">
          {notice}
        </p>
      )}

      <h3 className="bka-sub">To check</h3>
      {!d.check.length ? (
        <p className="bka-hint">Nothing to check.</p>
      ) : (
        <ul className="bka-booklist">
          {d.check.map(g => {
            const picked = choice[g.key] || g.keep;
            return (
              <li key={g.key} className="bka-author-pair">
                <span className="bka-author-names" role="radiogroup" aria-label="The spelling to keep">
                  {g.people.map(p => (
                    <label key={p.id} className={picked === p.id ? 'is-kept' : ''}>
                      <input
                        type="radio"
                        name={`a-${g.key}`}
                        checked={picked === p.id}
                        onChange={() => setChoice(c => ({ ...c, [g.key]: p.id }))}
                      />
                      <Link to={`/books/author/${p.id}`}>{p.name}</Link> <span className="bks-muted">{plural(p.books, 'book')}</span>
                    </label>
                  ))}
                  <small className="bks-muted">{g.why}</small>
                </span>
                <span className="bka-actions">
                  <button type="button" className="bks-btn bka-small bks-btn-primary" disabled={!!busy} onClick={() => join(g)}>
                    {busy === g.key ? 'Joining…' : 'Same person: join'}
                  </button>
                  <button
                    type="button"
                    className="bks-btn bka-small"
                    disabled={!!busy}
                    onClick={() => act(g.key, () => post('/api/admin/bookshelf/people/dismiss', { key: g.key }))}
                  >
                    Two people
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {d.history.length > 0 && (
        <>
          <h3 className="bka-sub">Joined</h3>
          <ul className="bka-runs">
            {d.history.map(h => (
              <li key={h.id}>
                <span>
                  "{h.from}" → "{h.to}" · {plural(h.books, 'book')} · {h.auto ? 'on its own' : 'by you'}
                  {h.why && h.auto ? ` (${h.why})` : ''} · {sqlTime(h.at)}
                  {h.undone ? ' · undone' : ''}
                </span>
                {!h.undone && (
                  <button
                    type="button"
                    className="bks-btn bka-small"
                    disabled={!!busy}
                    onClick={() =>
                      act(`u${h.id}`, async () => {
                        const r = await post(`/api/admin/bookshelf/people/merges/${h.id}/undo`);
                        setNotice(`"${r.name}" is its own name again.`);
                      })
                    }
                  >
                    Undo
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {error && (
        <p className="bka-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

// ─── Libraries (2026-11-27; user: "like comics … fiction and non fiction libraries") ───
// Each library is a folder inside the books folder, taking the fiction or nonfiction books (or none: only books
// put there by hand). Filing moves settled books into their library's folder on the next write pass.
const LIB_KIND = [['', 'By hand only'], ['fiction', 'Fiction books'], ['nonfiction', 'Nonfiction books']];
const send = (url, method, body) => getJson(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
export function LibrariesPanel({ onChanged, onOpenFiling, onOpenFolder }) {
  const [d, setD] = useState(null), [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [asking, setAsking] = useState('');
  const [adding, setAdding] = useState(null);
  const [picking, setPicking] = useState(false);
  const [names, setNames] = useState({});
  const load = useCallback(() => getJson('/api/admin/bookshelf/libraries').then(x => { setD(x); setError(''); }, e => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const act = async (key, fn) => { setBusy(key); setError(''); try { await fn(); } catch (e) { setError(e.message); } setBusy(''); setAsking(''); load(); onChanged?.(); };
  if (!d) return error ? <p className="bka-error">{error}</p> : <BkLoading />;
  const libs = d.libraries;
  const hasKind = k => libs.some(l => l.kind === k);
  const root = String(d.root || '').replace(/\/$/, '');
  // Like the comics' + Add Library (2026-11-30, user): a name, a folder (Browse… inside the books folder) and what it takes.
  const startAdding = () => { setAsking(''); setAdding({ name: '', folder: '', kind: !hasKind('fiction') ? 'fiction' : !hasKind('nonfiction') ? 'nonfiction' : '' }); };
  return (
    <div className="bka-libraries">
      <div className="bka-libhead">
        <p className="bka-libroot">
          Books folder <code>{d.root}</code>{' '}
          <button type="button" className="bka-linkbtn" onClick={onOpenFolder}>
            Change…
          </button>
        </p>
        {!adding && (
          <button type="button" className="bks-btn bks-btn-primary" onClick={startAdding}>
            + Add Library
          </button>
        )}
      </div>
      <p className="bka-hint">
        Unlike comics libraries, which can be anywhere, books libraries are folders inside the books folder, because Omnibus files the books
        itself: each book goes to the library that takes its kind (fiction or nonfiction) unless you pin it to another on its metadata page,
        and a move stays inside one folder. Settled books are moved on the next write pass, with the same log and Undo as{' '}
        <button type="button" className="bka-linkbtn" onClick={onOpenFiling}>
          Renaming &amp; folders
        </button>
        . Readers pick a library in the sidebar, or browse all of them.
      </p>

      {adding && (
        <form
          className="bka-libadd"
          onSubmit={e => {
            e.preventDefault();
            act('add', async () => {
              await send('/api/admin/bookshelf/libraries', 'POST', adding);
              setAdding(null);
            });
          }}
        >
          <label className="bka-field">
            <span>Library name</span>
            <input
              value={adding.name}
              placeholder="e.g. Fiction"
              autoFocus
              onChange={e => setAdding(a => ({ ...a, name: e.target.value }))}
              required
            />
          </label>
          <div className="bka-field">
            <span>Folder</span>
            <div className="fp-field">
              <input
                aria-label="Folder"
                value={adding.folder}
                placeholder={adding.name || 'Same as the name'}
                spellCheck={false}
                onChange={e => setAdding(a => ({ ...a, folder: e.target.value }))}
              />
              <button type="button" className="bks-btn" onClick={() => setPicking(true)}>
                Browse…
              </button>
            </div>
            <small className="bka-libsmall">Inside {d.root}. A new name makes the folder.</small>
          </div>
          <label className="bka-field">
            <span>Takes</span>
            <select value={adding.kind} onChange={e => setAdding(a => ({ ...a, kind: e.target.value }))}>
              {LIB_KIND.map(([v, t]) => (
                <option key={v} value={v} disabled={!!v && hasKind(v)}>
                  {t}
                </option>
              ))}
            </select>
          </label>
          <div className="bka-actions">
            <button type="submit" className="bks-btn bks-btn-primary" disabled={!!busy || !adding.name.trim()}>
              {busy === 'add' ? 'Adding…' : 'Add Library'}
            </button>
            <button type="button" className="bks-btn" onClick={() => setAdding(null)}>
              Cancel
            </button>
          </div>
          {picking && (
            <FolderPicker
              within={root || '/'}
              insideOnly
              title="Choose the library folder"
              start={adding.folder ? root + '/' + adding.folder.replace(/^\/+/, '') : root}
              onClose={() => setPicking(false)}
              onSelect={p => {
                const folder = p.slice(root.length + 1);
                setAdding(a => ({ ...a, folder, name: a.name || folder.split('/').pop() }));
                setPicking(false);
              }}
            />
          )}
        </form>
      )}

      {libs.length === 0 ? (
        <div className="bka-empty-setup">
          <p>No libraries yet: the books folder is one library. Add one, or set up the usual two in one step.</p>
          {asking === 'kinds' ? (
            <div className="bka-actions">
              <button
                type="button"
                className="bks-btn bks-btn-primary"
                disabled={!!busy}
                onClick={() => act('kinds', () => send('/api/admin/bookshelf/libraries', 'POST', { setup: 'kinds' }))}
              >
                {busy === 'kinds' ? 'Setting up…' : 'Yes, make Fiction and Nonfiction'}
              </button>
              <button type="button" className="bks-btn" onClick={() => setAsking('')}>
                Cancel
              </button>
              <p className="bka-warn">
                This makes the folders <code>Fiction</code> and <code>Nonfiction</code> inside {d.root}. With automatic writing and renaming
                on, every settled book is then moved into one of them.
              </p>
            </div>
          ) : (
            <div className="bka-actions">
              <button
                type="button"
                className="bks-btn"
                onClick={() => {
                  setAdding(null);
                  setAsking('kinds');
                }}
              >
                Set up Fiction and Nonfiction…
              </button>
            </div>
          )}
        </div>
      ) : (
        <ul className="bka-liblist">
          {libs.map(l => (
            <li key={l.id}>
              <label className="bka-field">
                <span>Name</span>
                <input
                  aria-label={`Name of ${l.name}`}
                  value={names[l.id] ?? l.name}
                  onChange={e => setNames(n => ({ ...n, [l.id]: e.target.value }))}
                  onBlur={() => {
                    const v = (names[l.id] ?? l.name).trim();
                    if (v && v !== l.name) act(`name-${l.id}`, () => send(`/api/admin/bookshelf/libraries/${l.id}`, 'PUT', { name: v }));
                  }}
                />
              </label>
              <label className="bka-field">
                <span>Takes</span>
                <select
                  value={l.kind || ''}
                  disabled={!!busy}
                  onChange={e =>
                    act(`kind-${l.id}`, () => send(`/api/admin/bookshelf/libraries/${l.id}`, 'PUT', { kind: e.target.value || null }))
                  }
                >
                  {LIB_KIND.map(([v, t]) => (
                    <option key={v} value={v} disabled={!!v && v !== l.kind && hasKind(v)}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
              <p className="bka-libfacts">
                <code>
                  {root}/{l.folder}
                </code>
                {!l.exists && <span className="bka-libmissing"> · folder missing on disk</span>}
                <br />
                {plural(l.books, 'book')}
              </p>
              <div className="bka-libbtns">
                {asking === `rm-${l.id}` ? (
                  <>
                    <button
                      type="button"
                      className="bks-btn bka-danger"
                      disabled={!!busy}
                      onClick={() => act(`rm-${l.id}`, () => send(`/api/admin/bookshelf/libraries/${l.id}`, 'DELETE'))}
                    >
                      Remove
                    </button>
                    <button type="button" className="bks-btn" onClick={() => setAsking('')}>
                      Keep
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="bks-btn"
                    disabled={!!busy}
                    onClick={() => setAsking(`rm-${l.id}`)}
                    title="The library goes; its files stay where they are"
                  >
                    Remove…
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {asking.startsWith('rm-') && (
        <p className="bka-hint">
          Removing a library leaves its folder and files where they are; its books belong to no library until they are filed again. Pins to
          it are cleared.
        </p>
      )}

      {libs.length > 0 && (
        <ul className="bka-libnotes">
          <li>
            <strong>{plural(d.toMove, 'settled book')}</strong> {d.toMove === 1 ? 'is' : 'are'} waiting to be moved or renamed
            {d.toMove ? (
              <>
                {' '}
                (
                <button type="button" className="bka-linkbtn" onClick={onOpenFiling}>
                  see the list
                </button>
                )
              </>
            ) : (
              ''
            )}
            .
          </li>
          {d.unplaced > 0 && (
            <li>
              <strong>{plural(d.unplaced, 'book')}</strong> {d.unplaced === 1 ? 'is' : 'are'} in no library yet (outside the library
              folders); readers see {d.unplaced === 1 ? 'it' : 'them'} under All libraries.
            </li>
          )}
        </ul>
      )}
      {error && (
        <p className="bka-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

// ── The classifier's answers (claude/BOOKS_METADATA_PLAN.md): genres, or subjects and up to three shelves (version 7,
// claude/BOOKS_TAGGING_V2.md), additional tags, and second copies in Regional Studies and the Young Adult and Children's
// views (backend/books/scheme.js). ──
const CONF_LABEL = { sure: 'Sure', likely: 'Likely', unsure: 'Unsure' };
const spot = x => (x ? (x.genre || `${x.subject}${x.shelf ? ` › ${x.shelf}` : ''}`) : '');
function Proposal({ p }) {
  const copies = (p.copies || []).map(c => (c.shelf ? `${c.view} › ${c.shelf}` : c.view));
  const places = [p.mainPlace, p.secondPlace].filter(Boolean);
  return <div className="bka-cls-labels">
    {/* Every shelf, with no home among them (version 7, 2026-12-07); an earlier answer's home and second. */}
    {p.shelves?.length > 0 ? <span className="bka-cls-home">{p.shelves.map(spot).join(' · ')}</span> : <>
      {p.home && <span className="bka-cls-home">{spot(p.home)}</span>}
      {p.second && <span className="bka-cls-also">Also here: {spot(p.second)}</span>}
    </>}
    {copies.length > 0 && <span className="bka-cls-also">Second copy: {copies.join(' · ')}</span>}
    {p.topics?.length > 0 && <span><b>Topics</b> {p.topics.join(', ')}</span>}
    {p.tags?.length > 0 && <span><b>{p.kind === 'fiction' ? 'Sub-genres' : 'Tags'}</b> {p.tags.join(', ')}</span>}
    {p.extra?.length > 0 && <span><b>Additional tags</b> {p.extra.map(t => `${t.term} (${t.weight})`).join(', ')}</span>}
    {p.period && <span><b>Period</b> {p.period}</span>}
    {places.length > 0 && <span><b>{places.length > 1 ? 'Places' : 'Place'}</b> {places.join(', ')}</span>}
    {p.form && <span><b>Form</b> {p.form}</span>}
    {p.forms?.length > 0 && <span><b>Forms</b> {p.forms.map(f => `${f.title}: ${f.form}`).join('; ')}</span>}
    {p.callNumber && <span><b>Call number</b> {p.callNumber}</span>}
  </div>;
}
function Labels({ genres, tags, home, shelves, extra }) {
  return <div className="bka-cls-labels">
    {home && <span className="bka-cls-home">{home.section}{home.shelf && home.shelf !== 'General' ? ` › ${home.shelf}` : ''}</span>}
    {shelves?.length > 0 && <span className="bka-cls-home">{shelves.map(spot).join(' · ')}</span>}
    {genres?.length > 0 && <span><b>Genres</b> {genres.join(', ')}</span>}
    {tags?.length > 0 && <span><b>Tags</b> {tags.join(', ')}</span>}
    {extra?.length > 0 && <span><b>Additional tags</b> {extra.join(', ')}</span>}
  </div>;
}
// One answer beside today's labels (the trial and the review list); the review list adds Apply and Skip.
function AnswerRows({ rows, onApply, onSkip, busy }) {
  return <table className="bka-cls-table">
    <thead><tr><th scope="col">Book</th><th scope="col">Today</th><th scope="col">The classifier</th></tr></thead>
    <tbody>{rows.map(r => {
      const a = r.answer || {}, p = r.proposal || {};
      return <tr key={r.id || r.item}>
        <th scope="row"><Link to={`/books/book/${encodeURIComponent(r.bookId)}?tab=details`}>{r.title}</Link>
          {a.confidence && <span className={`bka-cls-conf is-${a.confidence}`}>{CONF_LABEL[a.confidence]}</span>}</th>
        <td><Labels genres={r.now.genres} tags={r.now.tags} home={r.now.home} shelves={r.now.shelves} extra={r.now.extra} />
          {r.status && RUN_STATUS[r.status] && <p className="bka-cls-flags">{RUN_STATUS[r.status]}</p>}</td>
        <td>{r.error ? <p className="bka-error">{r.error}</p> : <>
          <Proposal p={p} />
          {a.reason && <p className="bka-cls-reason">{a.reason}</p>}
          {p.flags?.length > 0 && <p className="bka-cls-flags">{p.flags.join(' · ')}</p>}
          {a.propose?.length > 0 && <p className="bka-cls-propose">Suggests new terms: {a.propose.map(x => `${x.term} (${x.why})`).join('; ')}</p>}
          {a.dropped?.length > 0 && <p className="bka-cls-dropped">Left out (not on the lists or not allowed here): {a.dropped.join(', ')}</p>}
        </>}
          {onApply && <div className="bka-actions">
            <button type="button" className="bks-btn bks-btn-primary bka-small" disabled={busy || !p.home} onClick={() => onApply(r.id)}>Apply</button>
            <button type="button" className="bks-btn bka-small" disabled={busy} onClick={() => onSkip(r.id)} title="Leave the book unclassified for now">Skip</button>
          </div>}</td>
      </tr>;
    })}</tbody>
  </table>;
}
const RUN_NAME = { backlog: 'The library', review: 'From review', import: 'New books', again: 'Classified again', retag: 'Retag' };
const RUN_STATUS = { applied: 'Applied', review: 'Waiting for you', kept: 'Not applied: its labels were changed by hand', undone: 'Undone', dismissed: 'Skipped', superseded: 'Replaced by a newer answer' };
// A run's answers beside the books' labels before it (2026-12-07, tagging v2 step 4: checking the trial).
function RunAnswers({ runId }) {
  const [rows, setRows] = useState(null), [error, setError] = useState('');
  useEffect(() => { getJson(`/api/admin/bookshelf/classify/runs/${encodeURIComponent(runId)}/answers`).then(d => setRows(d.answers), e => setError(e.message)); }, [runId]);
  if (error) return <p className="bka-error">{error}</p>;
  if (!rows) return <BkLoading />;
  return rows.length ? <AnswerRows rows={rows} /> : <p className="bka-hint">No answers in this run.</p>;
}
const VIEW_LINE = v =>
  [
    v.regional && `${plural(v.regional, 'book')} in Regional Studies`,
    v.youngAdult && `${v.youngAdult} Young Adult`,
    v.children && `${v.children} Children's`,
  ]
    .filter(Boolean)
    .join(' · ');
// Shelves by labels (2026-12-07, tagging v2 step 2; backend/books/shelving.js): the library places each book on the
// shelves its own genres and tags name; this lists the books where that differs from the classifier's answer (a label
// changed since, by hand or by a lookup, or a book labelled but never classified).
const shelfLine = list => (list || []).map(x => x.subject + (x.shelf ? ` › ${x.shelf}` : '')).join(' · ') || '—';
function ShelvingCheck() {
  const [d, setD] = useState(null), [error, setError] = useState('');
  useEffect(() => { getJson('/api/admin/bookshelf/classify/shelving').then(setD, e => setError(e.message)); }, []);
  if (error) return <p className="bka-error">{error}</p>;
  if (!d) return <BkLoading />;
  return <>
    <p className="bka-hint">
      Books stand on the shelves their own genres and tags name. {plural(d.same, 'book')} {d.same === 1 ? 'stands' : 'stand'} where the
      classifier put {d.same === 1 ? 'it' : 'them'}{d.differ.length ? `; ${plural(d.differ.length, 'book')} ${d.differ.length === 1 ? 'differs' : 'differ'}:` : '.'}
    </p>
    {d.differ.length > 0 && <table className="bka-cls-table">
      <thead><tr><th scope="col">Book</th><th scope="col">Classifier</th><th scope="col">By its labels (where it stands)</th></tr></thead>
      <tbody>{d.differ.map(b => <tr key={b.id}>
        <th scope="row"><Link to={`/books/book/${encodeURIComponent(b.id)}?tab=details`}>{b.title}</Link>{b.edited && <span className="bka-cls-conf">Changed by hand</span>}</th>
        <td>{b.classifier ? shelfLine(b.classifier) : 'Not classified'}</td>
        <td>{shelfLine(b.labels)}</td>
      </tr>)}</tbody>
    </table>}
  </>;
}
// The books under one home (and those with it as their second), to check before the pages switch over.
function HomeBooks({ home }) {
  const [rows, setRows] = useState(null), [error, setError] = useState('');
  useEffect(() => { setRows(null); getJson(`/api/admin/bookshelf/classify/home?home=${encodeURIComponent(home)}`).then(d => setRows(d.books), e => setError(e.message)); }, [home]);
  if (error) return <p className="bka-error">{error}</p>;
  if (!rows) return <BkLoading />;
  return (
    <table className="bka-cls-table bka-cls-home-books">
      <thead>
        <tr>
          <th scope="col">Book</th>
          <th scope="col">Shelved</th>
          <th scope="col">Tags and places</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(b => (
          <tr key={b.id}>
            <th scope="row">
              <Link to={`/books/book/${encodeURIComponent(b.id)}?tab=details`}>{b.title}</Link>
              {b.confidence && <span className={`bka-cls-conf is-${b.confidence}`}>{CONF_LABEL[b.confidence]}</span>}
            </th>
            <td>
              {b.also ? (
                <span className="bka-cls-also">
                  Also here · home: {b.home}
                  {b.shelf ? ` › ${b.shelf}` : ''}
                </span>
              ) : (
                <>
                  {b.shelf || b.home}
                  {b.second && (
                    <span className="bka-cls-also">
                      {' '}
                      · also {b.second}
                      {b.secondShelf ? ` › ${b.secondShelf}` : ''}
                    </span>
                  )}
                </>
              )}
            </td>
            <td>
              {[...b.tags, b.period, b.form, ...b.places, b.audience !== 'adult' ? b.audience : null].filter(Boolean).join(', ') || '—'}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ── Audiobooks (2026-12-05; claude/BOOKS_AUDIOBOOKS_PLAN.md stage 1): the audiobook folder, read after each books scan or on a
// click; how many joined an ebook; the ones the scan could not place for sure, each with the book it may belong to. ──
const hrs = s => { if (!s) return ''; const m = Math.round(s / 60), h = Math.floor(m / 60); return h ? `${h} h ${m % 60} min` : `${m} min`; };
// How often a folder is scanned on its own (2026-12-06; backend scanSchedule.js), the choices the comics libraries offer.
const EVERY = [[0, 'Manual'], [3, 'Every 3 h'], [6, 'Every 6 h'], [12, 'Every 12 h'], [24, 'Every 24 h'], [48, 'Every 2 d'], [168, 'Every week']];
export function ScanEvery({ setting, value, label = 'Scan', onSaved = () => {} }) {
  const [v, setV] = useState(Number(value) || 0);
  useEffect(() => setV(Number(value) || 0), [value]);
  return (
    <label className="bka-every">
      {label}
      <select
        value={v}
        title="Auto-scan frequency"
        onChange={async e => {
          const n = Number(e.target.value);
          setV(n);
          try {
            await getJson('/api/admin/bookshelf/settings', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ [setting]: String(n) }),
            });
            onSaved(n);
          } catch {
            setV(Number(value) || 0);
          }
        }}
      >
        {EVERY.map(([h, t]) => (
          <option key={h} value={h}>
            {t}
          </option>
        ))}
      </select>
    </label>
  );
}
export function AudiobooksPanel({ onChanged = () => {} }) {
  const [d, error, load, setError] = usePolled('/api/admin/bookshelf/audio', useCallback(x => x?.scanning, []));
  const [busy, setBusy] = useState(false);
  const act = async fn => { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(e.message); } setBusy(false); load(); onChanged(); };
  if (!d) return error ? <p className="bka-error">{error}</p> : <BkLoading />;
  const last = d.last;
  return (
    <div className="bka-audio">
      <p className="bka-hint">
        Audiobooks are read from <code>{d.root}</code>
        {d.rootFound ? '' : ' (not found: choose the Audiobooks folder in Settings › Folders, then run .\\deploy.ps1)'}. Each joins its book
        as another copy, so a book has Read and Listen; one with no ebook is a book of its own. Nothing in the folder is changed, except
        when you delete an audiobook from its book page. The folder is read after each books scan, and on its own as often as you choose
        below.
      </p>
      <p>
        {plural(d.count, 'audiobook')} in the library{last?.at ? ` · last read ${sqlTime(last.at.replace('T', ' ').slice(0, 19))}` : ''}
        {last && !last.error && !last.skipped ? ` · ${last.attached} with an ebook, ${last.own} on their own` : ''}
        {last?.error ? ` · failed: ${last.error}` : ''}
      </p>
      <div className="bka-actions">
        <button
          type="button"
          className="bks-btn bks-btn-primary"
          disabled={busy || d.scanning || !d.rootFound}
          onClick={() => act(() => post('/api/admin/bookshelf/audio/scan'))}
        >
          {d.scanning ? 'Reading the audiobooks…' : 'Read the audiobook folder'}
        </button>
        <ScanEvery setting="audiobooks_scan_interval_hours" value={d.every} label="Read" onSaved={load} />
      </div>
      {d.review.length > 0 && (
        <>
          <h3 className="bka-sub">To check ({d.review.length})</h3>
          <p className="bka-hint">
            The scan kept these as books of their own, but each may be another copy of a book you have. Attach it to that book, or keep it
            separate.
          </p>
          <ul className="bka-terms">
            {d.review.map(r => (
              <li key={r.copyId}>
                <strong>
                  <Link to={`/books/book/${encodeURIComponent(r.bookId)}?tab=details`}>{r.title}</Link>
                </strong>{' '}
                <small>{[r.author, hrs(r.duration)].filter(Boolean).join(' · ')}</small>
                <span className="bka-actions">
                  <button
                    type="button"
                    className="bks-btn bka-small"
                    disabled={busy}
                    onClick={() =>
                      act(() => post(`/api/admin/bookshelf/audio/${encodeURIComponent(r.copyId)}/attach`, { bookId: r.candidate.id }))
                    }
                  >
                    Attach to “{r.candidate.title}”
                  </button>
                  <button
                    type="button"
                    className="bks-linkbtn"
                    disabled={busy}
                    onClick={() => act(() => post(`/api/admin/bookshelf/audio/${encodeURIComponent(r.copyId)}/dismiss`))}
                  >
                    Keep separate
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {last?.notes?.length > 0 && (
        <details className="bka-audio-notes">
          <summary>Notes from the last read ({last.notes.length})</summary>
          <ul>
            {last.notes.map((n, i) => (
              <li key={i}>
                <code>{n.path}</code> {n.message}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

// ── A suggested term (2026-12-05; user: "a way to accept and add them to the dictionary"): add it to the scheme where it
// belongs, then optionally classify its books again; or dismiss it. ──
// What each choice means, in the words of the Non-fiction and Fiction pages (user 2026-12-05: "we might need to make
// these more obvious"; a topic is the non-fiction tag).
const ADD_LABEL = { subject: 'Subject (non-fiction)', shelf: 'Shelf in a subject (non-fiction)', topic: 'Topic tag in a subject (non-fiction)', tag: 'Tag in one fiction genre', any: 'Tag for any fiction genre' };
const ADD_GROUPS = [['Non-fiction', ['subject', 'shelf', 'topic']], ['Fiction', ['tag', 'any']]];
const ADD_HELP = {
  subject: 'Its own section on the Non-fiction page, like History or Food and Drink. Books live in it. A subject with fewer than 5 books sits on the Other subjects shelf until it grows.',
  shelf: 'A shelf inside one subject, like Military History in History. Each book sits on one shelf of its subject.',
  topic: 'The non-fiction version of a tag: a filter chip inside one subject, like Human Rights. A book can have several topics; it does not move the book.',
  tag: 'A subgenre chip inside one fiction genre, like Space Opera in Science Fiction.',
  any: 'A chip any fiction genre can use, like Time Travel or Coming of Age.',
};
function TermRow({ t, scheme, disabled, ready, act }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ term: t.term, as: 'subject', parent: '', note: '' });
  const parents = f.as === 'shelf' || f.as === 'topic' ? (scheme?.subjects || []).map(x => x.name) : f.as === 'tag' ? (scheme?.fiction || []) : null;
  const ok = f.term.trim() && (!parents || parents.includes(f.parent));
  const add = again => act(async () => {
    await post('/api/admin/bookshelf/classify/terms', { term: f.term, as: f.as, parent: f.parent || null, note: f.note });
    if (again) await post('/api/admin/bookshelf/classify/again', { items: t.items, term: f.term });
  });
  const books = t.books.length ? (
    <>
      {' '}
      ·{' '}
      {t.books.map((b, i) => (
        <React.Fragment key={b.id || i}>
          {i ? ', ' : ''}
          <Link to={`/books/book/${encodeURIComponent(b.id)}?tab=details`}>{b.title}</Link>
        </React.Fragment>
      ))}
      {t.count > t.books.length ? '…' : ''}
    </>
  ) : null;
  return (
    <li>
      <strong>{t.term}</strong> <span className="bka-terms-count">{t.count}</span>
      {!open && (
        <>
          <button type="button" className="bks-btn bka-small" disabled={disabled} onClick={() => setOpen(true)}>
            Add to the scheme…
          </button>
          <button
            type="button"
            className="bks-btn bka-small"
            disabled={disabled || !ready}
            onClick={() => act(() => post('/api/admin/bookshelf/classify/again', { items: t.items, term: t.term }))}
            title="Ask the classifier again for these books (about 1¢ each)"
          >
            Classify again
          </button>
          <button
            type="button"
            className="bks-linkbtn"
            disabled={disabled}
            onClick={() => act(() => post('/api/admin/bookshelf/classify/terms/dismiss', { term: t.term }))}
          >
            Dismiss
          </button>
        </>
      )}
      <small>
        {t.why}
        {books}
      </small>
      {open && (
        <form
          className="bka-term-form"
          onSubmit={e => {
            e.preventDefault();
            if (ok) add(false);
          }}
        >
          <label>
            <span>Name</span>
            <input value={f.term} maxLength={40} onChange={e => setF({ ...f, term: e.target.value })} />
          </label>
          <label>
            <span>Add it as</span>
            <select value={f.as} onChange={e => setF({ ...f, as: e.target.value, parent: '' })}>
              {ADD_GROUPS.map(([g, ks]) => (
                <optgroup key={g} label={g}>
                  {ks.map(k => (
                    <option key={k} value={k}>
                      {ADD_LABEL[k]}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          {parents && (
            <label>
              <span>{f.as === 'tag' ? 'In the genre' : 'In the subject'}</span>
              <select value={f.parent} onChange={e => setF({ ...f, parent: e.target.value })}>
                <option value="">Choose…</option>
                {parents.map(p => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p className="bka-hint bka-term-help">{ADD_HELP[f.as]}</p>
          <label className="bka-term-note">
            <span>
              Note for the classifier <small>(what belongs there; optional)</small>
            </span>
            <input
              value={f.note}
              maxLength={160}
              placeholder="e.g. Living with, caring for and training animals"
              onChange={e => setF({ ...f, note: e.target.value })}
            />
          </label>
          <span className="bka-actions">
            <button type="submit" className="bks-btn bks-btn-primary" disabled={disabled || !ok}>
              Add
            </button>
            <button
              type="button"
              className="bks-btn"
              disabled={disabled || !ok || !ready}
              onClick={() => add(true)}
              title={`Add it, then ask the classifier again for ${t.count} book${t.count === 1 ? '' : 's'} or series (about 1¢ each)`}
            >
              Add and classify its books again
            </button>
            <button type="button" className="bks-btn" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </span>
        </form>
      )}
    </li>
  );
}

// ── The Catalog (cutover step 4, 2026-12-02): one place for the scheme and the classifier ──
// New books are classified once each after a scan (the switch); the rest of the library on a click; By home to check it;
// the answers that wait for an admin; the terms the classifier suggested (an admin adds or dismisses them, 2026-12-05); runs with Undo; and the
// lists themselves, read-only. (The 30-book trial that chose Sonnet was retired here.)
// The retag (tagging v2 step 5, 2026-12-08): every book asked again with the shelves it has, on a click and a confirm;
// a stopped retag continues; once done, it can begin again.
function RetagLine({ retag, model, disabled, confirm, setConfirm, start }) {
  const begun = !!retag.since, left = begun ? retag.left : retag.items, fresh = begun && retag.left === 0;
  const label = fresh ? 'Retag again' : begun && retag.left < retag.items ? `Continue the retag (${retag.left} left)` : 'Retag the library';
  return (
    <div className="bka-retag">
      <h3 className="bka-sub">Retag the library</h3>
      <p className="bka-hint">
        Asks the classifier again about {plural(retag.items, 'book or series', 'books or series')} ({plural(retag.books, 'book')}; not the ones changed by
        hand or placed by an admin), telling it the shelves each has now. Every book gets fresh additional tags; shelves change only where
        the classifier finds them wrong. Unsure answers wait for you. The whole run can be undone from Recent runs.
        {fresh ? ' The last retag is finished.' : ''}
      </p>
      {confirm ? (
        <div className="bka-actions">
          <span>Ask about {plural(fresh ? retag.items : left, 'book or series', 'books or series')}{model ? ` with ${model}` : ''}: {estimate(fresh ? retag.items : left, retag.estimate / Math.max(1, left || retag.items))}?</span>
          <button type="button" className="bks-btn bks-btn-primary" disabled={disabled} onClick={() => { setConfirm(false); start(fresh); }}>Start</button>
          <button type="button" className="bks-btn" onClick={() => setConfirm(false)}>Cancel</button>
        </div>
      ) : (
        <div className="bka-actions">
          <button type="button" className="bks-btn" disabled={disabled} onClick={() => setConfirm(true)}>{label}</button>
        </div>
      )}
    </div>
  );
}
export function CatalogPanel() {
  const [d, error, load, setError] = usePolled('/api/admin/bookshelf/classify', useCallback(x => x?.job?.running, []));
  const [busy, setBusy] = useState(false), [home, setHome] = useState(null), [confirmUndo, setConfirmUndo] = useState(null), [shown, setShown] = useState(null);
  const [confirmRetag, setConfirmRetag] = useState(false);
  const act = async fn => { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(e.message); } setBusy(false); load(); };
  if (!d) return error ? <p className="bka-error">{error}</p> : <BkLoading />;
  const running = d.job?.running, s = d.summary;
  const per = d.backlog.estimate / Math.max(1, d.backlog.items);
  const homes = kind => s.homes.filter(h => h.kind === kind);
  const job = d.job;
  return (
    <div className="bka-classifier">
      <p className="bka-hint">
        The classifier reads each book's description, its Library of Congress call number when it has one, and the book sites' subjects (as
        hints only), and answers from the Omnibus scheme: a novel gets <strong>a genre</strong>, a second genre only when it earns its
        place, and up to three sub-genres; a non-fiction book gets <strong>a subject and up to three of its shelves</strong>, a second
        subject only when it earns its place, and its main place (Regional Studies). Every book also gets <strong>additional
        tags</strong> (themes, settings, kinds of story) for finding similar books; they never shelve it. Young-adult and children's
        books get a second copy in their own view. A series is decided once for all its books.
      </p>
      <p className="bka-hint">
        <strong>Sure and likely answers are applied</strong> and become the books' genres and tags; unsure answers and conflicts (a call
        number that disagrees, fiction against non-fiction) wait below. Books whose genres or tags you changed by hand are never classified.
        Every run can be undone. Change one book on its page (Details › Shelved in).
      </p>
      <NoKey ready={d.ready} task="Book Classifier" />
      <div className="bka-switches">
        <label className="bka-switch">
          <input
            type="checkbox"
            checked={d.auto}
            disabled={busy}
            onChange={e =>
              act(() =>
                getJson('/api/admin/bookshelf/settings', {
                  method: 'PUT',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ books_auto_classify: e.target.checked ? '1' : '0' }),
                })
              )
            }
          />
          <span className="bka-switch-ui" aria-hidden="true" />
          <span>
            <strong>Classify each new book once</strong>
            <small>
              After a scan finds new books, each is looked up, reviewed by the enricher, then classified once. A new book in a series
              already classified takes the series' answer, with no AI call. While this is on, the enricher leaves genres and tags to the
              classifier.
            </small>
          </span>
        </label>
      </div>

      <h3 className="bka-sub">The library</h3>
      <p>
        {plural(s.classified, 'book')} of {s.total.toLocaleString()} classified
        {s.locked ? ` · ${plural(s.locked, 'book')} changed by hand (left as they are)` : ''}
        {d.review.length ? ` · ${plural(d.review.length, 'answer')} waiting for you` : ''}.
      </p>
      {d.backlog.items > 0 && (
        <p className="bka-hint">
          Not classified yet: {plural(d.backlog.items, 'book or series', 'books or series')} ({plural(d.backlog.books, 'book')}).{' '}
          {d.model ? `Model: ${d.model} · ${estimate(d.backlog.items, per)}.` : ''}
        </p>
      )}
      <div className="bka-actions">
        <button
          type="button"
          className="bks-btn bks-btn-primary"
          disabled={busy || running || !d.ready || !d.backlog.items}
          onClick={() => act(() => post('/api/admin/bookshelf/classify/backlog'))}
        >
          {s.classified ? 'Classify the rest' : 'Classify the library'}
        </button>
        {running && (
          <button type="button" className="bks-btn" onClick={() => act(() => post('/api/admin/bookshelf/classify/stop'))}>
            Stop
          </button>
        )}
      </div>
      {d.retag && d.retag.items > 0 && <RetagLine retag={d.retag} model={d.model} disabled={busy || running || !d.ready}
        confirm={confirmRetag} setConfirm={setConfirmRetag} start={fresh => act(() => post('/api/admin/bookshelf/classify/retag', { fresh }))} />}
      {job && (
        <p className="bka-job" role="status">
          {running ? `Classifying… ${job.done} of ${job.total}${job.current ? ` · ${job.current}` : ''}` : 'Last run'}: applied{' '}
          {plural(job.applied, 'book')}, {job.review} for review{job.skipped ? `, ${job.skipped} left as changed by hand` : ''}
          {job.failed ? `, ${job.failed} failed` : ''}
          {job.reused ? ` (${job.reused} answers kept from before)` : ''} · {fmtCost(job.cost)}
        </p>
      )}
      {job?.errors?.length > 0 && (
        <details>
          <summary>Problems</summary>
          <ul>
            {job.errors.map(e => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </details>
      )}
      {error && (
        <p className="bka-error" role="alert">
          {error}
        </p>
      )}

      {s.classified > 0 && (
        <>
          <h3 className="bka-sub">By home</h3>
          {['fiction', 'nonfiction'].map(
            k =>
              homes(k).length > 0 && (
                <div key={k} className="bka-cls-homes">
                  <h4>{k === 'fiction' ? 'Fiction' : 'Non-fiction'}</h4>
                  <div className="bka-chips">
                    {homes(k).map(h => (
                      <button
                        key={h.home}
                        type="button"
                        className={`bka-chip${home === h.home ? ' is-on' : ''}`}
                        aria-pressed={home === h.home}
                        onClick={() => setHome(home === h.home ? null : h.home)}
                      >
                        {h.home}{' '}
                        <strong>
                          {h.n}
                          {h.also ? ` +${h.also} also` : ''}
                        </strong>
                      </button>
                    ))}
                  </div>
                </div>
              )
          )}
          {VIEW_LINE(s.views) && <p className="bka-hint">Second copies: {VIEW_LINE(s.views)}.</p>}
          {home && <HomeBooks home={home} />}
          <h3 className="bka-sub">Shelves by labels</h3>
          <ShelvingCheck />
        </>
      )}

      {d.review.length > 0 && (
        <>
          <h3 className="bka-sub" id="bka-catalog-review">
            Waiting for you ({d.review.length})
          </h3>
          <p className="bka-hint">
            Apply the answer as it stands (it also settles fiction or non-fiction), or skip it to leave the book unclassified. To change an
            answer, apply or skip it, then use the book page (Details › Shelved in).
          </p>
          <AnswerRows
            rows={d.review}
            busy={busy || running}
            onApply={id => act(() => post(`/api/admin/bookshelf/classify/review/${id}/apply`))}
            onSkip={id => act(() => post(`/api/admin/bookshelf/classify/review/${id}/dismiss`))}
          />
        </>
      )}

      {(d.terms?.length > 0 || d.added?.length > 0) && (
        <>
          <h3 className="bka-sub">Suggested terms ({d.terms.length})</h3>
          <p className="bka-hint">
            Terms the classifier missed on the lists, with how many books or series asked for one. <strong>Add to the scheme</strong> places
            a term: a new non-fiction subject, a shelf or a topic in a subject, or a fiction tag. A short note tells the classifier what
            belongs there. Then <em>Classify again</em> asks about the books that wanted it (about 1¢ each); nothing is asked until you
            click. Dismiss hides a term you don't want.
          </p>
          <ul className="bka-terms">
            {d.terms.map(t => (
              <TermRow key={t.term} t={t} scheme={d.scheme} disabled={busy || running} ready={d.ready} act={act} />
            ))}
          </ul>
          {d.added?.length > 0 && (
            <>
              <p className="bka-hint" style={{ marginTop: 14 }}>
                Added from the suggestions:
              </p>
              <ul className="bka-terms bka-added">
                {d.added.map(a => (
                  <li key={a.term}>
                    <strong>{a.term}</strong>{' '}
                    <small>
                      {ADD_LABEL[a.as]}
                      {a.parent ? ` in ${a.parent}` : ''}
                      {a.note ? ` · ${a.note}` : ''}
                    </small>
                    {a.count > 0 && (
                      <button
                        type="button"
                        className="bks-btn bka-small"
                        disabled={busy || running || !d.ready}
                        onClick={() => act(() => post('/api/admin/bookshelf/classify/again', { items: a.items, term: a.term }))}
                        title="Ask the classifier again for the books that suggested it (about 1¢ each)"
                      >
                        Classify its {plural(a.count, 'book')} again
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}

      <h3 className="bka-sub">Dry runs</h3>
      <ClassifierDryRuns classifierRuns={d.runs} classifierBusy={!!running} />

      {d.runs.length > 0 && (
        <>
          <h3 className="bka-sub">Recent runs</h3>
          <ul className="bka-runs">
            {d.runs.map(r => (
              <li key={r.id}>
                <span>
                  {sqlTime(r.started_at)} · {RUN_NAME[r.kind] || r.kind} · applied {plural(r.applied, 'book')}
                  {r.review ? `, ${r.review} for review` : ''}
                  {r.failed ? `, ${r.failed} failed` : ''} · {fmtCost(r.cost)}
                  {r.model ? ` · ${r.model}` : ''}
                  {r.undone_at ? ' · undone' : ''}
                </span>
                {!r.undone_at &&
                  r.applied > 0 &&
                  r.finished_at &&
                  (confirmUndo === r.id ? (
                    <span className="bka-actions">
                      <button
                        type="button"
                        className="bks-btn bks-btn-primary"
                        disabled={busy || running}
                        onClick={() =>
                          act(async () => {
                            await post(`/api/admin/bookshelf/classify/runs/${r.id}/undo`);
                            setConfirmUndo(null);
                          })
                        }
                      >
                        Yes, undo {plural(r.applied, 'book')}
                      </button>
                      <button type="button" className="bks-btn" onClick={() => setConfirmUndo(null)}>
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button type="button" className="bks-btn bka-small" disabled={running} onClick={() => setConfirmUndo(r.id)}>
                      Undo
                    </button>
                  ))}
                {r.finished_at && r.items > 0 && (
                  <button type="button" className="bks-btn bka-small" aria-expanded={shown === r.id} onClick={() => setShown(shown === r.id ? null : r.id)}>
                    {shown === r.id ? 'Hide answers' : 'Answers'}
                  </button>
                )}
                {shown === r.id && <div className="bka-run-answers"><RunAnswers runId={r.id} /></div>}
              </li>
            ))}
          </ul>
        </>
      )}

      <h3 className="bka-sub">The scheme</h3>
      <GenresPanel defaultShow={false} />
    </div>
  );
}
