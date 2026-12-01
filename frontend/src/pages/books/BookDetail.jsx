import React, { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { BkBack, BkLoading, BkError } from './ui';
import { isAdmin } from '../../App';
import ManageMenu from '../../components/ManageMenu';
import { useConfirm } from '../../components/Confirm';
import { BookCover, clothFor } from './BookCard';
import { WoodShelf } from './shelves';
import BookMetadata from './admin/BookMetadata';
import BookFacts from './BookFacts';
import { reportProblem } from '../../components/ReportProblem';
import { getJson, fileSize, coverUrl } from './booksApi';
import { savedMeta, offlineSupported } from './reader/offlineBooks';

// Read, or carry on where this reader stopped (2026-12-01, the Books reader). Saved on this device: says so.
const READABLE = ['epub', 'azw3', 'mobi', 'pdf'];
function ReadButton({ book, revision = 0 }) {
  const navigate = useNavigate();
  const [place, setPlace] = useState(undefined), [onDevice, setOnDevice] = useState(false);
  useEffect(() => {
    let live = true;
    getJson(`/api/bookshelf/books/${encodeURIComponent(book.id)}/reading`).then(d => { if (live) setPlace(d.place || null); }, () => { if (live) setPlace(null); });
    if (offlineSupported()) savedMeta(book.id).then(m => { if (live) setOnDevice(!!m); }, () => {});
    return () => { live = false; };
  }, [book.id, revision]);
  const label = place?.finished ? 'Read again' : place?.fraction > 0 ? `Continue reading · ${Math.round(place.fraction * 100)}%` : 'Read';
  return <>
    <button type="button" className="bks-btn bks-btn-primary bks-read-btn" onClick={() => navigate(`/books/read/${encodeURIComponent(book.id)}`)}>{label}</button>
    {place?.chapter && !place.finished && <span className="bks-read-where">{place.chapter}</span>}
    {onDevice && <span className="bks-read-device" title="Opens without a connection">On this device</span>}
  </>;
}

export default function BookDetail({ toolsOpen = false }) {
  const { id } = useParams();
  return <BookPage key={id} id={id} toolsOpen={toolsOpen} />;
}

function BookPage({ id, toolsOpen }) {
  const location = useLocation();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const [params] = useSearchParams();
  const [book, setBook] = useState(null);
  const [error, setError] = useState(null);
  const [revision, setRevision] = useState(0);
  // Every series the book is in has its shelf (2026-11-27: a book in several series, series.js). → { seriesId: books }
  const [shelves, setShelves] = useState({});
  const [manageOpen, setManageOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // This reader and the book (readerRoutes.js /mine): finished or not, for Mark as read / unread and the Metadata tab.
  const [mine, setMine] = useState(null);
  const [marking, setMarking] = useState(false);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const base = `/books/book/${encodeURIComponent(id)}`;
  const library = `/books/library${location.state?.librarySearch || ''}`;
  const admin = isAdmin();
  const sections = [['overview', 'Overview', base], ['metadata', 'Metadata', base + '?tab=metadata'], ['files', 'Files', base + '?tab=files']];
  if (toolsOpen && admin) sections.push(['tools', 'Metadata tools', base + '/metadata']);
  const tab = toolsOpen && admin ? 'tools' : sections.find(([key]) => key === params.get('tab'))?.[0] || 'overview';
  useEffect(() => {
    const controller = new AbortController();
    getJson(`/api/bookshelf/books/${encodeURIComponent(id)}`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) { setBook(data); setError(null); } },
        err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [id, revision]);
  useEffect(() => {
    const controller = new AbortController();
    getJson(`/api/bookshelf/books/${encodeURIComponent(id)}/mine`, { signal: controller.signal })
      .then(d => { if (!controller.signal.aborted) setMine(d); }, () => {});
    return () => controller.abort();
  }, [id, revision]);
  useEffect(() => { if (book) document.title = `${book.title} · Books · Omnibus`; }, [book]);
  const firstSeries = book?.series?.[0];   // the main series (the book's eyebrow)
  const seriesKey = (book?.series || []).filter(s => s.count > 1).map(s => s.id).join('|');
  useEffect(() => {
    setShelves({});
    if (!seriesKey) return;
    const controller = new AbortController();
    for (const sid of seriesKey.split('|')) {
      getJson(`/api/bookshelf/series/${encodeURIComponent(sid)}`, { signal: controller.signal })
        .then(group => { if (!controller.signal.aborted) setShelves(x => ({ ...x, [sid]: group.books })); }, () => {});
    }
    return () => controller.abort();
  }, [seriesKey, revision]);

  function openTools(edit) {
    setManageOpen(false);
    navigate(base + '/metadata' + (edit ? '?edit=1' : ''), { state: location.state });
  }
  // Mark as read or unread (2026-12-01, like comics). Unread starts the book again; bookmarks and highlights stay.
  async function markRead(read) {
    setManageOpen(false);
    setMarking(true);
    try {
      await getJson('/api/bookshelf/batch/mark-read', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bookIds: [id], read }) });
      refresh();
    } catch (err) { setError(err.message); }
    setMarking(false);
  }
  async function remove() {
    setManageOpen(false);
    if (!await confirm({ title: 'Delete from library?', message: `Remove “${book.title}” and its catalog edits? Its ${book.copies.length === 1 ? 'ebook file stays' : 'ebook files stay'} on disk. Future scans skip the current file paths.`, confirmLabel: 'Delete from library', danger: true })) return;
    setDeleting(true);
    try {
      await getJson(`/api/admin/bookshelf/books/${encodeURIComponent(id)}`, { method: 'DELETE' });
      navigate(library, { replace: true });
    } catch (err) { setError(err.message); setDeleting(false); }
  }
  if (!book) return <div className="bks-wrap"><BkBack to={library} label="Library" />{error ? <BkError onRetry={refresh}>{error}</BkError> : <BkLoading />}</div>;
  const formats = [...new Set(book.copies.map(copy => copy.format.toUpperCase()))];
  const description = (book.description || '').trim();
  const summary = description.replace(/\s+/g, ' ');
  const hasMore = summary.length > 235;
  const opening = summary.slice(0, 236);
  const firstSentences = opening.match(/^(.{80,234}[.!?])\s/u)?.[1];
  const preview = hasMore ? firstSentences || opening.replace(/\s+\S*$/u, '') + '…' : summary;
  const tint = book.hasCover ? { '--bks-hero-img': `url("${coverUrl(book.id)}")` } : { '--bks-hero-tint': clothFor(book.title)[0] };
  return (
    <>
      <section className={`bks-book-hero${book.hasCover ? ' has-art' : ''}`} style={tint}>
        <div className="bks-wrap bks-book-hero-inner">
          <BkBack to={library} label="Library" />
          <div className="bks-detail">
            <div className="bks-detail-art"><BookCover book={book} className="bks-cover-large" /></div>
            <div className="bks-detail-main">
              {firstSeries && <p className="bks-eyebrow">{firstSeries.name}{firstSeries.position != null && firstSeries.position !== '' ? ` · Book ${firstSeries.position}` : ''}</p>}
              <h1 className="bks-detail-title">{book.title}</h1>
              {book.subtitle && <p className="bks-detail-subtitle">{book.subtitle}</p>}
              {book.authors.length > 0 && (
                <p className="bks-detail-authors">by {book.authors.map((a, i) => <React.Fragment key={a.id}>{i > 0 && ', '}<Link to={`/books/author/${a.id}`}>{a.name}</Link></React.Fragment>)}</p>
              )}
            </div>
            <div className="bks-detail-meta">
              {tab === 'overview' && preview && <div className="bks-detail-preview">
                <p>{preview}</p>
                {hasMore && <a href="#book-synopsis">Full synopsis <span aria-hidden="true">↓</span></a>}
              </div>}
              {(book.genres.length > 0 || book.tags?.length > 0) && (
                <div className="bks-chips">
                  {book.genres.map(g => <Link key={g} className="bks-chip" to={`/books/genre/${encodeURIComponent(g)}`}>{g}</Link>)}
                  {(book.tags || []).map(t => <Link key={t} className="bks-chip bks-chip-tag" to={`/books/tag/${encodeURIComponent(t)}`}>{t}</Link>)}
                </div>
              )}
              {formats.length > 0 && <div className="bks-read-row">
                {formats.some(format => READABLE.includes(format.toLowerCase())) && <ReadButton book={book} revision={revision} />}
                <Link className="bks-read-formats" to={base + '?tab=files'} state={location.state}
                  aria-label={'View library files: ' + formats.join(', ')}>{formats.join(' · ')}</Link>
              </div>}
            </div>
          </div>
          <div className="bks-detail-rail">
            <nav aria-label="Book sections" className="bks-detail-tabs">
              {sections.map(([key, label, to]) => <Link key={key} to={to} state={location.state}
                aria-current={tab === key ? 'page' : undefined}>{label}</Link>)}
            </nav>
            {/* Reading tools for everyone, admin tools for admins (like the comics' series menu). */}
            <ManageMenu id="book-manage-panel" className="bks-manage" open={manageOpen} setOpen={setManageOpen} label="Manage book">
              <div className="manage-menu-label">Reading</div>
              {mine?.place?.finished
                ? <button type="button" disabled={marking} onClick={() => markRead(false)} title="Starts the book again; your bookmarks and highlights stay">↺ Mark as unread</button>
                : <button type="button" disabled={marking} onClick={() => markRead(true)}>✓ Mark as read</button>}
              {mine?.place && !mine.place.finished && <button type="button" disabled={marking} onClick={() => markRead(false)}
                title="Forgets where you are; your bookmarks and highlights stay">↺ Clear my place</button>}
              <div className="manage-menu-label">Help</div>
              <button type="button" onClick={() => { setManageOpen(false); reportProblem({ type: 'page', id: book.id, label: `Book: ${book.title}`, kinds: ['file', 'metadata', 'other'] }); }}>⚑ Report a problem</button>
              {admin && <>
                <div className="manage-menu-label">Admin</div>
                <button type="button" onClick={() => openTools(true)}>Edit metadata</button>
                <button type="button" onClick={() => openTools(false)}>Metadata tools</button>
                <button type="button" className="manage-menu-danger" disabled={deleting} onClick={remove}>Delete from library…</button>
              </>}
            </ManageMenu>
          </div>
        </div>
      </section>
      <div className="bks-wrap bks-book-body">
        {error && <BkError>{error}</BkError>}
        {tab === 'overview' && <>
          {hasMore && <section aria-labelledby="book-synopsis"><h2 className="bks-h2" id="book-synopsis" tabIndex={-1}>Synopsis</h2>
            <p className="bks-description">{description}</p>
          </section>}
          {book.series.map(s => (
            <section className="bks-book-series" key={s.id} aria-label={`${s.name} series`}>
              <div className="bks-row-head">
                <h2 className="bks-h2"><Link to={`/books/series/${s.id}`}>{s.name}</Link></h2>
                <span className="bks-series-nav">
                  {s.previous && <Link to={`/books/book/${s.previous.id}`} state={location.state} title={s.previous.title}>‹ {s.previous.title}</Link>}
                  {s.next && <Link to={`/books/book/${s.next.id}`} state={location.state} title={s.next.title}>{s.next.title} ›</Link>}
                </span>
              </div>
              {shelves[s.id] && <WoodShelf books={shelves[s.id]} tags currentId={book.id} label={`${s.name}, in reading order`} />}
            </section>
          ))}
          {!!book.lineBooks?.length && <section className="bks-book-series" aria-labelledby="book-line">
            <h2 className="bks-h2" id="book-line">More in {book.line.name}</h2>
            <WoodShelf books={book.lineBooks} tags label={`Other books in the ${book.line.name} publishing line`} />
          </section>}
          <section className="bks-book-series" aria-labelledby="book-recommendations">
            <h2 className="bks-h2" id="book-recommendations">More like this</h2>
            {book.recommendations?.length
              ? <WoodShelf books={book.recommendations} label="Recommended books" />
              : <p className="bks-muted">No related books found in this library.</p>}
          </section>
        </>}
        {tab === 'metadata' && <section aria-labelledby="book-metadata">
          <h2 className="bks-h2" id="book-metadata">About this book</h2>
          <BookFacts book={book} mine={mine} admin={admin} />
        </section>}
        {tab === 'files' && <section aria-labelledby="book-files"><h2 className="bks-h2" id="book-files">Library files</h2>
          <table className="bks-table"><thead><tr><th>Format</th><th>Size</th>{admin && <><th>File</th><th>Folder</th></>}</tr></thead>
            <tbody>{book.copies.map(c => <tr key={c.id}><td>{c.format.toUpperCase()}</td><td>{fileSize(c.size)}</td>
              {admin && <><td className="bks-file">{c.file}</td><td className="bks-file">{c.folder}</td></>}</tr>)}</tbody>
          </table>
          {admin && <><p className="bks-muted">Identified from {book.identifiedBy}.</p>
            {!!book.notes?.length && <ul className="bks-plain-list">{book.notes.map(n => <li key={n}>{n}</li>)}</ul>}</>}
        </section>}
        {tab === 'tools' && admin && <BookMetadata onRecordLoaded={refresh} />}
      </div>
    </>
  );
}
