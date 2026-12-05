import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { MemoryRouter } from 'react-router-dom';
import ClubNominateComic from './ClubNominateComic';

// One club across both sides (2026-12-05; claude/CLUB_ACROSS_SIDES.md): Comics pages nominate their series, events,
// runs and lists; an item the club has already says so.
let host, root, posts;
beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  posts = [];
  let comics = { 'event:ev1': 'reading' };
  global.fetch = vi.fn(async (url, opts = {}) => {
    if (opts.method === 'POST') { const b = JSON.parse(opts.body); posts.push(b); comics = { ...comics, [`${b.comic.kind}:${b.comic.id}`]: 'pool' }; return { ok: true, json: async () => ({ entry: {} }) }; }
    return { ok: true, json: async () => ({ member: true, name: 'Thursday Readers', comics }) };
  });
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const flush = () => act(async () => { for (let i = 0; i < 4; i++) await new Promise(r => setTimeout(r, 0)); });

test('a member nominates a series; an event the club is reading links to the club', async () => {
  act(() => root.render(<MemoryRouter><ClubNominateComic kind="series" id="s9" title="Saga" /><ClubNominateComic kind="event" id="ev1" title="Crisis" /></MemoryRouter>));
  await flush();
  expect([...host.querySelectorAll('button, a')].map(n => n.textContent)).toEqual(['☆ Nominate for book club', '★ The club’s read']);
  await act(async () => host.querySelector('button').click());
  const pitch = document.querySelector('#club-pitch');
  await act(async () => { const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(pitch, 'Space opera.'); pitch.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => [...document.querySelectorAll('.rl-modal button')].find(b => b.textContent === 'Nominate').click());
  await flush();
  expect(posts).toEqual([{ comic: { kind: 'series', id: 's9' }, pitch: 'Space opera.' }]);
  expect(document.querySelector('.rl-modal').textContent).toContain('It is on the club’s nomination shelf');
  expect(host.querySelector('a').textContent).toBe('★ On the club’s shelf');
});
