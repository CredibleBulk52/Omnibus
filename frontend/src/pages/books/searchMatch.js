// Forgiving text matching for the Books library filter (2026-12-01, like the comics' search): accents, punctuation,
// "&"/"and" and spaces do not matter ("spiderman" finds "Spider-Man", "wheeloftime" finds "The Wheel of Time"), and a
// query of several words matches when each word starts a word somewhere in the book ("dune herbert").
export const norm = s => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/&/g, ' and ').replace(/['’.]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const compact = s => s.replace(/ /g, '');

// terms: the texts to search in; query: what was typed. True when they match.
export function textMatches(terms, query) {
  const q = norm(query);
  if (!q) return true;
  const texts = terms.map(norm).filter(Boolean);
  if (texts.some(t => t.includes(q) || (q.length >= 3 && compact(t).includes(compact(q))))) return true;
  const words = q.split(' ');
  if (words.length < 2) return false;
  const all = texts.join(' ').split(' ');
  return words.every(w => all.some(x => x.startsWith(w)));
}
