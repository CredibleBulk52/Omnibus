import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { BkTitle, BkLoading, BkError } from './ui';
import { Bookcase } from './shelves';
import { getJson } from './booksApi';

// The Books search results page (2026-12-08, user: "a search results page similar to comics"): every kind of match for
// a query, each in its own section: books (by title, author, series or ISBN), series, authors, genres and shelves (the
// scheme's names), tags (a word of the tag is enough; a broader tag counts every tag under it), and the books carrying a
// matching tag that are not among the books already. backend/books/bookSearch.js searchAll.
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;

function Section({ title, count, children }) {
  if (!count) return null;
  return <section className="bks-results-section" aria-label={title}>
    <h2 className="bks-h2">{title} <span className="bks-results-count">{count}</span></h2>
    {children}
  </section>;
}
const LinkList = ({ items }) => <ul className="bks-results-list">{items.map(x => <li key={x.url}>
  <Link to={x.url}>{x.thumb ? <img src={x.thumb} alt="" loading="lazy" onError={e => { e.currentTarget.style.visibility = 'hidden'; }} /> : <span className="bks-results-letter" aria-hidden="true">{x.label.replace(/^the\s+/i, '').slice(0, 1)}</span>}
    <span><b>{x.label}</b>{x.sub && <small>{x.sub}</small>}</span></Link>
</li>)}</ul>;

export default function BooksSearchPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const q = (params.get('q') || '').trim();
  const [draft, setDraft] = useState(q);
  const [data, setData] = useState(null), [error, setError] = useState('');
  useEffect(() => { setDraft(q); }, [q]);
  useEffect(() => {
    setData(null); setError('');
    if (q.length < 2) return undefined;
    const c = new AbortController();
    getJson(`/api/bookshelf/search?q=${encodeURIComponent(q)}`, { signal: c.signal }).then(setData, e => { if (!c.signal.aborted) setError(e.message); });
    document.title = `“${q}” · Books · Omnibus`;
    return () => c.abort();
  }, [q]);
  const total = data ? data.books.length + data.series.length + data.authors.length + data.labels.length + data.tags.length + data.tagged.length : 0;
  return <div className="bks-wrap">
    <BkTitle icon="search" eyebrow="Search" title={q ? `“${q}”` : 'Search the books'}
      note={data ? (total ? `${plural(data.books.length + data.tagged.length, 'book')}, ${plural(data.series.length, 'series')}, ${plural(data.authors.length, 'author')}, ${plural(data.tags.length, 'tag')}` : 'Nothing matches.') : null}>
      <form className="bks-results-form" role="search" onSubmit={e => { e.preventDefault(); const v = draft.trim(); if (v) navigate(`/books/search?q=${encodeURIComponent(v)}`); }}>
        <input type="search" value={draft} onChange={e => setDraft(e.target.value)} placeholder="Title, author, series, genre or tag" aria-label="Search the books" />
        <button type="submit" className="bks-btn bks-btn-primary">Search</button>
      </form>
    </BkTitle>
    {q.length < 2 ? <p className="bks-note">Type at least two letters.</p> : error ? <BkError>{error}</BkError> : !data ? <BkLoading /> : <div className="bks-stack">
      <Section title="Books" count={data.books.length}><Bookcase books={data.books} label={`Books matching ${q}`} /></Section>
      <Section title="Tags" count={data.tags.length}>
        <p className="bks-note">Themes, settings and subjects the books are tagged with. A broader tag gathers several (Ancient Rome: Imperial Rome, Roman Republic…).</p>
        <div className="bks-chips">{data.tags.map(t => <Link key={t.name} className={`bks-chip bks-chip-tag${t.broader ? ' bks-chip-broader' : ''}`} to={t.url}>
          {t.name} <span className="bks-results-n">{t.books}</span></Link>)}</div>
      </Section>
      <Section title="Genres and shelves" count={data.labels.length}>
        <div className="bks-chips">{data.labels.map(l => <Link key={l.url} className={`bks-chip${l.kind === 'label' ? ' bks-chip-tag' : ''}`} to={l.url}>{l.name} <span className="bks-results-n">{l.sub}</span></Link>)}</div>
      </Section>
      <Section title="Series" count={data.series.length}><LinkList items={data.series} /></Section>
      <Section title="Authors" count={data.authors.length}><LinkList items={data.authors} /></Section>
      <Section title="Books with a matching tag" count={data.tagged.length}><Bookcase books={data.tagged} label={`Books tagged ${q}`} /></Section>
    </div>}
  </div>;
}
