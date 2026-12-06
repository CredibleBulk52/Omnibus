import { describe, it, expect } from 'vitest';
import { placeOf } from './clubCore';

// The roll call's progress bars: the member's own sharing choice holds.
describe('placeOf', () => {
  const progress = { people: [
    { id: 'a', state: 'on track', fraction: 0.42 },
    { id: 'b', state: 'behind' },
    { id: 'c', state: 'finished' },
    { id: 'd', state: 'reading', fraction: 0.25, issues: '2 of 8' },
    { id: 'e', state: 'finished', fraction: 1 },
  ] };
  it('shows a percentage when shared in full', () => expect(placeOf(progress, 'a')).toEqual({ pct: 42, label: '42%', state: 'on track' }));
  it('shows only the state when shared as status', () => expect(placeOf(progress, 'b')).toEqual({ pct: null, label: 'Behind', state: 'behind' }));
  it('fills the bar for a finished status', () => expect(placeOf(progress, 'c').pct).toBe(100));
  it('counts issues for a comic', () => expect(placeOf(progress, 'd').label).toBe('2 of 8 issues · 25%'));
  it('says finished at 100%', () => expect(placeOf(progress, 'e').label).toBe('Finished'));
  it('shows nothing when hidden or with no read', () => { expect(placeOf(progress, 'z')).toBeNull(); expect(placeOf(null, 'a')).toBeNull(); });
});
