import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import BookDetail from './BookDetail';
import BookFiles from './BookFiles';
import { chooseLibrary } from './booksApi';

vi.mock('../../App', () => ({ isAdmin: () => false }));

test('the legacy metadata link, synopsis disclosure and reader Files link work together', async () => {
  const book = { id: 'gate', title: 'Gate', description: 'A long opening sentence. '.repeat(18).trim(),
    authors: [], genres: [], isbn: '12345', sources: ['hardcover+google', 'google'],
    series: [{ id: 'space', name: 'Space', position: 3, count: 17, next: { id: 'churn', position: 3.5, title: 'The Churn' } }],
    copies: [{ id: 'ep', file: 'Gate.epub', format: 'epub', size: 1000 }] };
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('fetch', async url => ({ ok: true, json: async () => url.includes('/series/') ? { books: [] } : url.includes('/gate/') ? {} : book }));
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={['/books/book/gate?tab=metadata']}><Routes>
      <Route path="/books/book/:id" element={<BookDetail />} /></Routes></MemoryRouter>));
    expect(host.querySelector('nav [aria-current]').textContent).toBe('Details');
    expect(host.textContent).toContain('Book 3 · 17 titles in your library');
    expect(host.textContent).toContain('Book 3.5 · The Churn');
    expect(host.textContent).toContain('Hardcover, Google Books');
    expect(host.querySelector('details.bks-facts-identifiers').open).toBe(false);
    await act(async () => host.querySelector('nav a').click());
    const toggle = host.querySelector('button[aria-controls="book-synopsis"]');
    expect(host.querySelector('.bks-eyebrow a').getAttribute('href')).toBe('/books/series/space');
    expect(host.querySelector('#book-synopsis').textContent.length).toBeLessThan(book.description.length);
    await act(async () => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('#book-synopsis').textContent).toBe(book.description);
    await act(async () => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await act(async () => host.querySelector('.bks-read-formats').click());
    expect(host.querySelector('.bks-single-copy').textContent).toContain('Gate.epub');
    expect(host.querySelector('.bks-copy-path')).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

test('Back goes to the library page the book was opened from, else to the Library the book stands in', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const show = async (kind, state) => {
    const book = { id: 'gate', title: 'Gate', kind, description: '', authors: [], genres: [], sources: [], series: [], copies: [{ id: 'ep', file: 'Gate.epub', format: 'epub', size: 1000 }] };
    vi.stubGlobal('fetch', async url => ({ ok: true, json: async () => url.includes('/gate/') ? {} : book }));
    const host = document.createElement('div'), root = createRoot(host);
    await act(async () => root.render(<MemoryRouter initialEntries={[{ pathname: '/books/book/gate', state }]}><Routes>
      <Route path="/books/book/:id" element={<BookDetail />} /></Routes></MemoryRouter>));
    const back = host.querySelector('.bks-back'), seen = [back.getAttribute('href'), back.textContent.replace('←', '').trim()];
    act(() => root.unmount());
    return seen;
  };
  try {
    // Opened from Home, Downloads, a search or a shelf (no library page behind it): the book's own Library.
    expect(await show('fiction')).toEqual(['/books/fiction', 'Fiction']);
    expect(await show('nonfiction', {})).toEqual(['/books/nonfiction', 'Non-fiction']);
    expect(await show('unclassified')).toEqual(['/books/library', 'Library']);
    // Opened from a library page: that page, as it was.
    expect(await show('fiction', { libraryPath: '/books/nonfiction', librarySearch: '?section=History' })).toEqual(['/books/nonfiction?section=History', 'Non-fiction']);
    expect(await show('fiction', { libraryPath: '/books/library', librarySearch: '?q=gate' })).toEqual(['/books/library?q=gate', 'Library']);
    // A path that is not a library page is not followed.
    expect(await show('nonfiction', { libraryPath: '/elsewhere', librarySearch: '?x=1' })).toEqual(['/books/nonfiction', 'Non-fiction']);
  } finally { vi.unstubAllGlobals(); }
});

test('multiple copies retain their own admin-only relative paths', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const copies = [{ id: 'a', file: 'Gate.epub', folder: '.', format: 'epub', size: 123 },
    { id: 'b', file: 'Gate.pdf', folder: 'Fiction\\Space', format: 'pdf', size: 456 }];
  const host = document.createElement('div'), root = createRoot(host);
  try {
    await act(async () => root.render(<BookFiles copies={copies} admin />));
    expect(host.querySelectorAll('tbody tr')).toHaveLength(2);
    for (const button of host.querySelectorAll('button')) await act(async () => button.click());
    expect(writeText.mock.calls).toEqual([['Gate.epub'], ['Fiction/Space/Gate.pdf']]);
    await act(async () => root.render(<BookFiles copies={copies} admin={false} />));
    expect(host.querySelector('button')).toBeNull();
    expect(host.textContent).not.toContain('Fiction');
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

test('opening a publishing-line book replaces the recommendations with that book’s matches or empty message', async () => {
  const first = { id: 'first', title: 'First volume' };
  const next = { id: 'next', title: 'Next volume' };
  const third = { id: 'third', title: 'Third volume' };
  const base = { series: [], authors: [], genres: [], tags: [], copies: [], line: { name: 'Guides' } };
  const pages = {
    first: { ...first, lineBooks: [next], recommendations: [{ id: 'maps', title: 'Maps' }] },
    next: { ...next, lineBooks: [third], recommendations: [{ id: 'art', title: 'Art', matchReason: 'Shared genre' }] },
    third: { ...third, lineBooks: [first], recommendations: [] },
  };
  const host = document.createElement('div');
  const root = createRoot(host);
  chooseLibrary('local');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async path => {
    const url = new URL(path, 'http://localhost');
    expect(url.searchParams.get('library')).toBe('local');
    return { ok: true, json: async () => ({ ...base, ...pages[url.pathname.split('/').pop()] }) };
  }));
  const recs = () => host.querySelector('section[aria-labelledby="book-recommendations"]');
  const nextVolume = () => act(async () => host.querySelector('section[aria-labelledby="book-line"] a').click());
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={['/books/book/first']}><Routes>
      <Route path="/books/book/:id" element={<BookDetail />} />
    </Routes></MemoryRouter>));
    expect(recs().querySelector('a').textContent).toContain('Maps');
    await nextVolume();
    expect(host.querySelector('h1').textContent).toBe(next.title);
    expect(recs().querySelector('a').getAttribute('aria-label')).toBe('Art, Shared genre');
    await nextVolume();
    expect(host.querySelector('h1').textContent).toBe(third.title);
    expect(recs().textContent).toContain('No related books found in this library.');
    expect(recs().querySelector('a')).toBeNull();
  } finally {
    act(() => root.unmount());
    chooseLibrary('');
    vi.unstubAllGlobals();
  }
});

// User, 2026-12-02: Put on Nightstand beside Read, before Manage book; the reader's own shelves under the authors.
test('the book page has the Nightstand beside Read and names the reader\'s own shelves the book is on', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const book = { id: 'gate', title: 'Gate', kind: 'fiction', description: '', authors: [{ id: 'a1', name: 'Ann Writer' }], genres: [], sources: [], series: [], copies: [{ id: 'ep', file: 'Gate.epub', format: 'epub', size: 1000 }] };
  const shelves = { series: [], line: null, shelves: [{ id: 'ns1', name: 'My Nightstand', kind: 'nightstand', visibility: 'private', hasBook: true, onShelf: true, series: [] },
    { id: 'sh2', name: 'Climbing', kind: 'shelf', visibility: 'private', hasBook: false, onShelf: true, ruled: true, series: [] },
    { id: 'sh3', name: 'Unread', kind: 'shelf', visibility: 'private', hasBook: false, onShelf: false, series: [] },
    { id: 'lib', name: 'Staff picks', kind: 'shelf', visibility: 'library', hasBook: true, onShelf: true, series: [] }] };
  vi.stubGlobal('fetch', async url => ({ ok: true, json: async () => (url.endsWith('/gate/shelves') ? shelves : url.includes('/gate/') ? {} : book) }));
  const host = document.createElement('div'), root = createRoot(host);
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={['/books/book/gate']}><Routes><Route path="/books/book/:id" element={<BookDetail />} /></Routes></MemoryRouter>));
    await act(async () => {});
    const row = host.querySelector('.bks-read-row');
    // An ebook only: Request audiobook where Listen would be (2026-12-06), then the Nightstand.
    expect([...row.querySelectorAll('button, a')].map(e => e.textContent).slice(0, 3)).toEqual(['Read', 'Request audiobook', '✓ On your Nightstand']);
    expect([...host.querySelectorAll('.bks-on-shelves a')].map(a => [a.textContent, a.getAttribute('href')])).toEqual([['My Nightstand', '/books/shelves/ns1'], ['Climbing', '/books/shelves/sh2']]);
  } finally { act(() => root.unmount()); vi.unstubAllGlobals(); }
});
