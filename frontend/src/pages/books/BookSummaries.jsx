import React, { useEffect, useState } from 'react';
import { getJson } from './booksApi';

// Chapter summaries as a PDF (2026-12-09; backend books/chapterSummaries.js). Short summaries of every chapter (the
// whole book, endings included) and a paragraph on the book, written from the book's own text on a click by readers
// who may download; anyone can read them or save the PDF. Mortimer offers the same PDF when asked.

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

export default function BookSummaries({ book }) {
  const id = book.id;
  const [s, setS] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [open, setOpen] = useState(false);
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
  if (!s) return error ? <p className="bks-error" role="alert">{error}</p> : null;
  const ending = book.kind === 'fiction' ? 'endings included' : 'to the last chapter';
  return (
    <section className="bks-summaries" aria-labelledby="book-summaries">
      <h2 className="bks-h2" id="book-summaries">Chapter summaries</h2>
      {s.ready ? <>
        <p className="bks-muted">
          {s.chapters} chapter{s.chapters === 1 ? '' : 's'}, a paragraph each, and the book in brief: the whole book, {ending}. Written by AI from the book's own text
          {s.writtenAt ? ` on ${String(s.writtenAt).slice(0, 10)}` : ''}.
        </p>
        <div className="bks-summaries-actions">
          <button type="button" className="bks-btn bks-btn-primary" onClick={save}>⤓ Download PDF</button>
          <button type="button" className="bks-btn" aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? 'Hide the summaries' : `Read them here (${ending})`}</button>
          {s.canWrite && s.older && !s.running && <button type="button" className="bks-btn" onClick={write} title="The book's file has changed since they were written">Write again</button>}
        </div>
        {open && <div className="bks-summaries-list">
          {s.overview && <><h3>The book in brief</h3><p>{s.overview}</p></>}
          {s.list.map((c, i) => <React.Fragment key={i}><h3>{c.label}</h3><p>{c.summary}</p></React.Fragment>)}
        </div>}
      </> : s.running ? (
        <p className="bks-summaries-progress" role="status">
          <span className="bks-spinner" aria-hidden="true" /> {(STAGE[s.running.stage] || STAGE.notes)(s.running.done, s.running.total)}. You can leave this page; they keep going.
        </p>
      ) : !s.readable ? (
        <p className="bks-muted">This book has no ebook in the library, so there is no text to summarise.</p>
      ) : s.canWrite ? <>
        <p className="bks-muted">A short summary of every chapter, and the book in brief, as a PDF to keep. Written by AI from the book's own text: about a minute, a few for a long book.</p>
        <div className="bks-summaries-actions"><button type="button" className="bks-btn bks-btn-primary" onClick={write}>Write chapter summaries</button></div>
      </> : (
        <p className="bks-muted">No chapter summaries yet. Readers who may download can have them written; then anyone can read them here.</p>
      )}
      {(error || s.error) && <p className="bks-error" role="alert">{error || `The summaries could not be written: ${s.error}`}</p>}
    </section>
  );
}
