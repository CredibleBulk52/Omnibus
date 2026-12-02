import { displayMix, dayKey, dailyOrder } from './shelfDisplay';

const book = (id, extra = {}) => ({ id, title: id, ...extra });
const outlander = n => book(`out${n}`, { series: { id: 's-out', name: 'Outlander', position: String(n) } });

test('a display shelf shows a series once, its own books before second copies, and a mix that is new each day and differs by shelf', () => {
  const singles = Array.from({ length: 30 }, (_, i) => book(`b${String(i).padStart(2, '0')}`));
  const histfic = [...[3, 1, 2].map(outlander), ...singles];
  const romance = [...[1, 2, 3].map(n => ({ ...outlander(n), also: 'Historical Fiction' })), ...singles.slice(0, 8)];

  const h = displayMix(histfic, 'Historical Fiction', { day: '2026-12-02' });
  expect(h.filter(b => b.series).map(b => b.id)).toEqual(['out1']);           // one book of the series: its first
  expect(h.length).toBe(31);
  const r = displayMix(romance, 'Romance', { day: '2026-12-02' });
  expect(r.at(-1).id).toBe('out1');                                            // a second copy stands after the shelf's own books
  expect(r.slice(0, 8).every(b => !b.also)).toBe(true);

  // Steady within the day, whatever order the books arrive in; new the next day; each shelf has its own mix.
  expect(displayMix([...histfic].reverse(), 'Historical Fiction', { day: '2026-12-02' }).map(b => b.id)).toEqual(h.map(b => b.id));
  expect(displayMix(histfic, 'Historical Fiction', { day: '2026-12-03' }).map(b => b.id)).not.toEqual(h.map(b => b.id));
  expect(displayMix(singles, 'Fantasy', { day: '2026-12-02' }).map(b => b.id)).not.toEqual(displayMix(singles, 'Science Fiction', { day: '2026-12-02' }).map(b => b.id));
  expect(displayMix(singles, 'Fantasy', { day: '2026-12-02', limit: 5 }).length).toBe(5);

  // A series whose home copy and second copy are both here keeps the home copy; unnumbered books come last in a series.
  const mixed = [{ ...outlander(1), also: 'Romance' }, outlander(4), book('x', { series: { id: 's-out', name: 'Outlander', position: null } })];
  expect(displayMix(mixed, 'Shelf', { day: '2026-12-02' }).map(b => b.id)).toEqual(['out4']);
  expect(dayKey(new Date(2026, 11, 2, 23, 59))).toBe('2026-12-02');
});

test('the daily order holds for the day, whatever order the items arrive in, and changes with the day and the key', () => {
  const items = Array.from({ length: 12 }, (_, i) => ({ id: 'i' + i }));
  const ids = (list, key, day) => dailyOrder(list, key, { day }).map(x => x.id).join(' ');
  const monday = ids(items, 'home', '2026-12-07');
  expect(ids([...items].reverse(), 'home', '2026-12-07')).toBe(monday);
  expect(monday.split(' ').sort()).toEqual(items.map(x => x.id).sort());
  expect(ids(items, 'home', '2026-12-08')).not.toBe(monday);
  expect(ids(items, 'series', '2026-12-07')).not.toBe(monday);
});
