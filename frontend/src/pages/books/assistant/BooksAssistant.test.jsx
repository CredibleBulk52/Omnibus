import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import BooksAssistant, { booksPageContext, TOUR } from './BooksAssistant';

test('the page he is told about, from the address', () => {
  expect(booksPageContext('/books')).toEqual({ page: 'home' });
  expect(booksPageContext('/books/book/b%201')).toEqual({ page: 'book', bookId: 'b 1' });
  expect(booksPageContext('/books/book/b1/metadata')).toEqual({ page: 'book', bookId: 'b1' });
  expect(booksPageContext('/books/series/s1')).toEqual({ page: 'series', seriesId: 's1' });
  expect(booksPageContext('/books/author/a1')).toEqual({ page: 'author', authorId: 'a1' });
  expect(booksPageContext('/books/discover/best')).toEqual({ page: 'discover_shelf', shelf: 'best' });
  expect(booksPageContext('/books/discover')).toEqual({ page: 'discover' });
  expect(booksPageContext('/books/fiction/series')).toEqual({ page: 'fiction' });
  expect(booksPageContext('/books/series')).toEqual({ page: 'library' });
  expect(booksPageContext('/books/top-shelf')).toEqual({ page: 'top_shelf' });
  expect(booksPageContext('/books/shelves/n1')).toEqual({ page: 'shelf', shelfId: 'n1' });
  expect(booksPageContext('/books/admin/review')).toEqual({ page: 'admin' });
});

async function show({ status, reply }) {
  const posted = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    if (url === '/api/books-assistant/status') return { ok: true, json: async () => status };
    if (url === '/api/books-assistant/chat') { posted.push(JSON.parse(opts.body)); return { ok: true, json: async () => reply }; }
    return { ok: true, json: async () => ({}) };
  }));
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(<MemoryRouter initialEntries={['/books/book/d1']}><BooksAssistant canDownload /></MemoryRouter>));
  await act(async () => {});
  return { host, posted, done: () => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); } };
}

test('switched off: no button', async () => {
  const v = await show({ status: { enabled: false } });
  expect(v.host.querySelector('.bks-as-fab')).toBeNull();
  v.done();
});

test('asks with the page, shows library links and cards for books the library lacks', async () => {
  const v = await show({
    status: { enabled: true, name: 'Mortimer Vellum', avatar: null, used_today: 1, daily_limit: 20, unlimited: false },
    reply: { answer: 'Sigh… very well. Read *Dune Messiah*.\n\nOr Rothfuss.', refs: [{ type: 'book', id: 'd2', label: 'Dune Messiah', url: '/books/book/d2' }],
      picks: [{ key: 'name of the wind|rothfuss', title: 'The Name of the Wind', authors: ['Patrick Rothfuss'], cover: null, blurb: 'Kvothe.' }], sources: [], used_today: 2, daily_limit: 20, unlimited: false },
  });
  const fab = v.host.querySelector('.bks-as-fab');
  expect(fab.getAttribute('aria-label')).toBe('Ask Mortimer Vellum');
  expect(fab.querySelector('.bks-as-mono').textContent).toBe('MV');
  await act(async () => fab.click());
  expect(v.host.querySelector('.bks-as-who span').textContent).toBe('19 of 20 questions left today');
  const starters = [...v.host.querySelectorAll('.bks-as-starters button')].map(b => b.textContent);
  expect(starters).toEqual(['Is this worth my time?', 'How long will this take to read?', 'What should I read after this?', TOUR]);
  await act(async () => v.host.querySelector('.bks-as-starters button').click());
  await act(async () => {});
  expect(v.posted[0]).toEqual({ messages: [{ role: 'user', content: 'Is this worth my time?' }], context: { page: 'book', bookId: 'd1' } });
  expect(v.host.querySelector('.bks-as-him .bks-as-say em').textContent).toBe('Dune Messiah');
  expect(v.host.querySelectorAll('.bks-as-him .bks-as-say p')).toHaveLength(2);
  expect(v.host.querySelector('.bks-as-ref').textContent).toBe('Dune Messiah');
  expect(v.host.querySelector('.bks-as-pick-title').textContent).toBe('The Name of the Wind');
  expect(v.host.querySelector('.bks-as-who span').textContent).toBe('18 of 20 questions left today');
  await act(async () => v.host.querySelector('.bks-as-pick').click());
  expect(v.host.querySelector('.bks-as-cardlayer .bks-dc-card h2').textContent).toBe('The Name of the Wind');
  // A follow-up sends his answer back with what it linked.
  const box = v.host.querySelector('.bks-as-input textarea');
  await act(async () => { const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set; set.call(box, 'Tell me more'); box.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => v.host.querySelector('.bks-as-input button[type=submit]').click());
  await act(async () => {});
  expect(v.posted[1].messages[1]).toEqual({ role: 'assistant', content: 'Sigh… very well. Read *Dune Messiah*.\n\nOr Rothfuss.', refs: [{ type: 'book', id: 'd2', label: 'Dune Messiah' }],
    picks: [{ key: 'name of the wind|rothfuss', title: 'The Name of the Wind', authors: ['Patrick Rothfuss'], cover: null }] });
  v.done();
});
