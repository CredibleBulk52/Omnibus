'use strict';
// ─── Books: the copyright page — where a book says which edition it is (2026-11-27) ───
// "First published 2026 by Tor … ISBN 978-1-0350-3791-9" names the publisher, the year and the ISBN of the very file
// in hand. Many ebooks (Tor UK, Macmillan US) put the page at the back, so it is looked for anywhere in the text.
// Used by the scan (an ISBN for a book whose files give none) and by the book enricher (its evidence).
const STD = require('./standard');

const MARK = /first published|this (?:electronic |e-?book )?edition published|published (?:in \d{4} )?by|copyright\s*(?:©|\(c\)|\d{4})|©\s*\d{4}|all rights reserved|\bISBN\b|e-?ISBN|cataloging[- ]in[- ]publication|printed (?:and bound )?in/gi;
const EBOOK = /e-?book|\bepub\b|electronic|digital|kindle|\be-?isbn\b|\bmobi\b/i;

// The stretch of text that reads most like a copyright page, or '' when nothing does (two marks at least).
function copyrightBlock(text, { size = 1500 } = {}) {
  const t = String(text || '');
  const at = [...t.matchAll(MARK)].map(m => m.index);
  if (at.length < 2) return '';
  let best = null;
  for (let i = 0, j = 0; i < at.length; i++) {
    while (at[j] < at[i] - size) j++;
    // marks in the window that ends at at[i]
    const n = i - j + 1;
    if (!best || n > best.n) best = { n, start: at[j] };
  }
  if (best.n < 2) return '';
  const start = Math.max(0, best.start - 150);
  return t.slice(start, start + size + 150).trim();
}

// The ISBN of this file's edition from its copyright page: the one marked as the ebook when several are listed
// ("ISBN 978-1-250-76871-1 (ebook) · ISBN 978-1-250-76872-8 (trade paperback)"), else the first. → ISBN-13 or null
function ownIsbn(text) {
  const block = copyrightBlock(text).replace(/(\d)\s+[-–]\s+(?=\d)/g, '$1-');
  if (!block) return null;
  const lines = block.split(/\n|(?=\bISBN\b)|(?=\be-?ISBN\b)/i).map(l => l.trim()).filter(Boolean);
  let first = null;
  for (const line of lines) {
    const found = STD.isbnsInText(line);
    if (!found.length) continue;
    if (EBOOK.test(line)) return found[0];
    if (!first) first = found[0];
  }
  return first;
}

// The book's front pages with its copyright page added when the page is further in (at the back). → text
function withCopyright(front, whole, { maxChars = 8000 } = {}) {
  const f = String(front || '');
  if (copyrightBlock(f)) return f.slice(0, maxChars);
  const block = copyrightBlock(whole);
  if (!block) return f.slice(0, maxChars);
  const head = '\n\n[The copyright page, from further in the book]\n', room = Math.max(0, maxChars - head.length);
  const b = block.slice(0, room);
  return `${f.slice(0, room - b.length)}${head}${b}`;
}

module.exports = { copyrightBlock, ownIsbn, withCopyright };
