import { landing } from './Wheel';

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
