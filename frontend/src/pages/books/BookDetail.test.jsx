import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import BookDetail from './BookDetail';
import { chooseLibrary } from './booksApi';

vi.mock('../../App', () => ({ isAdmin: () => false }));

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
