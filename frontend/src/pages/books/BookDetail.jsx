import React, { useCallback, useEffect, useState } from 'react';
import ExtraTags from './ExtraTags';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { BkBack, BkLoading, BkError } from './ui';
import { isAdmin } from '../../App';
import ManageMenu from '../../components/ManageMenu';
import { useConfirm } from '../../components/Confirm';
import { BookCover, clothFor } from './BookCard';
import { SignShelf } from './shelves';
import BookMetadata from './admin/BookMetadata';
import BookFacts, { seriesTitle } from './BookFacts';
import BookFiles from './BookFiles';
import BookContents from './BookSummaries';
import { reportProblem } from '../../components/ReportProblem';
import { getJson, coverUrl } from './booksApi';
import { savedMeta, offlineSupported, whyUnsupported, removeBook } from './reader/offlineBooks';
import { saveForOffline } from './reader/offlineSave';
import AddToShelf, { SHELVES_CHANGED } from './shelf/AddToShelf';
import NominateButton from './club/NominateButton';
import ListenButton, { canListenBook } from './reader/ListenButton';
import { SaveAudioButton } from './reader/saveOffline';
import NightstandButton from './shelf/NightstandButton';
import WantNext from './shelf/WantNext';
import { setFinished } from './shelf/readState';

import ReadButton, { canReadBook } from './reader/ReadButton';
import GetFormat from './reader/GetFormat';
import { useAudioPlayer } from '../../audio/AudioPlayer';

// Listen, or Continue listening with how far (the listener's place, readerRoutes.js /mine, 2026-12-06).
const listenLabel = mine => (readingAhead(mine) ? `${mine.listening?.fraction > 0 ? 'Continue listening' : 'Listen from your page'} · ${Math.round(mine.place.fraction * 100)}%`
  : mine?.listening && !mine.listening.finished && mine.listening.fraction > 0 ? `Continue listening · ${Math.round(mine.listening.fraction * 100)}%` : 'Listen');
// Reading further than listening (2026-12-07, user): Listen starts at the reading place (ListenButton fromReading).
const readingAhead = mine => !!mine?.place && !mine.place.finished && mine.place.fraction > 0
  && (mine.place.fraction > (mine.listening?.finished ? 1 : mine.listening?.fraction || 0) + 0.005);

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
  const [synopsisOpen, setSynopsisOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // This reader and the book (readerRoutes.js /mine): finished or not, for Mark as read / unread and the Metadata tab.
  const [mine, setMine] = useState(null);
  const [marking, setMarking] = useState(false);
  const player = useAudioPlayer();
  // Saved on this device for offline reading (2026-12-01: from the Manage menu too, not only the reader's ⤓).
  const [onDevice, setOnDevice] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [classifying, setClassifying] = useState(false);
  // Classify again from Manage book (user, 2026-12-05: it was only under Details › Shelved in): the classifier asked
  // afresh, the answer shown in the notice, the page read again.
  async function classifyAgain() {
    setManageOpen(false); setClassifying(true); setNotice('Asking the classifier…');
    try {
      const r = await getJson(`/api/admin/bookshelf/books/${encodeURIComponent(id)}/classify-again`, { method: 'POST' });
      setNotice(r.failed ? `The classifier could not answer${r.error ? `: ${r.error.replace(/^[^:]+: /, '')}` : ''}.`
        : r.review ? 'The new answer waits for you in Manage library › Catalog (Waiting for you).'
        : r.shelving ? `Classified again: ${(r.shelving.shelves || []).map(s => s.subject + (s.shelf ? ` › ${s.shelf}` : '')).join(' · ') || r.shelving.home}${r.books > 1 ? `, with its series (${r.books} books)` : ''}.` : 'Classified again.');
      refresh();
    } catch (e) { setNotice(e.message); }
    setClassifying(false);
  }
  const [shelving, setShelving] = useState(false);   // Add to a shelf (2026-12-01)
  // The reader's shelves and what of this book they hold (2026-12-02): the Nightstand button and "On your shelves".
  const [onShelves, setOnShelves] = useState(null);
  const loadShelves = useCallback(() => getJson(`/api/bookshelf/books/${encodeURIComponent(id)}/shelves`).then(setOnShelves, () => setOnShelves(null)), [id]);
  useEffect(() => { loadShelves(); window.addEventListener(SHELVES_CHANGED, loadShelves); return () => window.removeEventListener(SHELVES_CHANGED, loadShelves); }, [loadShelves]);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const base = `/books/book/${encodeURIComponent(id)}`;
  // Back from a book: to the library page it was opened from, with that page's search and filters. Opened from anywhere
  // else (Home, Downloads, a search, a series, a shelf): to the Library the book stands in (user, 2026-12-02: it went to
  // the old Library). A book not yet sorted into fiction or non-fiction is only on the Library page.
  const cameFrom = /^\/books\/(?:library|fiction|nonfiction)$/.test(location.state?.libraryPath || '') ? location.state.libraryPath : null;
  const libraryPath = cameFrom || (book?.kind === 'fiction' ? '/books/fiction' : book?.kind === 'nonfiction' ? '/books/nonfiction' : book ? '/books/library' : '/books');
  const library = `${libraryPath}${cameFrom ? location.state?.librarySearch || '' : ''}`;
  const libraryLabel = { '/books/fiction': 'Fiction', '/books/nonfiction': 'Non-fiction', '/books/library': 'Library' }[libraryPath] || 'Books';
  const admin = isAdmin();
  const sections = [['overview', 'Overview', base], ['details', 'Details', base + '?tab=details'], ['files', 'Files', base + '?tab=files']];
  // Contents (2026-12-10) with the chapter summaries (2026-12-09): for a book with an ebook to read them from.
  if (book && canReadBook(book)) sections.splice(2, 0, ['contents', 'Contents', base + '?tab=contents']);
  if (toolsOpen && admin) sections.push(['tools', 'Metadata tools', base + '/metadata']);
  const requestedTab = params.get('tab') === 'metadata' ? 'details' : params.get('tab') === 'summaries' ? 'contents' : params.get('tab');
  const tab = toolsOpen && admin ? 'tools' : sections.find(([key]) => key === requestedTab)?.[0] || 'overview';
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
  useEffect(() => {
    let live = true;
    if (offlineSupported()) savedMeta(id).then(m => { if (live) setOnDevice(!!m); }, () => {});
    return () => { live = false; };
  }, [id, revision]);
  async function toggleDevice() {
    setManageOpen(false);
    if (onDevice) { await removeBook(id); setNotice('Removed from this device.'); refresh(); return; }
    setSaving(true); setNotice('Saving on this device…');
    try { await saveForOffline(id); setNotice('Saved on this device: it opens here with no connection.'); refresh(); }
    catch (err) { setNotice(`Could not save on this device: ${err.message}`); }
    setSaving(false);
  }
  // Mark as read or unread (2026-12-01, like comics). Unread starts the book again; bookmarks and highlights stay.
  async function markRead(read) {
    setManageOpen(false);
    setMarking(true);
    try {
      await getJson('/api/bookshelf/batch/mark-read', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bookIds: [id], read }) });
      setFinished(id, read);
      refresh();
    } catch (err) { setError(err.message); }
    setMarking(false);
  }
  // Reset listening progress (2026-12-06, user: "reset progress for audio books"): the listening place goes; the notes and
  // the reading place stay. When the book is in the player, the player starts over.
  async function resetListening() {
    setManageOpen(false); setMarking(true);
    try {
      if (player?.session?.book?.id === id) await player.startOver();
      else await getJson(`/api/bookshelf/books/${encodeURIComponent(id)}/listening`, { method: 'DELETE' });
      refresh();
    } catch (err) { setError(err.message); }
    setMarking(false);
  }
  // Delete the ebook or the audiobook, files and all (2026-12-06, user: permanently; one button for each; the book
  // leaves the library with the last of them).
  async function remove(kind) {
    setManageOpen(false);
    const audio = kind === 'audio', mine = book.copies.filter(c => (c.kind === 'audio') === audio), last = mine.length === book.copies.length;
    const what = audio ? 'audiobook' : 'ebook', files = audio ? 'its audio files' : mine.length === 1 ? 'its file' : `its ${mine.length} files`;
    if (!await confirm({ title: `Delete the ${what}?`, danger: true, confirmLabel: `Delete the ${what}`,
      message: `“${book.title}”: ${files} will be deleted from disk for good. This cannot be undone.${last ? ' It is the book’s last copy, so the book leaves the library too.' : ''}` })) return;
    setDeleting(true);
    try {
      const r = await getJson(`/api/admin/bookshelf/books/${encodeURIComponent(id)}?kind=${kind}`, { method: 'DELETE' });
      if (r.removed) { navigate(library, { replace: true }); return; }
      setNotice(r.note || `The ${what} was deleted.`); setDeleting(false); refresh();
    } catch (err) { setError(err.message); setDeleting(false); }
  }
  if (!book) return <div className="bks-wrap"><BkBack to={library} label={libraryLabel} />{error ? <BkError onRetry={refresh}>{error}</BkError> : <BkLoading />}</div>;
  const formats = [...new Set(book.copies.map(copy => copy.format.toUpperCase()))];
  const description = (book.description || '').trim();
  const summary = description.replace(/\s+/g, ' ');
  const hasMore = summary.length > 235;
  const opening = summary.slice(0, 236);
  const firstSentences = opening.match(/^(.{80,234}[.!?])\s/u)?.[1];
  const preview = hasMore ? firstSentences || opening.replace(/\s+\S*$/u, '') + '…' : summary;
  const readable = canReadBook(book);
  // The reader's own shelves this book is on (the library's shelves are not "yours"), the Nightstand first.
  const myShelves = (onShelves?.shelves || []).filter(s => s.onShelf && s.visibility !== 'library');
  const tint = book.hasCover ? { '--bks-hero-img': `url("${coverUrl(book.id)}")` } : { '--bks-hero-tint': clothFor(book.title)[0] };
  return (
    <>
      <section className={`bks-book-hero${book.hasCover ? ' has-art' : ''}`} style={tint}>
        <div className="bks-wrap bks-book-hero-inner">
          <BkBack to={library} label={libraryLabel} />
          <div className="bks-detail">
            <div className="bks-detail-art"><BookCover book={book} className="bks-cover-large" /></div>
            <div className="bks-detail-main">
              {firstSeries && <p className="bks-eyebrow"><Link to={`/books/series/${encodeURIComponent(firstSeries.id)}`}>{firstSeries.name}</Link>{firstSeries.position != null && firstSeries.position !== '' ? ` · Book ${firstSeries.position}` : ''}</p>}
              <h1 className="bks-detail-title">{book.title}</h1>
              {book.subtitle && <p className="bks-detail-subtitle">{book.subtitle}</p>}
              {book.authors.length > 0 && (
                <p className="bks-detail-authors">by {book.authors.map((a, i) => <React.Fragment key={a.id}>{i > 0 && ', '}<Link to={`/books/author/${a.id}`}>{a.name}</Link></React.Fragment>)}</p>
              )}
              {myShelves.length > 0 && <p className="bks-on-shelves"><span>On your shelves</span>{myShelves.map(s =>
                <Link key={s.id} to={`/books/shelves/${encodeURIComponent(s.id)}`} className={s.kind === 'nightstand' ? 'is-nightstand' : undefined}>{s.name}</Link>)}</p>}
            </div>
            <div className="bks-detail-meta">
              {tab === 'overview' && preview && <div className="bks-detail-preview">
                <p id="book-synopsis">{synopsisOpen || !hasMore ? description : preview}</p>
                {hasMore && <button type="button" aria-expanded={synopsisOpen} aria-controls="book-synopsis"
                  onClick={() => setSynopsisOpen(open => !open)}>{synopsisOpen ? 'Show less' : 'Full synopsis'}</button>}
              </div>}
              {(book.genres.length > 0 || book.tags?.length > 0) && (
                <div className="bks-chips">
                  {book.genres.map(g => <Link key={g} className="bks-chip" to={`/books/genre/${encodeURIComponent(g)}`}>{g}</Link>)}
                  {(book.tags || []).map(t => <Link key={t} className="bks-chip bks-chip-tag" to={`/books/tag/${encodeURIComponent(t)}`}>{t}</Link>)}
                </div>
              )}
              <ExtraTags key={book.id} extra={book.extra} />
              {/* Read and Listen first; the Nightstand and the book club second (user, 2026-12-05). */}
              <div className="bks-read-row">
                {/* A missing format: Download or Request where Read or Listen would be (2026-12-06). */}
                {readable ? <ReadButton book={book} revision={revision}>{canListenBook(book) ? <ListenButton book={book} label={listenLabel(mine)} fromReading={readingAhead(mine)} /> : <GetFormat book={book} format="audio" />}</ReadButton>
                  : <>{canListenBook(book) && <ListenButton book={book} label={listenLabel(mine)} fromReading={readingAhead(mine)} />}<GetFormat book={book} format="ebook" /></>}
                <div className="bks-read-secondary">
                  <NightstandButton bookId={book.id} info={onShelves} onChanged={loadShelves} />
                  <NominateButton bookId={book.id} title={book.title} />
                </div>
                {formats.length > 0 && <Link className="bks-read-formats" to={base + '?tab=files'} state={location.state}
                  aria-label={'View library files: ' + formats.join(', ')}>{formats.join(' · ')}</Link>}
              </div>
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
              {mine?.listening && <button type="button" disabled={marking} onClick={resetListening}
                title="Starts the audiobook from the beginning; your notes and your reading place stay">↺ Reset listening progress</button>}
              <button type="button" onClick={() => { setManageOpen(false); setShelving(true); }}>＋ Add to a shelf…</button>
              {canReadBook(book) && <button type="button" onClick={() => { setManageOpen(false); navigate(base + '?tab=contents', { state: location.state }); }}>¶ Contents and chapter summaries</button>}
              {readable && (offlineSupported()
                ? <button type="button" disabled={saving} onClick={toggleDevice}>{saving ? 'Saving…' : onDevice ? '✕ Remove from this device' : '⤓ Save for offline reading'}</button>
                : <button type="button" onClick={() => { setManageOpen(false); setNotice(whyUnsupported()); }}>⤓ Save for offline reading…</button>)}
              {/* The audiobook on this device too (2026-12-06). */}
              {canListenBook(book) && <SaveAudioButton bookId={id} title={book.title} size={book.audio?.[0]?.size || 0} />}
              <div className="manage-menu-label">Help</div>
              <button type="button" onClick={() => { setManageOpen(false); reportProblem({ type: 'page', id: book.id, label: `Book: ${book.title}`, kinds: ['file', 'metadata', 'other'] }); }}>⚑ Report a problem</button>
              {admin && <>
                <div className="manage-menu-label">Admin</div>
                <button type="button" onClick={() => openTools(true)}>Edit metadata</button>
                <button type="button" onClick={() => openTools(false)}>Metadata tools</button>
                {(book.kind === 'fiction' || book.kind === 'nonfiction') && <button type="button" disabled={classifying} onClick={classifyAgain}
                  title="Ask the classifier again where this book belongs (a few seconds; about 1¢). A book in a series is asked with its series.">{classifying ? 'Classifying…' : 'Classify again'}</button>}
                {book.copies.some(c => c.kind !== 'audio') && <button type="button" className="manage-menu-danger" disabled={deleting} onClick={() => remove('ebook')}>Delete ebook…</button>}
                {book.copies.some(c => c.kind === 'audio') && <button type="button" className="manage-menu-danger" disabled={deleting} onClick={() => remove('audio')}>Delete audiobook…</button>}
              </>}
            </ManageMenu>
          </div>
        </div>
      </section>
      <div className="bks-wrap bks-book-body">
        {error && <BkError>{error}</BkError>}
        {shelving && <AddToShelf bookId={id} title={book.title} onClose={() => { setShelving(false); loadShelves(); }} />}
        {notice && <p className="bks-dev-note" role="status">{notice}{onDevice && !saving && <Link to="/books/offline">See what is on this device</Link>}</p>}
        {tab === 'overview' && <>
          {book.series.map(s => (
            <SignShelf key={s.id} small as="h2" className="bks-book-series" name={s.name} to={`/books/series/${s.id}`}
              aside={(s.previous || s.next) && <span className="bks-series-nav">
                {s.previous && <Link to={`/books/book/${s.previous.id}`} state={location.state} title={seriesTitle(s.previous)}>‹ {seriesTitle(s.previous)}</Link>}
                {s.next && <Link to={`/books/book/${s.next.id}`} state={location.state} title={seriesTitle(s.next)}>{seriesTitle(s.next)} ›</Link>}
              </span>}
              books={shelves[s.id] || []} tags currentId={book.id} label={`${s.name}, in reading order`} />
          ))}
          {book.series.length > 0 && <WantNext bookId={book.id} />}
          {!!book.lineBooks?.length && <SignShelf small as="h2" id="book-line" className="bks-book-series" name={`More in ${book.line.name}`}
            books={book.lineBooks} tags label={`Other books in the ${book.line.name} publishing line`} />}
          {/* More from the author when there are more than four of their other books (2026-12-08); else they lead More like this. */}
          {!!book.authorBooks?.length && <SignShelf small as="h2" id="book-author" className="bks-book-series" name={`More from ${book.authorName || 'this author'}`}
            books={book.authorBooks} label={`More books by ${book.authorName || 'this author'}`} />}
          {book.recommendations?.length
            ? <SignShelf small as="h2" id="book-recommendations" className="bks-book-series bks-recommendations" name="More like this" books={book.recommendations} label="Recommended books" />
            : <section className="bks-book-series bks-recommendations" aria-labelledby="book-recommendations">
              <h2 className="bks-h2" id="book-recommendations">More like this</h2>
              <p className="bks-muted">No related books found in this library.</p>
            </section>}
        </>}
        {tab === 'details' && <section aria-labelledby="book-metadata">
          <h2 className="bks-h2" id="book-metadata">About this book</h2>
          <BookFacts book={book} mine={mine} admin={admin} />
        </section>}
        {tab === 'contents' && <BookContents book={book} />}
        {tab === 'files' && <section aria-labelledby="book-files"><h2 className="bks-h2" id="book-files">Library files</h2>
          <BookFiles copies={book.copies} admin={admin} />
          {admin && !!book.notes?.length && <ul className="bks-plain-list">{book.notes.map(n => <li key={n}>{n}</li>)}</ul>}
        </section>}
        {tab === 'tools' && admin && <BookMetadata onRecordLoaded={refresh} />}
      </div>
    </>
  );
}

