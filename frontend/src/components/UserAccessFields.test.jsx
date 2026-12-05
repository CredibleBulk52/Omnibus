import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import UserAccessFields, { accessSummary } from './UserAccessFields';
import SidePicker from './SidePicker';
import { accountSide, chosenSide, forgetSide } from './sideChoice';

// Who sees what (2026-12-05; claude/USER_ACCESS.md): the People fields, and a one-side account skipping the picker.
let host, root;
beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  global.fetch = vi.fn(async url => ({ ok: true, status: 200, json: async () => (url === '/api/bookshelf/libraries' ? { libraries: [{ id: 'f', name: 'Fiction' }, { id: 'n', name: 'Nonfiction' }] } : [{ id: 1, name: 'DC' }, { id: 2, name: 'Marvel' }]) }));
});
afterEach(() => { act(() => root.unmount()); host.remove(); localStorage.clear(); forgetSide(); });

test('the summary names a limit, and nothing for a user who sees everything', () => {
  expect(accessSummary({ side: 'both', comics: null })).toBe('');
  expect(accessSummary({ side: 'books', comics: ['1'] })).toBe('Books only');
  expect(accessSummary({ side: 'comics', comics: ['1'] })).toBe('Comics only · 1 Comics library');
  expect(accessSummary({ side: 'both', comics: [] })).toBe('0 Comics libraries');
  expect(accessSummary({ side: 'books', comics: ['1'], books: ['f'] })).toBe('Books only · 1 Books library');
});

test('the fields: a side, then every library or only the ones ticked', async () => {
  let value = { side: 'both', comics: null, books: null };
  const draw = () => root.render(<UserAccessFields value={value} onChange={v => { value = v; draw(); }} />);
  await act(async () => { draw(); });
  const radios = host.querySelectorAll('input[type=radio]');
  expect(radios[0].checked).toBe(true);
  await act(async () => { radios[1].click(); });
  expect(value.comics).toEqual([]);
  expect(host.textContent).toContain('No library ticked');
  await act(async () => { host.querySelectorAll('input[type=checkbox]')[1].click(); });
  expect(value.comics).toEqual(['2']);
  const side = host.querySelector('select');
  await act(async () => { side.value = 'books'; side.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(value.side).toBe('books');
  expect(host.textContent).not.toContain('Comics libraries');
  await act(async () => { host.querySelectorAll('input[type=radio]')[1].click(); });
  await act(async () => { host.querySelectorAll('input[type=checkbox]')[0].click(); });
  expect(value.books).toEqual(['f']);
  expect(host.textContent).toContain('Fiction');
});

test('a Books-only account skips the side picker', async () => {
  localStorage.setItem('omnibus_user', JSON.stringify({ username: 'ann', role: 'user', access: { side: 'books' } }));
  expect(accountSide()).toBe('books');
  await act(async () => { root.render(<MemoryRouter initialEntries={['/start']}><Routes><Route path="/start" element={<SidePicker />} /><Route path="/books" element={<p>Books home</p>} /></Routes></MemoryRouter>); });
  expect(host.textContent).toBe('Books home');
  expect(chosenSide()).toBe('books');
  localStorage.setItem('omnibus_user', JSON.stringify({ username: 'root', role: 'admin', access: { side: 'both' } }));
  expect(accountSide()).toBe(null);
});
