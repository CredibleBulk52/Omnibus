'use strict';

// Preserve fractional series positions (e.g. 1.5) while normalizing punctuation.
const words = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/\.(?!\d)|(?<!\d)\.|[^\p{L}\p{N}.]+/gu, ' ').trim();
const phrase = (text, value) => value && (' ' + text + ' ').includes(' ' + value + ' ');

function catalogEvidence(row, book) {
  const title = words(row.title);
  const why = [...(row.why || [])], doubts = [...(row.doubts || [])];
  let bonus = 0, conflict = false, matchedSeries = false, namedPositionMatch = false;
  if (phrase(title, words(book.subtitle))) { why.push('catalog subtitle matches'); bonus += 6; }
  const positions = Object.entries(book.seriesPositions || {}).filter(([name, n]) =>
    words(name) && n != null && String(n).trim() && Number.isFinite(Number(n)));
  for (const [name, position] of positions) {
    const series = words(name).replace(/^the /, '');
    if (!series) continue;
    const number = '(\\d{1,3}(?:\\.\\d+)?)\\b';
    const named = new RegExp('(?:^| )' + series.replaceAll('.', '\\.') + ' (?:book |vol(?:ume)? )?' + number, 'g');
    const listed = [...title.matchAll(named)].map(m => Number(m[1]));
    if (listed.length && listed.every(n => n === Number(position))) namedPositionMatch = true;
    // A bare "Book 2" is useful only with a single known numbering and a matching work title.
    if (!listed.length && !['ambiguous','conflict'].includes(row.titleEvidence) && positions.length === 1 && phrase(title, words(book.title))) {
      const rest = (' ' + title + ' ').replace(' ' + words(book.title) + ' ', ' ');
      for (const m of rest.matchAll(/\b(?:book|volume|vol) (\d{1,3}(?:\.\d+)?)\b/g)) listed.push(Number(m[1]));
    }
    const wrong = listed.find(n => n !== Number(position));
    if (wrong !== undefined) {
      doubts.push(name + ': release says ' + wrong + ', catalog says ' + position);
      conflict = true;
    } else if (listed.length) { matchedSeries = true; why.push(name + ' #' + position + ' matches'); bonus += 10; }
  }
  const titleEvidence = conflict ? 'conflict' : matchedSeries && row.titleEvidence === 'title' ? 'corroborated' : row.titleEvidence;
  return { ...row, titleEvidence, namedPositionMatch, why, doubts, confident: conflict ? false : row.confident,
    score: row.score + bonus - (conflict && row.confident ? 1000 : 0) };
}
// Among manual picks, identify the work before comparing its format or source.
const evidenceRank = { conflict: 0, ambiguous: 1, possible: 2, title: 3, corroborated: 4 };
function compareReleases(a, b, memberDownloads) {
  const eligible = Number(!!b.confident) - Number(!!a.confident);
  if (eligible) return eligible;
  if (!a.confident) {
    const identity = (evidenceRank[b.titleEvidence] ?? 1) - (evidenceRank[a.titleEvidence] ?? 1);
    if (identity) return identity;
    if (a.kind === 'audio' && b.kind === 'audio' && !!a.format !== !!b.format) return a.format ? -1 : 1;
  }
  return Number(a.format === 'pdf') - Number(b.format === 'pdf')
    || (memberDownloads && (Number(b.protocol === 'anna') - Number(a.protocol === 'anna')
      || Number(b.format === 'epub') - Number(a.format === 'epub')))
    || b.score-a.score || b.availability-a.availability;
}
module.exports = { catalogEvidence, compareReleases };
