import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getJson } from './booksApi';

// The book page's Contents tab (2026-12-10, user: "a tab to view books table of contents"; one tab with the chapter
// summaries). The chapters as the book's file gives them (an EPUB's contents, a PDF's outline, else headings), each
// opening the reader there; and the chapter summaries (2026-12-09; backend books/chapterSummaries.js): short summaries
// of every chapter, endings included, written from the book's own text on a click by readers who may download, then
// shown under their chapters on request and saved as a PDF by anyone. Mortimer offers the same PDF when asked.

// The PDF through the app's signed-in fetch, saved under the book's name (a plain link cannot send the sign-in).
export async function downloadSummaries(bookId) {
  const r = await fetch(`/api/bookshelf/books/${encodeURIComponent(bookId)}/summaries.pdf`);
  if (!r.ok) { const b = await r.json().catch(() => ({})); throw new Error(b.error || `Download failed (${r.status})`); }
  const name = (/filename\*=UTF-8''([^;]+)/.exec(r.headers.get('content-disposition') || '') || [])[1];
  const blob = await r.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name ? decodeURIComponent(name) : 'chapter summaries.pdf';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

const STAGE = {
  notes: (d, t) => (t ? `Reading the book: ${d} of ${t} parts` : 'Reading the book…'),
  summaries: (d, t) => `Writing the summaries: ${d} of ${t} chapters`,
  overview: () => 'Writing the book in brief…',
};
// Chapter names compared loosely (case, punctuation, a cut name's "…").
const nameKey = v => String(v || '').toLowerCase().replace(/…$/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export default function BookContents({ book }) {
  const id = book.id;
  const [c, setC] = useState(null);
  const [s, setS] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [show, setShow] = useState(false);
  useEffect(() => {
    let live = true;
    setC(null);
    getJson(`/api/bookshelf/books/${encodeURIComponent(id)}/contents`).then(d => live && setC(d), e => live && setC({ entries: [], error: e.message }));
    return () => { live = false; };
  }, [id]);
  useEffect(() => {
    let live = true, timer = null;
    const load = () => getJson(`/api/bookshelf/books/${encodeURIComponent(id)}/summaries`).then(d => {
      if (!live) return;
      setS(d);
      if (d.running) timer = setTimeout(load, 3000);
    }, e => live && setError(e.message));
    load();
    return () => { live = false; clearTimeout(timer); };
  }, [id, busy]);
  async function write() {
    setError('');
    try { const d = await getJson(`/api/bookshelf/books/${encodeURIComponent(id)}/summaries`, { method: 'POST' }); setS(d); setBusy(b => !b); }
    catch (e) { setError(e.message); }
  }
  async function save() {
    setError('');
    try { await downloadSummaries(id); } catch (e) { setError(e.message); }
  }
  const ending = book.kind === 'fiction' ? 'endings included' : 'to the last chapter';
  const entries = c?.entries || [];
  // Summaries under their chapters: by name; one for a span ("Chapter 3 to Chapter 5") under its first chapter, named;
  // the opening pages before the first chapter; any other at the end.
  const list = s?.ready ? s.list : [];
  const index = new Map(entries.map((e, i) => [nameKey(e.label), i]));
  const under = new Map(), before = [], after = [];
  for (const x of list) {
    const k = nameKey(x.label), first = nameKey(String(x.label).split(/ to /)[0]);
    const at = index.has(k) ? index.get(k) : index.has(first) ? index.get(first) : null;
    if (at != null) under.set(at, [...(under.get(at) || []), { ...x, named: !index.has(k) }]);
    else if (/^opening pages$/i.test(x.label)) before.push(x); else after.push(x);
  }
  const Loose = ({ x }) => <li className="bks-contents-item"><span className="bks-contents-name">{x.label}</span><p>{x.summary}</p></li>;
  const readAt = e => `/books/read/${encodeURIComponent(id)}?chapter=${encodeURIComponent(e.label)}&near=${e.at}`;

  return (
    <section className="bks-contents" aria-labelledby="book-contents">
      <h2 className="bks-h2" id="book-contents">Contents</h2>

      {s && <div className="bks-summaries-bar">
        {s.ready ? <>
          <p className="bks-muted">
            Chapter summaries: {s.chapters} chapter{s.chapters === 1 ? '' : 's'}, a paragraph each, and the book in brief ({ending}). Written by AI from the book's own text
            {s.writtenAt ? ` on ${String(s.writtenAt).slice(0, 10)}` : ''}.
          </p>
          <div className="bks-summaries-actions">
            <button type="button" className="bks-btn bks-btn-primary" onClick={save}>⤓ Download PDF</button>
            <button type="button" className="bks-btn" aria-pressed={show} onClick={() => setShow(o => !o)}>{show ? 'Hide the summaries' : `Show the summaries (${ending})`}</button>
            {s.canWrite && (s.older || s.outdated) && !s.running && <button type="button" className="bks-btn" onClick={write}
              title={s.older ? "The book's file has changed since they were written" : 'Written by an earlier version of Omnibus; the reading notes are kept, so this is quick'}>Write again</button>}
          </div>
        </> : s.running ? (
          <p className="bks-summaries-progress" role="status">
            <span className="bks-spinner" aria-hidden="true" /> {(STAGE[s.running.stage] || STAGE.notes)(s.running.done, s.running.total)}. You can leave this page; they keep going.
          </p>
        ) : !s.readable ? null : s.canWrite ? <>
          <p className="bks-muted">Chapter summaries: a short summary of every chapter, and the book in brief, as a PDF to keep. Written by AI from the book's own text: about a minute, a few for a long book.</p>
          <div className="bks-summaries-actions"><button type="button" className="bks-btn" onClick={write}>Write chapter summaries</button></div>
        </> : (
          <p className="bks-muted">No chapter summaries yet. Readers who may download can have them written; then anyone can read them here.</p>
        )}
        {(error || s.error) && <p className="bks-error" role="alert">{error || `The summaries could not be written: ${s.error}`}</p>}
      </div>}

      {show && s?.overview && <div className="bks-contents-brief"><h3>The book in brief</h3><p>{s.overview}</p></div>}

      {!c ? <p className="bks-muted" role="status">Reading the contents…</p>
        : entries.length ? (
          <ol className="bks-contents-list">
            {show && before.map((x, i) => <Loose key={`b${i}`} x={x} />)}
            {entries.map((e, i) => (
              <li key={i} className="bks-contents-item">
                <Link className="bks-contents-name" to={readAt(e)} title={`Read from ${e.label}`}>{e.label}</Link>
                {show && (under.get(i) || []).map((x, k) => <p key={k}>{x.named && <span className="bks-contents-span">{x.label}: </span>}{x.summary}</p>)}
              </li>
            ))}
            {show && after.map((x, i) => <Loose key={`a${i}`} x={x} />)}
          </ol>
        ) : <>
          <p className="bks-muted">{c.readable === false ? 'This book has no ebook in the library, so there are no contents to show.' : c.error ? `The contents could not be read: ${c.error}` : 'This book\'s file names no chapters.'}</p>
          {show && list.length > 0 && <ol className="bks-contents-list">{list.map((x, i) => <li key={i} className="bks-contents-item"><span className="bks-contents-name">{x.label}</span><p>{x.summary}</p></li>)}</ol>}
        </>}
    </section>
  );
}
