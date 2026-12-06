'use strict';

// Remove the requested wording first: a catalog title can itself name a collection.
function packLabel(release, book) {
  const clean = text => String(text || '').normalize('NFKC').toLowerCase()
    .replace(/[–—]/g, '-').replace(/[^\p{L}\p{N}&-]+/gu, ' ').trim();
  let remaining = ' ' + clean(release).replace(/-/g, ' - ') + ' ';
  for (const field of [book.title, book.subtitle]) {
    const value = clean(field);
    if (value) remaining = remaining.replace(' ' + value.replace(/-/g, ' - ') + ' ', ' ');
  }
  return /\b(?:full|complete|entire)\s+(?:(?:[\p{L}\p{N}]+)\s+){0,5}(?:series|saga|cycle|trilogy|collection)\b|\b(?:series\s+audio\s*books|box(?:ed)?\s*set|bundle|omnibus|collection|books?\s+set)\b|\b(?:books?|volumes?|parts?|cycle|series)\s*#?\s*\d{1,3}\s*(?:-|to|through|&|and)\s*\d{1,3}\b/iu.test(remaining);
}
module.exports = { packLabel };
