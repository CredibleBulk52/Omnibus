import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import * as api from './readerApi';
import * as store from './offlineBooks';
// The engine's files are fetched once when a book is saved, so the service worker has them offline (offlineSave.js).
import { FOLIATE, cacheEngine, fetchCover } from './offlineSave';
import { reportProblem } from '../../../components/ReportProblem';
import AddToShelf from '../shelf/AddToShelf';
import WantNext from '../shelf/WantNext';
import BooksAssistant, { useBooksellerStatus, Face } from '../assistant/BooksAssistant';
import { getJson } from '../booksApi';
import { placeIn, audioToEbook, storyItems } from '../bookSync';
import '../books.css';   // the Add to a shelf dialog's look (2026-12-01)
import './bookReader.css';

// ─── The Books reader (2026-12-01; user: EPUB, AZW3, MOBI and PDF; paged by default; reading comfort; bookmarks and
// highlights with notes; search and a dictionary; offline from the start) ───
// Route /books/read/:id, full screen like the comics reader. The engine is foliate-js, served as plain modules from
// /foliate/ (frontend/public/foliate/VENDORED.md); books open in frames that inherit the app's Content Security Policy,
// so a book's own scripts never run. Each reader's place, notes and settings are theirs (readerRoutes.js). A book
// saved on the device (offlineBooks.js) opens with no connection; changes made then are sent when it is back.

const THEMES = {
  light: { label: 'Light', bg: '#fbf8f1', fg: '#22201c', link: '#7a4410', soft: '#6d665a' },
  sepia: { label: 'Sepia', bg: '#f1e6cc', fg: '#3b2f1e', link: '#874511', soft: '#6f5f45' },
  dark: { label: 'Dark', bg: '#151412', fg: '#ddd6c8', link: '#e2b56a', soft: '#a39b8c' },
};
const FONTS = { book: ['Book’s own', null], serif: ['Serif', "Georgia, 'Iowan Old Style', 'Palatino Linotype', serif"], sans: ['Sans', "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"] };
const DEFAULTS = { theme: 'dark', font: 'book', size: 100, spacing: 1.5, margin: 40, flow: 'paginated', columns: 'auto', justify: true };
const HIGHLIGHTS = { yellow: '#f2cf3d', green: '#6fcf7c', blue: '#6aaef0', pink: '#f28cb8' };
const pct = f => `${Math.round((f || 0) * 100)}%`;
// How pages turn (2026-12-01, the comics reader's "Turn pages with"): tap or click zones (the sides, or the whole page
// for the next page), swipe, keyboard, mouse wheel. Kept per device like the comics reader, since a phone and a
// desktop want different ones; only choices that differ from the defaults are stored.
const TURNS_KEY = 'omnibus.bookreader.turns.v1';
const TURN_DEFAULTS = { zones: true, zoneMode: 'sides', swipe: true, keyboard: true, wheel: true };
function loadTurns() { try { return { ...TURN_DEFAULTS, ...JSON.parse(localStorage.getItem(TURNS_KEY) || '{}') }; } catch { return { ...TURN_DEFAULTS }; } }
function saveTurns(t) {
  const changed = Object.fromEntries(Object.entries(t).filter(([k, v]) => TURN_DEFAULTS[k] !== v));
  try { localStorage.setItem(TURNS_KEY, JSON.stringify(changed)); } catch { /* private window */ }
}
const touchDevice = () => !!window.matchMedia?.('(pointer: coarse)').matches || (navigator.maxTouchPoints || 0) > 0;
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

// A new book (the end card's next in the series) starts a fresh reader: its own format, place and notes.
export default function BookReader() {
  const { id } = useParams();
  return <Reader key={id} id={id} />;
}

function Reader({ id }) {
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
  const [turns, setTurns] = useState(loadTurns);
  const [fullscreen, setFullscreen] = useState(false);
  const [endCard, setEndCard] = useState(false);
  const [scrub, setScrub] = useState(null);
  const [shelving, setShelving] = useState(false);
  const [more, setMore] = useState(false);   // the bottom bar's More menu (2026-12-08)
  const footRef = useRef(null);
  useEffect(() => { if (!chrome) setMore(false); }, [chrome]);
  // The bottom bar's height, for what sits just above it (the Back to chip, messages, the slider's tooltip).
  const [footH, setFootH] = useState(0);
  useEffect(() => {
    const el = footRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => setFootH(el.offsetHeight));
    ro.observe(el); return () => ro.disconnect();
  }, []);
  // ── Back to where you were (2026-12-09, user: jumped ahead on the slider by accident and could not find the place
  // again). Like Kindle's "back to page": any jump (the slider, Contents, Search, Notes, a link in the book) keeps the
  // place it left; a chip offers to go back there or stay. The first place is kept through further jumps, until used,
  // dismissed or read back to. Kept on this device, so it survives closing the reader. ──
  const backKey = `omnibus.bkr.back.${id}`;
  const [back, setBackState] = useState(() => {
    try { const b = JSON.parse(localStorage.getItem(backKey) || 'null'); return b && Date.now() - (b.at || 0) < 7 * 864e5 ? { ...b, away: true } : null; } catch { return null; }   // a week at most
  });
  const setBack = useCallback(b => {
    setBackState(b);
    try { if (b) localStorage.setItem(backKey, JSON.stringify(b)); else localStorage.removeItem(backKey); } catch { /* storage unavailable */ }
  }, [backKey]);
  const backRef = useRef(back); backRef.current = back;
  const markJump = useCallback(() => {
    const l = locRef.current;
    if (!l?.cfi || backRef.current) return;
    setBack({ cfi: l.cfi, fraction: l.fraction || 0, page: l.page || null, chapter: l.chapter || '', format: dataRef.current?.copy.format || null, at: Date.now() });
  }, [setBack]);
  const jumpRef = useRef(markJump); jumpRef.current = markJump;
  // The slider moves the book when let go, not while dragged (2026-12-09).
  const [drag, setDrag] = useState(null);
  const sliderRef = useRef(null), dragging = useRef(false);   // true between pressing the slider (or a key on it) and letting go
  // The bookseller (2026-12-05, round 2; like the comics reader's Ask): opened from the top bar, a selection or the end card.
  const [asst] = useBooksellerStatus();
  const [askOpen, setAskOpen] = useState(false), [askQuote, setAskQuote] = useState('');   // Add to a shelf (2026-12-01)   // { fraction, x }: the position slider's tooltip
  const chapters = useRef([]);                 // [{ index, label }] in book order, for the slider's tooltip
  const syncList = useRef([]);                 // [{ label, index, start }]: the contents as book fractions (bookSync.js)
  const sectionStarts = useRef([]);            // each section's start as a book fraction
  const prefsRef = useRef(prefs), notesRef = useRef(notes), locRef = useRef(loc), savedRef = useRef(saved), turnsRef = useRef(turns);
  prefsRef.current = prefs; notesRef.current = notes; locRef.current = loc; savedRef.current = saved; turnsRef.current = turns;

  useEffect(() => {
    if (!back || !loc) return;
    if (back.format && dataRef.current?.copy.format && back.format !== dataRef.current.copy.format) { setBack(null); return; }
    // Cleared when read back to, once the book has left the place (the jump's own page comes a moment after it is kept).
    const near = loc.cfi === back.cfi || Math.abs((loc.fraction || 0) - back.fraction) < 0.0015;
    if (!near && !back.away) setBack({ ...back, away: true });
    else if (near && back.away) setBack(null);
  }, [loc, back, setBack]);
  const say = useCallback(text => { setMessage(text); setTimeout(() => setMessage(m => (m === text ? '' : m)), 3500); }, []);
  const sayRef = useRef(say); sayRef.current = say;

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
      const body = { cfi: l?.cfi, fraction: extra.fraction ?? l?.fraction ?? 0, format: dataRef.current?.copy.format, chapter: l?.chapter || null, sync: syncAt(l?.top ?? l?.fraction, l?.section), ...extra };
      remember(s => ({ ...s, place: { ...(s.place || {}), ...body, updatedAt: new Date().toISOString() } }));
      sendOrQueue({ kind: 'place', body }, () => api.putPlace(id, body)).catch(() => {});
    };
    if (extra.now || extra.finished !== undefined) run(); else placeTimer.current = setTimeout(run, 1500);
  }, [id, remember, sendOrQueue]);

  // Where a fraction is in the contents, for the audiobook (2026-12-07; bookSync.js): the entry, how far through it, and
  // how far through the story without the front and back matter.
  // The section on screen bounds it: at the end of a short section the fraction can already be the next one's start.
  const syncAt = (f, section = locRef.current?.section) => {
    const list = syncList.current;
    if (!list.length || !Number.isFinite(f)) return null;
    const next = Number.isInteger(section) ? list.find(c => c.index > section) : null;
    const from = Number.isInteger(section) ? sectionStarts.current[section] : null;
    const pos = Math.max(from ?? 0, next ? Math.min(f, next.start - 1e-6) : f);
    const at = placeIn(list, pos, 1);
    if (at.index == null) return { story: at.story };
    // Which story chapter (front and back matter out), for audiobooks in numbered files (bookSync.js partsSpan).
    const items = storyItems(list);
    let k = -1;
    items.forEach((i, n) => { if (i <= at.index) k = n; });
    return { label: at.label, index: at.index, count: list.length, within: at.within, story: at.story,
      ...(k >= 0 ? { storyIndex: k, storyCount: items.length } : {}) };
  };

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
        const { fraction, tocItem, pageItem, cfi, section, location } = e.detail;
        // fraction is the end of the page on screen; top: about its start (in the engine's ~1,500-character steps), for the
        // audiobook to start at the top of the page (2026-12-07).
        const top = location?.total > 0 ? location.current / location.total : null;
        setLoc({ fraction: fraction || 0, chapter: tocItem?.label?.trim() || '', page: pageItem?.label || null, cfi, section: section?.current,
          top: top != null && top <= (fraction || 0) ? top : null });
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
      view.addEventListener('link', () => jumpRef.current?.());   // a link inside the book (a note, the contents page)
      view.addEventListener('external-link', e => { e.preventDefault(); window.open(e.detail.a.href, '_blank', 'noopener'); });
      applyLayout(view, p);
      setToc(view.book.toc || []);
      chapters.current = flatToc(view.book.toc || []).map(t => { try { return { index: view.resolveNavigation(t.href)?.index, label: t.label?.trim() }; } catch { return null; } })
        .filter(t => Number.isInteger(t?.index) && t.label).sort((a, b) => a.index - b.index);
      { const starts = view.getSectionFractions?.() || []; sectionStarts.current = starts; syncList.current = chapters.current.map(c => ({ label: c.label, index: c.index, start: starts[c.index] ?? 0 })); }
      // Swipe and the wheel over the page's edges (outside the book's frame).
      view.addEventListener('touchmove', blockSwipe, { capture: true, passive: false });
      view.addEventListener('wheel', onWheel, { passive: false });
      document.title = `${d.book.title} · Omnibus`;
      // Where to start: the saved place in this format; another format's place by its fraction; else the text.
      const place = d.place;
      if (place?.cfi && (!place.format || place.format === d.copy.format)) await view.init({ lastLocation: place.cfi });
      else if (place?.fraction > 0) { await view.init({ showTextStart: true }); await view.goToFraction(place.fraction); }
      else await view.init({ showTextStart: true });
      // Read from here on the player (2026-12-07): the listening place, matched into the text (bookSync.js).
      const q = new URLSearchParams(window.location.search);
      if (q.get('from') === 'listen' && d.listening) {
        // The player sends its position as it is now (the saved place can be a few seconds behind).
        const at = Number(q.get('at'));
        const to = audioToEbook(Number.isFinite(at) && q.get('at') != null ? { ...d.listening, position: at } : d.listening, syncList.current);
        await view.goToFraction(to.fraction);
        sayRef.current?.(to.how === 'chapter' ? `Opened where you stopped listening: ${to.label}.` : `Opened at about where you stopped listening (${Math.round(to.fraction * 100)}%).`);
        window.history.replaceState(window.history.state, '', window.location.pathname);
      } else if (q.get('chapter') || q.get('near')) {
        // Opened at a chapter from the book page's Contents (2026-12-10): its entry in the reader's own contents, by
        // name (a long name may end "…"), else about where it starts in the text. The place left is kept for Back to.
        const key = v => String(v || '').toLowerCase().replace(/…$/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
        const want = key(q.get('chapter')), near = Number(q.get('near'));
        const item = want ? flatToc(view.book.toc || []).find(t => { const k = key(t.label); return k === want || (want.length > 12 && k.startsWith(want)); }) : null;
        await new Promise(r => setTimeout(r, 50));   // the saved place on screen first, so Back to returns to it
        jumpRef.current?.();
        if (item?.href) await view.goTo(item.href);
        else if (Number.isFinite(near) && near >= 0 && near <= 1) await view.goToFraction(near);
        window.history.replaceState(window.history.state, '', window.location.pathname);
      }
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
  // Turning past the last page shows the end card (like the comics reader's): marked as finished, and the next book.
  const turn = useCallback(async dir => {
    const v = viewRef.current; if (!v?.book) return;
    const forward = (v.book?.dir === 'rtl') ? dir < 0 : dir > 0;
    const before = locRef.current;
    if (forward && v.renderer?.atEnd && prefsRef.current.flow !== 'scrolled') { setEndCard(true); return; }
    await (dir < 0 ? v.goLeft() : v.goRight());
    if (forward && before) setTimeout(() => { const now = locRef.current; if (now?.cfi === before.cfi && (now?.fraction || 0) > 0.9) setEndCard(true); }, 250);
  }, []);
  const exitRef = useRef(null), openRef = useRef({});
  openRef.current = { endCard, selection, popover, panel };
  const onKey = useCallback(e => {
    // Typing in a field is left alone; the position slider turns pages like the rest of the reader.
    if (e.target?.closest?.('input:not([type=range]), textarea, select, .bks-as') || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key, keys = turnsRef.current.keyboard;
    if (keys && (k === 'ArrowLeft' || k === 'PageUp' || k === 'a' || k === 'A' || (k === ' ' && e.shiftKey))) { e.preventDefault(); turn(-1); }
    else if (keys && (k === 'ArrowRight' || k === 'PageDown' || k === 'd' || k === 'D' || k === ' ')) { e.preventDefault(); turn(1); }
    else if (k === 'f' || k === 'F') { e.preventDefault(); toggleFullscreen(); }
    else if (k === 'Escape' && document.querySelector('.bks-as')) return;   // his chat closes first (its own handler)
    else if (k === 'Escape') {
      // Close what is open first; with nothing open, back to the book's page (as in the comics reader).
      const u = openRef.current;
      if (u.endCard || u.selection || u.popover || u.panel) { setEndCard(false); setSelection(null); setPopover(null); setPanel(null); }
      else if (!document.fullscreenElement) exitRef.current?.();
    }
  }, [turn]);
  useEffect(() => { window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [onKey]);

  // Swipe off: the engine's own swipe is stopped before it sees the finger (pinch zoom still works).
  function blockSwipe(e) {
    if (turnsRef.current.swipe || prefsRef.current.flow === 'scrolled' || e.touches?.length > 1) return;
    e.preventDefault(); e.stopPropagation();
  }
  // The mouse wheel or a trackpad turns pages (paged only; scrolling books scroll). One turn per gesture.
  const wheelAt = useRef(0);
  function onWheel(e) {
    if (!turnsRef.current.wheel || prefsRef.current.flow === 'scrolled' || e.ctrlKey) return;
    const d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (Math.abs(d) < 8) return;
    e.preventDefault();
    const now = Date.now();
    if (now - wheelAt.current < 450) { wheelAt.current = now; return; }
    wheelAt.current = now;
    turn(d > 0 ? 1 : -1);
  }
  function attachDoc(doc, index) {
    doc.addEventListener('keydown', onKey);
    doc.defaultView?.addEventListener('touchmove', blockSwipe, { capture: true, passive: false });
    doc.addEventListener('wheel', onWheel, { passive: false });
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
      const x = frame().left + e.clientX, y = frame().top + e.clientY, w = window.innerWidth;
      const t = turnsRef.current, paged = prefsRef.current.flow !== 'scrolled';
      const menu = () => { setChrome(c => !c); setSelection(null); };
      if (!paged || !t.zones) return menu();
      // Whole page: a tap anywhere is the next page; the top fifth shows the menu.
      if (t.zoneMode === 'whole') return y < window.innerHeight * 0.2 ? menu() : turn(1);
      if (x < w * 0.28) turn(-1); else if (x > w * 0.72) turn(1); else menu();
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

  function setTurn(key, value) { const next = { ...turnsRef.current, [key]: value }; setTurns(next); saveTurns(next); }

  // ── Full screen (button or F) ──
  useEffect(() => {
    const on = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  function toggleFullscreen() {
    if (!document.fullscreenEnabled) return;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen().catch(() => {});
  }

  // The chapter at a position of the slider (its tooltip).
  function chapterAt(fraction) {
    const v = viewRef.current, starts = v?.getSectionFractions?.() || [];
    let section = 0;
    for (let i = 0; i < starts.length; i++) if (starts[i] <= fraction) section = i;
    let label = '';
    for (const c of chapters.current) { if (c.index <= section) label = c.label; else break; }
    return label;
  }
  function scrubAt(e) {
    const r = e.currentTarget.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    setScrub({ fraction: f, x: e.clientX });
  }
  // Let go of the slider (its change event: on release, or each arrow key): the book moves there, and the place left
  // is kept for Back to.
  const commitDrag = useCallback(f => {
    if (!dragging.current) return;
    dragging.current = false;
    setDrag(null); setScrub(null);
    if (!Number.isFinite(f) || Math.abs(f - (locRef.current?.fraction || 0)) < 0.001) return;
    jumpRef.current?.();
    viewRef.current?.goToFraction(f);
  }, []);
  useEffect(() => {
    const el = sliderRef.current;
    if (!el) return undefined;
    const on = e => commitDrag(Number(e.target.value));
    el.addEventListener('change', on);
    return () => el.removeEventListener('change', on);
  }, [status, commitDrag]);
  function goBack() {
    const b = backRef.current;
    setBack(null);
    if (!b) return;
    if (b.cfi) viewRef.current?.goTo(b.cfi)?.catch?.(() => viewRef.current?.goToFraction(b.fraction));
    else viewRef.current?.goToFraction(b.fraction);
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
      await store.saveBook(id, { blob: blobRef.current, format: d.copy.format, copyId: d.copy.id, cover: await fetchCover(id, d.book.hasCover),
        snapshot: { book: d.book, copies: d.copies, place: { ...(d.place || {}), cfi: locRef.current?.cfi, fraction: locRef.current?.fraction, format: d.copy.format }, annotations: notesRef.current, prefs: prefsRef.current } });
      await cacheEngine(d.copy.format);
      setSaved(await store.savedMeta(id));
      say('Saved on this device: it opens here without a connection.');
    } catch (e) { say(`Could not save on this device: ${e.message}`); }
    setSavingOffline(false);
  }

  const theme = THEMES[prefs.theme] || THEMES.dark;
  const isPdf = data?.copy.format === 'pdf';
  const style = { '--bkr-bg': theme.bg, '--bkr-fg': theme.fg, '--bkr-soft': theme.soft, '--bkr-link': theme.link };
  const exit = () => navigate(`/books/book/${encodeURIComponent(id)}`);
  // Listen from here (2026-12-07): the place is saved first, then the player starts at it (BookListen.jsx ?from=read).
  async function listenHere() {
    clearTimeout(placeTimer.current);
    const l = locRef.current;
    if (l) await api.putPlace(id, { cfi: l.cfi, fraction: l.fraction || 0, format: dataRef.current?.copy.format, chapter: l.chapter || null, sync: syncAt(l.top ?? l.fraction, l.section) }).catch(() => {});
    navigate(`/books/listen/${encodeURIComponent(id)}?from=read`);
  }
  exitRef.current = exit;
  // The end card marks the book finished (the reader turned past its last page); it can be undone there.
  useEffect(() => { if (endCard && !finished) markFinished(true); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [endCard]);
  const next = data?.book.next;
  // At the end (2026-12-02): what comes next when the library lacks it, and whether the book is on the Nightstand by
  // itself (to take it off now it is read). Asked once, when the end card first opens, online only.
  const [after, setAfter] = useState(undefined), [offStand, setOffStand] = useState(false);
  useEffect(() => {
    if (!endCard || after !== undefined || !online) return;
    getJson(`/api/bookshelf/books/${encodeURIComponent(id)}/next`).then(setAfter, () => setAfter(null));
  }, [endCard, after, online, id]);
  async function offNightstand() {
    try { await getJson(`/api/bookshelf/shelves/nightstand/items/book/${encodeURIComponent(id)}`, { method: 'DELETE' }); setOffStand(true); say('Taken off your Nightstand.'); }
    catch (e) { say(e.message); }
  }
  const close = () => setPanel(null);
  // The slider's tooltip sits just above the slider, wherever the bottom bar puts it.
  const tipBottom = () => { const r = sliderRef.current?.getBoundingClientRect(); return r ? window.innerHeight - r.top + 6 : 54; };

  // What is on screen when a question is sent: the place, and the page's first words (the server cuts the text there).
  const placeNow = () => {
    let pageText = '';
    // The whole page on screen (2026-12-06: he reads it, as Comic Book Guy sees the comic's page), and the chapter as N of M.
    try { pageText = String(viewRef.current?.lastLocation?.range?.toString() || '').replace(/\s+/g, ' ').trim().slice(0, 4000); } catch { /* no page yet */ }
    // Which entry of the contents: the last one with this name that starts at or before the section on screen (books that
    // number their chapters again in each part have several "3"s).
    const chapter = locRef.current?.chapter || '', list = chapters.current.map(c => c.label);
    const section = viewRef.current?.lastLocation?.index;
    let at = -1;
    chapters.current.forEach((c, i) => { if (c.label === chapter && (section == null || c.index == null || c.index <= section)) at = i; });
    if (at < 0 && chapter) at = list.indexOf(chapter);
    return { fraction: locRef.current?.fraction || 0, chapter, pageText, format: dataRef.current?.copy.format,
      ...(at >= 0 ? { chapterIndex: String(at), chapterCount: String(list.length) } : {}) };
  };
  const askName = asst?.name || 'the bookseller';

  return (<>
    <div className={`bkr bkr-${prefs.theme}${chrome || panel ? ' is-chrome' : ''}`} style={{ ...style, '--bkr-foot-h': `${footH || 104}px` }}>
      {/* The bars follow the comic reader (2026-12-08, user: "more like the comic book reader"): the top bar holds Back,
          the title, Bookmark and Settings; the bottom bar the place in the book, then the reading tools as labelled
          buttons, with the less used book actions under More. */}
      <header className="bkr-top" aria-label="Reader controls">
        <button type="button" className="bkr-bar-btn bkr-back" onClick={exit} aria-label="Back to the book" title="Back to the book (Esc)">← <span className="bkr-word">Back</span></button>
        <div className="bkr-title"><strong>{data?.book.title || 'Opening…'}</strong>{data?.book.authors?.length > 0 && <span>{data.book.authors.join(', ')}</span>}</div>
        <button type="button" className={`bkr-bar-btn${bookmarkHere ? ' is-on' : ''}`} onClick={toggleBookmark} aria-pressed={!!bookmarkHere} aria-label={bookmarkHere ? 'Remove the bookmark on this page' : 'Bookmark this page'}
          title={bookmarkHere ? 'Remove the bookmark on this page' : 'Bookmark this page'} disabled={status !== 'ready'}>{bookmarkHere ? '★' : '☆'}</button>
        <button type="button" className={`bkr-bar-btn${panel === 'settings' ? ' is-open' : ''}`} onClick={() => { setMore(false); setPanel(p => (p === 'settings' ? null : 'settings')); }} aria-expanded={panel === 'settings'}
          aria-label="Reading settings" title="Reading settings" disabled={status !== 'ready'}><span className="bkr-aa" aria-hidden="true">Aa</span><span className="bkr-word">Settings</span></button>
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

      <footer ref={footRef} className="bkr-bottom" aria-label="Progress and reading tools">
        {status === 'ready' && <div className="bkr-bottom-in">
          <div className="bkr-progress">
            <span className="bkr-chapter">{loc?.chapter || ''}</span>
            <span className="bkr-scrub">
              <input ref={sliderRef} type="range" min="0" max="1" step="0.001" value={drag ?? loc?.fraction ?? 0} aria-label="Position in the book"
                aria-valuetext={`${pct(drag ?? loc?.fraction)}${loc?.chapter && drag == null ? `, ${loc.chapter}` : ''}`}
                onPointerMove={scrubAt} onPointerDown={e => { dragging.current = true; scrubAt(e); }} onKeyDown={e => { if (/^(Arrow|Page|Home$|End$)/.test(e.key)) dragging.current = true; }}
                onPointerLeave={() => { if (drag == null) setScrub(null); }} onBlur={() => { if (drag != null) commitDrag(drag); setScrub(null); }}
                onChange={e => { if (dragging.current) setDrag(Number(e.target.value)); }} />
              {back && <span className="bkr-scrub-mark" style={{ left: `calc(${back.fraction} * (100% - 16px) + 8px)` }} title={`Where you were: ${pct(back.fraction)}`} aria-hidden="true" />}
              {(() => {
                const f = drag ?? scrub?.fraction;
                if (f == null) return null;
                const r = sliderRef.current?.getBoundingClientRect();
                const x = drag != null && r ? r.left + 8 + drag * (r.width - 16) : scrub?.x ?? 0;
                return <span className="bkr-scrub-tip" style={{ left: Math.min(Math.max(x, 110), window.innerWidth - 110), bottom: tipBottom() }} aria-hidden="true">
                  {chapterAt(f) && <b>{chapterAt(f)}</b>}<span>{pct(f)}{drag != null ? ' · let go to jump' : ''}</span></span>;
              })()}
            </span>
            <span className="bkr-progress-end">
              <span className="bkr-pct">{loc?.page ? `p. ${loc.page} · ` : ''}{pct(loc?.fraction)}</span>
              {!online && <span className="bkr-offline" title="Changes are kept and sent when the connection is back">Offline</span>}
              {(finished || (loc?.fraction || 0) >= 0.98) && <button type="button" className={`bkr-btn${finished ? ' is-on' : ''}`} onClick={() => markFinished(!finished)}>{finished ? 'Finished ✓' : 'Mark as finished'}</button>}
            </span>
          </div>
          <div className="bkr-actions">
            {[['toc', '☰', 'Contents', 'Contents'], ['search', '⌕', 'Search', 'Search in the book'], ['notes', '✎', 'Notes', 'Bookmarks and highlights']].map(([k, icon, word, label]) =>
              <button key={k} type="button" className={`bkr-act${panel === k ? ' is-open' : ''}`} aria-expanded={panel === k} aria-label={label} title={label}
                onClick={() => { setMore(false); setPanel(p => (p === k ? null : k)); }}><span className="bkr-act-icon" aria-hidden="true">{icon}</span><span className="bkr-act-word">{word}</span></button>)}
            {asst?.enabled && <button type="button" className="bkr-act bkr-act-ask" onClick={() => { setMore(false); setAskOpen(o => !o); }} aria-pressed={askOpen} aria-label={`Ask ${askName}`} title={`Ask ${askName} about this book`}>
              <Face status={asst} /><span className="bkr-act-word"><span className="bkr-wide-word">Ask {askName}</span><span className="bkr-narrow-word">Ask</span></span></button>}
            {data?.hasAudio && <button type="button" className="bkr-act" onClick={listenHere} title="Start the audiobook at this page" aria-label="Listen from here">
              <svg className="bkr-act-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M3 18v-6a9 9 0 0 1 18 0v6" /><path d="M21 19a2 2 0 0 1-2 2h-1v-6h3zM3 19a2 2 0 0 0 2 2h1v-6H3z" /></svg>
              <span className="bkr-act-word"><span className="bkr-wide-word">Listen from here</span><span className="bkr-narrow-word">Listen</span></span></button>}
            {/* bkr-wide: under More on phones. */}
            {document.fullscreenEnabled && <button type="button" className={`bkr-act bkr-wide${fullscreen ? ' is-open' : ''}`} onClick={toggleFullscreen} aria-pressed={fullscreen} title="Full screen (F)">
              <span className="bkr-act-icon" aria-hidden="true">⛶</span><span className="bkr-act-word">{fullscreen ? 'Leave full screen' : 'Full screen'}</span></button>}
            <span className="bkr-more">
              <button type="button" className={`bkr-act${more ? ' is-open' : ''}`} onClick={() => setMore(m => !m)} aria-expanded={more} aria-haspopup="menu" title="More">
                <span className="bkr-act-icon" aria-hidden="true">⋯</span><span className="bkr-act-word">More</span></button>
              {more && <span className="bkr-more-menu" role="menu">
                {online && <button type="button" role="menuitem" className="bkr-row" onClick={() => { setMore(false); setPanel(null); setShelving(true); }}>＋ Add to a shelf…</button>}
                {store.offlineSupported() && <button type="button" role="menuitem" className="bkr-row" disabled={savingOffline} onClick={() => { setMore(false); toggleOffline(); }}>
                  {savingOffline ? 'Saving…' : saved ? '⤓ On this device ✓ (remove)' : '⤓ Save on this device'}</button>}
                <button type="button" role="menuitem" className="bkr-row" onClick={() => { setMore(false); markFinished(!finished); }}>{finished ? '✓ Finished (undo)' : '✓ Mark as finished'}</button>
                {document.fullscreenEnabled && <button type="button" role="menuitem" className="bkr-row bkr-narrow" onClick={() => { setMore(false); toggleFullscreen(); }}>⛶ {fullscreen ? 'Leave full screen' : 'Full screen'}</button>}
              </span>}
            </span>
          </div>
        </div>}
      </footer>

      {message && <div className="bkr-toast" role="status">{message}</div>}
      {back && status === 'ready' && !endCard && <div className="bkr-back-chip" role="group" aria-label="Where you were">
        <button type="button" className="bkr-btn is-on" onClick={goBack}>↩ Back to {back.page ? `p. ${back.page}` : back.chapter || 'where you were'} · {pct(back.fraction)}</button>
        <button type="button" className="bkr-btn" onClick={() => setBack(null)}>Stay here</button>
      </div>}
      {shelving && data && <AddToShelf bookId={id} title={data.book.title} onClose={() => setShelving(false)} />}

      {endCard && <div className="bkr-end" role="dialog" aria-label="The end of the book">
        <div className="bkr-end-card">
          <p className="bkr-soft">You reached the end of</p>
          <strong className="bkr-end-title">{data?.book.title}</strong>
          <p className="bkr-end-done">{finished ? <>Marked as finished ✓ <button type="button" className="bkr-link" onClick={() => markFinished(false)}>Undo</button></>
            : <button type="button" className="bkr-btn" onClick={() => markFinished(true)}>Mark as finished</button>}</p>
          {next && <div className="bkr-end-next">
            <span className="bkr-soft">Next in {next.series}{next.position ? ` · Book ${next.position}` : ''}</span>
            <strong>{next.title}</strong>
            {next.readable && online
              ? <button type="button" className="bkr-btn is-on" onClick={() => navigate(`/books/read/${encodeURIComponent(next.id)}`)}>Start reading</button>
              : <button type="button" className="bkr-btn" onClick={() => navigate(`/books/book/${encodeURIComponent(next.id)}`)}>See the book</button>}
          </div>}
          {!next && after && <WantNext bookId={id} info={after} className="bkr-end-next bkr-want-next" buttonClass="bkr-btn is-on" />}
          {after?.nightstand?.book && <p className="bkr-end-stand">{offStand ? 'Taken off your Nightstand.'
            : <>On your Nightstand. <button type="button" className="bkr-link" onClick={offNightstand}>Take it off</button></>}</p>}
          <div className="bkr-pop-actions">
            <button type="button" className="bkr-btn" onClick={exit}>Back to the book</button>
            <button type="button" className="bkr-btn" onClick={() => setEndCard(false)}>Keep reading</button>
            {asst?.enabled && <button type="button" className="bkr-btn" onClick={() => setAskOpen(true)}>Ask {askName}</button>}
          </div>
        </div>
      </div>}

      {selection && <div className="bkr-select" style={{ left: Math.min(Math.max(selection.x, 150), window.innerWidth - 150), top: selection.y > 120 ? selection.y - 12 : selection.bottom + 56 }}
        role="toolbar" aria-label="Selected text">
        {Object.entries(HIGHLIGHTS).map(([c, hex]) => <button key={c} type="button" className="bkr-swatch" style={{ background: hex }} onClick={() => highlight(c)} aria-label={`Highlight ${c}`} />)}
        <button type="button" className="bkr-swatch bkr-swatch-under" onClick={() => highlight('underline')} aria-label="Underline">U</button>
        <button type="button" className="bkr-btn" onClick={() => highlight('yellow', true)}>Note</button>
        {oneWord(selection.text) && <button type="button" className="bkr-btn" onClick={() => lookUp(selection.text)}>Define</button>}
        {asst?.enabled && <button type="button" className="bkr-btn" onClick={() => { setAskQuote(selection.text.slice(0, 1500)); clearSelection(); setAskOpen(true); }}
          title={`Ask ${askName} about this passage`}>Ask</button>}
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
        {panel === 'toc' && <Toc items={toc} current={loc?.chapter} onGo={href => { markJump(); viewRef.current?.goTo(href); close(); }} />}
        {panel === 'search' && <SearchPanel view={viewRef.current} onGo={cfi => { markJump(); viewRef.current?.goTo(cfi); }} />}
        {panel === 'notes' && <NotesPanel notes={notes} onGo={n => { markJump(); viewRef.current?.goTo(n.cfi); close(); }} onOpen={n => setPopover({ kind: 'note', note: n, editing: true })} />}
        {panel === 'settings' && <Settings prefs={prefs} set={setPref} isPdf={isPdf} copies={data?.copies || []} format={data?.copy.format}
          onFormat={f => { setPanel(null); setFormat(f); }} turns={turns} setTurn={setTurn}
          onReport={() => { setPanel(null); reportProblem({ type: 'page', id, label: `Book: ${data?.book.title || id}`, kinds: ['file', 'metadata', 'other'] }); }} />}
      </aside>}
    </div>
    {/* Outside the reader's own box, so its themes and button styles stay the reader's. */}
    {data && <BooksAssistant canDownload={false} reader={{ bookId: id, title: data.book.title, chapter: loc?.chapter || '', fraction: loc?.fraction || 0, series: data.book.series || null,
      atEnd: endCard, quote: askQuote, onClearQuote: () => setAskQuote(''), place: placeNow, open: askOpen, onOpenChange: setAskOpen }} />}
  </>);
}

const flatToc = items => items.flatMap(t => [t, ...flatToc(t.subitems || [])]);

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

function Switch({ on, label, desc, onChange }) {
  return <button type="button" role="switch" aria-checked={on} className="bkr-switch" onClick={() => onChange(!on)}>
    <span className="bkr-switch-text"><b>{label}</b><small>{desc}</small></span><span className={`bkr-switch-track${on ? ' is-on' : ''}`} aria-hidden="true"><span /></span>
  </button>;
}

// How the book looks and how pages turn; the book's own actions are in the bottom bar (More) since 2026-12-08.
function Settings({ prefs, set, isPdf, copies, format, onFormat, turns, setTurn, onReport }) {
  const touch = touchDevice(), paged = prefs.flow !== 'scrolled' || isPdf;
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
    <div className="bkr-field" role="group" aria-label="Turn pages with"><span>Turn pages with</span>
      {!paged && <small className="bkr-soft">The book scrolls; these apply when it turns pages.</small>}
      <Switch on={turns.zones} label={touch ? 'Tap zones' : 'Click zones'} onChange={v => setTurn('zones', v)}
        desc={!turns.zones ? 'A tap only shows or hides the menu.' : turns.zoneMode === 'whole' ? 'Tap anywhere for the next page; the top of the page shows the menu.' : 'The left and right edges turn the page; the middle shows the menu.'} />
      {turns.zones && <div className="bkr-seg bkr-seg-sub">{[['sides', 'Sides'], ['whole', 'Whole page = next']].map(([m, l]) =>
        <button key={m} type="button" aria-pressed={turns.zoneMode === m} className={turns.zoneMode === m ? 'is-on' : ''} onClick={() => setTurn('zoneMode', m)}>{l}</button>)}</div>}
      {touch && <Switch on={turns.swipe} label="Swipe" desc="Swipe sideways to turn the page." onChange={v => setTurn('swipe', v)} />}
      <Switch on={turns.keyboard} label="Keyboard" desc="← → or A / D, Space, Page Up / Down." onChange={v => setTurn('keyboard', v)} />
      {!touch && <Switch on={turns.wheel} label="Mouse wheel" desc="Scrolling the wheel or trackpad turns the page." onChange={v => setTurn('wheel', v)} />}
      <small className="bkr-soft">Kept on this device.</small>
    </div>
    <button type="button" className="bkr-link bkr-report" onClick={onReport}>⚑ Report a problem with this book</button>
  </div>;
}
