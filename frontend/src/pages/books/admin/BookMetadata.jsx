import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams, useLocation } from 'react-router-dom';
import { BkLoading, BkError } from '../ui';
import { getJson, sqlTime } from '../booksApi';
import { SOURCE } from './BooksAdmin';
import { AiInfo, fmtCost } from '../../../components/AiInfo';
import './booksAdmin.css';
import SecondOpinion from '../assistant/SecondOpinion';

// One book's metadata (admins; /books/book/:id/metadata; 2026-11-26, design doc "Metadata standard"):
//   Record   every field of the standard record, where it came from, and which fields are locked
//   Look up  ask Open Library, Hardcover and Google Books; their raw answers, how Omnibus read them, and the
//            record they make together; apply it or pick one candidate
//   Edit     change fields by hand (they are locked against lookups and scans)
//   Write    see exactly what writing will change on disk, then write
const post = (url, body, method = 'POST') => getJson(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
const show = v => (v == null || v === '' || (Array.isArray(v) && !v.length) ? '—' : Array.isArray(v) ? v.join(', ') : String(v));
const ROWS = [
  ['title', 'Title'], ['subtitle', 'Subtitle'], ['authors', 'People'], ['series', 'Series'], ['line', 'Publisher line'], ['firstPublished', 'First published'], ['year', 'Year'],
  ['publisher', 'Publisher'], ['editionDate', 'Edition date'], ['language', 'Language'], ['isbn', 'ISBN'], ['pages', 'Pages'], ['genres', 'Genres'],
  ['tags', 'Tags'], ['kind', 'Kind'], ['audience', 'Audience'], ['description', 'Description'],
];
// The book's cover as the Books pages show it, or "none" when it has none.
function CurrentCover({ id, v }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [id, v]);
  if (failed) return <span className="bks-muted">None</span>;
  return <img className="bka-cover" src={`/api/bookshelf/covers/${encodeURIComponent(id)}?v=${encodeURIComponent(v)}`} alt="" onError={() => setFailed(true)} />;
}
// Pick a cover with a click (2026-11-27, user: some books grab bad covers): the covers the lookups found, bigger
// thumbnails, and the files' own. The pick is locked (lookups leave it).
// 2026-12-03 (user: covers apart from a lookup, to match a series' art): opening it also asks the sources for every
// cover they have of the book (each Hardcover edition with its publisher, year and format; Open Library's and Google
// Books' editions). A publisher filter narrows them to one printing; other-language editions wait behind a tick.
// After a Hardcover edition's cover is chosen for a book in a series, "Match the rest of the series" finds that
// publisher's covers for the series' other books, side by side with their own, and sets the ones kept.
const FORMAT = f => String(f || '').replace(/mass market paperback/i, 'Mass market').replace(/paperback/i, 'Paperback').replace(/hardcover/i, 'Hardcover');
// One cover to pick: shown whole (scaled into the thumbnail, never cut), with its size in pixels once it has loaded
// (user, 2026-12-03). A picture too small to be a cover (Open Library's 1×1 "no cover") is not offered.
function CoverOption({ c, cap, title, picked, busy, onPick }) {
  const [size, setSize] = useState(null);
  return (
    <button
      type="button"
      className={`bka-cover-option${picked ? ' is-picked' : ''}`}
      disabled={!!busy}
      onClick={() => onPick(c)}
      title={title}
    >
      <img
        src={c.url}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={e => {
          e.currentTarget.closest('button').hidden = true;
        }}
        onLoad={e => {
          const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
          if (w < 50 || h < 80) e.currentTarget.closest('button').hidden = true;
          else setSize([w, h]);
        }}
      />
      <span className="bka-cover-cap">{busy === c.url ? 'Saving…' : cap}</span>
      <span
        className={`bka-cover-size${size && size[1] < 600 ? ' is-small' : ''}`}
        title={size && size[1] < 600 ? 'Small: may look soft on large screens' : undefined}
      >
        {size ? `${size[0]} × ${size[1]}` : '\u00a0'}
      </span>
    </button>
  );
}
export function CoverPicker({ id, current, onChosen, series = null }) {
  const [open, setOpen] = useState(false);
  const [covers, setCovers] = useState(null);
  const [found, setFound] = useState(null), [problems, setProblems] = useState([]);
  const [publisher, setPublisher] = useState(''), [others, setOthers] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [picked, setPicked] = useState(null);     // the edition just chosen (for Match the rest of the series)
  const [match, setMatch] = useState(null), [keep, setKeep] = useState({}), [applied, setApplied] = useState('');
  useEffect(() => {
    if (!open || covers) return;
    getJson(`/api/admin/bookshelf/books/${encodeURIComponent(id)}/covers`).then(d => setCovers(d.covers), e => setError(e.message));
    getJson(`/api/admin/bookshelf/books/${encodeURIComponent(id)}/covers/search`).then(
      d => {
        setFound(d.covers || []);
        setProblems(d.problems || []);
      },
      e => {
        setFound([]);
        setProblems([e.message]);
      }
    );
  }, [open, covers, id]);
  useEffect(() => { setCovers(null); setFound(null); setPicked(null); setMatch(null); }, [id]);
  const choose = async c => {
    const url = c?.url || null;
    setBusy(url || 'file'); setError(''); setApplied('');
    try {
      await post(`/api/admin/bookshelf/books/${encodeURIComponent(id)}/cover`, { url }, 'PUT');
      await onChosen();
      if (c?.source === 'hardcover' && c.publisher && series) { setPicked(c); setMatch(null); }
      else setOpen(false);
    } catch (e) { setError(e.message); }
    setBusy('');
  };
  async function findMatch() {
    setBusy('match'); setError('');
    try {
      const r = await post(`/api/admin/bookshelf/books/${encodeURIComponent(id)}/covers/series`, { publisher: picked.publisher, format: picked.format || null, year: picked.year || null });
      setMatch(r); setKeep(Object.fromEntries(r.books.filter(b => b.cover).map(b => [b.id, true])));
    } catch (e) { setError(e.message); }
    setBusy('');
  }
  async function applyMatch() {
    const rows = match.books.filter(b => b.cover && keep[b.id]);
    setBusy('apply'); setError('');
    let n = 0;
    for (const b of rows) {
      try { await post(`/api/admin/bookshelf/books/${encodeURIComponent(b.id)}/cover`, { url: b.cover.url }, 'PUT'); n++; }
      catch (e) { setError(`${b.title}: ${e.message}`); }
    }
    setApplied(`${n} of ${rows.length} cover${rows.length === 1 ? '' : 's'} set from ${match.publisher}.`);
    setBusy('');
  }
  if (!open) return <button type="button" className="bks-btn bka-small bka-cover-choose" onClick={() => setOpen(true)}>Choose a cover…</button>;
  const publishers = [...new Set((found || []).filter(c => c.publisher && (others || !c.other)).map(c => c.publisher))].sort((a, b) => a.localeCompare(b));
  const shown = (found || []).filter(c => (others || !c.other) && (!publisher || c.publisher === publisher));
  const hidden = (found || []).filter(c => c.other).length;
  const option = (c, cap, title) => <CoverOption key={c.url} c={c} cap={cap} title={title} picked={picked?.url === c.url} busy={busy} onPick={choose} />;
  return (
    <div className="bka-cover-picker">
      {picked && (
        <div className="bka-cover-match">
          <p>
            Cover set: {picked.publisher}
            {picked.year ? `, ${picked.year}` : ''}
            {picked.format ? ` · ${FORMAT(picked.format)}` : ''}.
          </p>
          {!match && (
            <button type="button" className="bks-btn bka-small" disabled={!!busy} onClick={findMatch}>
              {busy === 'match' ? 'Looking for the series’ covers…' : `Match the rest of ${series}: use ${picked.publisher}’s covers`}
            </button>
          )}
          {match && (
            <>
              <p className="bka-hint">
                {match.publisher}’s edition covers for the other books in {match.series.name}. Untick any to leave its cover as it is.
              </p>
              <ul className="bka-match-list">
                {match.books.map(b => (
                  <li key={b.id}>
                    <label>
                      <input
                        type="checkbox"
                        disabled={!b.cover || !!busy}
                        checked={!!(b.cover && keep[b.id])}
                        onChange={e => setKeep(k => ({ ...k, [b.id]: e.target.checked }))}
                      />
                      <span className="bka-match-title">
                        {b.position ? `#${b.position} · ` : ''}
                        {b.title}
                      </span>
                    </label>
                    <span className="bka-match-pair">
                      <CurrentCover id={b.id} v={applied ? 'after' : 'before'} />
                      <span aria-hidden="true">→</span>
                      {b.cover ? (
                        <img
                          className="bka-cover"
                          src={b.cover.url}
                          alt=""
                          referrerPolicy="no-referrer"
                          title={`${b.cover.publisher || ''}${b.cover.year ? ', ' + b.cover.year : ''}`}
                        />
                      ) : (
                        <span className="bks-muted">No {match.publisher} edition with a cover</span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
              {!applied && (
                <button
                  type="button"
                  className="bks-btn bks-btn-primary bka-small"
                  disabled={!!busy || !match.books.some(b => b.cover && keep[b.id])}
                  onClick={applyMatch}
                >
                  {busy === 'apply'
                    ? 'Setting covers…'
                    : `Use these for ${match.books.filter(b => b.cover && keep[b.id]).length} book${match.books.filter(b => b.cover && keep[b.id]).length === 1 ? '' : 's'}`}
                </button>
              )}
              {applied && (
                <p className="bka-hint" role="status">
                  {applied}
                </p>
              )}
            </>
          )}
        </div>
      )}
      <div className="bka-cover-tools">
        {found === null ? (
          <p className="bka-hint">Looking at Hardcover, Open Library and Google Books…</p>
        ) : (
          <>
            <label>
              Publisher{' '}
              <select value={publisher} onChange={e => setPublisher(e.target.value)}>
                <option value="">All ({(found || []).filter(c => others || !c.other).length})</option>
                {publishers.map(p => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </label>
            {hidden > 0 && (
              <label>
                <input type="checkbox" checked={others} onChange={e => setOthers(e.target.checked)} /> Other-language editions ({hidden})
              </label>
            )}
          </>
        )}
      </div>
      {problems.length > 0 && <p className="bka-hint">Not reached: {problems.join(' · ')}</p>}
      {found && !shown.length && <p className="bka-hint">No edition covers found{publisher ? ` from ${publisher}` : ''}.</p>}
      <div className="bka-cover-grid">
        {current && current !== 'file' && (
          <button
            type="button"
            className="bka-cover-option"
            disabled={!!busy}
            onClick={() => choose(null)}
            title="Use the cover in the book's own files"
          >
            <span className="bka-cover-none">Files' own cover</span>
            <span className="bka-cover-cap">{busy === 'file' ? 'Saving…' : 'Files'}</span>
          </button>
        )}
        {shown.map(c =>
          option(
            c,
            [c.publisher || SOURCE[c.source] || c.source, c.year].filter(Boolean).join(' · '),
            [c.title, c.publisher, c.year, FORMAT(c.format), SOURCE[c.source] || c.source].filter(Boolean).join(' · ')
          )
        )}
      </div>
      {covers?.length > 0 && (
        <>
          <h4 className="bka-cover-head">From the lookups</h4>
          <div className="bka-cover-grid">
            {covers
              .filter(c => !(found || []).some(f => f.url === c.url))
              .map(c =>
                option(
                  c,
                  `${SOURCE[c.source] || c.source}${c.matched ? ' ✓' : ''}`,
                  `${c.title || ''} · ${SOURCE[c.source] || c.source}${c.matched ? ' (matched)' : ''}`
                )
              )}
          </div>
        </>
      )}
      <div className="bka-actions">
        <button
          type="button"
          className="bks-btn bka-small"
          onClick={() => {
            setOpen(false);
            setPicked(null);
            setMatch(null);
            setApplied('');
          }}
        >
          Close
        </button>
      </div>
      {error && (
        <p className="bka-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

// "hardcover+google" (genres and tags come from several sources) → "Hardcover + Google Books".
const srcLabel = v => (v ? String(v).split('+').map(x => SOURCE[x] || x).join(' + ') : '');
function valueOf(r, k) {
  if (k === 'authors') return (r.people || r.authors || []).map(p => `${p.name}${p.role && p.role !== 'author' ? ` (${p.role})` : ''}`);
  // Every series the book is in, the main one first (2026-11-27).
  if (k === 'series') {
    const all = r.seriesAll?.length ? r.seriesAll : r.series ? [{ name: r.series, position: r.seriesIndex, main: true }, ...(r.seriesAlso || [])] : [];
    return all.length ? all.map(s => `${s.name}${s.position ? ` #${s.position}` : ''}${all.length > 1 && s.main ? ' (main)' : ''}`).join('; ') : null;
  }
  if (k === 'line') return r.line ? `${r.line}${r.lineIndex ? ` #${r.lineIndex}` : ''}` : null;
  return r[k];
}

// A book's identifiers (2026-12-01): each with a link to its source where there is one, the other books that have it
// too, and × to remove one that is not this book's (a number left over from a book once joined to it). Removed ones are
// never added back by scans or lookups; they can be put back here.
const ID_LINKS = {
  isbn: v => `https://openlibrary.org/isbn/${v}`, openlibrary_work: v => `https://openlibrary.org/works/${v}`, openlibrary_edition: v => `https://openlibrary.org/books/${v}`,
  google: v => `https://books.google.com/books?id=${v}`, hardcover: v => (/^\d+$/.test(v) ? null : `https://hardcover.app/books/${v}`), asin: v => `https://www.amazon.com/dp/${v}`,
};
const ID_NAMES = {
  isbn: 'ISBN',
  asin: 'ASIN',
  google: 'Google Books',
  hardcover: 'Hardcover',
  openlibrary_work: 'Open Library work',
  openlibrary_edition: 'Open Library edition',
  calibre_uuid: 'Book id in its files',
};
function Identifiers({ rec, busy, act, id, reload, editing }) {
  const remove = i =>
    act(`id:${i.scheme}:${i.value}`, async () => {
      await getJson(
        `/api/admin/bookshelf/books/${encodeURIComponent(id)}/identifiers?scheme=${encodeURIComponent(i.scheme)}&value=${encodeURIComponent(i.value)}`,
        { method: 'DELETE' }
      );
      await reload();
    });
  const restore = i => act(`id:${i.scheme}:${i.value}`, async () => { await post(`/api/admin/bookshelf/books/${encodeURIComponent(id)}/identifiers`, i); await reload(); });
  if (!rec.identifiers.length && !rec.removedIdentifiers?.length) return '—';
  return <>
    <ul className="bka-ids">{rec.identifiers.map(i => {
      const link = ID_LINKS[i.scheme]?.(i.value);
      return (
        <li key={`${i.scheme}:${i.value}`} className={i.alsoOn?.length ? 'is-shared' : ''}>
          <span className="bka-id-scheme">{ID_NAMES[i.scheme] || i.scheme}</span>
          {link ? (
            <a href={link} target="_blank" rel="noopener noreferrer">
              {i.value}
            </a>
          ) : (
            <span>{i.value}</span>
          )}
          {i.alsoOn?.length > 0 && (
            <span className="bka-id-also">
              also on{' '}
              {i.alsoOn.map((b, n) => (
                <React.Fragment key={b.id}>
                  {n > 0 && ', '}
                  <Link to={`/books/book/${encodeURIComponent(b.id)}/metadata`}>{b.title}</Link>
                </React.Fragment>
              ))}
            </span>
          )}
          {editing && i.scheme !== 'calibre_uuid' && (
            <button
              type="button"
              className="bka-id-remove"
              disabled={!!busy}
              onClick={() => remove(i)}
              aria-label={`Remove ${ID_NAMES[i.scheme] || i.scheme} ${i.value}`}
              title="Not this book's: remove it (scans and lookups will not add it back)"
            >
              ×
            </button>
          )}
        </li>
      );
    })}</ul>
    {editing && rec.removedIdentifiers?.length > 0 && <p className="bka-hint">Removed: {rec.removedIdentifiers.map((i, n) => <React.Fragment key={`${i.scheme}:${i.value}`}>{n > 0 && ' · '}
      {ID_NAMES[i.scheme] || i.scheme} {i.value} <button type="button" className="bka-linkbtn" disabled={!!busy} onClick={() => restore(i)}>put back</button></React.Fragment>)}</p>}
  </>;
}

export default function BookMetadata({ onRecordLoaded }) {
  const { id } = useParams();
  const [rec, setRec] = useState(null);
  const [error, setError] = useState(null);
  const [lab, setLab] = useState(null);
  const [busy, setBusy] = useState('');
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const editing = params.get('edit') === '1';
  const setEditing = open => setParams(open ? { edit: '1' } : {}, { replace: true, state: location.state });
  const [plan, setPlan] = useState(null);
  const [result, setResult] = useState(null);
  const [confirmWrite, setConfirmWrite] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const load = useCallback(
    () =>
      getJson(`/api/admin/bookshelf/books/${encodeURIComponent(id)}/record`).then(
        r => {
          setRec(r);
          setError(null);
          onRecordLoaded();
        },
        e => setError(e.message)
      ),
    [id, onRecordLoaded]
  );
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (rec) document.title = `Metadata · ${rec.title} · Omnibus`; }, [rec]);
  const act = async (name, fn) => { setBusy(name); setError(null); try { await fn(); } catch (e) { setError(e.message); } setBusy(''); };

  const lookup = () => act('lookup', async () => { setLab(await post(`/api/admin/bookshelf/books/${id}/lookup`)); });
  const applyLab = () =>
    act('apply', async () => {
      await post(`/api/admin/bookshelf/books/${id}/apply`, { record: lab.record, from: lab.from, by: 'lookup' });
      setLab(null);
      setPlan(null);
      await load();
    });
  const pick = c =>
    act(`pick:${c.source}:${c.sourceId}`, async () => {
      await post(`/api/admin/bookshelf/books/${id}/pick`, { source: c.source, sourceId: c.sourceId });
      setLab(null);
      setPlan(null);
      await load();
    });
  const unlock = k => act(`unlock:${k}`, async () => { await post(`/api/admin/bookshelf/books/${id}`, { unlock: [k] }, 'PUT'); await load(); });
  const preview = () => act('plan', async () => { setPlan(await getJson(`/api/admin/bookshelf/books/${id}/write-plan`)); setResult(null); setConfirmWrite(false); });
  const reset = () =>
    act('reset', async () => {
      await post(`/api/admin/bookshelf/books/${id}/reset`);
      setConfirmReset(false);
      setLab(null);
      setPlan(null);
      setResult(null);
      setEditing(false);
      await load();
    });
  // Library (2026-11-27): automatic by kind, or pinned to one; the files move on the next write.
  const pinLibrary = v => act('library', async () => { await post(`/api/admin/bookshelf/books/${id}/library`, { library: v || null }, 'PUT'); setPlan(null); await load(); });
  const write = () =>
    act('write', async () => {
      setResult(await post(`/api/admin/bookshelf/books/${id}/write`));
      setConfirmWrite(false);
      await load();
      setPlan(await getJson(`/api/admin/bookshelf/books/${id}/write-plan`));
    });

  if (error && !rec) return <div className="bka-page"><BkError onRetry={load}>{error}</BkError></div>;
  if (!rec) return <div className="bka-page"><BkLoading /></div>;
  const locked = new Set(rec.locked || []);
  const identifiers = <Identifiers rec={rec} busy={busy} act={act} id={id} editing={editing} reload={() => { setPlan(null); return load(); }} />;
  return (
    <div className="bka-page">
      <p className="bks-muted">
        {STATUS_TEXT[rec.status || 'new']}
        {rec.lookedUpAt && ` · looked up ${sqlTime(rec.lookedUpAt)}`}
        {rec.written.at && ` · written ${sqlTime(rec.written.at)}${rec.written.current ? '' : ' (changed since)'}`}
      </p>
      {error && (
        <p className="bka-error" role="alert">
          {error}
        </p>
      )}

      <section className="bka-card">
        <div className="bka-card-head">
          <h2>Record</h2>
          <div className="bka-actions">
            <button type="button" className="bks-btn" onClick={() => setEditing(!editing)}>
              {editing ? 'Close editor' : 'Edit'}
            </button>
            <button type="button" className="bks-btn bks-btn-primary" disabled={!!busy} onClick={lookup}>
              {busy === 'lookup' ? 'Looking up…' : 'Look up'}
            </button>
          </div>
        </div>
        {editing ? (
          <>
            <Editor
              rec={rec}
              onSaved={async () => {
                setEditing(false);
                setPlan(null);
                await load();
              }}
            />
            <section aria-label="Edit identifiers">
              <h3>Identifiers</h3>
              {identifiers}
            </section>
          </>
        ) : (
          <table className="bka-record">
            <tbody>
              {ROWS.map(([k, label]) => (
                <tr key={k}>
                  <th scope="row">{label}</th>
                  <td className={k === 'description' ? 'bka-desc' : ''}>{show(valueOf(rec, k))}</td>
                  <td className="bka-src">
                    {srcLabel(rec.sources?.[k])}
                    {locked.has(k) && (
                      <button
                        type="button"
                        className="bka-lock"
                        title="Locked: lookups and scans leave it. Unlock?"
                        onClick={() => unlock(k)}
                      >
                        locked ✕
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              <tr>
                <th scope="row">Cover</th>
                <td>
                  <CurrentCover id={id} v={rec.coverKey || rec.sources?.cover || 'file'} />
                  <CoverPicker
                    id={id}
                    current={rec.coverKey}
                    onChosen={load}
                    series={seriesListOf(rec).find(x => x.main)?.name || seriesListOf(rec)[0]?.name || null}
                  />
                </td>
                <td className="bka-src">
                  {rec.sources?.cover ? srcLabel(rec.sources.cover) : 'Files'}
                  {locked.has('cover') && (
                    <button type="button" className="bka-lock" title="Locked: lookups leave it. Unlock?" onClick={() => unlock('cover')}>
                      locked ✕
                    </button>
                  )}
                </td>
              </tr>
              <tr>
                <th scope="row">Identifiers</th>
                <td colSpan={2}>{identifiers}</td>
              </tr>
            </tbody>
          </table>
        )}
      </section>

      <BookAi
        id={id}
        rec={rec}
        onChanged={async () => {
          setPlan(null);
          await load();
        }}
      />
      {/* The bookseller's second opinion on the record (2026-12-05, round 3): Apply makes the same edit as Edit. */}
      <section className="bka-card">
        <div className="bka-card-head">
          <h2>Second opinion</h2>
        </div>
        <p className="bka-hint">
          The bookseller checks the record against the file's first pages and what he knows; Apply makes his correction as an edit.
        </p>
        <SecondOpinion
          subject="record"
          id={id}
          what="this book's record"
          onApplied={async () => {
            setPlan(null);
            await load();
          }}
        />
      </section>

      {lab && <Lab lab={lab} rec={rec} busy={busy} onApply={applyLab} onPick={pick} />}

      <section className="bka-card">
        <div className="bka-card-head">
          <h2>Write to disk</h2>
          <div className="bka-actions">
            <button type="button" className="bks-btn" disabled={!!busy} onClick={preview}>
              {busy === 'plan' ? 'Checking…' : 'Preview'}
            </button>
          </div>
        </div>
        {rec.library && <LibraryPick lib={rec.library} busy={!!busy} onPick={pinLibrary} />}
        {!plan && (
          <p className="bka-hint">Shows every file that will be written or deleted, and the metadata.opf text, before anything changes.</p>
        )}
        {plan && (
          <>
            {plan.filing?.moves?.length > 0 && (
              <>
                <p className="bka-hint">Filed first (Manage library › Renaming & folders), then written at the new place:</p>
                <ul className="bka-plan">
                  {plan.filing.moves.map(m => (
                    <li key={m.from}>
                      <span className="bka-plan-act bka-act-write">move</span>
                      <code>{m.from}</code> → <code>{m.to}</code>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {plan.filing && !plan.filing.on && <p className="bka-hint">Renaming is switched off, so the files stay where they are.</p>}
            <ul className="bka-plan">
              <li>
                <span className="bka-plan-act bka-act-write">{plan.alone ? 'write' : 'write (shared folder)'}</span>
                <code>
                  {plan.filing?.moves?.length ? `${plan.filing.moves[0].to.replace(/\.[^.\/]+$/, '')}.opf (after the move)` : plan.sidecar}
                </code>
              </li>
              {plan.files.map(f => (
                <li key={f.path}>
                  <span className={`bka-plan-act ${f.action === 'unchanged' ? '' : 'bka-act-write'}`}>{f.action}</span>
                  <code>{f.path}</code>
                </li>
              ))}
              {plan.delete.map(p => (
                <li key={p}>
                  <span className="bka-plan-act bka-act-delete">delete</span>
                  <code>{p}</code>
                </li>
              ))}
            </ul>
            {plan.outside?.length > 0 && (
              <p className="bka-error">Outside the books folder, so writing is refused: {plan.outside.join(', ')}</p>
            )}
            <details className="bka-opf">
              <summary>metadata.opf as it will be written</summary>
              <pre>{plan.opf}</pre>
            </details>
            <div className="bka-actions">
              {!confirmWrite ? (
                <button
                  type="button"
                  className="bks-btn bks-btn-primary"
                  disabled={!!busy || plan.outside?.length > 0}
                  onClick={() => setConfirmWrite(true)}
                >
                  Write…
                </button>
              ) : (
                <>
                  <button type="button" className="bks-btn bks-btn-primary bka-danger" disabled={!!busy} onClick={write}>
                    {busy === 'write'
                      ? 'Writing…'
                      : `Yes, write${plan.delete.length ? ` and delete ${plan.delete.length} old file${plan.delete.length === 1 ? '' : 's'}` : ''}`}
                  </button>
                  <button type="button" className="bks-btn" onClick={() => setConfirmWrite(false)}>
                    Cancel
                  </button>
                </>
              )}
            </div>
          </>
        )}
        {result && (
          <div className="bka-job" role="status">
            <p>
              {result.filed?.length ? `Filed (${result.filed.length} file${result.filed.length === 1 ? '' : 's'} moved). ` : ''}Written:{' '}
              {result.sidecar ? 'metadata file' : 'no metadata file'}
              {result.files.length ? `, ${result.files.length} book file${result.files.length === 1 ? '' : 's'}` : ''}
              {result.deleted.length ? `; deleted ${result.deleted.length} old file${result.deleted.length === 1 ? '' : 's'}` : ''}.
            </p>
            {[...result.skipped.map(x => `Skipped ${x}`), ...result.errors].map(x => (
              <p key={x} className={/Skipped/.test(x) ? 'bks-muted' : 'bka-error'}>
                {x}
              </p>
            ))}
          </div>
        )}
      </section>
      <details
        className="bka-card"
        onToggle={e => {
          if (!e.currentTarget.open) setConfirmReset(false);
        }}
      >
        <summary>Reset metadata</summary>
        <p className="bka-hint">
          Rebuild the catalog record from this book’s files. This clears lookup results, edits, locks, and any cover chosen from a source.
          {rec.written.at && ' Omnibus will read the saved metadata.opf.'}
        </p>
        {confirmReset ? (
          <div className="bka-confirm" role="alert">
            <p>Reset the metadata for “{rec.title}”?</p>
            <div className="bka-actions">
              <button type="button" className="bks-btn bka-danger" disabled={!!busy} onClick={reset}>
                {busy === 'reset' ? 'Resetting…' : 'Yes, reset'}
              </button>
              <button type="button" className="bks-btn" onClick={() => setConfirmReset(false)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="bks-btn" disabled={!!busy} onClick={() => setConfirmReset(true)}>
            Reset from files…
          </button>
        )}
      </details>
    </div>
  );
}
const STATUS_TEXT = { new: 'Not looked up yet', matched: 'Matched, not applied', settled: 'Settled', edited: 'Edited by hand', review: 'Waiting for review', none: 'No match found' };

// The lookup lab: per source, what was asked, any refusal, the candidates (with their raw answer), then the
// record the sure ones make, beside the current one.
// A settled book (2026-11-27): the comparison is folded away under "What the sources said"; applying it keeps
// what the AI review, the web and an admin set.
const KEPT = { assistant: 'set by the AI review, kept', web: 'found on the web, kept' };
function Lab({ lab, rec, busy, onApply, onPick }) {
  const changed = ROWS.filter(
    ([k]) =>
      lab.record[k] !== undefined ||
      (k === 'authors' && lab.record.authors) ||
      (k === 'series' && lab.record.series !== undefined) ||
      (k === 'line' && lab.record.line !== undefined)
  );
  const settled = ['settled', 'edited'].includes(rec.status);
  const reviewed = Object.values(rec.sources || {}).some(v => KEPT[v]);
  const body = (
    <>
      {lab.status === 'matched' && (
        <table className="bka-record bka-diff">
          <thead>
            <tr>
              <th />
              <th>Now</th>
              <th>From the lookup</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {changed.map(([k, label]) => {
              const now = show(valueOf(rec, k)),
                next = show(valueOf(lab.record, k));
              return (
                <tr key={k} className={now !== next ? 'is-changed' : ''}>
                  <th scope="row">{label}</th>
                  <td className={k === 'description' ? 'bka-desc' : ''}>{now}</td>
                  <td className={k === 'description' ? 'bka-desc' : ''}>{next}</td>
                  <td className="bka-src">
                    {srcLabel(lab.from[k])}
                    {(rec.locked || []).includes(k) ? ' · locked, kept' : KEPT[rec.sources?.[k]] ? ` · ${KEPT[rec.sources[k]]}` : ''}
                  </td>
                </tr>
              );
            })}
            {lab.record.coverUrls?.length > 0 && (
              <tr>
                <th scope="row">Cover</th>
                <td>
                  <CurrentCover id={rec.id} v={rec.sources?.cover || 'file'} />
                </td>
                <td>
                  <span className="bka-cover-list">
                    {lab.record.coverUrls.slice(0, 4).map(c => (
                      <img
                        key={c.url}
                        className="bka-cover"
                        src={c.url}
                        alt=""
                        title={SOURCE[c.source]}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                      />
                    ))}
                  </span>
                  <span className="bka-hint">
                    Tried in this order when applied. Taken only if book-shaped, at least 400 px tall, and clearly larger than the files'
                    own cover; otherwise the cover stays. To pick one yourself: Record › Cover › Choose a cover.
                  </span>
                </td>
                <td className="bka-src">
                  {lab.record.coverUrls
                    .map(c => SOURCE[c.source])
                    .filter((v, i, a) => a.indexOf(v) === i)
                    .join(', ')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
      <div className="bka-sources">
        {Object.entries(lab.bySource).map(([name, s]) => (
          <div key={name} className="bka-source">
            <h3>{SOURCE[name]}</h3>
            <p className="bka-hint">
              {s.asked.length ? `Asked by ${s.asked.join(', then ')}.` : 'Not asked (no ISBN, and the title says nothing).'}
            </p>
            {s.error && <p className="bka-error">{s.error}</p>}
            {s.problems?.map(p => (
              <p key={p} className="bks-muted">
                Answer had to be asked again more simply: {p}
              </p>
            ))}
            {!s.candidates.length && !s.error && <p className="bks-muted">No candidates.</p>}
            <ul className="bka-cands">
              {s.candidates.map(c => (
                <li key={c.sourceId} className={`bka-cand${c.sure ? ' is-sure' : ''}`}>
                  <span className="bka-cand-cover">
                    {c.coverUrl ? <img src={c.coverUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : null}
                  </span>
                  <span className="bka-cand-text">
                    <strong>
                      {c.title}
                      {c.subtitle ? `: ${c.subtitle}` : ''}
                    </strong>
                    <span>
                      {(c.authors || []).map(a => a.name).join(', ')}
                      {c.firstPublished ? ` · ${String(c.firstPublished).slice(0, 4)}` : ''}
                      {c.publisher ? ` · ${c.publisher}` : ''}
                    </span>
                    <span className="bka-src">
                      {c.sure
                        ? c.match.agrees
                          ? `sure · agrees with ${c.match.agrees.map(x => SOURCE[x]).join(', ')}`
                          : 'sure'
                        : `${Math.round(c.match.score * 100)}%`}
                      {c.match.byIsbn ? ' · same ISBN' : ''}
                      {c.url && (
                        <>
                          {' '}
                          ·{' '}
                          <a href={c.url} target="_blank" rel="noreferrer">
                            view
                          </a>
                        </>
                      )}
                    </span>
                    {c.raw && (
                      <details>
                        <summary>Raw answer</summary>
                        <pre>{JSON.stringify(c.raw, null, 2).slice(0, 20000)}</pre>
                      </details>
                    )}
                  </span>
                  {!c.sure && (
                    <button type="button" className="bks-btn" disabled={!!busy} onClick={() => onPick(c)}>
                      Use this
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </>
  );
  return (
    <section className="bka-card">
      <div className="bka-card-head">
        <h2>
          Lookup:{' '}
          {lab.status === 'matched'
            ? `sure match from ${lab.sure.map(s => SOURCE[s]).join(', ')}`
            : lab.status === 'review'
              ? 'possible matches, none sure'
              : lab.status === 'unavailable'
                ? 'no source could be reached (the book stays not looked up)'
                : 'nothing found'}
        </h2>
        {lab.status === 'matched' && (
          <div className="bka-actions">
            <button type="button" className="bks-btn bks-btn-primary" disabled={!!busy} onClick={onApply}>
              {busy === 'apply' ? 'Applying…' : 'Apply this record'}
            </button>
          </div>
        )}
      </div>
      {lab.status === 'matched' && reviewed && (
        <p className="bka-hint">Applying keeps what the AI review and the web set, and what you edited.</p>
      )}
      {settled ? (
        <details className="bka-lab-fold">
          <summary>What the sources said</summary>
          {body}
        </details>
      ) : (
        body
      )}
    </section>
  );
}

// A book's series for the editor: main first. → [{ name, position, main }]
const seriesListOf = rec => (rec.seriesAll?.length ? rec.seriesAll : rec.series ? [{ name: rec.series, position: rec.seriesIndex, main: true }, ...(rec.seriesAlso || [])] : [])
  .map(s => ({ name: s.name, position: s.position || '', main: !!s.main }));

// Every series a book is in (2026-11-27, user: show all of them, add and remove): name, number, which one is the main
// series (its folder and the series written into its files), remove; add another.
function SeriesRows({ list, onChange }) {
  const [names, setNames] = useState([]);
  useEffect(() => { getJson('/api/bookshelf/series?library=all').then(d => setNames((d.series || []).map(s => s.name)), () => {}); }, []);
  const set = (i, patch) => onChange(list.map((x, j) => (j === i ? { ...x, ...patch } : patch.main ? { ...x, main: false } : x)));
  const remove = i => { const next = list.filter((_, j) => j !== i); if (list[i].main && next.length) next[0] = { ...next[0], main: true }; onChange(next); };
  return (
    <fieldset className="bka-field bka-span2 bka-series-rows">
      <legend>Series ({list.length ? 'the main one names its folder' : 'none'})</legend>
      <datalist id="bka-series-names">
        {names.map(n => (
          <option key={n} value={n} />
        ))}
      </datalist>
      {list.map((x, i) => (
        <div className="bka-series-row" key={i}>
          <input
            aria-label="Series name"
            list="bka-series-names"
            value={x.name}
            onChange={e => set(i, { name: e.target.value })}
            placeholder="Series name"
          />
          <input
            aria-label="Number in series"
            className="bka-series-num"
            inputMode="decimal"
            value={x.position}
            onChange={e => set(i, { position: e.target.value })}
            placeholder="#"
          />
          <label className="bka-series-main" title="The series its folder and files are under">
            <input type="radio" name="bka-series-main" checked={!!x.main} onChange={() => set(i, { main: true })} />
            Main
          </label>
          <button type="button" className="bks-btn bka-small" onClick={() => remove(i)} aria-label={`Remove ${x.name || 'this series'}`}>
            Remove
          </button>
        </div>
      ))}
      <button
        type="button"
        className="bks-btn bka-small"
        onClick={() => onChange([...list, { name: '', position: '', main: !list.length }])}
      >
        Add a series
      </button>
    </fieldset>
  );
}

// Edit by hand. Only changed fields are sent; they become locked.
function Editor({ rec, onSaved }) {
  const [isbnDraft, setIsbnDraft] = useState(null);
  const [lists, setLists] = useState({ genres: [], tags: [] });
  const [f, setF] = useState(() => ({
    title: rec.title || '', subtitle: rec.subtitle || '', people: (rec.people || []).map(p => `${p.name}${p.role !== 'author' ? ` (${p.role})` : ''}`).join('; '),
    seriesList: seriesListOf(rec), line: rec.line || '', lineIndex: rec.lineIndex || '', firstPublished: rec.firstPublished || '',
    publisher: rec.publisher || '', editionDate: rec.editionDate || '', language: rec.language || '', pages: rec.pages || '',
    description: rec.description || '', genres: rec.genres || [], tags: rec.tags || [], kind: rec.kind || '', audience: rec.audience || '',
  }));
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => { getJson('/api/admin/bookshelf/genres').then(d => setLists({ genres: d.genres || [], tags: d.tags || [] }), () => {}); }, []);
  const set = k => e => setF(x => ({ ...x, [k]: e.target.value }));
  const save = async e => {
    e.preventDefault(); setSaving(true); setError(null);
    const fields = {};
    const same = (a, b) => JSON.stringify(a ?? '') === JSON.stringify(b ?? '');
    for (const k of ['title', 'subtitle', 'publisher', 'editionDate', 'language', 'description', 'kind', 'audience']) if (!same(f[k], rec[k] || '')) fields[k] = f[k].trim() || null;
    if (isbnDraft !== null && isbnDraft.trim() !== (rec.isbn || '')) fields.isbn = isbnDraft.trim() || null;
    if (!same(f.firstPublished, rec.firstPublished || '')) fields.firstPublished = Number(f.firstPublished) || null;
    if (!same(f.pages, rec.pages || '')) fields.pages = Number(f.pages) || null;
    const list = f.seriesList.filter(x => x.name.trim()).map(x => ({ name: x.name.trim(), position: String(x.position || '').trim() || null, main: !!x.main }));
    if (!same(list, seriesListOf(rec).map(x => ({ ...x, position: x.position || null })))) fields.seriesList = list;
    if (f.line !== (rec.line || '') || f.lineIndex !== (rec.lineIndex || '')) { fields.line = f.line.trim() || null; fields.lineIndex = f.lineIndex.trim() || null; }
    if (!same(f.genres, rec.genres || [])) fields.genres = f.genres;
    if (!same(f.tags, rec.tags || [])) fields.tags = f.tags;
    const people = f.people
      .split(';')
      .map(s => s.trim())
      .filter(Boolean)
      .map(s => {
        const m = /^(.*?)\s*\((editor|translator|illustrator)\)$/i.exec(s);
        return m ? { name: m[1], role: m[2].toLowerCase() } : { name: s, role: 'author' };
      });
    if (!same(people, (rec.people || []).map(p => ({ name: p.name, role: p.role })))) fields.authors = people;
    if (!Object.keys(fields).length) { setSaving(false); return onSaved(); }
    try { await post(`/api/admin/bookshelf/books/${rec.id}`, { fields }, 'PUT'); await onSaved(); } catch (err) { setError(err.message); }
    setSaving(false);
  };
  const input = (k, label, props = {}) => <label className="bka-field"><span>{label}</span><input value={f[k]} onChange={set(k)} {...props} /></label>;
  return (
    <form className="bka-editor" onSubmit={save}>
      <p className="bka-hint">
        Fields you change here are locked: lookups and scans will not replace them. Unlock a field from the record to let sources set it
        again.
      </p>
      <div className="bka-editor-grid">
        {input('title', 'Title', { required: true })}
        {input('subtitle', 'Subtitle')}
        <label className="bka-field bka-span2">
          <span>People (separate with ";", add (editor), (translator) or (illustrator) after a name)</span>
          <input value={f.people} onChange={set('people')} />
        </label>
        <SeriesRows list={f.seriesList} onChange={seriesList => setF(x => ({ ...x, seriesList }))} />
        {input('line', 'Publisher line')}
        {input('lineIndex', 'Number in line')}
        {input('firstPublished', 'First published (year)', { inputMode: 'numeric' })}
        {input('editionDate', 'Edition date')}
        {input('publisher', 'Publisher')}
        {input('language', 'Language (en, fr …)')}
        <label className="bka-field">
          <span>ISBN</span>
          <input value={isbnDraft ?? rec.isbn ?? ''} onChange={e => setIsbnDraft(e.target.value)} />
        </label>
        {input('pages', 'Pages', { inputMode: 'numeric' })}
        <label className="bka-field">
          <span>Kind</span>
          <select value={f.kind} onChange={set('kind')}>
            <option value="">—</option>
            <option value="fiction">Fiction</option>
            <option value="nonfiction">Nonfiction</option>
          </select>
        </label>
        <label className="bka-field">
          <span>Audience</span>
          <select value={f.audience} onChange={set('audience')}>
            <option value="">—</option>
            <option value="adult">Adult</option>
            <option value="young adult">Young adult</option>
            <option value="children">Children</option>
          </select>
        </label>
        <label className="bka-field bka-span2">
          <span>Description</span>
          <textarea rows={7} value={f.description} onChange={set('description')} />
        </label>
        <fieldset className="bka-field bka-span2 bka-genres">
          <legend>Genres (1 to 3)</legend>
          {lists.genres
            .filter(g => !f.kind || g.kind === f.kind || f.genres.includes(g.name))
            .map(g => (
              <label key={g.name} className={f.genres.includes(g.name) ? 'on' : ''}>
                <input
                  type="checkbox"
                  checked={f.genres.includes(g.name)}
                  disabled={!f.genres.includes(g.name) && f.genres.length >= 3}
                  onChange={e =>
                    setF(x => {
                      const genres = e.target.checked ? [...x.genres, g.name] : x.genres.filter(n => n !== g.name);
                      // A tag goes with its genre.
                      return {
                        ...x,
                        genres,
                        tags: x.tags.filter(t => {
                          const p = lists.tags.find(y => y.name === t)?.genre;
                          return !p || genres.includes(p);
                        }),
                      };
                    })
                  }
                />
                {g.name}
              </label>
            ))}
        </fieldset>
        {/* Tags, grouped (2026-12-08, user: "Tags only"): the shelves and sub-genres of the genres ticked above are what
            place the book; then periods, places and forms. Changing them by hand locks them: the book then stands on every
            shelf ticked (no limit of three) and the classifier leaves it alone. Earlier topics and any-genre tags are now
            additional tags: shown only when the book still has one, to take it off. */}
        {(() => {
          const has = n => f.tags.includes(n);
          const toggle = n => e => setF(x => ({ ...x, tags: e.target.checked ? [...x.tags, n] : x.tags.filter(y => y !== n) }));
          const box = t => <label key={t.name} className={has(t.name) ? 'on' : ''}><input type="checkbox" checked={has(t.name)} onChange={toggle(t.name)} />{t.name}</label>;
          const inGenres = t => t.genre && f.genres.includes(t.genre);
          const fictionGenre = g => lists.genres.find(x => x.name === g)?.kind === 'fiction';
          const groups = [
            ['Shelves (non-fiction)', 'Each ticked shelf is a place the book stands, under the subject ticked above.', t => inGenres(t) && t.group === 'Shelf'],
            ['Sub-genres (fiction)', 'Filters inside the genres ticked above.', t => inGenres(t) && !t.group && fictionGenre(t.genre)],
            ['Periods', 'History\'s shelves for non-fiction; the period a novel is set in.', t => t.group === 'Period'],
            ['Places', 'A country brings its region (Regional Studies).', t => t.group === 'Region' || t.group === 'Country'],
            ['Form', null, t => !t.genre && !t.group && !t.kind],
            ['Earlier tags (now additional tags)', 'Untick to take one off; additional tags are kept apart.',
              t => !t.group && has(t.name) && (t.genre ? !fictionGenre(t.genre) : !!t.kind)],
          ];
          const shelfCount = f.tags.filter(n => lists.tags.some(t => t.name === n && inGenres(t) && t.group === 'Shelf')).length;
          return groups.map(([title, help, test]) => {
            const list = lists.tags.filter(test);
            if (!list.length) return null;
            return <fieldset key={title} className="bka-field bka-span2 bka-genres">
              <legend>{title}{title.startsWith('Shelves') && shelfCount > 3 ? ` (${shelfCount}: more than three, kept because you chose them)` : ''}</legend>
              {help && <small className="bka-field-help">{help}</small>}
              {list.map(box)}
            </fieldset>;
          });
        })()}
      </div>
      {error && (
        <p className="bka-error" role="alert">
          {error}
        </p>
      )}
      <div className="bka-actions">
        <button type="submit" className="bks-btn bks-btn-primary" disabled={saving}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  );
}

// The Book Enricher for this book (2026-11-26): what the book still lacks, "Ask the AI", and its answers with
// Undo (applied) or Accept / Dismiss (suggested). The same steps as a run, for one book.
const NEED_TEXT = { lookup: 'not looked up', pick: 'a record to pick', identify: 'its real title (known only by a file name)', series: 'a series', description: 'a description', cover: 'a cover', firstPublished: 'the first-published year' };
const ANSWER_STATUS = { applied: 'Applied', suggested: 'Suggested', nothing: 'Nothing to add', failed: 'Failed', undone: 'Undone', accepted: 'Accepted', dismissed: 'Dismissed' };
const FIELD_TEXT = {
  refresh: 'refreshed from the sources',
  lookup: 'lookup',
  line: 'publisher line',
  pick: 'picked record',
  identity: 'title from its pages',
  genres: 'genres',
  tags: 'tags',
  kind: 'kind',
  audience: 'audience',
  series: 'series',
  seriesIndex: 'series number',
  description: 'description',
  cover: 'cover',
  firstPublished: 'first published',
  year: 'year',
  publisher: 'publisher',
  language: 'language',
  pages: 'pages',
  isbn: 'ISBN',
  title: 'title',
  subtitle: 'subtitle',
  authors: 'authors',
};
const showVal = v => (Array.isArray(v) ? v.join(', ') : v == null || v === '' ? '—' : String(v));
const LOG_SHOWN = new Set(['filled', 'corrected', 'suggested', 'rejected', 'tidied', 'written from the pages', 'filled from the web', 'found on the web', 'locked', 'refreshed']);
// Edition facts the review leaves empty when it cannot tell this file's edition (2026-11-27: Dark Agent's showed
// "Nothing missing" with four of them empty).
const EDITION_FACTS = [['publisher', 'publisher'], ['year', 'year'], ['isbn', 'ISBN'], ['pages', 'pages']];
function BookAi({ id, rec, onChanged }) {
  const [d, setD] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState('');
  const load = useCallback(() => getJson(`/api/admin/bookshelf/books/${encodeURIComponent(id)}/ai`).then(setD, e => setError(e.message)), [id]);
  useEffect(() => { load(); }, [load]);
  const act = async (name, fn) => { setBusy(name); setError(''); try { await fn(); await onChanged?.(); } catch (e) { setError(e.message); } setBusy(''); load(); };
  const send = (url, body) => getJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  if (!d) return null;
  const missing = Object.entries(d.needs || {}).filter(([, v]) => v).map(([k]) => NEED_TEXT[k]).filter(Boolean);
  const emptyEdition = rec ? EDITION_FACTS.filter(([k]) => rec[k] == null || rec[k] === '').map(([, t]) => t) : [];
  // Only the latest review is shown (2026-11-27), with any suggestions accepted from it since.
  const last = d.answers.findIndex(a => a.reason !== 'accepted');
  const shown = last >= 0 ? d.answers.slice(0, last + 1) : d.answers.slice(0, 1);
  return (
    <section className="bka-card bka-bookai">
      <div className="bka-card-head">
        <h2>Book Enricher</h2>
        <div className="bka-actions">
          <button
            type="button"
            className="bks-btn"
            disabled={!!busy || !d.ready}
            title={d.ready ? `Asks ${d.model}` : 'No AI key for this model (Settings › AI)'}
            onClick={() => act('ask', () => send(`/api/admin/bookshelf/books/${encodeURIComponent(id)}/enrich`))}
          >
            {busy === 'ask' ? 'Reviewing…' : 'Review with the AI'}
          </button>
        </div>
      </div>
      <p className="bka-hint">
        {missing.length ? `Still missing: ${missing.join(', ')}.` : 'Nothing missing that the AI fills.'}
        {d.answers.length > 0 &&
          emptyEdition.length > 0 &&
          ` Edition facts left empty (${emptyEdition.join(', ')}): this file's edition could not be confirmed from its own pages or a record with its ISBN.`}{' '}
        Model: {d.model || 'none'}.
        {!d.ready && (
          <>
            {' '}
            No AI key for it: <Link to="/books/settings?group=ai">Settings › AI</Link>.
          </>
        )}
      </p>
      {shown.length > 0 && (
        <ul className="bka-answers">
          {shown.map(a => (
            <li key={a.id}>
              <span className="bka-answer-head">
                {sqlTime(a.at)} · {a.kind === 'genres' ? 'genres retag' : a.reason} · <strong>{ANSWER_STATUS[a.status] || a.status}</strong>
                {a.applied?.length ? `: ${a.applied.map(f => FIELD_TEXT[f] || f).join(', ')}` : ''}
                {a.cost ? ` · ${fmtCost(a.cost)}` : ''}
                {a.error ? ` · ${a.error}` : ''}
                <AiInfo job={a.jobId} />
              </span>
              {a.undoable && (
                <button
                  type="button"
                  className="bks-btn bka-small"
                  disabled={!!busy}
                  onClick={() => act(`undo:${a.id}`, () => send(`/api/admin/bookshelf/ai/answers/${a.id}/undo`))}
                >
                  Undo
                </button>
              )}
              {a.log?.some(l => LOG_SHOWN.has(l.status)) && (
                <ul className="bka-log">
                  {a.log
                    .filter(l => LOG_SHOWN.has(l.status))
                    .map((l, i) => (
                      <li key={i} className={`bka-log-${String(l.status).split(' ')[0]}`}>
                        <strong>{FIELD_TEXT[l.field] || l.field}</strong> {l.status}
                        {l.value != null && l.field !== 'description'
                          ? `: ${l.was != null ? `${showVal(l.was)} → ` : ''}${showVal(l.value)}`
                          : ''}
                        {l.evidence?.length ? ` (${l.evidence.join(', ')})` : ''}
                        {l.why ? ` — ${l.why}` : l.reason && l.status !== 'filled' && l.status !== 'corrected' ? ` — ${l.reason}` : ''}
                      </li>
                    ))}
                </ul>
              )}
              {a.status === 'suggested' &&
                a.suggestion &&
                [
                  ...(a.suggestion.pick
                    ? [
                        [
                          'pick',
                          `Probably the ${SOURCE[a.suggestion.pick.source] || a.suggestion.pick.source} record "${a.suggestion.pick.title}"`,
                        ],
                      ]
                    : []),
                  ...(a.suggestion.identity ? [['identity', `Title from its pages: "${a.suggestion.identity.title}"`]] : []),
                  ...Object.entries(a.suggestion.changes || {}).map(([f, v]) => [
                    `change:${f}`,
                    `${FIELD_TEXT[f] || f}: ${showVal(v.was)} → ${showVal(v.value)} (${(v.evidence || []).join(', ')})`,
                  ]),
                ].map(([part, text]) => (
                  <span key={part} className="bka-sug-inline">
                    {text}
                    <button
                      type="button"
                      className="bks-btn bka-small"
                      disabled={!!busy}
                      onClick={() => act(`acc:${a.id}`, () => send(`/api/admin/bookshelf/ai/answers/${a.id}/accept`, { part }))}
                    >
                      Accept
                    </button>
                    <button
                      type="button"
                      className="bks-btn bka-small"
                      disabled={!!busy}
                      onClick={() => act(`dis:${a.id}`, () => send(`/api/admin/bookshelf/ai/answers/${a.id}/dismiss`, { part }))}
                    >
                      Dismiss
                    </button>
                  </span>
                ))}
              {a.web?.notes && (
                <details className="bka-web">
                  <summary>What the web search found</summary>
                  <p>{a.web.notes}</p>
                  {a.web.sources?.length > 0 && (
                    <ul>
                      {a.web.sources.map(x => (
                        <li key={x.url}>
                          <a href={x.url} target="_blank" rel="noreferrer">
                            {x.url}
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="bka-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}


// Which library a book belongs to (2026-11-27): its kind's library unless pinned. Moving happens when it is written.
function LibraryPick({ lib, busy, onPick }) {
  const name = libId => lib.options.find(o => o.id === libId)?.name;
  const auto = lib.pin ? null : lib.target;
  return (
    <div className="bka-libpick">
      <label className="bka-field">
        <span>Library</span>
        <select value={lib.pin || ''} disabled={busy} onChange={e => onPick(e.target.value)}>
          <option value="">Automatic, by kind{auto ? ` (${name(auto)})` : ' (none fits: stays where it is)'}</option>
          {lib.options.map(o => (
            <option key={o.id} value={o.id}>
              Always {o.name}
            </option>
          ))}
        </select>
      </label>
      <p className="bka-hint">
        Now in {name(lib.now) || 'no library'}
        {lib.target && lib.target !== lib.now ? (
          <>
            ; moves to <strong>{name(lib.target)}</strong> when it is next written (settled books only)
          </>
        ) : (
          ''
        )}
        .
      </p>
    </div>
  );
}
