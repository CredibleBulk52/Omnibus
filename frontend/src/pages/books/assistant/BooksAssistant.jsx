import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { coverUrl, getJson } from '../booksApi';
import { SHELVES_CHANGED } from '../shelf/AddToShelf';
import { downloadSummaries } from '../BookSummaries';
import { AiInfo } from '../../../components/AiInfo';
import { Jacket, BookCard, useRequested } from '../discover/discoverParts';
import { useAudioPlayer } from '../../../audio/AudioPlayer';
import '../discover/discover.css';
import './booksAssistant.css';

// ─── The Books assistant (2026-12-05; claude/BOOKS_ASSISTANT_DESIGN.md) ───
// Mortimer Vellum, the bookseller, built like Comic Book Guy's bubble (components/AssistantBubble.jsx): a button on
// every Books page that opens his chat, with the page the reader is on sent with each question. The reader mounts it
// too, with the `reader` prop (round 2): it opens from the reader's top bar (or a selection's Ask), the chat is kept
// per book, the context is the reader's place (and a selected passage), and the starters are the recaps. His answers
// link to library books, series and authors, show books the library lacks as cards (Discover's card: Want it, Follow
// the series, Request it), and can be rated. The conversation lives in sessionStorage.
// Backend: backend/books/bookseller.js (the story so far: bookStory.js).
const STORE = 'omnibus.books.bookseller';
const load = (key = STORE) => { try { return JSON.parse(sessionStorage.getItem(key) || '[]'); } catch { return []; } };
const save = (msgs, key = STORE) => { try { sessionStorage.setItem(key, JSON.stringify(msgs.slice(-30))); } catch { /* full or blocked */ } };
export const CHANGED = 'omnibus:books-assistant-changed';

async function api(method, url, body) {
  const opts = { method };
  if (body !== undefined) { opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(body); }
  const r = await fetch(url, opts);
  let d = {}; try { d = await r.json(); } catch { /* no body */ }
  if (!r.ok) { const e = new Error(d.error || `Request failed (${r.status})`); e.data = d; throw e; }
  return d;
}

// His status (on, name, picture, questions left), read again when the settings change. The reader's top bar uses it
// for its Ask button, as the comics reader does.
export function useBooksellerStatus() {
  const [status, setStatus] = useState(null);
  const refresh = useCallback(() => { api('GET', '/api/books-assistant/status').then(setStatus).catch(() => setStatus({ enabled: false })); }, []);
  useEffect(() => { refresh(); window.addEventListener(CHANGED, refresh); return () => window.removeEventListener(CHANGED, refresh); }, [refresh]);
  return [status, setStatus];
}

// What the reader is looking at, from the address (the server turns it into his PAGE line).
export function booksPageContext(pathname, search = '') {
  const p = pathname.replace(/\/+$/, '') || '/books';
  const q = new URLSearchParams(search || '');
  let m;
  if (p === '/books') return { page: 'home' };
  if ((m = p.match(/^\/books\/book\/([^/]+)/))) return { page: 'book', bookId: decodeURIComponent(m[1]) };
  if ((m = p.match(/^\/books\/listen\/([^/]+)/))) return { page: 'listen', bookId: decodeURIComponent(m[1]) };
  if ((m = p.match(/^\/books\/series\/([^/]+)/))) return { page: 'series', seriesId: decodeURIComponent(m[1]) };
  if ((m = p.match(/^\/books\/author\/([^/]+)/))) return { page: 'author', authorId: decodeURIComponent(m[1]) };
  if ((m = p.match(/^\/books\/genre\/([^/]+)/))) return { page: 'genre', genreId: decodeURIComponent(m[1]) };
  if ((m = p.match(/^\/books\/tag\/([^/]+)/))) return { page: 'tag', tagId: decodeURIComponent(m[1]) };
  if ((m = p.match(/^\/books\/discover\/([^/]+)/))) return { page: 'discover_shelf', shelf: decodeURIComponent(m[1]) };
  if ((m = p.match(/^\/books\/shelves\/([^/]+)/))) return { page: 'shelf', shelfId: decodeURIComponent(m[1]) };
  if (/^\/books\/fiction(\/|$)/.test(p)) return { page: 'fiction' };
  if (/^\/books\/nonfiction(\/|$)/.test(p)) return { page: 'nonfiction' };
  if (/^\/books\/(library|authors|series|genres)$/.test(p)) return { page: 'library' };
  if (/^\/books\/(admin|report)(\/|$)/.test(p)) return { page: 'admin' };
  // Downloads: the tab, and the followed series' or author's card that is open (?group=).
  if (p === '/books/downloads') return { page: 'downloads', tab: q.get('tab') || 'series', ...(q.get('group') ? { followId: q.get('group') } : {}) };
  const first = p.split('/')[2];
  return { page: { 'top-shelf': 'top_shelf', discover: 'discover', shelves: 'shelves', offline: 'offline', downloads: 'downloads', settings: 'settings', club: 'club' }[first] || 'other' };
}
const WHERE = { home: 'the Books home', book: 'this book', series: 'this series', author: 'this author', genre: 'this genre', tag: 'this tag', discover_shelf: 'this Discover shelf',
  shelf: 'this shelf', fiction: 'the Fiction Library', nonfiction: 'the Non-fiction Library', library: 'the library', admin: 'Manage library', top_shelf: 'the Top Shelf',
  discover: 'Discover', shelves: 'My Shelves', offline: 'On this device', downloads: 'Downloads', settings: 'Settings', club: 'the Book Club', listen: 'this audiobook' };
// The audiobook in the player (2026-12-06): the book, its chapter (N of M, how far into it) and the time, sent with
// each question; the server's PAGE line on the player page, a NOW PLAYING line elsewhere.
export function listeningContext(p) {
  const s = p?.session;
  if (!s || !p.duration) return {};
  const chs = s.copy.chapters || [], c = p.chapter, i = p.chapterIndex;
  const end = c ? (c.end ?? chs[i + 1]?.start ?? p.duration) : p.duration, start = c ? c.start : 0;
  return { listenBookId: s.book.id, listenPosition: String(Math.round(p.position)), listenDuration: String(Math.round(p.duration)),
    ...(c ? { listenChapter: c.title || '', listenChapterIndex: String(i), listenChapterCount: String(chs.length), listenWithin: String(Math.round(((p.position - start) / Math.max(1, end - start)) * 1000) / 1000) } : {}) };
}

// Two or three questions that fit the page, then the page tour (cached on the server for everyone). In the reader,
// as on comics: the two recaps first; at the end of the book, what he thought and what next; for a selected passage,
// the three passage questions; at the start of a later book in a series, a recap of the earlier ones.
export const TOUR = 'How do I use this page?';
export const QUICK_RECAP = 'Quick refresher';
export const FULL_RECAP = 'Full recap';
const STARTERS = {
  home: ['What should I read next?', 'Surprise me with something I already own.'],
  fiction: ['What should I read next?', 'Recommend a series I already own.'],
  nonfiction: ['Recommend something I would learn from.', 'What should I read next?'],
  library: ['Help me find a book I half-remember.', 'What should I read next?'],
  book: ['Is this worth my time?', 'How long will this take to read?', 'What should I read after this?'],
  series: ['Where should I start?', 'What order should I read these in?', 'Recap the books I have read.'],
  author: ['Where should I start with this author?', 'Which of their books is the best?', 'Who else writes like this?'],
  genre: ['What are the highlights here?', 'Where should a newcomer start?'],
  tag: ['What are the highlights here?', 'Where should a newcomer start?'],
  top_shelf: ['Which of these fits what I like?', 'Which is the easiest to start?'],
  discover: ['Find me something new I would like.', 'Which of these lists is worth my time?'],
  discover_shelf: ['Which of these should I get first?', 'Find me something like what I have read.'],
  shelves: ['What should I read next from my shelves?', 'Suggest a new shelf for me.'],
  club: ['Which book in the pool would suit the club?', 'Suggest a book I could nominate.'],
  shelf: ['What should I add to this shelf?', 'What should I read next from it?'],
  downloads: ['What does each status mean?'],
  downloads_follow: ['Is this all the books I should read?', 'Which of these are extras I can skip?', 'What is still missing?'],
  reader: [QUICK_RECAP, FULL_RECAP, "Who's who so far?"],
  listen: [QUICK_RECAP, FULL_RECAP, "Who's who so far?"],
  reader_quote: ['Who is this?', 'What does this mean?', 'Explain this reference.'],
  reader_end: ['What did you think of this book?', 'What should I read next?', FULL_RECAP],
  reader_later: ['Recap the earlier books in this series.', 'What should I remember before I start?', QUICK_RECAP],
};
export function starters(ctx, reader) {
  const kind = !reader ? (ctx.page === 'downloads' && ctx.followId ? 'downloads_follow' : ctx.page) : reader.quote ? 'reader_quote' : reader.atEnd ? 'reader_end'
    : (reader.fraction || 0) < 0.05 && reader.series?.position && String(reader.series.position) !== '1' ? 'reader_later' : 'reader';
  return [...(STARTERS[kind] || ['What can you help me with?']), TOUR];
}
const initials = name => String(name || '').split(/\s+/).filter(Boolean).map(w => w[0]).slice(0, 2).join('').toUpperCase() || '?';

// His face: the uploaded picture, or a gilt monogram.
export function Face({ status, className }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [status?.avatar]);
  return (
    <span className={`bks-as-face ${className || ''}`} aria-hidden="true">
      {status?.avatar && !failed ? <img src={status.avatar} alt="" draggable={false} onError={() => setFailed(true)} /> : <span className="bks-as-mono">{initials(status?.name)}</span>}
    </span>
  );
}

// reader (in the Books reader): { bookId, title, chapter, fraction, series, atEnd, quote, onClearQuote, place(), open, onOpenChange }.
// place() gives what is on screen when a question is sent: { fraction, chapter, pageText, format }.
export default function BooksAssistant({ canDownload = false, reader = null }) {
  const location = useLocation();
  const navigate = useNavigate();
  const storeKey = reader ? `${STORE}.reader.${reader.bookId}` : STORE;
  const keyRef = useRef(storeKey);
  const [status, setStatus] = useBooksellerStatus();
  const [openState, setOpenState] = useState(false);
  const open = reader ? !!reader.open : openState;
  const setOpen = reader ? (v => reader.onOpenChange?.(!!v)) : setOpenState;
  const [msgs, setMsgs] = useState(() => load(storeKey));
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [card, setCard] = useState(null);
  const [requested, addRequested] = useRequested(null);
  const bodyRef = useRef(null), inputRef = useRef(null);
  const player = useAudioPlayer();
  const ctx = reader ? { page: 'reader', bookId: reader.bookId } : booksPageContext(location.pathname, location.search);
  const where = reader ? `${reader.title || 'this book'}${reader.chapter ? ` · ${reader.chapter}` : ''}${reader.fraction ? ` · ${Math.round(reader.fraction * 100)}%` : ''}` : WHERE[ctx.page];

  // Another book in the reader: its own conversation.
  useEffect(() => {
    if (keyRef.current === storeKey) return;
    keyRef.current = storeKey; setMsgs(load(storeKey));
  }, [storeKey]);
  useEffect(() => { save(msgs, keyRef.current); }, [msgs]);
  // While he reads back through a book (notes being written for a recap): how far, as comics' "Digging out back issues".
  const [progress, setProgress] = useState(null);
  useEffect(() => {
    if (!busy) { setProgress(null); return undefined; }
    let stop = false;
    const t = setInterval(() => api('GET', '/api/books-assistant/recap-progress').then(d => { if (!stop) setProgress(d && d.total ? d : null); }).catch(() => {}), 2000);
    return () => { stop = true; clearInterval(t); };
  }, [busy]);
  useEffect(() => {
    if (!open) return;
    // A new answer opens at the question it answers (a long answer is read from its start); otherwise the end.
    const b = bodyRef.current;
    if (b) {
      const asked = !busy && msgs.at(-1)?.role === 'assistant' ? [...b.querySelectorAll('.bks-as-you')].at(-1) : null;
      b.scrollTop = asked ? asked.offsetTop - 12 : b.scrollHeight;
    }
    inputRef.current?.focus({ preventScroll: true });
  }, [open, msgs, busy]);
  // Reader: the panel never grows past the visible screen (browser bars and the on-screen keyboard included).
  const [vv, setVv] = useState(null);
  useEffect(() => {
    if (!open || !reader || !window.visualViewport) return undefined;
    const v = window.visualViewport, upd = () => setVv({ h: v.height, top: v.offsetTop });
    upd(); v.addEventListener('resize', upd); v.addEventListener('scroll', upd);
    return () => { v.removeEventListener('resize', upd); v.removeEventListener('scroll', upd); };
  }, [open, !!reader]); // eslint-disable-line react-hooks/exhaustive-deps
  const panelStyle = reader && vv ? (window.innerWidth < 768 ? { top: vv.top, bottom: 'auto', height: vv.h, maxHeight: vv.h } : { height: Math.min(660, vv.h - 44), maxHeight: vv.h - 44 }) : undefined;
  useEffect(() => {
    if (!open || card) return undefined;
    const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, card]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!status?.enabled) return null;
  const name = status.name || 'Mortimer Vellum';
  const left = status.unlimited ? null : Math.max(0, (status.daily_limit || 0) - (status.used_today || 0));
  const closed = left === 0 && status.daily_limit > 0;

  const ask = async text => {
    const q = (text ?? input).trim();
    if (!q || busy || closed) return;
    const next = [...msgs, { role: 'user', content: q, quote: reader?.quote || undefined }];
    setMsgs(next); setInput(''); setBusy(true); setError('');
    // The reader's place when the question is sent, and the passage it is about.
    const context = { ...(reader ? { ...ctx, ...(reader.place?.() || {}), ...(reader.quote ? { quote: reader.quote } : {}) } : ctx), ...listeningContext(player) };
    if (reader?.quote) reader.onClearQuote?.();
    try {
      const d = await api('POST', '/api/books-assistant/chat', {
        // His earlier answers go back with what they linked, so "tell me more about the second one" works.
        messages: next.map(m => (m.role === 'assistant'
          ? { role: 'assistant', content: m.content, refs: (m.refs || []).map(r => ({ type: r.type, id: r.id, label: r.label })),
              // His picks, and a proposed shelf's books it lacks, stay usable in a follow-up ("add two more").
              picks: [...(m.picks || []), ...(m.proposed_shelf?.entries || []).filter(e => e.type === 'wanted')].map(p => ({ key: p.key, title: p.title, authors: p.authors, cover: p.cover, series: p.series ? { name: p.series.name } : undefined })),
              shelf: m.proposed_shelf ? m.proposed_shelf.entries.map(e => (e.type === 'book' ? `${e.title} [book_id ${e.id}]` : `${e.title} (not in the library) [key ${e.key}]`)) : undefined }
          : { role: 'user', content: m.quote ? `${m.content}\n[About the passage: "${m.quote.slice(0, 400)}"]` : m.content })),
        context,
      });
      setMsgs(m => [...m, { role: 'assistant', content: d.answer, follow_ups: d.follow_ups || [], refs: d.refs || [], picks: d.picks || [], files: d.files || [], proposed_shelf: d.proposed_shelf || null, sources: d.sources || [], route: d.route || '',
        usage_id: d.usage_id || null, ai_request: d.ai_request || null, question: q, page: context.page || '' }]);
      setStatus(s => ({ ...s, used_today: d.used_today, daily_limit: d.daily_limit, unlimited: d.unlimited }));
    } catch (e) {
      setError(e.message);
      if (e.data?.used_today != null) setStatus(s => ({ ...s, used_today: e.data.used_today }));
    }
    setBusy(false);
  };
  // Thumbs up or down (as Comic Book Guy's): a thumbs-down sends the question and answer so the admin can see what
  // went wrong; 0 clears the rating.
  const rate = async (i, rating) => {
    const m = msgs[i]; if (!m?.usage_id) return;
    setMsgs(ms => ms.map((x, k) => (k === i ? { ...x, rating } : x)));
    try { await api('POST', '/api/books-assistant/feedback', { usage_id: m.usage_id, rating, question: m.question || '', answer: m.content || '', page: m.page || '' }); }
    catch { setMsgs(ms => ms.map((x, k) => (k === i ? { ...x, rating: m.rating || 0 } : x))); }
  };
  const go = url => { if (window.innerWidth < 768 || reader) setOpen(false); navigate(url); };

  return (
    <div className={reader ? 'bks-as-tokens' : undefined} style={reader ? undefined : { display: 'contents' }}>
      {!open && !reader && (
        <button type="button" className="bks-as-fab" onClick={() => setOpen(true)} aria-label={`Ask ${name}`} title={`Ask ${name}`}>
          <Face status={status} />
          <span className="bks-as-fab-tag" aria-hidden="true">Ask</span>
        </button>
      )}
      {open && (
        <section className={`bks-as${reader ? ' bks-as--reader' : ''}`} style={panelStyle} role="dialog" aria-label={`${name}, the bookseller`}>
          <header className="bks-as-head">
            <Face status={status} />
            <div className="bks-as-who">
              <strong>{name}</strong>
              <span>{status.unlimited ? 'Proprietor of the back room' : `${left} of ${status.daily_limit} questions left today`}</span>
            </div>
            {msgs.length > 0 && <button type="button" className="bks-as-btn" onClick={() => { setMsgs([]); setError(''); }} title="Start over" aria-label="Start over">↺</button>}
            <button type="button" className="bks-as-btn" onClick={() => setOpen(false)} aria-label="Close">×</button>
          </header>
          {where && <p className="bks-as-where">{reader ? 'Reading' : 'Looking at'} <b>{where}</b></p>}
          <div className="bks-as-body" ref={bodyRef}>
            {msgs.length === 0 && (
              <div className="bks-as-welcome">
                <p className="bks-as-say">{reader
                  ? `Ah. You are reading, which is to your credit. I am ${name}. Ask about the story so far, or about a passage, and I shall not say one word past your page.`
                  : `Ah. A reader, or so you claim. I am ${name}. Ask your question, and I shall try not to sigh.`}</p>
                <div className="bks-as-starters">
                  {starters(ctx, reader).map(s => <button key={s} type="button" onClick={() => ask(s)} disabled={closed}>{s}</button>)}
                </div>
              </div>
            )}
            {msgs.map((m, i) => (m.role === 'user'
              ? <div key={i} className="bks-as-you">{m.quote && <q className="bks-as-quote">{m.quote.length > 160 ? `${m.quote.slice(0, 160)}…` : m.quote}</q>}{m.content}</div>
              : <Reply key={i} msg={m} onGo={go} onCard={setCard} onRate={r => rate(i, r)}
                  onShelfSaved={id => setMsgs(ms => ms.map((x, k) => (k === i ? { ...x, proposed_shelf: { ...x.proposed_shelf, saved_id: id } } : x)))} />))}
            {msgs.length > 0 && msgs.at(-1).role === 'assistant' && reader?.quote && !busy && (
              <div className="bks-as-starters">{STARTERS.reader_quote.map(s => <button key={s} type="button" onClick={() => ask(s)} disabled={closed}>{s}</button>)}</div>
            )}
            {/* Where to go next (2026-12-06): his follow-up questions under the latest answer, as buttons. */}
            {msgs.length > 0 && msgs.at(-1).role === 'assistant' && !reader?.quote && !busy && msgs.at(-1).follow_ups?.length > 0 && (
              <div className="bks-as-starters bks-as-follow" role="group" aria-label="Ask next">{msgs.at(-1).follow_ups.map(s => <button key={s} type="button" onClick={() => ask(s)} disabled={closed}>{s}</button>)}</div>
            )}
            {busy && <div className="bks-as-say bks-as-thinking" aria-label="Thinking"><span /><span /><span />
              {progress && <em className="bks-as-progress">Reading back through the book… {Math.min(progress.done, progress.total)} of {progress.total}</em>}</div>}
            {error && <p className="bks-as-error" role="alert">{error}</p>}
          </div>
          {reader?.quote && (
            <p className="bks-as-passage">
              <span>About <q>{reader.quote.length > 120 ? `${reader.quote.slice(0, 120)}…` : reader.quote}</q></span>
              <button type="button" className="bks-as-btn" onClick={() => reader.onClearQuote?.()} aria-label="Not about this passage">×</button>
            </p>
          )}
          <form className="bks-as-input" onSubmit={e => { e.preventDefault(); ask(); }}>
            <textarea ref={inputRef} rows={1} value={input} maxLength={1500} disabled={closed}
              placeholder={closed ? 'The back room is closed until tomorrow.' : `Ask ${name}…`} aria-label={`Ask ${name}`}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } }} />
            <button type="submit" className="bks-btn bks-btn-primary" disabled={busy || !input.trim() || closed}>Ask</button>
          </form>
        </section>
      )}
      {card && <div className="bks-as-cardlayer"><BookCard item={card} canDownload={canDownload} onClose={() => setCard(null)}
        requested={requested.has(String(card.title).toLowerCase())} onRequested={addRequested} /></div>}
    </div>
  );
}

// His answers may use **bold** and *italic* (titles). Rendered as elements, never as HTML.
export function Rich({ text }) {
  return String(text || '').split(/\n{2,}/).map((para, k) => (
    <p key={k}>{para.split(/(\*\*[^*\n]+?\*\*|\*[^*\s][^*\n]*?\*|(?<![\w])_[^_\n]+?_(?![\w]))/g).map((p, i) => {
      if (/^\*\*[^*]+\*\*$/.test(p)) return <strong key={i}>{p.slice(2, -2)}</strong>;
      if (/^\*[^*]+\*$/.test(p) || /^_[^_]+_$/.test(p)) return <em key={i}>{p.slice(1, -1)}</em>;
      return p;
    })}</p>
  ));
}

const REF_ICON = { series: '≡', author: '✒', book: '◆' };
// A file he offers (2026-12-09: a book's chapter summaries as a PDF), saved through the signed-in fetch.
function FileButton({ file }) {
  const [state, setState] = useState('');
  async function save() {
    setState('saving');
    try { await downloadSummaries(file.bookId); setState(''); } catch (e) { setState(e.message); }
  }
  return <span className="bks-as-file-wrap">
    <button type="button" className="bks-as-file" onClick={save} disabled={state === 'saving'}><span aria-hidden="true">⤓</span> {state === 'saving' ? 'Preparing…' : file.label}</button>
    {state && state !== 'saving' && <span className="bks-as-file-error" role="alert">{state}</span>}
  </span>;
}
function Reply({ msg, onGo, onCard, onRate, onShelfSaved }) {
  return (
    <div className="bks-as-him">
      <div className="bks-as-say"><Rich text={msg.content} /></div>
      {msg.refs?.length > 0 && (
        <div className="bks-as-refs" aria-label="In the library">
          {msg.refs.map(r => (
            <button key={`${r.type}:${r.id}`} type="button" className="bks-as-ref" onClick={() => onGo(r.url)} title={r.label}>
              {r.type === 'book' ? <img src={coverUrl(r.id)} alt="" loading="lazy" onError={e => { e.currentTarget.style.display = 'none'; }} /> : <span className="bks-as-ref-icon" aria-hidden="true">{REF_ICON[r.type] || '◆'}</span>}
              <span>{r.label}</span>
            </button>
          ))}
        </div>
      )}
      {msg.files?.length > 0 && <div className="bks-as-files" aria-label="Files">{msg.files.map(f => <FileButton key={f.url} file={f} />)}</div>}
      {msg.picks?.length > 0 && (
        <div className="bks-as-picks" aria-label="Not in the library">
          <p className="bks-as-label">Not in the library</p>
          <ul>
            {msg.picks.map(p => (
              <li key={p.key}>
                <button type="button" className="bks-as-pick" onClick={() => onCard(p)} aria-label={`${p.title} by ${(p.authors || []).join(', ')}: details`}>
                  <Jacket item={p} />
                  <span className="bks-as-pick-title">{p.title}</span>
                  <span className="bks-as-pick-by">{(p.authors || []).join(', ')}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {msg.proposed_shelf?.entries?.length > 0 && <ProposedShelf shelf={msg.proposed_shelf} onGo={onGo} onCard={onCard} onSaved={onShelfSaved} />}
      {msg.sources?.filter(s => /^https?:\/\//i.test(String(s.url || ''))).length > 0 && (
        <p className="bks-as-sources">Checked:{' '}
          {msg.sources.filter(s => /^https?:\/\//i.test(String(s.url || ''))).map(s => {
            let host = s.url; try { host = new URL(s.url).hostname.replace(/^www\./, ''); } catch { /* keep the url */ }
            return <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer" title={s.title}>{host}</a>;
          })}
        </p>
      )}
      {(msg.usage_id || msg.ai_request) && (
        <div className="bks-as-rate" aria-label="Rate this answer">
          {msg.usage_id && <><button type="button" className={msg.rating === 1 ? 'is-on' : ''} onClick={() => onRate(msg.rating === 1 ? 0 : 1)} title="Good answer" aria-pressed={msg.rating === 1}>👍</button>
          <button type="button" className={msg.rating === -1 ? 'is-on' : ''} onClick={() => onRate(msg.rating === -1 ? 0 : -1)} title="Bad answer (sends the question and answer to the admin)" aria-pressed={msg.rating === -1}>👎</button></>}
          {/* Admins: the models, calls and cost of this answer (as Comic Book Guy's). */}
          <AiInfo request={msg.ai_request} />
        </div>
      )}
    </div>
  );
}

// A shelf he proposed (round 3; like Comic Book Guy's box): saved only when the reader asks, as a private shelf in My
// Shelves. Books the library lacks go on it as gaps that become the book when it arrives. A retry finishes the same
// shelf; once saved, the message remembers it (kept in the chat), so a reload shows Open shelf instead of saving again.
const post = (url, body) => getJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
export function ProposedShelf({ shelf, onGo, onCard, onSaved }) {
  const [name, setName] = useState(shelf.name);
  const [shelfId, setShelfId] = useState(shelf.saved_id || null);
  const [saved, setSaved] = useState(!!shelf.saved_id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [all, setAll] = useState(false);
  const have = shelf.entries.filter(e => e.type === 'book').length, gaps = shelf.entries.length - have;
  async function save() {
    setBusy(true); setError('');
    let id = shelfId;
    try {
      if (!id) { id = (await post('/api/bookshelf/shelves', { name: name.trim(), description: shelf.description || '' })).shelf.id; setShelfId(id); }
      for (const e of shelf.entries) {
        await post(`/api/bookshelf/shelves/${encodeURIComponent(id)}/items`, e.type === 'book' ? { type: 'book', id: e.id }
          : { type: 'wanted', title: e.title, authors: e.authors, book: e });
      }
      setSaved(true); onSaved?.(id);
      window.dispatchEvent(new Event(SHELVES_CHANGED));
    } catch (err) { setError((id ? 'Some books were not added. Retry to finish. ' : 'The shelf was not saved. ') + (err.message || '')); }
    setBusy(false);
  }
  const shown = all ? shelf.entries : shelf.entries.slice(0, 12);
  return (
    <div className="bks-as-shelf">
      <p className="bks-as-label">Proposed shelf</p>
      <strong className="bks-as-shelf-name">{name || 'A shelf'}</strong>
      {shelf.description && <p className="bks-as-shelf-desc">{shelf.description}</p>}
      <p className="bks-as-shelf-count">{have} in the library{gaps ? ` · ${gaps} to find` : ''}</p>
      <ul className="bks-as-shelf-books">
        {shown.map(e => <li key={e.type === 'book' ? `b:${e.id}` : `w:${e.key}`}>
          {e.type === 'book'
            ? <button type="button" onClick={() => onGo(`/books/book/${encodeURIComponent(e.id)}`)} title={`${e.title}${e.authors?.length ? ` by ${e.authors.join(', ')}` : ''}`}>
                <Jacket item={{ title: e.title, authors: e.authors, cover: coverUrl(e.id) }} /><span>{e.title}</span></button>
            : <button type="button" className="is-gap" onClick={() => onCard(e)} title={`${e.title}: not in the library`}><Jacket item={e} /><span>{e.title}</span><em>to find</em></button>}
        </li>)}
      </ul>
      {shelf.entries.length > 12 && <button type="button" className="bks-linkbtn" onClick={() => setAll(v => !v)}>{all ? 'Show fewer' : `Show all ${shelf.entries.length}`}</button>}
      {!saved && <label className="bks-as-shelf-field">Shelf name<input maxLength={120} value={name} disabled={busy || !!shelfId} onChange={e => setName(e.target.value)} /></label>}
      <div className="bks-as-shelf-foot">
        {saved ? <button type="button" className="bks-btn" onClick={() => onGo(`/books/shelves/${encodeURIComponent(shelfId)}`)}>Open shelf →</button>
          : <button type="button" className="bks-btn bks-btn-primary" disabled={busy || !name.trim()} onClick={save}>{busy ? 'Saving…' : shelfId ? 'Retry adding books' : '+ Save as a shelf'}</button>}
      </div>
      {gaps > 0 && !saved && <p className="bks-as-shelf-hint">Books the library lacks stay on the shelf until they arrive.</p>}
      {error && <p className="bks-as-error" role="alert">{error}</p>}
    </div>
  );
}

