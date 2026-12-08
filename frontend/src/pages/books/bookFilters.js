import { shelfOf } from './booksApi';
import { textMatches } from './searchMatch';
import { AUDIO } from './reader/ListenButton';

// Ebook, Audiobook or both (2026-12-06, user: "filter options for audio books in libraries"): from the book's formats.
export function editionsOf(book) {
  const f = (book.formats || []).map(x => String(x).toLowerCase());
  const out = [];
  if (f.some(x => !AUDIO.includes(x))) out.push('Ebook');
  if (f.some(x => AUDIO.includes(x)) || book.listenable === true) out.push('Audiobook');
  return out;
}

// A book's tags: the scheme's, then its additional tags (strongest first), each once whatever the case.
export function tagsOf(book) {
  const seen = new Set(), out = [];
  for (const t of [...(book.tags || []), ...(book.extra || [])]) {
    const k = String(t ?? '').trim().toLowerCase();
    if (k && !seen.has(k)) { seen.add(k); out.push(t); }
  }
  return out;
}

export const bookFilters = [
  { key: 'edition', label: 'Ebook or audiobook', values: editionsOf },
  { key: 'genre', label: 'Genre', values: book => book.genres || [] },
  // Scheme tags and additional tags (tagging v2 step 6, 2026-12-08): one Tag filter, so a link to a former topic
  // (?tag=Cold War) still finds its books. An additional tag on only one book of the list is left out of the menu.
  { key: 'tag', label: 'Tag', values: tagsOf, always: book => book.tags || [], minBooks: 2 },
  { key: 'format', label: 'Format', values: book => book.formats || [] },
  { key: 'language', label: 'Language', values: book => [book.language] },
  { key: 'year', label: 'Publication year', values: book => [book.year] },
  { key: 'publisher', label: 'Publisher', values: book => [book.publisher] },
  { key: 'audience', label: 'Audience', values: book => [book.audience] },
];

const clean = value => String(value ?? '').trim();
const keyOf = value => clean(value).toLowerCase();
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const languages = typeof Intl.DisplayNames === 'function'
  ? new Intl.DisplayNames(undefined, { type: 'language', fallback: 'none' }) : null;

function optionLabel(key, text) {
  if (key === 'format') return text.toUpperCase();
  if (key === 'language' && languages && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(text)) {
    try { return languages.of(text) || text; } catch { return text; }
  }
  if (key === 'audience') return text[0].toUpperCase() + text.slice(1);
  return text;
}

// Each dropdown shows what would match if only its own selection changed.
export function browseBooks(books, params, shelf) {
  const selected = bookFilters.map(({ key }) => keyOf(params.get(key)));
  const choices = bookFilters.map(() => new Map());
  // For a filter with minBooks: how many listed books carry each value, and the values always offered.
  const counts = bookFilters.map(() => new Map());
  const always = bookFilters.map(() => new Set());
  const needle = keyOf(params.get('q'));
  const rows = [];
  for (const book of books) {
    if (shelf !== 'all' && shelfOf(book) !== shelf) continue;
    const values = bookFilters.map(filter => filter.values(book).map(clean).filter(Boolean));
    if (needle) {
      const terms = [book.title, book.subtitle, book.series?.name, book.line?.name, book.isbn,
        ...(book.authors || []).map(person => person.name), ...values.flat()];
      if (!textMatches(terms, needle)) continue;
    }
    const matches = values.map((items, index) => !selected[index] || items.some(item => keyOf(item) === selected[index]));
    const misses = matches.filter(match => !match).length;
    if (!misses) rows.push(book);
    if (misses > 1) continue;
    values.forEach((items, index) => {
      if (misses && matches[index]) return;
      const filter = bookFilters[index];
      for (const item of items) {
        const value = keyOf(item);
        if (!choices[index].has(value)) choices[index].set(value, optionLabel(filter.key, item));
        if (filter.minBooks) counts[index].set(value, (counts[index].get(value) || 0) + 1);
      }
      if (filter.always) for (const item of filter.always(book)) always[index].add(keyOf(item));
    });
  }
  bookFilters.forEach((filter, index) => {
    if (!filter.minBooks) return;
    for (const value of [...choices[index].keys()]) {
      if (value !== selected[index] && !always[index].has(value) && (counts[index].get(value) || 0) < filter.minBooks) choices[index].delete(value);
    }
  });
  const filters = bookFilters.map(({ key, label }, index) => {
    const value = selected[index];
    // Keep a bookmarked or now-unavailable selection visible and removable.
    if (value && !choices[index].has(value)) choices[index].set(value, optionLabel(key, clean(params.get(key))));
    const options = [...choices[index]].sort((a, b) => key === 'year' ? collator.compare(b[1], a[1]) : collator.compare(a[1], b[1]));
    return { key, label, value, options };
  });
  return { rows, filters, filtered: Boolean(needle || selected.some(Boolean)) };
}
