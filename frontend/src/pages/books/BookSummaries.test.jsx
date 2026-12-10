import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import BookSummaries from './BookSummaries';

let root, host;
beforeEach(() => { global.IS_REACT_ACT_ENVIRONMENT = true; host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const btn = text => [...host.querySelectorAll('button')].find(b => b.textContent.includes(text));
const book = { id: 'b1', title: 'SPQR', kind: 'nonfiction', copies: [{ format: 'epub' }] };

test('a reader who may download has summaries written; the page then offers the PDF and the summaries', async () => {
  let ready = false;
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, o) => {
    calls.push([url, o?.method || 'GET']);
    if (o?.method === 'POST') { ready = true; return { ok: true, json: async () => ({ running: { stage: 'notes', done: 0, total: 4 }, canWrite: true, readable: true, list: [] }) }; }
    return { ok: true, json: async () => (ready
      ? { ready: true, chapters: 2, overview: 'Rome, from villages to empire.', list: [{ label: 'Chapter 1', summary: 'The founding myths.' }, { label: 'Chapter 2', summary: 'The kings.' }], canWrite: true, readable: true, writtenAt: '2026-12-09 10:00:00' }
      : { ready: false, canWrite: true, readable: true, list: [] }) };
  }));
  await act(async () => root.render(<BookSummaries book={book} />));
  expect(host.textContent).toContain('A short summary of every chapter');
  await act(async () => btn('Write chapter summaries').click());
  expect(calls.some(([u, m]) => u === '/api/bookshelf/books/b1/summaries' && m === 'POST')).toBe(true);
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
  expect(btn('Download PDF')).toBeTruthy();
  expect(host.textContent).toContain('2 chapters');
  await act(async () => btn('Read them here').click());
  expect(host.textContent).toContain('The founding myths.');
});

test('a reader who may not download sees that none exist yet; a book with no ebook says so', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ ready: false, canWrite: false, readable: true, list: [] }) })));
  await act(async () => root.render(<BookSummaries book={book} />));
  expect(host.textContent).toContain('Readers who may download can have them written');
  expect(btn('Write')).toBeFalsy();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ ready: false, canWrite: true, readable: false, list: [] }) })));
  await act(async () => root.render(<BookSummaries book={{ ...book, id: 'b2' }} />));
  expect(host.textContent).toContain('no ebook in the library');
});
