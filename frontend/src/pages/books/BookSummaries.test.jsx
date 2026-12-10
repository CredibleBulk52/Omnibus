import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { MemoryRouter } from 'react-router-dom';
import BookContents from './BookSummaries';

let root, host;
beforeEach(() => { global.IS_REACT_ACT_ENVIRONMENT = true; host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const btn = text => [...host.querySelectorAll('button')].find(b => b.textContent.includes(text));
const book = { id: 'b1', title: 'SPQR', kind: 'nonfiction', copies: [{ format: 'epub' }] };
const CONTENTS = { readable: true, format: 'epub', entries: [{ label: 'Introduction', at: 0.02 }, { label: 'Chapter 1: The Founding', at: 0.1 }, { label: 'Chapter 2: The Kings', at: 0.3 }] };
const render = () => act(async () => root.render(<MemoryRouter><BookContents book={book} /></MemoryRouter>));

test('the contents: each chapter opens the reader there; summaries appear under their chapters when shown', async () => {
  let ready = false;
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, o) => {
    calls.push([url, o?.method || 'GET']);
    if (url.endsWith('/contents')) return { ok: true, json: async () => CONTENTS };
    if (o?.method === 'POST') { ready = true; return { ok: true, json: async () => ({ running: { stage: 'notes', done: 0, total: 4 }, canWrite: true, readable: true, list: [] }) }; }
    return { ok: true, json: async () => (ready
      ? { ready: true, chapters: 3, overview: 'Rome, from villages to empire.', canWrite: true, readable: true, writtenAt: '2026-12-09 10:00:00',
        list: [{ label: 'Opening pages', summary: 'A preface on sources.' }, { label: 'Chapter 1: The Founding to Chapter 2: The Kings', summary: 'The founding myths and the kings.' }, { label: 'Epilogue', summary: 'Afterwards.' }] }
      : { ready: false, canWrite: true, readable: true, list: [] }) };
  }));
  await render();
  const links = [...host.querySelectorAll('a.bks-contents-name')];
  expect(links.map(a => a.textContent)).toEqual(['Introduction', 'Chapter 1: The Founding', 'Chapter 2: The Kings']);
  expect(links[1].getAttribute('href')).toBe('/books/read/b1?chapter=Chapter%201%3A%20The%20Founding&near=0.1');
  await act(async () => btn('Write chapter summaries').click());
  expect(calls.some(([u, m]) => u === '/api/bookshelf/books/b1/summaries' && m === 'POST')).toBe(true);
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
  expect(btn('Download PDF')).toBeTruthy();
  expect(host.textContent).not.toContain('The founding myths.');
  await act(async () => btn('Show the summaries').click());
  expect(host.textContent).toContain('Rome, from villages to empire.');
  const items = [...host.querySelectorAll('.bks-contents-item')].map(li => li.textContent);
  expect(items[0]).toContain('A preface on sources.');   // the opening pages first
  expect(items.find(t => t.startsWith('Chapter 1'))).toContain('Chapter 1: The Founding to Chapter 2: The Kings: The founding myths and the kings.');   // a span under its first chapter
  expect(items.at(-1)).toContain('Afterwards.');   // one matching no chapter at the end
});

test('a reader who may not download sees that no summaries exist yet; a file with no chapters says so', async () => {
  vi.stubGlobal('fetch', vi.fn(async url => ({ ok: true, json: async () => (url.endsWith('/contents') ? { readable: true, entries: [] } : { ready: false, canWrite: false, readable: true, list: [] }) })));
  await render();
  expect(host.textContent).toContain('Readers who may download can have them written');
  expect(host.textContent).toContain('names no chapters');
  expect(btn('Write')).toBeFalsy();
});
