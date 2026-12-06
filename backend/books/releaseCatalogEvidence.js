'use strict';

// Preserve fractional series positions (e.g. 1.5) while normalizing punctuation.
const words = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/\.(?!\d)|(?<!\d)\.|[^\p{L}\p{N}.]+/gu, ' ').trim();
const phrase = (text, value) => value && (' ' + text + ' ').includes(' ' + value + ' ');

function catalogEvidence(row, book) {
  const title = words(row.title);
  const why = [...(row.why || [])], doubts = [...(row.doubts || [])];
  let bonus = 0, conflict = false;
  if (phrase(title, words(book.subtitle))) { why.push('catalog subtitle matches'); bonus += 6; }
  const positions = Object.entries(book.seriesPositions || {}).filter(([name, n]) =>
    words(name) && n != null && String(n).trim() && Number.isFinite(Number(n)));
  for (const [name, position] of positions) {
    const series = words(name);
    const number = '(\\d{1,3}(?:\\.\\d+)?)\\b';
    const named = new RegExp('(?:^| )' + series.replaceAll('.', '\\.') + ' (?:book |vol(?:ume)? )?' + number, 'g');
    const listed = [...title.matchAll(named)].map(m => Number(m[1]));
    // A bare "Book 2" is useful only with a single known numbering and a matching work title.
    if (!listed.length && positions.length === 1 && phrase(title, words(book.title))) {
      const rest = (' ' + title + ' ').replace(' ' + words(book.title) + ' ', ' ');
      for (const m of rest.matchAll(/\b(?:book|volume|vol) (\d{1,3}(?:\.\d+)?)\b/g)) listed.push(Number(m[1]));
    }
    const wrong = listed.find(n => n !== Number(position));
    if (wrong !== undefined) {
      doubts.push(name + ': release says ' + wrong + ', catalog says ' + position);
      conflict = true;
    } else if (listed.length) { why.push(name + ' #' + position + ' matches'); bonus += 10; }
  }
  return { ...row, why, doubts, confident: conflict ? false : row.confident,
    score: row.score + bonus - (conflict && row.confident ? 1000 : 0) };
}
module.exports = { catalogEvidence };
