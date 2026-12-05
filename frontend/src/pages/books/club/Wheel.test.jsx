import { landing, slices, fitLabel } from './Wheel';

// The wheel lands inside the chosen slice, the same spot for every member (2026-12-05; claude/BOOKS_CLUB_PLAN.md).
test('landing: under the pointer is the chosen slice, the same for the same round', () => {
  for (const n of [2, 5, 8, 13]) for (let k = 0; k < n; k++) {
    const turn = landing(n, k, `round-${n}-${k}`);
    const at = ((360 - (turn % 360)) % 360);   // the wheel's angle now under the pointer (top), clockwise from the start
    const seg = 360 / n;
    expect(Math.floor(at / seg)).toBe(k);
    expect(turn).toBeGreaterThan(5 * 360);
    expect(landing(n, k, `round-${n}-${k}`)).toBe(turn);
  }
});

test('weighted slices: sized by weight, and the wheel still lands inside the chosen one', () => {
  const entries = [{ id: 'a', weight: 2 }, { id: 'b', weight: 1 }, { id: 'c', weight: 0.5 }, { id: 'd' }];
  const s = slices(entries);
  expect(s.map(x => Math.round(x.size))).toEqual([160, 80, 40, 80]);
  for (let k = 0; k < entries.length; k++) {
    const at = (360 - (landing(s, k, `r${k}`) % 360)) % 360;
    expect(at).toBeGreaterThanOrEqual(s[k].start); expect(at).toBeLessThan(s[k].start + s[k].size);
  }
});

test('labels fit between the hub and the rim: smaller type first, then an ellipsis', () => {
  expect(fitLabel('Dune', 13)).toEqual({ size: 13, text: 'Dune' });
  const mid = fitLabel('Leviathan Wakes Again', 13);
  expect(mid.size).toBeLessThan(13); expect(mid.text).toBe('Leviathan Wakes Again');
  const long = fitLabel('The Very Long Title of a Book That Goes On and On', 13);
  expect(long.size).toBe(8.5); expect(long.text.endsWith('…')).toBe(true);
  for (const f of [fitLabel('The Very Long Title of a Book That Goes On and On', 13), mid]) expect(f.text.length * f.size * 0.56).toBeLessThanOrEqual(112.5);
});
