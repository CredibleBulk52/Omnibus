import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import AdminGroup, { useOpenGroups } from '../../../components/AdminGroup';
import { ConnectionsSection, UsersSection, AccessControlSection, OIDCSection, RestartSection, LogsSection, SettingsStyles } from '../../SettingsPage';
import BackupsSection from '../../BackupsSection';
import AiModelsSettings from '../../AiModelsSettings';
import { BkTitle, BkBack, BkLoading, BkError, BkEmpty } from '../ui';
import { BookCover } from '../BookCard';
import { getJson, sqlTime } from '../booksApi';
import { AiInfo } from '../../../components/AiInfo';
import { EnricherPanel, GenresPanel, WithoutDetailsPanel, DuplicatesPanel } from './LibraryCare';
import './booksAdmin.css';

// Books admin pages (2026-11-26; design doc "Metadata standard"):
//   /books/admin           Library: groups like the comics Library page (2026-11-26): books folder & scanning, metadata
//                          checks with the book enricher (AI), writing, genres, books without details, duplicate copies
//   /books/admin/review    Metadata review: books no source matched for sure, with their candidates
//   /books/settings        the shared settings (Connections, AI, People, Backups, System) in the Books look
// A book's own metadata page (lookup lab, edit, write) is BookMetadata.jsx.

const CHANGE_TEXT = { title: 'Title', subtitle: 'Subtitle', authors: 'Authors', series: 'Series', seriesIndex: 'Series number', firstPublished: 'First published', year: 'Year',
  publisher: 'Publisher', language: 'Language', pages: 'Pages', isbn: 'ISBN' };
const showVal = v => (Array.isArray(v) ? v.join(', ') : v == null || v === '' ? '—' : String(v));
const post = (url, body, method = 'POST') => getJson(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
const STATUS = { new: 'Not looked up', matched: 'Matched', settled: 'Settled', edited: 'Edited by hand', review: 'Waiting for review', none: 'No match found' };

function Switch({ label, hint, checked, onChange }) {
  return (
    <label className="bka-switch">
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
      <span className="bka-switch-ui" aria-hidden="true" />
      <span><strong>{label}</strong>{hint && <small>{hint}</small>}</span>
    </label>
  );
}

export function BooksLibraryAdmin() {
  const [s, setS] = useState(null);
  const [counts, setCounts] = useState(null);
  const [scan, setScan] = useState(null);
  const [job, setJob] = useState(null);
  const [pipe, setPipe] = useState(null);   // the code backfill: what is due, the overnight switch, the last run
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState(null);
  const [path, setPath] = useState('');
  const [opts, setOpts] = useState({ lookup: true, write: false });   // writing to the files only when asked
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetNote, setResetNote] = useState(null);
  // Groups like the comics Library page (2026-11-26): Metadata checks open first.
  const [open, toggle] = useOpenGroups(['metadata']);
  const load = useCallback(async () => {
    try {
      const [st, rv, sc, jb] = await Promise.all([getJson('/api/admin/bookshelf/settings'), getJson('/api/admin/bookshelf/review'), getJson('/api/admin/bookshelf/scan'), getJson('/api/admin/bookshelf/metadata/job')]);
      setS(st); setPath(st.books_path || ''); setCounts(rv.counts); setScan(sc); setJob(jb.job); setPipe(jb); setError(null);
    } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); document.title = 'Library · Books admin · Omnibus'; }, [load]);
  // Poll while a scan or a run is going.
  useEffect(() => {
    if (!scan?.running && !job?.running) return undefined;
    const t = setInterval(load, 1500);
    return () => clearInterval(t);
  }, [scan?.running, job?.running, load]);
  const set = async (k, v) => { setS(x => ({ ...x, [k]: v })); try { await post('/api/admin/bookshelf/settings', { [k]: v }, 'PUT'); } catch (e) { setError(e.message); } };
  const flag = (k, def) => (s?.[k] == null || s[k] === '' ? def : s[k] === '1' || s[k] === 'true');
  const resetAll = async () => {
    setResetting(true);
    try { const r = await post('/api/admin/bookshelf/metadata/reset', {}); setResetNote(`Reset ${r.reset} book${r.reset === 1 ? '' : 's'} to their files, and read their files again.`); setConfirmReset(false); load(); }
    catch (e) { setError(e.message); }
    finally { setResetting(false); }
  };
  const run = async limit => { try { await post('/api/admin/bookshelf/metadata/run', { ...opts, limit }); setTimeout(load, 300); } catch (e) { setError(e.message); } };

  if (error && !s) return <div className="bks-wrap"><BkError onRetry={load}>{error}</BkError></div>;
  if (!s) return <div className="bks-wrap"><BkLoading /></div>;
  const total = Object.values(counts || {}).reduce((a, b) => a + b, 0);
  const looked = ['settled', 'matched', 'review', 'none'].reduce((n, k) => n + (counts?.[k] || 0), 0);
  const group = (id, title, sub, children, status = null) => (
    <AdminGroup id={id} title={title} sub={sub} open={open.has(id)} onToggle={toggle} actions={status && <span className="bka-group-status">{status}</span>}>{children}</AdminGroup>
  );
  return (
    <div className="bks-wrap bka-page bks-shared bka-library">
      <BkTitle eyebrow="Library care" title="Library" icon="library" note="The books folder, metadata checks and the book enricher, genres, gaps and duplicates." />
      {error && <p className="bka-error" role="alert">{error}</p>}
      <div className="admin-groups">
        {group('folder', 'Books folder & scanning', 'Where the books are, scanning, and the scan report', (
          <div className="bka-group-body">
            <label className="bka-field"><span>Folder inside the container</span>
              <input value={path} onChange={e => setPath(e.target.value)} placeholder={s.root} />
            </label>
            <p className="bka-hint">Now reading <code>{s.root}</code>. Leave empty to use the BOOKS_PATH set for the container.</p>
            <div className="bka-actions">
              <button type="button" className="bks-btn" onClick={() => set('books_path', path.trim())} disabled={path.trim() === (s.books_path || '')}>Save folder</button>
              <button type="button" className="bks-btn bks-btn-primary" disabled={scan?.running} onClick={async () => { await post('/api/admin/bookshelf/scan'); load(); }}>{scan?.running ? 'Scanning…' : 'Scan now'}</button>
            </div>
            {scan?.run && <p className="bka-hint">Last scan {sqlTime(scan.run.finishedAt || scan.run.startedAt)}{scan.run.stats ? `: ${scan.run.stats.books} books, ${scan.run.stats.files} files` : ''}{scan.run.error ? ` — failed: ${scan.run.error}` : ''}. <Link to="/books/report">Scan report</Link></p>}
          </div>
        ), scan?.running ? 'Scanning…' : `${total.toLocaleString()} books`)}

        {group('metadata', 'Metadata checks', 'Lookups, the book enricher (AI), books waiting for review, and starting over', (
          <div className="bka-group-body">
            <ul className="bka-counts">
              {Object.entries(STATUS).filter(([k]) => counts?.[k]).map(([k, label]) => (
                <li key={k} className={`bka-count bka-count-${k}`}><strong>{counts[k]}</strong><span>{label}</span></li>
              ))}
            </ul>
            <p className="bka-hint">{total} books. {counts?.review || counts?.none ? <Link to="/books/admin/review">Open the review list</Link> : 'Nothing waits for review.'}{' '}
              Sources: Open Library (no key){s.keys.hardcover ? ', Hardcover' : ''}{s.keys.google ? ', Google Books (your key)' : ', Google Books (no key, low quota)'}.
              {!s.keys.hardcover && <> Hardcover is not set up: series come only from the files.</>} <Link to="/books/settings?group=connections">Keys and tests</Link></p>

            <h3 className="bka-sub">1. Lookups (code, no AI)</h3>
            <p className="bka-hint">Open Library, Hardcover and Google Books are asked for each book; a sure match is applied and the book is settled, the rest wait for review.
              New books are looked up after each scan. The rest of the library is looked up overnight, or now with the buttons below. Books with no match, or waiting for review, are asked again after {pipe?.due?.recheckDays || 30} days.</p>
            {pipe?.due && (
              <p className="bka-hint"><strong>{(pipe.due.never + pipe.due.recheck).toLocaleString()}</strong> to look up
                {pipe.due.never + pipe.due.recheck ? ` (${pipe.due.never.toLocaleString()} never looked up${pipe.due.recheck ? `, ${pipe.due.recheck.toLocaleString()} unmatched and due again` : ''})` : ''}.
                {pipe.last && <> Last run ({pipe.last.reason === 'nightly' ? 'overnight' : 'started here'}, {new Date(pipe.last.at).toLocaleString()}): looked up {pipe.last.looked}, applied {pipe.last.applied}, to review {pipe.last.review}, no match {pipe.last.none}{pipe.last.stoppedEarly ? '; stopped at 06:00, goes on tonight' : ''}.</>}</p>
            )}
            <div className="bka-switches">
              <Switch label={`Look up overnight (${String(pipe?.window?.from ?? 1).padStart(2, '0')}:00–${String(pipe?.window?.until ?? 6).padStart(2, '0')}:00)`}
                hint="Once a night, like the comic sweeper; stops at the end of the window and goes on the next night. Writing to the files follows the Writing switch below."
                checked={pipe?.nightly !== false} onChange={async v => { await set('books_lookup_nightly', v ? '1' : '0'); load(); }} />
              <Switch label="Also write settled books that changed (buttons below)" checked={opts.write} onChange={v => setOpts(o => ({ ...o, write: v }))} />
            </div>
            <div className="bka-actions">
              <button type="button" className="bks-btn" disabled={job?.running} onClick={() => run(1)}>Try one book</button>
              <button type="button" className="bks-btn bks-btn-primary" disabled={job?.running || !(pipe?.due?.never + pipe?.due?.recheck)} onClick={() => run(0)}>Look up now</button>
              {job?.running && <button type="button" className="bks-btn" onClick={() => post('/api/admin/bookshelf/metadata/job/stop').then(load)}>Stop</button>}
            </div>
            {job && (
              <div className="bka-job" role="status">
                {job.running && <progress max={job.total || 1} value={job.done} />}
                <p>{job.running ? `${job.reason === 'nightly' ? 'Overnight: ' : job.reason === 'scan' ? 'New books: ' : ''}${job.current || '…'} (${job.done} of ${job.total})` : `Last run ${new Date(job.finishedAt || job.startedAt).toLocaleString()}${job.reason === 'scan' ? ' (new books after a scan)' : job.reason === 'nightly' ? ' (overnight)' : ''}`}:
                  {' '}looked up {job.looked}, matched and applied {job.applied}, to review {job.review}, no match {job.none}{job.unavailable ? `, sources unreachable ${job.unavailable}` : ''}{job.enriched ? `, enriched ${job.enriched.applied} (suggested ${job.enriched.suggested})` : ''}, written {job.written}{job.errors.length ? `, ${job.errors.length} problem${job.errors.length === 1 ? '' : 's'}` : ''}.</p>
                {job.errors.length > 0 && <details><summary>Problems</summary><ul>{job.errors.map(e => <li key={e}>{e}</li>)}</ul></details>}
              </div>
            )}

            <h3 className="bka-sub">2. Review with the AI (the book enricher)</h3>
            <p className="bka-hint">Best after the lookups: a book looked up in the last fortnight is reviewed from the records saved then, with no new requests.</p>
            <EnricherPanel onChanged={load} />

            <h3 className="bka-sub">Start over</h3>
            <div className="bka-reset">
              <p className="bka-hint">{looked} book{looked === 1 ? '' : 's'} looked up so far{counts?.edited ? `; ${counts.edited} edited by hand are kept` : ''}. Resetting returns them to their files so they can be looked up again. Files on disk are not changed.</p>
              {!confirmReset ? (
                <button type="button" className="bks-btn" disabled={job?.running || resetting || !looked} onClick={() => { setConfirmReset(true); setResetNote(null); }}>Reset looked-up books</button>
              ) : (
                <div className="bka-actions">
                  <button type="button" className="bks-btn bks-btn-primary" disabled={resetting} onClick={resetAll}>{resetting ? 'Resetting and reading the files again…' : `Yes, reset ${looked} book${looked === 1 ? '' : 's'}`}</button>
                  <button type="button" className="bks-btn" disabled={resetting} onClick={() => setConfirmReset(false)}>Cancel</button>
                </div>
              )}
              {resetNote && <p className="bka-hint" role="status">{resetNote}</p>}
            </div>
          </div>
        ), counts?.review ? `${counts.review} to review` : null)}

        {group('writing', 'Writing metadata', 'metadata.opf beside each book, and inside EPUB and PDF files', (
          <div className="bka-group-body">
            <p className="bka-hint">A book is written once it is settled: a sure match, a pick from the review list, or an edit. Writing puts the standard record in metadata.opf beside the book{flag('books_embed_epub', true) || flag('books_embed_pdf', true) ? ' and inside the book file' : ''}. Each book's metadata page shows exactly what will change before you write it.</p>
            {pipe?.due && (
              <div className="bka-actions">
                <button type="button" className="bks-btn bks-btn-primary" disabled={job?.running || !pipe.due.write}
                  onClick={async () => { try { await post('/api/admin/bookshelf/metadata/run', { lookup: false, write: true }); setTimeout(load, 300); } catch (e) { setError(e.message); } }}>
                  {job?.running && job.writing ? `Writing… ${job.written} of ${pipe.due.write + job.written}` : pipe.due.write ? `Write ${pipe.due.write.toLocaleString()} changed book${pipe.due.write === 1 ? '' : 's'} now` : 'Every settled book is written'}
                </button>
              </div>
            )}
            <div className="bka-switches">
              <Switch label="Look up new books after each scan" hint="Only the books the scan found new; then the book enricher reviews each once. The rest of the library is looked up overnight." checked={flag('books_auto_lookup', true)} onChange={v => set('books_auto_lookup', v ? '1' : '0')} />
              <Switch label="Write settled books automatically" hint="After each scan, after the overnight lookups, and after an AI review run: every book whose record changed since it was last written." checked={flag('books_auto_write', false)} onChange={v => set('books_auto_write', v ? '1' : '0')} />
              <Switch label="Write inside EPUB files" hint="Rewrites the EPUB's own metadata. Protected (DRM) files are skipped." checked={flag('books_embed_epub', true)} onChange={v => set('books_embed_epub', v ? '1' : '0')} />
              <Switch label="Write inside PDF files" hint="Title, author, subject, keywords and ISBN. Encrypted PDFs are skipped." checked={flag('books_embed_pdf', true)} onChange={v => set('books_embed_pdf', v ? '1' : '0')} />
              <Switch label="Delete old Calibre and Audiobookshelf files" hint="metadata.json and an old metadata.opf describing the book, once the new one is written and reads back. Cannot be undone." checked={flag('books_delete_old_sidecars', true)} onChange={v => set('books_delete_old_sidecars', v ? '1' : '0')} />
            </div>
          </div>
        ))}

        {group('genres', 'Genres', 'The genre list, and retagging books with it (AI)', <div className="bka-group-body"><GenresPanel /></div>)}
        {group('details', 'Books without details', 'Books never looked up, or missing a description, cover, genres or author', <div className="bka-group-body"><WithoutDetailsPanel /></div>)}
        {group('duplicates', 'Duplicate copies', 'The same book under more than one record', <div className="bka-group-body"><DuplicatesPanel /></div>)}
      </div>
      <SettingsStyles />
    </div>
  );
}

export function BooksReviewPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const load = useCallback(() => getJson('/api/admin/bookshelf/review').then(setData, e => setError(e.message)), []);
  useEffect(() => { load(); document.title = 'Metadata review · Books admin · Omnibus'; }, [load]);
  const pick = async (book, c) => {
    setBusy(`${book.id}:${c.source}:${c.sourceId}`);
    try { await post(`/api/admin/bookshelf/books/${book.id}/pick`, { source: c.source, sourceId: c.sourceId }); await load(); } catch (e) { setError(e.message); }
    setBusy(null);
  };
  // A suggestion from the book enricher: accept one part (the record it picked, the title it read, a series) or dismiss it.
  const answer = async (a, part, what) => {
    setBusy(`ai:${a.id}:${part || 'all'}`);
    try { await post(`/api/admin/bookshelf/ai/answers/${a.id}/${what}`, part ? { part } : {}); await load(); } catch (e) { setError(e.message); }
    setBusy(null);
  };
  if (error && !data) return <div className="bks-wrap"><BkError onRetry={load}>{error}</BkError></div>;
  if (!data) return <div className="bks-wrap"><BkLoading /></div>;
  const sugs = data.ai || [];
  const part = (a, key, text) => (
    <li key={key} className="bka-sug-part">
      <span>{text}</span>
      <span className="bka-actions">
        <button type="button" className="bks-btn bka-small" disabled={!!busy} onClick={() => answer(a, key, 'accept')}>{busy === `ai:${a.id}:${key}` ? 'Applying…' : 'Accept'}</button>
        <button type="button" className="bks-btn bka-small" disabled={!!busy} onClick={() => answer(a, key, 'dismiss')}>Dismiss</button>
      </span>
    </li>
  );
  return (
    <div className="bks-wrap bka-page">
      <BkTitle back={<BkBack to="/books/admin" label="Manage library" />} eyebrow="Library care" title="Metadata review" icon="review" note="Books no source matched for sure, and the Book Enricher's suggestions. Pick the right edition, or open the book to search again or edit it." />
      {error && <p className="bka-error" role="alert">{error}</p>}
      {sugs.length > 0 && (
        <section className="bka-sugs">
          <h2 className="bka-sub">Suggestions from the Book Enricher</h2>
          <ol className="bka-review">
            {sugs.map(a => (
              <li key={a.id} className="bka-review-book">
                <header>
                  <Link to={`/books/book/${a.bookId}/metadata`} className="bka-review-title">{a.title}</Link>
                  <span className="bks-muted">{a.authors.join(', ') || 'no author'} · {a.model || 'AI'} · {sqlTime(a.at)}<AiInfo job={a.jobId} /></span>
                </header>
                <ul className="bka-sug-parts">
                  {a.suggestion?.pick && part(a, 'pick', `Probably the ${SOURCE[a.suggestion.pick.source] || a.suggestion.pick.source} record "${a.suggestion.pick.title}"${a.suggestion.pick.authors?.length ? ` by ${a.suggestion.pick.authors.join(', ')}` : ''}${a.suggestion.pick.reason ? `: ${a.suggestion.pick.reason}` : ''}`)}
                  {a.suggestion?.identity && part(a, 'identity', `Title from its pages: "${a.suggestion.identity.title}${a.suggestion.identity.subtitle ? `: ${a.suggestion.identity.subtitle}` : ''}"${a.suggestion.identity.authors?.length ? ` by ${a.suggestion.identity.authors.join(', ')}` : ''}`)}
                  {Object.entries(a.suggestion?.changes || {}).map(([f, v]) => part(a, `change:${f}`, `${CHANGE_TEXT[f] || f}: ${showVal(v.was)} → ${showVal(v.value)}${v.evidence?.length ? ` (backed by ${v.evidence.join(', ')})` : ''}${v.reason ? `: ${v.reason}` : ''}`))}
                  {(a.suggestion?.tags || []).map(t => part(a, `tag:${t.name}`, `New tag "${t.name}"${t.genre ? ` under ${t.genre}` : ''}: accepting adds it to the tag list (Manage library › Genres) and to this book`))}
                </ul>
              </li>
            ))}
          </ol>
        </section>
      )}
      {!data.books.length && !sugs.length && <BkEmpty title="Nothing to review">Books appear here when a lookup finds possible matches but none it is sure of.</BkEmpty>}
      <ol className="bka-review">
        {data.books.map(b => (
          <li key={b.id} className="bka-review-book">
            <header>
              <Link to={`/books/book/${b.id}/metadata`} className="bka-review-title">{b.title}</Link>
              <span className="bks-muted">{b.authors.join(', ') || 'no author'} · {STATUS[b.metadata_status]}{b.junk_title ? ' · the title says nothing; search by ISBN or edit it' : ''}</span>
            </header>
            {b.candidates.length > 0 ? (
              <ul className="bka-cands">
                {b.candidates.map(c => (
                  <li key={`${c.source}:${c.sourceId}`} className="bka-cand">
                    <span className="bka-cand-cover">{c.coverUrl ? <img src={c.coverUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <BookCover book={{ id: 'x', title: c.title, hasCover: false, authors: c.authors }} />}</span>
                    <span className="bka-cand-text">
                      <strong>{c.title}{c.subtitle ? `: ${c.subtitle}` : ''}</strong>
                      <span>{(c.authors || []).map(a => a.name).join(', ')}{c.firstPublished ? ` · ${String(c.firstPublished).slice(0, 4)}` : ''}{c.series?.[0] ? ` · ${c.series[0].name}${c.series[0].position ? ` #${c.series[0].position}` : ''}` : ''}</span>
                      <span className="bka-src">{SOURCE[c.source]} · {Math.round((c.score ?? 0) * 100)}% {c.url && <a href={c.url} target="_blank" rel="noreferrer">view</a>}</span>
                    </span>
                    <button type="button" className="bks-btn" disabled={!!busy} onClick={() => pick(b, c)}>{busy === `${b.id}:${c.source}:${c.sourceId}` ? 'Applying…' : 'Use this'}</button>
                  </li>
                ))}
              </ul>
            ) : <p className="bks-muted">No candidates. <Link to={`/books/book/${b.id}/metadata`}>Search or edit</Link></p>}
          </li>
        ))}
      </ol>
    </div>
  );
}
export const SOURCE = { hardcover: 'Hardcover', openlibrary: 'Open Library', google: 'Google Books', file: 'Files', edit: 'Edited', review: 'Review pick', lookup: 'Lookup', assistant: 'Assistant', web: 'Web' };

// The settings both sides share, in the Books look (user, 2026-11-26). The sections are the comics ones; only
// their colours and type change (booksAdmin.css .bks-shared).
export function BooksSettingsPage() {
  const [open, toggle] = useOpenGroups([]);
  useEffect(() => { document.title = 'Settings · Books · Omnibus'; }, []);
  const group = (id, title, sub, children) => <AdminGroup id={id} title={title} sub={sub} open={open.has(id)} onToggle={toggle}>{children}</AdminGroup>;
  return (
    <div className="bks-wrap bka-page bks-shared">
      <BkTitle eyebrow="Shared with Comics" title="Settings" icon="settings" note="One set of settings for the whole app: changes here are the same changes as in the Comics settings." />
      <p className="bka-hint">Books folder, scanning and metadata are on the <Link to="/books/admin">Library</Link> page.</p>
      <div className="admin-groups">
        {group('connections', 'Connections', 'Book sources (Hardcover, Google Books, Open Library), comic sources and download services', <ConnectionsSection compact />)}
        {group('ai', 'AI', 'Provider keys, model choices and usage', <AiModelsSettings compact />)}
        {group('people', 'People', 'Users, access control and single sign-on', <><UsersSection /><AccessControlSection /><OIDCSection /></>)}
        {group('backups', 'Backups', 'Nightly database backups, a second copy, restore · API key encryption', <BackupsSection />)}
        {group('system', 'System', 'Restart and live logs', <><RestartSection /><LogsSection /></>)}
      </div>
      <SettingsStyles />
    </div>
  );
}
