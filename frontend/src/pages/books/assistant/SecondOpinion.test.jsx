import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import SecondOpinion from './SecondOpinion';
import { ProposedShelf } from './BooksAssistant';

function stub(handler) {
  const calls = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => { calls.push([url, opts?.method || 'GET', opts?.body ? JSON.parse(opts.body) : null]); return { ok: true, json: async () => handler(url, opts) }; }));
  return calls;
}
async function mount(el) {
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(el)); await act(async () => {});
  return { host, done: () => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); } };
}

test('second opinion: admins only; his review with flags; Apply sends the record edit', async () => {
  const review = { subject: 'record', id: 'b1', verdict: 'problem', summary: 'Well, actually… book three.', at: '2026-12-05T10:00:00Z',
    flags: [{ target: 'seriesIndex', label: 'Wrong number', note: 'It is book 3.', suggested: '3', fix: { seriesList: [{ name: 'Children of Time', position: '3', main: true }] } }, { target: 'other', label: 'Cover', note: 'Odd cover.' }] };
  const calls = stub(url => (url === '/api/books-assistant/status' ? { enabled: true, admin: true, name: 'Mortimer Vellum' } : url.startsWith('/api/books-assistant/review') ? { review } : { ok: true }));
  const applied = [];
  const v = await mount(<SecondOpinion subject="record" id="b1" onApplied={() => applied.push(1)} />);
  expect(v.host.querySelector('.bks-so-verdict').textContent).toBe('Something is wrong');
  expect([...v.host.querySelectorAll('.bks-so-flags strong')].map(s => s.textContent)).toEqual(['Series number', 'Other']);
  expect(v.host.querySelectorAll('.bks-so-flags button')).toHaveLength(1);
  await act(async () => v.host.querySelector('.bks-so-flags button').click());
  expect(calls.at(-1)).toEqual(['/api/admin/bookshelf/books/b1', 'PUT', { fields: { seriesList: [{ name: 'Children of Time', position: '3', main: true }] } }]);
  expect(v.host.querySelector('.bks-so-done').textContent).toBe('Applied ✓');
  expect(applied).toHaveLength(1);
  v.done();
  stub(url => (url === '/api/books-assistant/status' ? { enabled: true, admin: false } : { review }));
  const w = await mount(<SecondOpinion subject="record" id="b1" />);
  expect(w.host.innerHTML).toBe('');
  w.done();
});

test('a proposed shelf saves the library books and the gaps, then opens', async () => {
  const calls = stub(url => (url === '/api/bookshelf/shelves' ? { shelf: { id: 'sh1' } } : { ok: true }));
  const went = [], saved = [];
  const shelf = { name: 'Rome', description: 'Togas.', entries: [{ type: 'book', id: 'ic', title: 'I, Claudius', authors: ['Robert Graves'] },
    { type: 'wanted', key: 'imperium|harris', title: 'Imperium', authors: ['Robert Harris'], cover: null, blurb: 'Cicero.' }] };
  const v = await mount(<ProposedShelf shelf={shelf} onGo={u => went.push(u)} onCard={() => {}} onSaved={id => saved.push(id)} />);
  expect(v.host.querySelector('.bks-as-shelf-count').textContent).toBe('1 in the library · 1 to find');
  await act(async () => v.host.querySelector('.bks-as-shelf-foot button').click());
  expect(calls.map(c => [c[0], c[2]])).toEqual([
    ['/api/bookshelf/shelves', { name: 'Rome', description: 'Togas.' }],
    ['/api/bookshelf/shelves/sh1/items', { type: 'book', id: 'ic' }],
    ['/api/bookshelf/shelves/sh1/items', { type: 'wanted', title: 'Imperium', authors: ['Robert Harris'], book: shelf.entries[1] }]]);
  expect(saved).toEqual(['sh1']);
  await act(async () => v.host.querySelector('.bks-as-shelf-foot button').click());
  expect(went).toEqual(['/books/shelves/sh1']);
  v.done();
});
