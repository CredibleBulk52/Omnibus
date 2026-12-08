import { FolderInput } from '../../../components/FolderPicker';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import AdminGroup, { useOpenGroups } from '../../../components/AdminGroup';
import { ConnectionsSection, UsersSection, AccessControlSection, OIDCSection, RestartSection, LogsSection, SettingsStyles } from '../../SettingsPage';
import BackupsSection from '../../BackupsSection';
import StorageSection from '../../StorageSection';
import { UsageTable, RecentQuestions, FeedbackCard } from '../../AssistantSettings';
import AiModelsSettings from '../../AiModelsSettings';
import { BkTitle, BkBack, BkLoading, BkError, BkEmpty } from '../ui';
import { BookCover } from '../BookCard';
import { getJson, sqlTime } from '../booksApi';
import { AiInfo } from '../../../components/AiInfo';
import { EnricherPanel, WithoutDetailsPanel, DuplicatesPanel, FilingPanel, AuthorsPanel, LibrariesPanel, AudiobooksPanel, ScanEvery } from './LibraryCare';
import { CatalogPanel } from './Catalog';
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

const plural = (n, one, many = `${one}s`) => `${Number(n || 0).toLocaleString()} ${n === 1 ? one : many}`;
const ago = t => {
  if (!t) return null;
  const ms = Date.now() - Date.parse(String(t).includes('T') ? t : `${String(t).replace(' ', 'T')}Z`);
  if (!(ms >= 0)) return null;
  const m = Math.round(ms / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const hh = h => `${String(h).padStart(2, '0')}:00`;

// What needs you, and what is worth knowing (2026-11-27; like the comics Library's attention list). "Needs you"
// adds up to the sidebar badge; each row opens the group or page that deals with it.
function NeedsYou({ ov, onOpen, onReload }) {
  const navigate = useNavigate();
  if (!ov) return <div className="bka-health"><p className="bka-hint">Checking the library…</p></div>;
  const n = ov.needsYou, i = ov.info;
  const needs = [
    ['Waiting for review', n.review, 'A lookup found possible matches but none it was sure of: pick the right edition.', () => navigate('/books/admin/review')],
    ['AI suggestions', n.suggestions, 'Answers the book enricher was not sure enough to apply: accept or dismiss them.', () => navigate('/books/admin/review')],
    ['AI reviews that failed', n.failedAi, 'The AI\'s answer could not be used. Review those books again from their metadata page.', () => onOpen('metadata', 'ai')],
    ['Possible duplicates', n.duplicates, 'The same book under more than one record.', () => onOpen('duplicates')],
    ['Authors to check', n.sameAuthors || 0, 'Two spellings that may be one person: join them or keep them apart.', () => onOpen('authors')],
    ['Classifier answers to check', n.classify || 0, 'Answers the classifier was unsure of, or that disagree with a call number or with fiction and non-fiction: apply or skip them.', () => onOpen('catalog')],
    ['Series to check', n.seriesToCheck || 0, 'Names Omnibus was not sure are series (only the files name them, or they read like a publisher\'s line): say what each is on its page.', () => navigate(`/books/series/${ov.links?.seriesToCheck}`)],
    ['Unreadable files', n.scanErrors, 'Files the last scan could not read.', () => navigate('/books/report')],
    ['Changed, not written', n.unwritten, 'Settled books whose record changed since it was last written (automatic writing is off).', () => onOpen('metadata', 'writing')],
  ];
  const fyi = [
    ['Not looked up yet', i.notLookedUp, 'Looked up overnight (01:00–06:00), or now from Metadata checks.', () => onOpen('metadata', 'lookups')],
    ['No match found', i.noMatch, 'Asked again after 30 days; you can also search or edit them.', () => navigate('/books/admin/review')],
    ['Not classified yet', i.notClassified || 0, 'Books without a home genre or subject: new books are classified after each scan; the rest from Catalog.', () => onOpen('catalog')],
    ['Not reviewed by the AI', i.notReviewed, 'Reviewed only when you start it.', () => onOpen('metadata', 'ai')],
    ['Being written', i.writing, 'Changed books that automatic writing is putting into the files.', () => onOpen('metadata', 'writing')],
    ['No description', i.noDescription, 'Books without a description.', () => onOpen('details')],
    ['No cover', i.noCover, 'Books without a cover.', () => onOpen('details')],
    ['Series set aside', i.seriesAside || 0, 'Names taken off books as publisher\'s lines or not series; open one to take it back.', () => navigate(`/books/series/${ov.links?.seriesAside}`)],
    ['Scan notes', i.scanConflicts, 'Places where a book\'s own files disagree (title, author): usually fixed by a lookup.', () => navigate('/books/report')],
  ];
  const row = ([label, count, help, go]) => (
    <button key={label} type="button" className={`bka-health-row${count ? '' : ' is-zero'}`} onClick={go} disabled={!count} title={help}>
      <span>{label}</span><strong>{Number(count || 0).toLocaleString()}</strong>
    </button>
  );
  return (
    <section className={`bka-health${ov.badge ? ' is-attention' : ''}`} aria-label="What needs you">
      <div className="bka-health-head">
        <h2>{ov.badge ? `Needs you · ${ov.badge}` : 'Nothing needs you right now'}</h2>
        <button type="button" className="bks-btn bka-small" onClick={onReload}>↻ Check again</button>
      </div>
      {ov.badge > 0 && <div className="bka-health-grid">{needs.filter(x => x[1] > 0).map(row)}</div>}
      {fyi.some(x => x[1] > 0) && <><p className="bka-health-sub">For your information</p><div className="bka-health-grid">{fyi.filter(x => x[1] > 0).map(row)}</div></>}
      <details className="bka-health-all"><summary>All checks</summary><div className="bka-health-grid">{needs.map(row)}{fyi.map(row)}</div></details>
    </section>
  );
}

// The three stages of the metadata pipeline, each with its numbers; a stage opens its run controls.
function Pipeline({ ov, onOpen }) {
  if (!ov) return null;
  const { lookups: l, ai, writing: w } = ov.pipeline;
  const stage = (key, n, title, main, rest, attention) => (
    <button type="button" className={`bka-stage${attention ? ' is-attention' : ''}`} onClick={() => onOpen(key)}>
      <span className="bka-stage-title"><span className="bka-stage-n">{n}</span> {title}</span>
      <strong>{main}</strong>
      <span className="bka-stage-rest">{rest.filter(Boolean).join(' · ') || ' '}</span>
    </button>
  );
  return (
    <div className="bka-pipeline" role="group" aria-label="Metadata pipeline">
      {stage(
        'lookups',
        1,
        'Lookups',
        `${(l.settled + l.edited).toLocaleString()} settled`,
        [l.review && `${l.review} to review`, l.none && `${l.none} no match`, l.never && `${l.never} not looked up`],
        l.review > 0
      )}
      <span className="bka-stage-arrow" aria-hidden="true">
        →
      </span>
      {stage(
        'ai',
        2,
        'AI review',
        `${ai.reviewed.toLocaleString()} reviewed`,
        [ai.backlog && `${ai.backlog} not yet`, ai.failed && `${ai.failed} failed`, ai.suggestions && `${ai.suggestions} suggestions`],
        ai.failed + ai.suggestions > 0
      )}
      <span className="bka-stage-arrow" aria-hidden="true">
        →
      </span>
      {stage(
        'writing',
        3,
        'Writing',
        w.due ? `${w.due.toLocaleString()} to write` : 'All written',
        [`${w.written.toLocaleString()} written`, w.auto ? 'automatic' : 'on a click'],
        !w.auto && w.due > 0
      )}
    </div>
  );
}

export function BooksLibraryAdmin() {
  const [s, setS] = useState(null);
  const [counts, setCounts] = useState(null);
  const [scan, setScan] = useState(null);
  const [job, setJob] = useState(null);
  const [pipe, setPipe] = useState(null);   // the code backfill: what is due, the overnight switch, the last run
  const [ov, setOv] = useState(null);       // the overview: needs you, information, the pipeline, group numbers
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState(null);
  const [path, setPath] = useState('');
  const [opts, setOpts] = useState({ lookup: true, write: false });   // writing to the files only when asked
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetNote, setResetNote] = useState(null);
  const [part, setPart] = useState(null);   // the run controls opened from the pipeline or Needs you
  // Every group starts closed so all of them are visible at once (like the comics Library page, 2026-11-27).
  const [open, toggle, openGroup] = useOpenGroups([]);
  const [loadedAt, setLoadedAt] = useState(0);
  // light: only the scan and the run (while something is going); the rest every fifth time.
  const load = useCallback(async ({ light = false } = {}) => {
    try {
      if (light) {
        const [sc, jb] = await Promise.all([getJson('/api/admin/bookshelf/scan'), getJson('/api/admin/bookshelf/metadata/job')]);
        setScan(sc); setJob(jb.job); setPipe(jb); setError(null);
      } else {
        const [st, rv, sc, jb, o] = await Promise.all([getJson('/api/admin/bookshelf/settings'), getJson('/api/admin/bookshelf/review'), getJson('/api/admin/bookshelf/scan'),
          getJson('/api/admin/bookshelf/metadata/job'), getJson('/api/admin/bookshelf/overview').catch(() => null)]);
        setS(st); setPath(st.books_path || ''); setCounts(rv.counts); setScan(sc); setJob(jb.job); setPipe(jb); setOv(o); setError(null);
      }
    } catch (e) { setError(e.message); }
    setLoadedAt(Date.now());
  }, []);
  useEffect(() => { load(); document.title = 'Library · Books admin · Omnibus'; }, [load]);
  // Refresh one request round at a time (2026-11-27: overlapping two-second polls kept the server too busy to
  // finish a write): every 3 s while a scan or a run is going, the whole page every fifth time; else every minute.
  const busy = scan?.running || job?.running || ov?.pipeline?.ai?.running;
  const polls = useRef(0);
  useEffect(() => {
    if (!loadedAt) return undefined;
    const t = setTimeout(() => { polls.current += 1; load({ light: busy && polls.current % 5 !== 0 }); }, busy ? 3000 : 60000);
    return () => clearTimeout(t);
  }, [loadedAt, busy, load]);
  const set = async (k, v) => { setS(x => ({ ...x, [k]: v })); try { await post('/api/admin/bookshelf/settings', { [k]: v }, 'PUT'); } catch (e) { setError(e.message); } };
  const flag = (k, def) => (s?.[k] == null || s[k] === '' ? def : s[k] === '1' || s[k] === 'true');
  const resetAll = async () => {
    setResetting(true);
    try {
      const r = await post('/api/admin/bookshelf/metadata/reset', {});
      setResetNote(`Reset ${r.reset} book${r.reset === 1 ? '' : 's'} to their files, and read their files again.`);
      setConfirmReset(false);
      load();
    } catch (e) {
      setError(e.message);
    } finally {
      setResetting(false);
    }
  };
  const run = async limit => { try { await post('/api/admin/bookshelf/metadata/run', { ...opts, limit }); setTimeout(load, 300); } catch (e) { setError(e.message); } };
  const writeNow = async () => { try { await post('/api/admin/bookshelf/metadata/run', { lookup: false, write: true }); setTimeout(load, 300); } catch (e) { setError(e.message); } };
  const startScan = async () => { try { await post('/api/admin/bookshelf/scan'); load(); } catch (e) { setError(e.message); } };
  // Open a group, and one part of Metadata checks (lookups, ai, writing) when named.
  const openTo = (id, which = null) => { if (which) setPart(which); openGroup(id); };

  if (error && !s) return <div className="bks-wrap"><BkError onRetry={load}>{error}</BkError></div>;
  if (!s) return <div className="bks-wrap"><BkLoading /></div>;
  const total = Object.values(counts || {}).reduce((a, b) => a + b, 0);
  const looked = ['settled', 'matched', 'review', 'none'].reduce((n, k) => n + (counts?.[k] || 0), 0);
  const chip = text => text && <span className="bka-group-status">{text}</span>;
  const group = (id, title, sub, children, status = null) => (
    <AdminGroup id={id} title={title} sub={sub} open={open.has(id)} onToggle={toggle} actions={chip(status)}>{children}</AdminGroup>
  );
  const g = ov?.groups, nY = ov?.needsYou;
  const waiting = nY ? nY.review + nY.suggestions + nY.failedAi + nY.unwritten : 0;
  const win = pipe?.window || { from: 1, until: 6 };
  const nightOn = pipe?.nightly !== false;
  const aiRunning = ov?.pipeline?.ai?.running;
  const statusLine = job?.running
    ? `${job.writing ? 'Writing' : job.reason === 'nightly' ? 'Overnight lookups' : job.reason === 'scan' ? 'New books' : 'Looking up'} · ${job.current || '…'} (${job.done} of ${job.total})`
    : aiRunning ? 'The AI review is running · progress under AI review'
    : 'Nothing running';
  const nextLine = nightOn ? `Overnight lookups ${hh(win.from)}–${hh(win.until)}${pipe?.due && !(pipe.due.never + pipe.due.recheck) ? ' · nothing due' : ''}` : 'Overnight lookups are off';
  const partProps = key => ({ open: part === key || undefined, onToggle: e => { if (e.currentTarget.open) setPart(key); else if (part === key) setPart(null); } });

  return (
    <div className="bks-wrap bka-page bks-shared bka-library">
      <BkTitle
        eyebrow="Library care"
        title="Library"
        icon="library"
        note="What needs you, the books folder, metadata checks, duplicates, gaps and the catalog."
      >
        <div className="bka-title-actions">
          <button type="button" className="bks-btn bks-btn-primary" disabled={scan?.running} onClick={startScan}>
            {scan?.running ? 'Scanning…' : '⟳ Scan now'}
          </button>
          <details className="bka-more">
            <summary className="bks-btn">More ▾</summary>
            <div role="menu">
              <a role="menuitem" href="/api/admin/bookshelf/export?format=csv" download>
                Export the catalogue · CSV
              </a>
              <a role="menuitem" href="/api/admin/bookshelf/export?format=json" download>
                Export the catalogue · JSON
              </a>
              <Link role="menuitem" to="/books/report">
                Scan report
              </Link>
              <Link role="menuitem" to="/books/settings?group=connections">
                Book sources and keys
              </Link>
            </div>
          </details>
        </div>
      </BkTitle>
      {error && (
        <p className="bka-error" role="alert">
          {error}
        </p>
      )}
      <NeedsYou ov={ov} onOpen={openTo} onReload={load} />
      <div className="admin-groups">
        {group(
          'folder',
          'Books folder & scanning',
          'Where the books are, scanning, and the scan report',
          <div className="bka-group-body">
            <div className="bka-field">
              <span>Folder inside the container</span>
              <FolderInput
                value={path}
                onChange={setPath}
                placeholder={s.root}
                ariaLabel="Folder inside the container"
                title="Choose the books folder"
                needWrite
                inputClassName=""
                buttonClassName="bks-btn"
              />
            </div>
            <p className="bka-hint">
              Now reading <code>{s.root}</code>. Leave empty to use the BOOKS_PATH set for the container.
            </p>
            <div className="bka-actions">
              <button
                type="button"
                className="bks-btn"
                onClick={() => set('books_path', path.trim())}
                disabled={path.trim() === (s.books_path || '')}
              >
                Save folder
              </button>
              <button type="button" className="bks-btn bks-btn-primary" disabled={scan?.running} onClick={startScan}>
                {scan?.running ? 'Scanning…' : 'Scan now'}
              </button>
              {/* Like the comics libraries' auto-scan (2026-12-06): the books folder, then the audiobook folder. */}
              <ScanEvery setting="books_scan_interval_hours" value={scan?.every} onSaved={load} />
            </div>
            {scan?.run && (
              <p className="bka-hint">
                Last scan {sqlTime(scan.run.finishedAt || scan.run.startedAt)}
                {scan.run.stats ? `: ${scan.run.stats.books} books, ${scan.run.stats.files} files` : ''}
                {scan.run.error ? ` — failed: ${scan.run.error}` : ''}
                {g?.scan && (g.scan.errors || g.scan.conflicts || g.scan.warnings)
                  ? ` · ${[g.scan.errors && plural(g.scan.errors, 'unreadable file'), g.scan.conflicts && plural(g.scan.conflicts, 'note'), g.scan.warnings && plural(g.scan.warnings, 'warning')].filter(Boolean).join(', ')}`
                  : ''}
                . <Link to="/books/report">Scan report</Link>
              </p>
            )}
          </div>,
          scan?.running
            ? 'Scanning…'
            : `${total.toLocaleString()} books${g?.scan?.finishedAt ? ` · scanned ${ago(g.scan.finishedAt)}` : ''}${g?.scan?.errors ? ` · ${plural(g.scan.errors, 'unreadable file')}` : ''}`
        )}

        {group(
          'metadata',
          'Metadata checks',
          'Lookups, the AI review and writing to the files: what each has done, and running them',
          <div className="bka-group-body">
            <Pipeline ov={ov} onOpen={setPart} />
            <div className="bka-statusline" role="status" aria-live="polite">
              <strong>
                <span className={`bka-dot${job?.running || aiRunning ? ' is-working' : ''}`} aria-hidden="true" />
                {statusLine}
              </strong>
              <span>
                {nextLine}
                {pipe?.last
                  ? ` · last lookups ${ago(pipe.last.at) || new Date(pipe.last.at).toLocaleString()} (${pipe.last.reason === 'nightly' ? 'overnight' : 'started here'})`
                  : ''}
              </span>
            </div>
            {job && (job.running || job.errors.length > 0) && (
              <div className="bka-job" role="status">
                {job.running && <progress max={job.total || 1} value={job.done} />}
                <p>
                  {job.running ? 'So far' : `Last run ${new Date(job.finishedAt || job.startedAt).toLocaleString()}`}:{' '}
                  {[
                    (job.looked || !job.willWrite) &&
                      `looked up ${job.looked}, applied ${job.applied}, to review ${job.review}, no match ${job.none}`,
                    job.unavailable && `sources unreachable ${job.unavailable}`,
                    job.enriched && `reviewed by the AI ${job.enriched.applied}`,
                    (job.willWrite || job.written) && `written ${job.written}`,
                  ]
                    .filter(Boolean)
                    .join(', ') || 'nothing to do'}
                  {job.stoppedEarly ? ` · ${job.stoppedEarly}` : ''}.
                </p>
                {job.errors.length > 0 && (
                  <details>
                    <summary>{plural(job.errors.length, 'problem')}</summary>
                    <ul>
                      {job.errors.map(e => (
                        <li key={e}>{e}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            )}

            <details className="bka-fold" {...partProps('lookups')}>
              <summary>
                <span>1 · Lookups</span>
                <small>Open Library, Hardcover and Google Books; no AI</small>
              </summary>
              {pipe?.due && (
                <p className="bka-hint">
                  <strong>{(pipe.due.never + pipe.due.recheck).toLocaleString()}</strong> to look up
                  {pipe.due.never + pipe.due.recheck
                    ? ` (${pipe.due.never.toLocaleString()} never looked up${pipe.due.recheck ? `, ${pipe.due.recheck.toLocaleString()} unmatched and due again` : ''})`
                    : ''}
                  .
                  {pipe.last && (
                    <>
                      {' '}
                      Last run ({pipe.last.reason === 'nightly' ? 'overnight' : 'started here'}, {new Date(pipe.last.at).toLocaleString()}):
                      looked up {pipe.last.looked}, applied {pipe.last.applied}, to review {pipe.last.review}, no match {pipe.last.none}
                      {pipe.last.stoppedEarly ? '; stopped at the end of the window, goes on tonight' : ''}.
                    </>
                  )}
                </p>
              )}
              <div className="bka-switches">
                <Switch
                  label="Look up new books after each scan"
                  hint="Only the books the scan found new; then the AI reviews each once (AI review › Review each new book once)."
                  checked={flag('books_auto_lookup', true)}
                  onChange={v => set('books_auto_lookup', v ? '1' : '0')}
                />
                <Switch
                  label={`Look up overnight (${hh(win.from)}–${hh(win.until)})`}
                  hint="Books never looked up, and unmatched ones every 30 days. Once a night, like the comic sweeper; stops at the end of the window and goes on the next night."
                  checked={nightOn}
                  onChange={async v => {
                    await set('books_lookup_nightly', v ? '1' : '0');
                    load();
                  }}
                />
                <Switch
                  label="Also write settled books that changed (the buttons below)"
                  checked={opts.write}
                  onChange={v => setOpts(o => ({ ...o, write: v }))}
                />
              </div>
              <div className="bka-actions">
                <button type="button" className="bks-btn" disabled={job?.running} onClick={() => run(1)}>
                  Try one book
                </button>
                <button
                  type="button"
                  className="bks-btn bks-btn-primary"
                  disabled={job?.running || !(pipe?.due?.never + pipe?.due?.recheck)}
                  onClick={() => run(0)}
                >
                  Look up now
                </button>
                {job?.running && (
                  <button type="button" className="bks-btn" onClick={() => post('/api/admin/bookshelf/metadata/job/stop').then(load)}>
                    Stop
                  </button>
                )}
                <Link className="bks-btn" to="/books/admin/review">
                  Review list{counts?.review || counts?.none ? ` (${(counts.review || 0) + (counts.none || 0)})` : ''}
                </Link>
              </div>
            </details>

            <details className="bka-fold" {...partProps('ai')}>
              <summary>
                <span>2 · AI review</span>
                <small>The book enricher: fills gaps, corrects errors, tidies descriptions, sets genres and tags</small>
              </summary>
              <EnricherPanel onChanged={load} />
            </details>

            <details className="bka-fold" {...partProps('writing')}>
              <summary>
                <span>3 · Writing</span>
                <small>
                  metadata.opf beside each book
                  {flag('books_embed_epub', true) || flag('books_embed_pdf', true) ? ', and inside EPUB and PDF files' : ''}
                </small>
              </summary>
              <div className="bka-actions">
                <button type="button" className="bks-btn bks-btn-primary" disabled={job?.running || !pipe?.due?.write} onClick={writeNow}>
                  {job?.running && job.writing
                    ? `Writing… ${job.written} of ${(pipe?.due?.write || 0) + job.written}`
                    : pipe?.due?.write
                      ? `Write ${plural(pipe.due.write, 'changed book')} now`
                      : 'Every settled book is written'}
                </button>
              </div>
              <div className="bka-switches">
                <Switch
                  label="Write settled books automatically"
                  hint="After each scan, after the overnight lookups, and after an AI review run: every book whose record changed since it was last written."
                  checked={flag('books_auto_write', false)}
                  onChange={v => set('books_auto_write', v ? '1' : '0')}
                />
              </div>
              <p className="bka-hint">
                What is written, and whether old Calibre files are removed:{' '}
                <button type="button" className="bka-linkbtn" onClick={() => openGroup('files')}>
                  Configuration › Writing to files
                </button>
                . Each book's metadata page shows exactly what will change before you write it.
              </p>
            </details>

            <details className="bka-fold">
              <summary>
                <span>How it works</span>
                <small>The three stages, the sources and starting over</small>
              </summary>
              <p className="bka-hint">
                <strong>Lookups</strong> ask Open Library{s.keys.hardcover ? ', Hardcover' : ''} and Google Books
                {s.keys.google ? ' (your key)' : ' (no key, low quota)'} for each book. A sure match is applied and the book is settled; the
                rest wait on the review list.
                {!s.keys.hardcover && <> Hardcover is not set up, so series come only from the files.</>} New books are looked up after each
                scan, the rest overnight. <Link to="/books/settings?group=connections">Keys, tests and usage</Link>
              </p>
              <p className="bka-hint">
                <strong>The AI review</strong> checks each record against every record the sources returned and the book's own pages. Every
                change must be backed by a record or the pages, and can be undone. New books are reviewed once on their own; the rest only
                when you start it. A book looked up in the last fortnight is reviewed from the records saved then, with no new requests.
              </p>
              <p className="bka-hint">
                <strong>Writing</strong> puts the record into metadata.opf beside the book and, when switched on, inside EPUB and PDF files.
              </p>
              <h3 className="bka-sub">Start over</h3>
              <div className="bka-reset">
                <p className="bka-hint">
                  {plural(looked, 'book')} looked up so far{counts?.edited ? `; ${counts.edited} edited by hand are kept` : ''}. Resetting
                  returns them to their files so they can be looked up again. Files on disk are not changed.
                </p>
                {!confirmReset ? (
                  <button
                    type="button"
                    className="bks-btn"
                    disabled={job?.running || resetting || !looked}
                    onClick={() => {
                      setConfirmReset(true);
                      setResetNote(null);
                    }}
                  >
                    Reset looked-up books
                  </button>
                ) : (
                  <div className="bka-actions">
                    <button type="button" className="bks-btn bks-btn-primary" disabled={resetting} onClick={resetAll}>
                      {resetting ? 'Resetting and reading the files again…' : `Yes, reset ${plural(looked, 'book')}`}
                    </button>
                    <button type="button" className="bks-btn" disabled={resetting} onClick={() => setConfirmReset(false)}>
                      Cancel
                    </button>
                  </div>
                )}
                {resetNote && (
                  <p className="bka-hint" role="status">
                    {resetNote}
                  </p>
                )}
              </div>
            </details>
          </div>,
          job?.running || aiRunning
            ? 'Running…'
            : waiting
              ? `${waiting.toLocaleString()} need${waiting === 1 ? 's' : ''} you`
              : ov
                ? 'Nothing waiting'
                : null
        )}

        {group(
          'duplicates',
          'Duplicate copies',
          'The same book under more than one record',
          <div className="bka-group-body">
            <DuplicatesPanel />
          </div>,
          g ? (g.duplicates ? `${plural(g.duplicates, 'group')} flagged` : 'None flagged') : null
        )}
        {group(
          'authors',
          'Authors',
          'One name per person: spellings of one author joined, so their books share a folder',
          <div className="bka-group-body">
            <AuthorsPanel onChanged={load} />
          </div>,
          g ? `${plural(g.authors || 0, 'author')}${g.sameAuthors ? ` · ${g.sameAuthors} to check` : ''}` : null
        )}
        {group(
          'details',
          'Books without details',
          'Books never looked up, or missing a description, cover, genres or author',
          <div className="bka-group-body">
            <WithoutDetailsPanel />
          </div>,
          g ? plural(g.withoutDetails, 'book') : null
        )}
        {group(
          'audiobooks',
          'Audiobooks',
          'The audiobook folder: each audiobook joins its book as another copy; the ones to check',
          <div className="bka-group-body">
            <AudiobooksPanel onChanged={load} />
          </div>
        )}
        {group(
          'catalog',
          'Catalog',
          'Genres, subjects and shelves: the classifier for new books, the retag, answers to check, runs and dry runs, where the books stand, and suggested terms',
          <div className="bka-group-body">
            <CatalogPanel />
          </div>,
          g ? `${g.genres.genres || 0} genres and subjects · ${g.genres.tags || 0} tags` : null
        )}

        <div className="bka-config">Configuration</div>
        {group(
          'libraries',
          'Libraries',
          'Fiction and Nonfiction (or your own): each a folder in the books folder; readers pick one in the sidebar',
          <div className="bka-group-body">
            <LibrariesPanel onChanged={load} onOpenFiling={() => openGroup('filing')} onOpenFolder={() => openGroup('folder')} />
          </div>,
          g ? (g.libraries ? plural(g.libraries, 'library', 'libraries') : 'One library') : null
        )}
        {group(
          'files',
          'Writing to files',
          'What goes inside EPUB and PDF files, and old Calibre and Audiobookshelf files',
          <div className="bka-group-body">
            <div className="bka-switches">
              <Switch
                label="Write inside EPUB files"
                hint="Rewrites the EPUB's own metadata. Protected (DRM) files are skipped."
                checked={flag('books_embed_epub', true)}
                onChange={v => set('books_embed_epub', v ? '1' : '0')}
              />
              <Switch
                label="Write inside PDF files"
                hint="Title, author, subject, keywords and ISBN. Encrypted PDFs are skipped."
                checked={flag('books_embed_pdf', true)}
                onChange={v => set('books_embed_pdf', v ? '1' : '0')}
              />
              <Switch
                label="Delete old Calibre and Audiobookshelf files"
                hint="metadata.json and an old metadata.opf describing the book, once the new one is written and reads back. Cannot be undone."
                checked={flag('books_delete_old_sidecars', true)}
                onChange={v => set('books_delete_old_sidecars', v ? '1' : '0')}
              />
            </div>
            <p className="bka-hint">
              When books are written:{' '}
              <button type="button" className="bka-linkbtn" onClick={() => openTo('metadata', 'writing')}>
                Metadata checks › Writing
              </button>
              .
            </p>
          </div>,
          flag('books_auto_write', false) ? 'Automatic writing on' : 'Writing on a click'
        )}
        {group(
          'filing',
          'Renaming & folders',
          'Post-processing: settled books renamed and filed by their record (Author / Series / Title)',
          <div className="bka-group-body">
            <FilingPanel onChanged={load} />
          </div>,
          flag('books_auto_rename', true) ? 'Automatic' : 'Off'
        )}
      </div>
      <SettingsStyles />
    </div>
  );
}

// Book sources usage (Settings › Connections, 2026-11-27; like the comics' Comic Vine usage).
export function BookSourcesUsage() {
  const [d, setD] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(() => getJson('/api/admin/bookshelf/sources/usage').then(x => { setD(x); setError(null); }, e => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  if (error) return <p className="bka-error">{error}</p>;
  if (!d) return null;
  return (
    <section className="bka-usage" aria-label="Book sources usage">
      <div className="bka-usage-head">
        <h3>Book sources usage</h3>
        <button type="button" className="bks-btn bka-small" onClick={load}>
          ↻
        </button>
      </div>
      <p className="bka-hint">
        Answers are kept for {d.cacheDays} days, so the same question is never asked twice in that time. Cached answers, errors and
        slow-downs count since the server last started.
      </p>
      <div className="bka-usage-grid">
        {d.sources.map(x => (
          <div key={x.id} className={`bka-usage-card${x.ready ? '' : ' is-off'}`}>
            <h4>
              {x.name}
              {!x.ready && <small> · not set up</small>}
            </h4>
            <dl>
              <div>
                <dt>Requests, last 24 h</dt>
                <dd>{x.last24h.toLocaleString()}</dd>
              </div>
              <div>
                <dt>Answers kept</dt>
                <dd>{x.kept.toLocaleString()}</dd>
              </div>
              <div>
                <dt>Since start</dt>
                <dd>
                  {x.sinceStart.requests.toLocaleString()} asked · {x.sinceStart.cached.toLocaleString()} cached
                </dd>
              </div>
              {x.daily && (
                <div>
                  <dt>Today</dt>
                  <dd>
                    {x.daily.remaining.toLocaleString()}
                    {x.daily.limit ? ` of ${x.daily.limit.toLocaleString()}` : ''} left · resets{' '}
                    {new Date(x.daily.resetAt).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}
                  </dd>
                </div>
              )}
              {x.restingUntil && (
                <div>
                  <dt>Resting</dt>
                  <dd>
                    until {new Date(x.restingUntil).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}
                  </dd>
                </div>
              )}
              <div>
                <dt>Problems</dt>
                <dd>
                  {x.sinceStart.errors || x.sinceStart.slowDowns
                    ? `${plural(x.sinceStart.errors, 'error')}${x.sinceStart.slowDowns ? ` · asked to slow down ${x.sinceStart.slowDowns}×` : ''}`
                    : 'None'}
                </dd>
              </div>
            </dl>
            <p className="bka-usage-limit">
              {x.limit}
              {x.daily?.reserve
                ? `. Background work (Discover, Most Read, follow checks, overnight lookups) stops at ${x.daily.reserve.toLocaleString()} left, keeping the rest for your own lookups.`
                : ''}
            </p>
            {x.lastError && (
              <p className="bka-usage-err">
                Last error {ago(x.lastError.at)}: {x.lastError.message}
              </p>
            )}
          </div>
        ))}
      </div>
    </section>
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
      <BkTitle
        back={<BkBack to="/books/admin" label="Manage library" />}
        eyebrow="Library care"
        title="Metadata review"
        icon="review"
        note="Books no source matched for sure, and the Book Enricher's suggestions. Pick the right edition, or open the book to search again or edit it."
      />
      {error && (
        <p className="bka-error" role="alert">
          {error}
        </p>
      )}
      {sugs.length > 0 && (
        <section className="bka-sugs">
          <h2 className="bka-sub">Suggestions from the Book Enricher</h2>
          <ol className="bka-review">
            {sugs.map(a => (
              <li key={a.id} className="bka-review-book">
                <header>
                  <Link to={`/books/book/${a.bookId}/metadata`} className="bka-review-title">
                    {a.title}
                  </Link>
                  <span className="bks-muted">
                    {a.authors.join(', ') || 'no author'} · {a.model || 'AI'} · {sqlTime(a.at)}
                    <AiInfo job={a.jobId} />
                  </span>
                </header>
                <ul className="bka-sug-parts">
                  {a.suggestion?.pick &&
                    part(
                      a,
                      'pick',
                      `Probably the ${SOURCE[a.suggestion.pick.source] || a.suggestion.pick.source} record "${a.suggestion.pick.title}"${a.suggestion.pick.authors?.length ? ` by ${a.suggestion.pick.authors.join(', ')}` : ''}${a.suggestion.pick.reason ? `: ${a.suggestion.pick.reason}` : ''}`
                    )}
                  {a.suggestion?.identity &&
                    part(
                      a,
                      'identity',
                      `Title from its pages: "${a.suggestion.identity.title}${a.suggestion.identity.subtitle ? `: ${a.suggestion.identity.subtitle}` : ''}"${a.suggestion.identity.authors?.length ? ` by ${a.suggestion.identity.authors.join(', ')}` : ''}`
                    )}
                  {Object.entries(a.suggestion?.changes || {}).map(([f, v]) =>
                    part(
                      a,
                      `change:${f}`,
                      `${CHANGE_TEXT[f] || f}: ${showVal(v.was)} → ${showVal(v.value)}${v.evidence?.length ? ` (backed by ${v.evidence.join(', ')})` : ''}${v.reason ? `: ${v.reason}` : ''}`
                    )
                  )}
                </ul>
              </li>
            ))}
          </ol>
        </section>
      )}
      {!data.books.length && !sugs.length && (
        <BkEmpty title="Nothing to review">Books appear here when a lookup finds possible matches but none it is sure of.</BkEmpty>
      )}
      <ol className="bka-review">
        {data.books.map(b => (
          <li key={b.id} className="bka-review-book">
            <header>
              <Link to={`/books/book/${b.id}/metadata`} className="bka-review-title">
                {b.title}
              </Link>
              <span className="bks-muted">
                {b.authors.join(', ') || 'no author'} · {STATUS[b.metadata_status]}
                {b.junk_title ? ' · the title says nothing; search by ISBN or edit it' : ''}
              </span>
            </header>
            {b.candidates.length > 0 ? (
              <ul className="bka-cands">
                {b.candidates.map(c => (
                  <li key={`${c.source}:${c.sourceId}`} className="bka-cand">
                    <span className="bka-cand-cover">
                      {c.coverUrl ? (
                        <img src={c.coverUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />
                      ) : (
                        <BookCover book={{ id: 'x', title: c.title, hasCover: false, authors: c.authors }} />
                      )}
                    </span>
                    <span className="bka-cand-text">
                      <strong>
                        {c.title}
                        {c.subtitle ? `: ${c.subtitle}` : ''}
                      </strong>
                      <span>
                        {(c.authors || []).map(a => a.name).join(', ')}
                        {c.firstPublished ? ` · ${String(c.firstPublished).slice(0, 4)}` : ''}
                        {c.series?.[0] ? ` · ${c.series[0].name}${c.series[0].position ? ` #${c.series[0].position}` : ''}` : ''}
                      </span>
                      <span className="bka-src">
                        {SOURCE[c.source]} · {Math.round((c.score ?? 0) * 100)}%{' '}
                        {c.url && (
                          <a href={c.url} target="_blank" rel="noreferrer">
                            view
                          </a>
                        )}
                      </span>
                    </span>
                    <button type="button" className="bks-btn" disabled={!!busy} onClick={() => pick(b, c)}>
                      {busy === `${b.id}:${c.source}:${c.sourceId}` ? 'Applying…' : 'Use this'}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="bks-muted">
                No candidates. <Link to={`/books/book/${b.id}/metadata`}>Search or edit</Link>
              </p>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
export const SOURCE = {
  hardcover: 'Hardcover',
  openlibrary: 'Open Library',
  google: 'Google Books',
  file: 'Files',
  edit: 'Edited',
  review: 'Review pick',
  lookup: 'Lookup',
  assistant: 'Assistant',
  web: 'Web',
  text: 'Book text',
};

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
        {/* The folders on the drive and the download folders (2026-12-06, user: missing from the Books side). */}
        {group('folders', 'Folders', 'The folders on your drive for comics, downloads, books and audiobooks, and where each download client leaves its downloads', <StorageSection />)}
        {group('connections', 'Connections', 'Book sources (Hardcover, Google Books, Open Library) and their usage, comic sources and download services', <><ConnectionsSection compact /><BookSourcesUsage /></>)}
        {group('ai', 'AI', 'Provider keys, model choices and usage', <AiModelsSettings compact />)}
        {group('bookseller', 'The bookseller', 'The Books assistant: his name, his picture, on or off', <BooksAssistantSettings />)}
        {group('people', 'People', 'Users, access control and single sign-on', <><UsersSection /><AccessControlSection /><OIDCSection /></>)}
        {group('backups', 'Backups', 'Nightly database backups, a second copy, restore · API key encryption', <BackupsSection />)}
        {group('system', 'System', 'Restart and live logs', <><RestartSection /><LogsSection /></>)}
      </div>
      <SettingsStyles />
    </div>
  );
}

// The bookseller (2026-12-05; claude/BOOKS_ASSISTANT_DESIGN.md): his name, picture and switch. The day's question
// limit, the month's budget and web search are Comic Book Guy's settings (one AI allowance per reader).
export function BooksAssistantSettings() {
  const [s, setS] = useState(null), [name, setName] = useState(''), [msg, setMsg] = useState(''), [error, setError] = useState(''), [v, setV] = useState(0);
  const fileRef = useRef(null);
  const changed = () => window.dispatchEvent(new Event('omnibus:books-assistant-changed'));
  const load = useCallback(() => getJson('/api/books-assistant/status').then(d => { setS(d); setName(d.name || ''); }, e => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const put = async body => {
    setError(''); setMsg('');
    try {
      const d = await getJson('/api/books-assistant/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      setS(x => ({ ...x, ...d }));
      setName(d.name);
      setMsg('Saved.');
      changed();
    } catch (e) {
      setError(e.message);
    }
  };
  const upload = async file => {
    if (!file) return;
    setError(''); setMsg('');
    try {
      await getJson('/api/books-assistant/avatar', {
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream' },
        body: file,
      });
      setV(x => x + 1);
      await load();
      setMsg('Picture saved.');
      changed();
    } catch (e) {
      setError(e.message);
    }
    if (fileRef.current) fileRef.current.value = '';
  };
  const reset = async () => {
    setError(''); setMsg('');
    try { await getJson('/api/books-assistant/avatar', { method: 'DELETE' }); await load(); setMsg('Back to his monogram.'); changed(); } catch (e) { setError(e.message); }
  };
  if (!s) return error ? <p className="bka-hint" role="alert">{error}</p> : <p className="bka-hint">Loading…</p>;
  const mono = String(s.name || '').split(/\s+/).filter(Boolean).map(w => w[0]).slice(0, 2).join('').toUpperCase();
  return (
    <div className="bka-bookseller">
      <p className="bka-hint">A bookseller on every Books page: what to read next, a book's worth and length, where to start a series or an author, books the library lacks (with Want it or Request it), and a tour of each page. He answers questions; he never starts a download. The daily question limit, the monthly budget and web search are the Comic Book Guy settings (Comics › Settings › Comic Book Guy), shared by both.</p>
      <div className="bka-switches">
        <Switch label="Take questions" hint="Off hides his button for everyone." checked={!!s.enabled} onChange={enabled => put({ enabled })} />
      </div>
      <div className="bka-bookseller-row">
        <span className="bka-bookseller-face" aria-hidden="true">{s.avatar ? <img src={`${s.avatar}?v=${v}`} alt="" /> : <span>{mono}</span>}</span>
        <div className="bka-actions">
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={e => upload(e.target.files?.[0])} />
          <button type="button" className="bks-btn" onClick={() => fileRef.current?.click()}>{s.avatar ? 'Change picture' : 'Upload a picture'}</button>
          {s.avatar && <button type="button" className="bks-btn" onClick={reset}>Use the monogram</button>}
        </div>
      </div>
      <form className="bka-bookseller-name" onSubmit={e => { e.preventDefault(); if (name.trim() && name.trim() !== s.name) put({ name: name.trim() }); }}>
        <label className="bka-field">His name<input value={name} maxLength={60} onChange={e => setName(e.target.value)} /></label>
        <button type="submit" className="bks-btn" disabled={!name.trim() || name.trim() === s.name}>Save name</button>
      </form>
      {msg && <p className="bka-hint" role="status">{msg}</p>}
      {error && <p className="bka-hint bka-error" role="alert">{error}</p>}
      <BooksellerUsage />
    </div>
  );
}

// His usage and feedback (2026-12-05, like Comic Book Guy's in Settings): his questions, recap notes and second opinions,
// who asked, and the thumbs-down with the question and answer. Costs are estimates; the month's budget is shared.
function BooksellerUsage() {
  const [days, setDays] = useState(14), [usage, setUsage] = useState(null), [report, setReport] = useState('recent');
  useEffect(() => { setUsage(null); getJson(`/api/assistant/usage?days=${days}&side=books`).then(setUsage, () => setUsage(false)); }, [days]);
  const money = n => `$${(n || 0).toFixed(n < 1 ? 3 : 2)}`;
  return (
    <div className="bka-bookseller-usage">
      <div className="bka-bookseller-usage-head">
        <h3>Usage &amp; feedback</h3>
        <select value={days} onChange={e => setDays(parseInt(e.target.value, 10))} aria-label="Period">
          {[7, 14, 30, 90].map(d => (
            <option key={d} value={d}>
              Last {d} days
            </option>
          ))}
        </select>
      </div>
      {usage === null ? (
        <p className="bka-hint">Loading…</p>
      ) : usage === false ? (
        <p className="bka-hint">Usage could not be loaded.</p>
      ) : (
        <>
          <p className="bka-hint">
            {usage.total.questions} questions · {money(usage.total.cost)} est. (with recap notes and second opinions) ·{' '}
            {usage.total.web_searches || 0} web searches · {usage.total.errors} errors.
            {usage.month_cost != null && (
              <>
                {' '}
                Both assistants this month: <b>{money(usage.month_cost)}</b>.
              </>
            )}
          </p>
          <label className="bka-field">
            Report
            <select value={report} onChange={e => setReport(e.target.value)}>
              <option value="recent">Recent</option>
              <option value="user">By user</option>
              <option value="feedback">Feedback</option>
            </select>
          </label>
          {report === 'user' && <UsageTable title="By user" rows={usage.by_user} money={money} />}
          {report === 'feedback' && usage.feedback && <FeedbackCard fb={usage.feedback} />}
          {report === 'recent' &&
            (usage.recent?.length ? <RecentQuestions rows={usage.recent} money={money} /> : <p className="bka-hint">Nothing yet.</p>)}
        </>
      )}
    </div>
  );
}
