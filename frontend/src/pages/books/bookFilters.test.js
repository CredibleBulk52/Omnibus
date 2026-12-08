import { describe, expect, it } from 'vitest';
import { browseBooks } from './bookFilters';

const books = [
  { title: 'Tides', kind: 'fiction', genres: ['Mystery'], tags: ['Coastal'], formats: ['epub', 'pdf'], year: 2024, language: 'en', publisher: 'Arc', audience: 'adult', isbn: '1234567890' },
  { title: 'Soundings', kind: 'fiction', genres: ['Mystery'], tags: ['Coastal'], formats: ['PDF'], year: 1998, language: 'fr', publisher: 'ARC', audience: 'adult' },
  { title: 'Beacon', kind: 'fiction', genres: ['Fantasy'], tags: ['Coastal'], formats: ['epub'] },
  { title: 'Coast Atlas', kind: 'nonfiction', genres: ['Geography'], formats: ['pdf'] },
  { title: 'Untitled' },
];
const browse = (query, shelf = 'all') => browseBooks(books, new URLSearchParams(query), shelf);
const options = (result, key) => result.filters.find(filter => filter.key === key).options.map(([value]) => value);

describe('book library filters', () => {
  it('combines a shelf, search and multiple metadata fields while keeping alternative choices available', () => {
    const result = browse('q=coastal&genre=Mystery&format=epub', 'fiction');
    expect(result.rows).toEqual([books[0]]);
    expect(options(result, 'format')).toEqual(['epub', 'pdf']);
    expect(options(result, 'genre')).toEqual(['fantasy', 'mystery']);
    expect(options(result, 'year')).toEqual(['2024']);
    expect(options(browse('publisher=arc'), 'year')).toEqual(['2024', '1998']);
    expect(browse('q=1234567890&language=en&audience=adult&publisher=arc&year=2024&tag=coastal').rows).toEqual([books[0]]);
  });

  it('keeps a stale URL choice visible and includes books with missing metadata when no filter is set', () => {
    const empty = browse('language=de&genre=missing', 'fiction');
    expect(empty.rows).toHaveLength(0);
    expect(empty.filtered).toBe(true);
    expect(options(empty, 'language')).toContain('de');
    expect(options(empty, 'genre')).toContain('missing');
    expect(browse('', 'unclassified').rows).toEqual([books[4]]);
    expect(browse('').rows).toEqual(books);
  });
});

describe('Ebook or audiobook (2026-12-06)', () => {
  it('reads the editions from the formats and filters by them', async () => {
    const { editionsOf } = await import('./bookFilters');
    expect(editionsOf({ formats: ['epub'] })).toEqual(['Ebook']);
    expect(editionsOf({ formats: ['M4B'] })).toEqual(['Audiobook']);
    expect(editionsOf({ formats: ['epub', 'mp3'] })).toEqual(['Ebook', 'Audiobook']);
    const list = [{ title: 'Heard', formats: ['m4b'] }, { title: 'Both', formats: ['epub', 'mp3'] }, { title: 'Read', formats: ['epub'] }];
    const r = browseBooks(list, new URLSearchParams('edition=audiobook'), 'all');
    expect(r.rows.map(b => b.title)).toEqual(['Heard', 'Both']);
    expect(r.filters.find(f => f.key === 'edition').options.map(([v]) => v).sort()).toEqual(['audiobook', 'ebook']);
  });
});

describe('Additional tags in the Tag filter (2026-12-08)', () => {
  const shelf = [
    { title: 'Diplomacy', tags: ['Cold War'], extra: ['Foreign Policy', 'Détente'] },
    { title: 'White House Years', tags: [], extra: ['Cold War', 'Foreign Policy', 'Richard Nixon'] },
    { title: 'Tides', tags: ['Coastal'] },
  ];
  const run = q => browseBooks(shelf, new URLSearchParams(q), 'all');
  it('finds books by their additional tags, a scheme tag and an additional tag the same', () => {
    expect(run('tag=cold war').rows.map(b => b.title)).toEqual(['Diplomacy', 'White House Years']);
    expect(run('tag=Foreign Policy').rows.map(b => b.title)).toEqual(['Diplomacy', 'White House Years']);
    expect(run('q=nixon').rows.map(b => b.title)).toEqual(['White House Years']);
  });
  it('offers scheme tags always and an additional tag once two books share it, unless it is chosen', () => {
    expect(options(run(''), 'tag')).toEqual(['coastal', 'cold war', 'foreign policy']);
    expect(options(run('tag=Richard Nixon'), 'tag')).toContain('richard nixon');
  });
});
