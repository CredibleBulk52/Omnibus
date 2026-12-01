import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FolderInput } from './FolderPicker';

// Folder picker (2026-11-30): Browse… opens at the folder set, moves through the shared folders, and fills the field.
const ROOTS = [{ path: '/books', writable: true }, { path: '/comics', writable: false }];
const FOLDERS = {
  '/books': { root: '/books', parent: null, writable: true, dirs: [{ name: 'Fiction', path: '/books/Fiction' }] },
  '/books/Fiction': { root: '/books', parent: '/books', writable: true, dirs: [] },
  '/comics': { root: '/comics', parent: null, writable: false, dirs: [{ name: 'DC', path: '/comics/DC' }] },
};

function setup(start, needWrite = false) {
  const host = document.body.appendChild(document.createElement('div')), root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const asked = [];
  vi.stubGlobal('fetch', vi.fn(async url => {
    asked.push(url);
    const p = new URL(url, 'http://x').searchParams.get('path');
    if (!p) return { ok: true, json: async () => ({ roots: ROOTS }) };
    if (!FOLDERS[p]) return { ok: false, json: async () => ({ error: 'That folder is not shared with Omnibus.' }) };
    return { ok: true, json: async () => ({ roots: ROOTS, path: p, ...FOLDERS[p] }) };
  }));
  let value;
  function Field() { const [v, setV] = useState(start); value = v; return <FolderInput value={v} onChange={setV} needWrite={needWrite} ariaLabel="Folder" />; }
  const q = sel => [...document.body.querySelectorAll(sel)];
  const click = text => act(async () => q('button').find(b => b.textContent.trim() === text || b.textContent.startsWith(text)).click());
  return { host, root, asked, q, click, render: () => act(async () => root.render(<Field />)), get value() { return value; } };
}

afterEach(() => { document.body.innerHTML = ''; vi.unstubAllGlobals(); });

test('Browse… opens at the folder set, goes down and up, and Use this folder fills the field', async () => {
  const t = setup('/books');
  await t.render();
  await t.click('Browse…');
  expect(t.asked[0]).toBe('/api/admin/folders?path=%2Fbooks');
  expect(document.body.textContent).toContain('Shared folders');
  expect(document.body.textContent).toContain('/comics read-only');
  await t.click('Fiction');
  expect(t.q('.fp-crumbs')[0].textContent).toBe('/books›Fiction');
  expect(document.body.textContent).toContain('No folders inside.');
  await t.click('Use this folder');
  expect(t.value).toBe('/books/Fiction');
  expect(t.q('.fp-modal').length).toBe(0);
  t.root.unmount();
});

test('a folder that is not shared shows the shared folders; a read-only one cannot be used where Omnibus writes', async () => {
  const t = setup('D:\\Book', true);
  await t.render();
  await t.click('Browse…');
  expect(document.body.textContent).toContain('D:\\Book is not a shared folder, or does not exist yet.');
  expect(t.q('.fp-use')[0].disabled).toBe(true);
  await t.click('/comics');
  expect(document.body.textContent).toContain('Read-only for Omnibus.');
  expect(t.q('.fp-use')[0].disabled).toBe(true);
  expect(document.body.textContent).toContain('needs a folder Omnibus can write to');
  await t.click('/books');
  expect(t.q('.fp-use')[0].disabled).toBe(false);
  t.root.unmount();
});
