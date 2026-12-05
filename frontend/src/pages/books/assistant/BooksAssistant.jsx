import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { coverUrl } from '../booksApi';
import { Jacket, BookCard, useRequested } from '../discover/discoverParts';
import '../discover/discover.css';
import './booksAssistant.css';

// ─── The Books assistant (2026-12-05; claude/BOOKS_ASSISTANT_DESIGN.md) ───
// Mortimer Vellum, the bookseller: a button on every Books page that opens his chat. The page the reader is on goes
// with each question, so "is this worth my time?" works on a book's page. His answers link to library books, series
// and authors, and show books the library does not have as cards (Discover's card: Want it, Follow the series,
// Request it). The conversation lives in sessionStorage (kept across pages and reloads within the tab).
// Backend: backend/books/bookseller.js.
const STORE = 'omnibus.books.bookseller';
const load = () => { try { return JSON.parse(sessionStorage.getItem(STORE) || '[]'); } catch { return []; } };
const save = msgs => { try { sessionStorage.setItem(STORE, JSON.stringify(msgs.slice(-30))); } catch { /* full or blocked */ } };

async function api(method, url, body) {
  const opts = { method };
  if (body !== undefined) { opts.headers = { 'Content-Type': 'application/json' }; opts.body = JSON.stringify(body); }
  const r = await fetch(url, opts);
  let d = {}; try { d = await r.json(); } catch { /* no body */ }
  if (!r.ok) { const e = new Error(d.error || `Request failed (${r.status})`); e.data = d; throw e; }
  return d;
}

// What the reader is looking at, from the address (the server turns it into his PAGE line).
export function booksPageContext(pathname) {
  const p = pathname.replace(/\/+$/, '') || '/books';
  let m;
  if (p === '/books') return { page: 'home' };
  if ((m = p.match(/^\/books\/book\/([^/]+)/))) return { page: 'book', bookId: decodeURIComponent(m[1]) };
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
  const first = p.split('/')[2];
  return { page: { 'top-shelf': 'top_shelf', discover: 'discover', shelves: 'shelves', offline: 'offline', downloads: 'downloads', settings: 'settings' }[first] || 'other' };
}
const WHERE = { home: 'the Books home', book: 'this book', series: 'this series', author: 'this author', genre: 'this genre', tag: 'this tag', discover_shelf: 'this Discover shelf',
  shelf: 'this shelf', fiction: 'the Fiction Library', nonfiction: 'the Non-fiction Library', library: 'the library', admin: 'Manage library', top_shelf: 'the Top Shelf',
  discover: 'Discover', shelves: 'My Shelves', offline: 'On this device', downloads: 'Downloads', settings: 'Settings' };

// Two or three questions that fit the page, then the page tour (cached on the server for everyone).
export const TOUR = 'How do I use this page?';
const STARTERS = {
  home: ['What should I read next?', 'Surprise me with something I already own.'],
  fiction: ['What should I read next?', 'Recommend a series I already own.'],
  nonfiction: ['Recommend something I would learn from.', 'What should I read next?'],
  library: ['Help me find a book I half-remember.', 'What should I read next?'],
  book: ['Is this worth my time?', 'How long will this take to read?', 'What should I read after this?'],
  series: ['Where should I start?', 'What order should I read these in?', 'Is anything missing from this series?'],
  author: ['Where should I start with this author?', 'Which of their books is the best?', 'Who else writes like this?'],
  genre: ['What are the highlights here?', 'Where should a newcomer start?'],
  tag: ['What are the highlights here?', 'Where should a newcomer start?'],
  top_shelf: ['Which of these fits what I like?', 'Which is the easiest to start?'],
  discover: ['Find me something new I would like.', 'Which of these lists is worth my time?'],
  discover_shelf: ['Which of these should I get first?', 'Find me something like what I have read.'],
  shelves: ['What should I read next from my shelves?', 'Suggest a new shelf for me.'],
  shelf: ['What should I add to this shelf?', 'What should I read next from it?'],
  downloads: ['What does each status mean?'],
};
const starters = ctx => [...(STARTERS[ctx.page] || ['What can you help me with?']), TOUR];
const initials = name => String(name || '').split(/\s+/).filter(Boolean).map(w => w[0]).slice(0, 2).join('').toUpperCase() || '?';

// His face: the uploaded picture, or a gilt monogram.
function Face({ status, className }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [status?.avatar]);
  return (
    <span className={`bks-as-face ${className || ''}`} aria-hidden="true">
      {status?.avatar && !failed ? <img src={status.avatar} alt="" draggable={false} onError={() => setFailed(true)} /> : <span className="bks-as-mono">{initials(status?.name)}</span>}
    </span>
  );
}

export default function BooksAssistant({ canDownload = false }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [status, setStatus] = useState(null);
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState(load);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [card, setCard] = useState(null);
  const [requested, addRequested] = useRequested(null);
  const bodyRef = useRef(null), inputRef = useRef(null);
  const ctx = booksPageContext(location.pathname);

  const refresh = useCallback(() => { api('GET', '/api/books-assistant/status').then(setStatus).catch(() => setStatus({ enabled: false })); }, []);
  useEffect(() => { refresh(); }, [refresh]);
  // Settings changed (name, picture, switched off): read again.
  useEffect(() => { window.addEventListener('omnibus:books-assistant-changed', refresh); return () => window.removeEventListener('omnibus:books-assistant-changed', refresh); }, [refresh]);
  useEffect(() => { save(msgs); }, [msgs]);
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
  useEffect(() => {
    if (!open || card) return undefined;
    const onKey = e => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, card]);

  if (!status?.enabled) return null;
  const name = status.name || 'Mortimer Vellum';
  const left = status.unlimited ? null : Math.max(0, (status.daily_limit || 0) - (status.used_today || 0));
  const closed = left === 0 && status.daily_limit > 0;

  const ask = async text => {
    const q = (text ?? input).trim();
    if (!q || busy || closed) return;
    const next = [...msgs, { role: 'user', content: q }];
    setMsgs(next); setInput(''); setBusy(true); setError('');
    try {
      const d = await api('POST', '/api/books-assistant/chat', {
        // His earlier answers go back with what they linked, so "tell me more about the second one" works.
        messages: next.map(m => (m.role === 'assistant'
          ? { role: 'assistant', content: m.content, refs: (m.refs || []).map(r => ({ type: r.type, id: r.id, label: r.label })),
              picks: (m.picks || []).map(p => ({ key: p.key, title: p.title, authors: p.authors, cover: p.cover, series: p.series ? { name: p.series.name } : undefined })) }
          : { role: 'user', content: m.content })),
        context: ctx,
      });
      setMsgs(m => [...m, { role: 'assistant', content: d.answer, refs: d.refs || [], picks: d.picks || [], sources: d.sources || [], route: d.route || '' }]);
      setStatus(s => ({ ...s, used_today: d.used_today, daily_limit: d.daily_limit, unlimited: d.unlimited }));
    } catch (e) {
      setError(e.message);
      if (e.data?.used_today != null) setStatus(s => ({ ...s, used_today: e.data.used_today }));
    }
    setBusy(false);
  };
  const go = url => { if (window.innerWidth < 768) setOpen(false); navigate(url); };

  return (
    <>
      {!open && (
        <button type="button" className="bks-as-fab" onClick={() => setOpen(true)} aria-label={`Ask ${name}`} title={`Ask ${name}`}>
          <Face status={status} />
          <span className="bks-as-fab-tag" aria-hidden="true">Ask</span>
        </button>
      )}
      {open && (
        <section className="bks-as" role="dialog" aria-label={`${name}, the bookseller`}>
          <header className="bks-as-head">
            <Face status={status} />
            <div className="bks-as-who">
              <strong>{name}</strong>
              <span>{status.unlimited ? 'Proprietor of the back room' : `${left} of ${status.daily_limit} questions left today`}</span>
            </div>
            {msgs.length > 0 && <button type="button" className="bks-as-btn" onClick={() => { setMsgs([]); setError(''); }} title="Start over" aria-label="Start over">↺</button>}
            <button type="button" className="bks-as-btn" onClick={() => setOpen(false)} aria-label="Close">×</button>
          </header>
          {WHERE[ctx.page] && <p className="bks-as-where">Looking at <b>{WHERE[ctx.page]}</b></p>}
          <div className="bks-as-body" ref={bodyRef}>
            {msgs.length === 0 && (
              <div className="bks-as-welcome">
                <p className="bks-as-say">Ah. A reader, or so you claim. I am {name}. Ask your question, and I shall try not to sigh.</p>
                <div className="bks-as-starters">
                  {starters(ctx).map(s => <button key={s} type="button" onClick={() => ask(s)} disabled={closed}>{s}</button>)}
                </div>
              </div>
            )}
            {msgs.map((m, i) => (m.role === 'user'
              ? <p key={i} className="bks-as-you">{m.content}</p>
              : <Reply key={i} msg={m} onGo={go} onCard={setCard} />))}
            {busy && <p className="bks-as-say bks-as-thinking" aria-label="Thinking"><span /><span /><span /></p>}
            {error && <p className="bks-as-error" role="alert">{error}</p>}
          </div>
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
    </>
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
function Reply({ msg, onGo, onCard }) {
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
      {msg.sources?.filter(s => /^https?:\/\//i.test(String(s.url || ''))).length > 0 && (
        <p className="bks-as-sources">Checked:{' '}
          {msg.sources.filter(s => /^https?:\/\//i.test(String(s.url || ''))).map(s => {
            let host = s.url; try { host = new URL(s.url).hostname.replace(/^www\./, ''); } catch { /* keep the url */ }
            return <a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer" title={s.title}>{host}</a>;
          })}
        </p>
      )}
    </div>
  );
}
