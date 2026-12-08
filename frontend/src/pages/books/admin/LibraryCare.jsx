import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AiInfo, fmtCost } from '../../../components/AiInfo';
import { BkLoading } from '../ui';
import { BookCover } from '../BookCard';
import { getJson, sqlTime } from '../booksApi';
import { FolderPicker } from '../../../components/FolderPicker';
import { post, plural, estimate, usePolled, NoKey } from './careShared';

// Library care panels for the Books "Manage library" page (2026-11-26; user: bring the comics Library groups
// over for books). Each is one group's body; a closed group renders nothing, so it asks the server nothing.
//   EnricherPanel        the book enricher (AI): automatic once per new book, the backlog when an admin starts it
//   WithoutDetailsPanel  books never looked up or missing a description, cover, genres or author
//   DuplicatesPanel      the same book in more than one record
// The Catalog (the classifier, the scheme) is in Catalog.jsx (2026-12-08).

const RUN_KIND = { enrich: 'Enricher', genres: 'Genres retag' };
// Tag groups as the lists show them (2026-12-01b: periods, for any book).
const REASON = { import: 'new books', backlog: 'backlog', manual: 'one book', accepted: 'accepted' };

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
