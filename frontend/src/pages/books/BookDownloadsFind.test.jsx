import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import BookDownloads from './BookDownloads';

vi.mock('../../App', () => ({ isAdmin: () => true }));

// Find a book, More options (2026-11-30): the fields go to /find; series results show their numbers.
test('More options sends author, series, language and hide filters, and shows series order', async () => {
  const asked = [];
  const host = document.body.appendChild(document.createElement('div')), root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async url => {
    if (url.startsWith('/api/book-downloads/find')) {
      asked.push(url);
      return { ok: true, json: async () => ({ warnings: [], series: 'Hannibal Lecter', books: [
        { id: 'a', title: 'Red Dragon', authors: ['Thomas Harris'], year: '1981', position: 1, publisher: 'Dell', language: 'en' }] }) };
    }
    return { ok: true, json: async () => (url.includes('activity') || url.includes('monitor') || url.includes('current') ? [] : {}) };
  }));
  const click = text => act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === text).click());
  const type = (label, value) => act(async () => {
    const input = [...host.querySelectorAll('label')].find(l => l.textContent.startsWith(label)).querySelector('input,select');
    const proto = input.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, value);
    input.dispatchEvent(new Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
  try {
    await act(async () => root.render(<MemoryRouter><BookDownloads /></MemoryRouter>));
    await click('Find a book');
    await click('More options');
    await type('Author', 'Thomas Harris');
    await type('Series', 'Hannibal');
    await type('Language', 'en');
    await act(async () => [...host.querySelectorAll('label')].find(l => l.textContent === 'Hide books in my library').querySelector('input').click());
    await click('Search books');
    const qs = new URL(asked[0], 'http://x').searchParams;
    expect(Object.fromEntries(qs)).toEqual({ details: '1', author: 'Thomas Harris', series: 'Hannibal', language: 'en', hideOwned: '1' });
    expect(host.textContent).toContain('Series: Hannibal Lecter, in order.');
    expect(host.textContent).toContain('#1 · Thomas Harris · 1981 · Dell · English');
  } finally { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
