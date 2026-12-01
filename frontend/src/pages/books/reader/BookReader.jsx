import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import * as api from './readerApi';
import * as store from './offlineBooks';
import './bookReader.css';

// ─── The Books reader (2026-12-01; user: EPUB, AZW3, MOBI and PDF; paged by default; reading comfort; bookmarks and
// highlights with notes; search and a dictionary; offline from the start) ───
// Route /books/read/:id, full screen like the comics reader. The engine is foliate-js, served as plain modules from
// /foliate/ (frontend/public/foliate/VENDORED.md); books open in frames that inherit the app's Content Security Policy,
// so a book's own scripts never run. Each reader's place, notes and settings are theirs (readerRoutes.js). A book
// saved on the device (offlineBooks.js) opens with no connection; changes made then are sent when it is back.
const FOLIATE = '/foliate/';
// Everything the engine may load, fetched once when a book is saved so the service worker has it for offline use.
const ENGINE_FILES = ['view.js', 'paginator.js', 'fixed-layout.js', 'epub.js', 'epubcfi.js', 'mobi.js', 'fb2.js', 'comic-book.js', 'overlayer.js',
  'progress.js', 'search.js', 'text-walker.js', 'footnotes.js', 'vendor/zip.js', 'vendor/fflate.js'];
const PDF_FILES = ['pdf.js', 'vendor/pdfjs/pdf.mjs', 'vendor/pdfjs/pdf.worker.mjs'];

const THEMES = {
  light: { label: 'Light', bg: '#fbf8f1', fg: '#22201c', link: '#7a4410', soft: '#6d665a' },
  sepia: { label: 'Sepia', bg: '#f1e6cc', fg: '#3b2f1e', link: '#874511', soft: '#6f5f45' },
  dark: { label: 'Dark', bg: '#151412', fg: '#ddd6c8', link: '#e2b56a', soft: '#a39b8c' },
};
const FONTS = { book: ['Book’s own', null], serif: ['Serif', "Georgia, 'Iowan Old Style', 'Palatino Linotype', serif"], sans: ['Sans', "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"] };
const DEFAULTS = { theme: 'dark', font: 'book', size: 100, spacing: 1.5, margin: 40, flow: 'paginated', columns: 'auto', justify: true };
const HIGHLIGHTS = { yellow: '#f2cf3d', green: '#6fcf7c', blue: '#6aaef0', pink: '#f28cb8' };
const pct = f => `${Math.round((f || 0) * 100)}%`;
const newId = () => 'an_' + (globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
const oneWord = s => /^[\p{L}][\p{L}'’-]{0,39}$/u.test(String(s || '').trim());

// The book's text in the reader's settings (the paginator keeps the book's own layout otherwise).
function bookCss(p) {
  const t = THEMES[p.theme] || THEMES.dark, font = FONTS[p.font]?.[1];
  return `
    html { color-scheme: ${p.theme === 'dark' ? 'dark' : 'light'}; }
    html, body { background: transparent !important; color: ${t.fg} !important; }
    body { font-size: ${p.size}% !important; ${font ? `font-family: ${font} !important;` : ''} }
    ${font ? `body * { font-family: inherit !important; }` : ''}
    p, li, blockquote, dd, div { line-height: ${p.spacing} !important; }
    p, li, blockquote, dd { text-align: ${p.justify ? 'justify' : 'start'}; hyphens: auto; -webkit-hyphens: auto; widows: 2; orphans: 2; }
    [align="center"] { text-align: center; } [align="right"] { text-align: right; }
    a:link, a:visited { color: ${t.link} !important; }
    pre { white-space: pre-wrap !important; }
    img, svg { max-width: 100%; }
    ${p.theme === 'dark' ? 'h1, h2, h3, h4, h5, h6, span, em, strong, i, b, font { color: inherit !important; }' : ''}`;
}
function applyLayout(view, p) {
  const r = view?.renderer;
  if (!r) return;
  r.setAttribute('flow', p.flow === 'scrolled' ? 'scrolled' : 'paginated');
  r.setAttribute('gap', `${Math.round(4 + (p.margin || 0) / 8)}%`);
  r.setAttribute('margin', '60px');   // clear of the top and bottom bars
  r.setAttribute('max-inline-size', '760px');
  r.setAttribute('max-column-count', p.columns === '1' ? '1' : '2');
  if (p.columns === '2') r.setAttribute('max-inline-size', '1400px');
  r.setStyles?.(bookCss(p));
}

export default function BookReader() {
  const { id } = useParams();
  const navigate = useNavigate();
  const host = useRef(null), viewRef = useRef(null), engine = useRef({}), dataRef = useRef(null), blobRef = useRef(null);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState('');
  const [data, setData] = useState(null);
  const [format, setFormat] = useState(null);
  const [prefs, setPrefs] = useState(DEFAULTS);
  const [notes, setNotes] = useState([]);
  const [loc, setLoc] = useState(null);
  const [toc, setToc] = useState([]);
  const [panel, setPanel] = useState(null);
  const [chrome, setChrome] = useState(true);
  const [online, setOnline] = useState(true);
  const [saved, setSaved] = useState(null);
  const [savingOffline, setSavingOffline] = useState(false);
  const [selection, setSelection] = useState(null);
  const [popover, setPopover] = useState(null);
  const [finished, setFinished] = useState(false);
  const [message, setMessage] = useState('');
  const prefsRef = useRef(prefs), notesRef = useRef(notes), locRef = useRef(loc), savedRef = useRef(saved);
  prefsRef.current = prefs; notesRef.current = notes; locRef.current = loc; savedRef.current = saved;

  const say = useCallback(text => { setMessage(text); setTimeout(() => setMessage(m => (m === text ? '' : m)), 3500); }, []);

  // ── Saving: online to the server, else queued; a saved book's own copy kept up to date as well ──
  const remember = useCallback(change => { if (savedRef.current) store.updateSnapshot(id, change).catch(() => {}); }, [id]);
  const sendOrQueue = useCallback(async (change, run) => {
    try { await run(); setOnline(true); }
    catch (e) { if (!e.offline) throw e; setOnline(false); await store.queue({ ...change, bookId: id }); }
  }, [id]);

  const placeTimer = useRef(null);
  const savePlace = useCallback((extra = {}) => {
    clearTimeout(placeTimer.current);
    const run = () => {
      const l = locRef.current;
      if (!l && !extra.finished) return;
      const body = { cfi: l?.cfi, fraction: extra.fraction ?? l?.fraction ?? 0, format: dataRef.current?.copy.format, chapter: l?.chapter || null, ...extra };
      remember(s => ({ ...s, place: { ...(s.place || {}), ...body, updatedAt: new Date().toISOString() } }));
      sendOrQueue({ kind: 'place', body }, () => api.putPlace(id, body)).catch(() => {});
    };
    if (extra.now || extra.finished !== undefined) run(); else placeTimer.current = setTimeout(run, 1500);
  }, [id, remember, sendOrQueue]);

  // ── Open the book ──
  useEffect(() => {
    let cancelled = false, view = null;
    const offWhenGone = [];
    (async () => {
      setStatus('loading'); setError(''); setToc([]); setLoc(null);
      const local = store.offlineSupported() ? await store.loadBook(id).catch(() => null) : null;
      setSaved(local?.meta || null);
      // What to open: from the server, else from the device.
      let d;
      try {
        if (store.offlineSupported()) await store.flush(api.sendPending);
        d = await api.getReading(id, format || local?.meta.format);
        setOnline(true);
      } catch (e) {
        if (!(e.offline && local)) throw e;
        d = { ...local.meta.snapshot, copy: { id: local.meta.copyId, format: local.meta.format, size: local.meta.size } };
        setOnline(false);
      }
      if (cancelled) return;
      dataRef.current = d; setData(d);
      const p = { ...DEFAULTS, ...(d.prefs || {}) };
      // Bookmarks and highlights point into one format's file: the ones made in this format.
      setPrefs(p); setNotes((d.annotations || []).filter(a => !a.format || a.format === d.copy.format)); setFinished(!!d.place?.finished);
      const blob = local && local.meta.copyId === d.copy.id ? local.blob : await api.getFile(d.copy.id);
      blobRef.current = blob;
      if (local && local.meta.copyId === d.copy.id) store.updateSnapshot(id, { book: d.book, place: d.place, annotations: d.annotations, prefs: d.prefs, copies: d.copies }).catch(() => {});
      // The engine, from the app's own files.
      await import(/* @vite-ignore */ `${FOLIATE}view.js`);
      const [{ Overlayer }, CFI] = await Promise.all([import(/* @vite-ignore */ `${FOLIATE}overlayer.js`), import(/* @vite-ignore */ `${FOLIATE}epubcfi.js`)]);
      engine.current = { Overlayer, CFI };
      if (cancelled) return;
      view = document.createElement('foliate-view');
      view.className = 'bkr-view';
      host.current.replaceChildren(view);
      viewRef.current = view;
      await view.open(new File([blob], `book.${d.copy.format}`, { type: blob.type || 'application/octet-stream' }));
      if (cancelled) return;
      view.addEventListener('relocate', e => {
        const { fraction, tocItem, pageItem, cfi } = e.detail;
        setLoc({ fraction: fraction || 0, chapter: tocItem?.label?.trim() || '', page: pageItem?.label || null, cfi });
        setSelection(null);
        savePlace();
      });
      view.addEventListener('load', e => attachDoc(e.detail.doc, e.detail.index));
      view.addEventListener('create-overlay', () => { for (const n of notesRef.current) if (n.kind === 'highlight') view.addAnnotation({ value: n.cfi, color: n.color }).catch(() => {}); });
      view.addEventListener('draw-annotation', e => {
        const { draw, annotation } = e.detail;
        if (annotation.color === 'underline') draw(Overlayer.underline, { color: THEMES[prefsRef.current.theme]?.link || '#e2b56a', width: 2 });
        else draw(Overlayer.highlight, { color: HIGHLIGHTS[annotation.color] || HIGHLIGHTS.yellow });
      });
      view.addEventListener('show-annotation', e => {
        const n = notesRef.current.find(x => x.cfi === e.detail.value);
        if (n) setPopover({ kind: 'note', note: n });
      });
      view.addEventListener('external-link', e => { e.preventDefault(); window.open(e.detail.a.href, '_blank', 'noopener'); });
      applyLayout(view, p);
      setToc(view.book.toc || []);
      document.title = `${d.book.title} · Omnibus`;
      // Where to start: the saved place in this format; another format's place by its fraction; else the text.
      const place = d.place;
      if (place?.cfi && (!place.format || place.format === d.copy.format)) await view.init({ lastLocation: place.cfi });
      else if (place?.fraction > 0) { await view.init({ showTextStart: true }); await view.goToFraction(place.fraction); }
      else await view.init({ showTextStart: true });
      if (!cancelled) setStatus('ready');
    })().catch(e => { if (!cancelled) { setError(e.offline ? 'You are offline and this book is not saved on this device.' : e.message || 'The book could not be opened.'); setStatus('error'); } });
    return () => {
      cancelled = true;
      clearTimeout(placeTimer.current);
      for (const off of offWhenGone) off();
      try { view?.close(); view?.remove(); } catch { /* already gone */ }
      viewRef.current = null;
    };
    // attachDoc and savePlace read refs; reopening only for another book or format.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, format]);

  // Back online: send what waited.
  useEffect(() => {
    const back = () => store.flush(api.sendPending).then(n => { setOnline(true); if (n) say('Changes made offline are saved.'); });
    const gone = () => setOnline(false);
    window.addEventListener('online', back); window.addEventListener('offline', gone);
    return () => { window.removeEventListener('online', back); window.removeEventListener('offline', gone); };
  }, [say]);

  // ── Inside the book: keys, taps, selection ──
  const turn = useCallback(dir => { const v = viewRef.current; if (!v) return; dir < 0 ? v.goLeft() : v.goRight(); }, []);
  const onKey = useCallback(e => {
    if (e.target?.closest?.('input, textarea, select')) return;
    if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); turn(-1); }
    else if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) { e.preventDefault(); turn(1); }
    else if (e.key === ' ' && e.shiftKey) { e.preventDefault(); turn(-1); }
    else if (e.key === 'Escape') { setSelection(null); setPopover(null); setPanel(p => (p ? null : p)); }
  }, [turn]);
  useEffect(() => { window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [onKey]);

  function attachDoc(doc, index) {
    doc.addEventListener('keydown', onKey);
    const frame = () => doc.defaultView?.frameElement?.getBoundingClientRect?.() || { left: 0, top: 0 };
    doc.addEventListener('pointerup', () => setTimeout(() => {
      const sel = doc.getSelection();
      const text = sel && !sel.isCollapsed ? sel.toString().trim() : '';
      if (!text) return;
      const range = sel.getRangeAt(0), r = range.getBoundingClientRect(), f = frame();
      const cfi = viewRef.current.getCFI(index, range);
      setPopover(null);
      setSelection({ cfi, text: text.slice(0, 2000), x: f.left + r.left + r.width / 2, y: f.top + r.top, bottom: f.top + r.bottom, doc });
    }, 0));
    doc.addEventListener('click', e => {
      const sel = doc.getSelection();
      if ((sel && !sel.isCollapsed) || e.target.closest?.('a')) return;
      const x = frame().left + e.clientX, w = window.innerWidth;
      if (prefsRef.current.flow !== 'scrolled' && x < w * 0.28) turn(-1);
      else if (prefsRef.current.flow !== 'scrolled' && x > w * 0.72) turn(1);
      else { setChrome(c => !c); setSelection(null); }
    });
  }

  // ── Notes ──
  const putNotes = useCallback(list => { setNotes(list); remember({ annotations: list }); }, [remember]);
  async function addNote(fields) {
    const l = locRef.current, note = { id: newId(), format: dataRef.current.copy.format, chapter: l?.chapter || null, fraction: l?.fraction ?? null,
      createdAt: new Date().toISOString(), ...fields };
    putNotes([...notesRef.current, note].sort((a, b) => (a.fraction ?? 2) - (b.fraction ?? 2)));
    if (note.kind === 'highlight') viewRef.current?.addAnnotation({ value: note.cfi, color: note.color }).catch(() => {});
    await sendOrQueue({ kind: 'add', body: note }, () => api.addNote(id, note)).catch(e => say(e.message));
    return note;
  }
  async function changeNote(note, fields) {
    const next = { ...note, ...fields };
    putNotes(notesRef.current.map(n => (n.id === note.id ? next : n)));
    if (note.kind === 'highlight' && fields.color) viewRef.current?.addAnnotation({ value: note.cfi, color: fields.color }).catch(() => {});
    await sendOrQueue({ kind: 'update', id: note.id, body: fields }, () => api.updateNote(note.id, fields)).catch(e => say(e.message));
    return next;
  }
  async function dropNote(note) {
    putNotes(notesRef.current.filter(n => n.id !== note.id));
    if (note.kind === 'highlight') viewRef.current?.deleteAnnotation({ value: note.cfi }).catch(() => {});
    setPopover(null);
    await sendOrQueue({ kind: 'delete', id: note.id }, () => api.deleteNote(note.id)).catch(e => say(e.message));
  }
  const clearSelection = () => { try { selection?.doc?.getSelection()?.removeAllRanges(); } catch { /* frame gone */ } setSelection(null); };
  async function highlight(color, withNote = false) {
    const s = selection; if (!s) return;
    clearSelection();
    const note = await addNote({ kind: 'highlight', cfi: s.cfi, text: s.text, color, note: null });
    if (withNote) setPopover({ kind: 'note', note, editing: true });
  }
  async function lookUp(word) {
    const w = String(word).trim().replace(/[.,;:!?"“”()]+$/g, '').replace(/^["“(]+/, '');
    clearSelection();
    setPopover({ kind: 'define', word: w, loading: true });
    try { const d = await api.define(w); setPopover({ kind: 'define', word: w, result: d }); }
    catch (e) { setPopover({ kind: 'define', word: w, error: e.offline ? 'The dictionary needs a connection.' : e.message }); }
  }

  // The bookmark on this page, if any: a bookmark lies between the page's first and last position.
  const bookmarkHere = (() => {
    const { CFI } = engine.current, l = loc;
    if (!CFI || !l?.cfi) return null;
    try {
      const start = CFI.collapse(l.cfi), end = CFI.collapse(l.cfi, true);
      return notes.find(n => n.kind === 'bookmark' && CFI.compare(n.cfi, start) >= 0 && CFI.compare(n.cfi, end) <= 0) || null;
    } catch { return null; }
  })();
  async function toggleBookmark() {
    const { CFI } = engine.current, l = locRef.current;
    if (!l?.cfi) return;
    if (bookmarkHere) { await dropNote(bookmarkHere); say('Bookmark removed.'); return; }
    let text = '';
    try { text = String(viewRef.current.lastLocation?.range?.toString() || '').trim().slice(0, 160); } catch { /* none */ }
    await addNote({ kind: 'bookmark', cfi: CFI ? CFI.collapse(l.cfi) : l.cfi, text, color: null, note: null });
    say('Bookmarked.');
  }

  // ── Settings ──
  const prefsTimer = useRef(null);
  function setPref(key, value) {
    const next = { ...prefsRef.current, [key]: value };
    setPrefs(next);
    applyLayout(viewRef.current, next);
    remember({ prefs: next });
    clearTimeout(prefsTimer.current);
    prefsTimer.current = setTimeout(() => api.putPrefs(next).catch(() => {}), 800);
  }

  // ── Finished ──
  async function markFinished(done) {
    setFinished(done);
    savePlace(done ? { finished: true, fraction: 1 } : { finished: false });
    say(done ? 'Marked as finished.' : 'Marked as not finished.');
  }

  // ── On this device ──
  async function toggleOffline() {
    if (saved) { await store.removeBook(id); setSaved(null); say('Removed from this device.'); return; }
    if (!blobRef.current || !dataRef.current) return;
    setSavingOffline(true);
    try {
      const d = dataRef.current;
      await store.saveBook(id, { blob: blobRef.current, format: d.copy.format, copyId: d.copy.id,
        snapshot: { book: d.book, copies: d.copies, place: { ...(d.place || {}), cfi: locRef.current?.cfi, fraction: locRef.current?.fraction, format: d.copy.format }, annotations: notesRef.current, prefs: prefsRef.current } });
      const files = [...ENGINE_FILES, ...(d.copy.format === 'pdf' ? PDF_FILES : [])];
      await Promise.allSettled(files.map(f => fetch(FOLIATE + f)));
      setSaved(await store.savedMeta(id));
      say('Saved on this device: it opens here without a connection.');
    } catch (e) { say(`Could not save on this device: ${e.message}`); }
    setSavingOffline(false);
  }

  const theme = THEMES[prefs.theme] || THEMES.dark;
  const isPdf = data?.copy.format === 'pdf';
  const style = { '--bkr-bg': theme.bg, '--bkr-fg': theme.fg, '--bkr-soft': theme.soft, '--bkr-link': theme.link };
  const exit = () => navigate(`/books/book/${encodeURIComponent(id)}`);
  const close = () => setPanel(null);

  return (
    <div className={`bkr bkr-${prefs.theme}${chrome || panel ? ' is-chrome' : ''}`} style={style}>
      <header className="bkr-top" aria-label="Reader controls">
        <button type="button" className="bkr-icon" onClick={exit} aria-label="Back to the book">‹</button>
        <div className="bkr-title"><strong>{data?.book.title || 'Opening…'}</strong>{data?.book.authors?.length > 0 && <span>{data.book.authors.join(', ')}</span>}</div>
        <div className="bkr-tools">
          <button type="button" className="bkr-icon" onClick={() => setPanel(p => (p === 'toc' ? null : 'toc'))} aria-label="Contents" title="Contents" disabled={status !== 'ready'}>☰</button>
          <button type="button" className="bkr-icon" onClick={() => setPanel(p => (p === 'search' ? null : 'search'))} aria-label="Search in the book" title="Search" disabled={status !== 'ready'}>⌕</button>
          <button type="button" className="bkr-icon" onClick={() => setPanel(p => (p === 'notes' ? null : 'notes'))} aria-label="Bookmarks and highlights" title="Bookmarks and highlights" disabled={status !== 'ready'}>✎</button>
          <button type="button" className={`bkr-icon${bookmarkHere ? ' is-on' : ''}`} onClick={toggleBookmark} aria-pressed={!!bookmarkHere} aria-label={bookmarkHere ? 'Remove the bookmark on this page' : 'Bookmark this page'} title="Bookmark" disabled={status !== 'ready'}>{bookmarkHere ? '★' : '☆'}</button>
          <button type="button" className="bkr-icon bkr-aa" onClick={() => setPanel(p => (p === 'settings' ? null : 'settings'))} aria-label="Reading settings" title="Reading settings" disabled={status !== 'ready'}>Aa</button>
          {store.offlineSupported() && <button type="button" className={`bkr-icon${saved ? ' is-on' : ''}`} onClick={toggleOffline} disabled={status !== 'ready' || savingOffline}
            aria-pressed={!!saved} aria-label={saved ? 'Remove from this device' : 'Save on this device for offline reading'} title={saved ? 'On this device' : 'Save for offline'}>{savingOffline ? '…' : saved ? '⤓✓' : '⤓'}</button>}
        </div>
      </header>

      <main className="bkr-stage" aria-busy={status === 'loading'}>
        <div ref={host} className="bkr-host" />
        {status === 'loading' && <div className="bkr-state" role="status">Opening the book…</div>}
        {status === 'error' && <div className="bkr-state" role="alert"><p>{error}</p><button type="button" className="bkr-btn" onClick={exit}>Back to the book</button></div>}
        {status === 'ready' && prefs.flow !== 'scrolled' && <>
          <button type="button" className="bkr-turn bkr-turn-prev" onClick={() => turn(-1)} aria-label="Previous page">‹</button>
          <button type="button" className="bkr-turn bkr-turn-next" onClick={() => turn(1)} aria-label="Next page">›</button>
        </>}
      </main>

      <footer className="bkr-bottom" aria-label="Progress">
        {status === 'ready' && <>
          <span className="bkr-chapter">{loc?.chapter || ''}</span>
          <input type="range" min="0" max="1" step="0.001" value={loc?.fraction || 0} aria-label="Position in the book"
            onChange={e => viewRef.current?.goToFraction(Number(e.target.value))} />
          <span className="bkr-pct">{loc?.page ? `p. ${loc.page} · ` : ''}{pct(loc?.fraction)}</span>
          {!online && <span className="bkr-offline" title="Changes are kept and sent when the connection is back">Offline</span>}
          {(finished || (loc?.fraction || 0) >= 0.98) && <button type="button" className={`bkr-btn${finished ? ' is-on' : ''}`} onClick={() => markFinished(!finished)}>{finished ? 'Finished ✓' : 'Mark as finished'}</button>}
        </>}
      </footer>

      {message && <div className="bkr-toast" role="status">{message}</div>}

      {selection && <div className="bkr-select" style={{ left: Math.min(Math.max(selection.x, 150), window.innerWidth - 150), top: selection.y > 120 ? selection.y - 12 : selection.bottom + 56 }}
        role="toolbar" aria-label="Selected text">
        {Object.entries(HIGHLIGHTS).map(([c, hex]) => <button key={c} type="button" className="bkr-swatch" style={{ background: hex }} onClick={() => highlight(c)} aria-label={`Highlight ${c}`} />)}
        <button type="button" className="bkr-swatch bkr-swatch-under" onClick={() => highlight('underline')} aria-label="Underline">U</button>
        <button type="button" className="bkr-btn" onClick={() => highlight('yellow', true)}>Note</button>
        {oneWord(selection.text) && <button type="button" className="bkr-btn" onClick={() => lookUp(selection.text)}>Define</button>}
        <button type="button" className="bkr-btn" onClick={() => { navigator.clipboard?.writeText(selection.text).then(() => say('Copied.'), () => {}); clearSelection(); }}>Copy</button>
      </div>}

      {popover?.kind === 'define' && <div className="bkr-pop" role="dialog" aria-label={`Meaning of ${popover.word}`}>
        <div className="bkr-pop-head"><strong>{popover.word}</strong><button type="button" className="bkr-icon" onClick={() => setPopover(null)} aria-label="Close">×</button></div>
        {popover.loading ? <p className="bkr-soft">Looking it up…</p> : popover.error ? <p className="bkr-soft">{popover.error}</p>
          : !popover.result.entries.length ? <p className="bkr-soft">No English entry for “{popover.word}”.</p>
          : popover.result.entries.map((e, i) => <div key={i} className="bkr-def"><em>{e.partOfSpeech}</em><ol>{e.definitions.map((d, j) => <li key={j}>{d}</li>)}</ol></div>)}
        {popover.result && <a className="bkr-soft bkr-source" href={popover.result.link} target="_blank" rel="noopener noreferrer">From Wiktionary</a>}
      </div>}

      {popover?.kind === 'note' && <NotePopover note={notes.find(n => n.id === popover.note.id) || popover.note} editing={popover.editing}
        onClose={() => setPopover(null)} onSave={(n, f) => changeNote(n, f)} onDelete={dropNote} />}

      {panel && <aside className="bkr-panel" role="dialog" aria-label={{ toc: 'Contents', search: 'Search', notes: 'Bookmarks and highlights', settings: 'Reading settings' }[panel]}>
        <div className="bkr-panel-head"><strong>{{ toc: 'Contents', search: 'Search', notes: 'Bookmarks and highlights', settings: 'Reading settings' }[panel]}</strong>
          <button type="button" className="bkr-icon" onClick={close} aria-label="Close">×</button></div>
        {panel === 'toc' && <Toc items={toc} current={loc?.chapter} onGo={href => { viewRef.current?.goTo(href); close(); }} />}
        {panel === 'search' && <SearchPanel view={viewRef.current} onGo={cfi => { viewRef.current?.goTo(cfi); }} />}
        {panel === 'notes' && <NotesPanel notes={notes} onGo={n => { viewRef.current?.goTo(n.cfi); close(); }} onOpen={n => setPopover({ kind: 'note', note: n, editing: true })} />}
        {panel === 'settings' && <Settings prefs={prefs} set={setPref} isPdf={isPdf} copies={data?.copies || []} format={data?.copy.format}
          onFormat={f => { setPanel(null); setFormat(f); }} finished={finished} onFinished={markFinished} />}
      </aside>}
    </div>
  );
}

function Toc({ items, current, onGo, depth = 0 }) {
  if (!items?.length) return depth ? null : <p className="bkr-soft">This book has no table of contents.</p>;
  return <ul className={depth ? 'bkr-toc-sub' : 'bkr-toc'}>{items.map((t, i) => <li key={`${t.href}-${i}`}>
    <button type="button" className={`bkr-row${current && t.label?.trim() === current ? ' is-on' : ''}`} onClick={() => onGo(t.href)}>{t.label?.trim() || 'Untitled'}</button>
    {t.subitems?.length > 0 && <Toc items={t.subitems} current={current} onGo={onGo} depth={depth + 1} />}
  </li>)}</ul>;
}

function SearchPanel({ view, onGo }) {
  const [q, setQ] = useState(''), [results, setResults] = useState([]), [progress, setProgress] = useState(null), [done, setDone] = useState(false);
  const run = useRef(0);
  useEffect(() => () => { run.current++; try { view?.clearSearch(); } catch { /* closed */ } }, [view]);
  async function search(e) {
    e.preventDefault();
    const query = q.trim(); if (!query || !view) return;
    const n = ++run.current;
    setResults([]); setDone(false); setProgress(0);
    try {
      for await (const r of view.search({ query })) {
        if (run.current !== n) return;
        if (r === 'done') break;
        if (r.progress != null) setProgress(r.progress);
        if (r.subitems?.length) setResults(list => [...list, { label: r.label, items: r.subitems }]);
      }
    } catch { /* stopped */ }
    if (run.current === n) { setDone(true); setProgress(null); }
  }
  const total = results.reduce((a, g) => a + g.items.length, 0);
  return <div className="bkr-search">
    <form onSubmit={search} className="bkr-search-form"><input value={q} onChange={e => setQ(e.target.value)} placeholder="Words in the book" aria-label="Search the book" autoFocus />
      <button type="submit" className="bkr-btn" disabled={!q.trim()}>Search</button></form>
    {progress != null && <p className="bkr-soft">Searching… {pct(progress)}</p>}
    {done && <p className="bkr-soft">{total ? `${total} ${total === 1 ? 'match' : 'matches'}` : 'No matches.'}</p>}
    {results.map((g, i) => <div key={i} className="bkr-result-group">{g.label && <h4>{g.label}</h4>}
      {g.items.map((it, j) => <button key={j} type="button" className="bkr-row bkr-result" onClick={() => onGo(it.cfi)}>
        {it.excerpt?.pre}<mark>{it.excerpt?.match}</mark>{it.excerpt?.post}</button>)}</div>)}
  </div>;
}

function NotesPanel({ notes, onGo, onOpen }) {
  const [show, setShow] = useState('all');
  const list = notes.filter(n => show === 'all' || n.kind === show);
  return <div className="bkr-notes">
    <div className="bkr-seg" role="tablist">{[['all', 'All'], ['bookmark', 'Bookmarks'], ['highlight', 'Highlights']].map(([k, l]) =>
      <button key={k} type="button" role="tab" aria-selected={show === k} className={show === k ? 'is-on' : ''} onClick={() => setShow(k)}>{l}</button>)}</div>
    {!list.length && <p className="bkr-soft">{show === 'bookmark' ? 'No bookmarks yet: ☆ at the top marks a page.' : show === 'highlight' ? 'No highlights yet: select text to highlight it.' : 'Nothing yet. ☆ bookmarks a page; select text to highlight it or add a note.'}</p>}
    <ul className="bkr-note-list">{list.map(n => <li key={n.id} className={`bkr-note bkr-note-${n.kind}`}>
      <button type="button" className="bkr-row" onClick={() => onGo(n)}>
        <span className="bkr-note-where">{n.kind === 'bookmark' ? '★ ' : <i className="bkr-dot" style={{ background: HIGHLIGHTS[n.color] || 'transparent' }} />}{n.chapter || ''}{n.fraction != null ? ` · ${pct(n.fraction)}` : ''}</span>
        {n.text && <span className="bkr-note-text">{n.text.length > 220 ? n.text.slice(0, 220) + '…' : n.text}</span>}
        {n.note && <span className="bkr-note-note">{n.note}</span>}
      </button>
      <button type="button" className="bkr-link" onClick={() => onOpen(n)}>{n.kind === 'highlight' ? 'Edit' : 'Note'}</button>
    </li>)}</ul>
  </div>;
}

function NotePopover({ note, editing, onClose, onSave, onDelete }) {
  const [text, setText] = useState(note.note || ''), [edit, setEdit] = useState(!!editing);
  return <div className="bkr-pop" role="dialog" aria-label={note.kind === 'bookmark' ? 'Bookmark' : 'Highlight'}>
    <div className="bkr-pop-head"><strong>{note.kind === 'bookmark' ? 'Bookmark' : 'Highlight'}</strong><button type="button" className="bkr-icon" onClick={onClose} aria-label="Close">×</button></div>
    {note.text && <blockquote className="bkr-quote">{note.text}</blockquote>}
    {note.kind === 'highlight' && <div className="bkr-swatches">{[...Object.entries(HIGHLIGHTS), ['underline', null]].map(([c, hex]) =>
      <button key={c} type="button" className={`bkr-swatch${note.color === c ? ' is-on' : ''}${hex ? '' : ' bkr-swatch-under'}`} style={hex ? { background: hex } : undefined}
        onClick={() => onSave(note, { color: c })} aria-label={c === 'underline' ? 'Underline' : `Highlight ${c}`}>{hex ? '' : 'U'}</button>)}</div>}
    {edit ? <>
      <textarea value={text} onChange={e => setText(e.target.value)} rows={4} maxLength={5000} placeholder="Your note" aria-label="Note" autoFocus />
      <div className="bkr-pop-actions"><button type="button" className="bkr-btn is-on" onClick={async () => { await onSave(note, { note: text.trim() || null }); setEdit(false); }}>Save note</button>
        <button type="button" className="bkr-btn" onClick={() => { setText(note.note || ''); setEdit(false); }}>Cancel</button></div>
    </> : <>
      {note.note ? <p className="bkr-note-body">{note.note}</p> : null}
      <div className="bkr-pop-actions"><button type="button" className="bkr-btn" onClick={() => setEdit(true)}>{note.note ? 'Edit note' : 'Add a note'}</button>
        <button type="button" className="bkr-btn bkr-danger" onClick={() => onDelete(note)}>Delete</button></div>
    </>}
  </div>;
}

function Settings({ prefs, set, isPdf, copies, format, onFormat, finished, onFinished }) {
  const Seg = ({ k, options }) => <div className="bkr-seg">{options.map(([v, l]) =>
    <button key={String(v)} type="button" aria-pressed={prefs[k] === v} className={prefs[k] === v ? 'is-on' : ''} onClick={() => set(k, v)}>{l}</button>)}</div>;
  return <div className="bkr-settings">
    <div className="bkr-field" role="group" aria-label="Theme"><span>Theme</span><Seg k="theme" options={Object.entries(THEMES).map(([k, t]) => [k, t.label])} /></div>
    {!isPdf && <>
      <div className="bkr-field" role="group" aria-label="Font"><span>Font</span><Seg k="font" options={Object.entries(FONTS).map(([k, f]) => [k, f[0]])} /></div>
      <label className="bkr-field"><span>Size · {prefs.size}%</span><input type="range" min="70" max="200" step="5" value={prefs.size} onChange={e => set('size', Number(e.target.value))} /></label>
      <label className="bkr-field"><span>Line spacing · {Number(prefs.spacing).toFixed(1)}</span><input type="range" min="1" max="2.4" step="0.1" value={prefs.spacing} onChange={e => set('spacing', Number(e.target.value))} /></label>
      <label className="bkr-field"><span>Margins</span><input type="range" min="0" max="120" step="10" value={prefs.margin} onChange={e => set('margin', Number(e.target.value))} /></label>
      <div className="bkr-field" role="group" aria-label="Text"><span>Text</span><Seg k="justify" options={[[true, 'Justified'], [false, 'Ragged']]} /></div>
      <div className="bkr-field" role="group" aria-label="Pages"><span>Pages</span><Seg k="flow" options={[['paginated', 'Turn pages'], ['scrolled', 'Scroll']]} /></div>
      {prefs.flow !== 'scrolled' && <div className="bkr-field" role="group" aria-label="Columns"><span>Columns</span><Seg k="columns" options={[['auto', 'Auto'], ['1', 'One page'], ['2', 'Two pages']]} /></div>}
    </>}
    {copies.length > 1 && <label className="bkr-field"><span>Format</span><select value={format} onChange={e => onFormat(e.target.value)}>
      {copies.map(c => <option key={c.id} value={c.format}>{c.format.toUpperCase()}</option>)}</select>
      <small className="bkr-soft">Bookmarks and highlights belong to the format they were made in.</small></label>}
    <div className="bkr-field"><span>This book</span><button type="button" className={`bkr-btn${finished ? ' is-on' : ''}`} onClick={() => onFinished(!finished)}>{finished ? 'Finished ✓ (undo)' : 'Mark as finished'}</button></div>
  </div>;
}
