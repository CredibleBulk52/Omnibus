// ─── The same place in the ebook and the audiobook (2026-12-07; claude/BOOKS_AUDIOBOOKS_PLAN.md 5c) ───
// User: Read the ebook on the player opens at the listening place when listening is further; Listen from here in the
// reader, and the book page's Continue listening when reading is further, start the audiobook at the reading place.
// 1. Chapters are matched by number ("Chapter 12", "XII", "Twelve"), then by name ("Bran", "Prologue"; of several with that
//    name, the one at the nearest point in the book), then by order when both sides have about as many chapters.
// 2. Inside a matched chapter: the same share of it (time ↔ text).
// 3. Otherwise the whole book: the same share of the story, with the front and back matter left out on both sides.
// Audiobooks in numbered files ("Part 3", "Track 12", "07"; user, 2026-12-07: "they are different chapters with part 1
// and part 75 being the audio books intro and outro"): each file is a chapter in order, the first and last set aside as the
// intro and outro when that makes the counts agree with the ebook's story chapters (A Game of Thrones: 75 files, 73
// chapters with the prologue). When the counts are far apart, the share of the story is used.
// The functions are pure (tested in bookSync.test.js); the reader and the player supply the chapters.

// "Chapter 12", "12", "12: The Ford", "Chapter Twelve", "XII" → 12; anything else → null (as backend/books/bookStory.js).
const WORDS = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ');
export function numberOf(label) {
  const raw = String(label || '').trim(), said = /^(?:chapter|ch\.?|chap\.?)\s*/i.test(raw);
  const l = raw.toLowerCase().replace(/^(?:chapter|ch\.?|chap\.?)\s*/, '').trim();
  let m = /^(\d{1,4})\b/.exec(l);
  if (m) return Number(m[1]);
  m = /^([ivxlc]{1,7})(?=$|[\s:.])/.exec(l);
  if (m && (said || m[1] === l)) {
    const v = { i: 1, v: 5, x: 10, l: 50, c: 100 }; let n = 0;
    for (let i = 0; i < m[1].length; i++) { const x = v[m[1][i]], y = v[m[1][i + 1]] || 0; n += x < y ? -x : x; }
    return n || null;
  }
  const w = WORDS.indexOf(l.split(/[\s:.-]+/)[0]);
  return w >= 0 && (said || l.split(/[\s:.-]+/).length === 1) ? w + 1 : null;
}
const keyOf = l => String(l || '').toLowerCase().replace(/[’‘`]/g, "'").replace(/^(?:chapter|ch\.?)\s+/, '').replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();

const FRONT = /^(?:cover|front ?cover|title(?: page)?|half[- ]?title|copyright|contents|table of contents|toc|dedication|epigraph|also by\b|praise\b|maps?\b|map of\b|opening credits|credits|introductory credits|about this (?:e?book|edition)|frontispiece|start)$/i;
const BACK = /^(?:appendix|appendices|acknowledg|about the (?:author|authors|narrator|translator|publisher)|also by\b|by the same author|glossary|index\b|bibliography|closing credits|end credits|credits|preview\b|excerpt|an excerpt|sneak peek|reading group|discussion questions|questions for discussion|newsletter|sign up|copyright|back ?cover|other books\b|more from)/i;
const GENERIC = /^(?:(?:part|track|disc|disk|cd|file|side|section)\s*[-_.#]?\s*\d+(?:\s*of\s*\d+)?|\d+)$/i;
export const isFront = l => FRONT.test(String(l || '').trim());
export const isBack = l => BACK.test(String(l || '').trim());
// Where the story begins: the first entry that is neither front nor back matter ("Other Books by This Author" can come
// before the title page, 2026-12-07: A Game of Thrones).
const storyStart = list => { const a = list.findIndex(c => !isFront(c.label) && !isBack(c.label)); return a < 0 ? 0 : a; };
// File parts rather than chapters: most labels are "Part 3", "Track 12", "07".
export const onlyParts = labels => labels.length > 0 && labels.filter(l => GENERIC.test(String(l || '').trim())).length >= labels.length * 0.8;

// The matching chapter on the other side. src: { label, index, count }; dst: the other side's labels in order.
export function matchChapter(src, dst) {
  if (!src || !dst?.length || !src.label) return null;
  const rel = src.count > 1 ? src.index / (src.count - 1) : 0;
  const nearest = cands => cands.reduce((best, i) => {
    const d = Math.abs((dst.length > 1 ? i / (dst.length - 1) : 0) - rel);
    return best == null || d < best.d ? { i, d } : best;
  }, null)?.i ?? null;
  const n = numberOf(src.label);
  if (n != null) {
    const c = dst.map((l, i) => (numberOf(l) === n ? i : -1)).filter(i => i >= 0);
    if (c.length) return nearest(c);
  }
  const k = keyOf(src.label);
  if (k) {
    const c = dst.map((l, i) => (keyOf(l) === k ? i : -1)).filter(i => i >= 0);
    if (c.length) return nearest(c);
  }
  // By order, only when both sides have about as many chapters.
  if (src.count > 1 && Math.abs(src.count - dst.length) <= Math.max(2, Math.round(dst.length * 0.1)))
    return Math.max(0, Math.min(dst.length - 1, Math.round(rel * (dst.length - 1))));
  return null;
}

// The story's span on a list of chapters [{ label, start, end }] (start/end in one unit: seconds or book fraction): from
// the first chapter that is neither front nor back matter to the start of the back matter after it.
export function storySpan(chapters, total) {
  if (!chapters?.length) return { start: 0, end: total };
  const a = storyStart(chapters);
  let b = chapters.findIndex((c, i) => i > a && isBack(c.label));
  const start = chapters[a].start, end = b > a ? chapters[b].start : total;
  return end > start ? { start, end } : { start: 0, end: total };
}
const clamp01 = v => Math.min(1, Math.max(0, Number(v) || 0));
const FAR = 0.2;   // a fifth of the story
// A chapter's end: its own, else the next start after it (contents entries that share a start, a part and its first chapter,
// end where the next one begins).
const endOf = (list, i, total) => {
  if (list[i].end != null && list[i].end > list[i].start) return list[i].end;
  const next = list.slice(i + 1).find(c => c.start > list[i].start);
  return next ? next.start : total;
};
// Where a position is: the chapter (last starting at or before it), how far through it, and how far through the story.
export function placeIn(chapters, pos, total) {
  const span = storySpan(chapters, total);
  const story = span.end > span.start ? clamp01((pos - span.start) / (span.end - span.start)) : clamp01(pos / (total || 1));
  // The last chapter starting at or before the position (of several starting together, the last: the chapter, not its part).
  let index = -1;
  (chapters || []).forEach((c, i) => { if (c.start <= pos + 1e-9) index = i; });
  if (index < 0) return { index: null, within: null, story, label: null };
  const end = endOf(chapters, index, total);
  return { index, label: chapters[index].label, within: end > chapters[index].start ? clamp01((pos - chapters[index].start) / (end - chapters[index].start)) : 0, story };
}

// The story's entries in a contents list: from the first that is neither front nor back matter up to the back matter; of entries that
// start together (a part and its first chapter), the last. Indices into the list.
export function storyItems(list) {
  if (!list?.length) return [];
  const a = storyStart(list);
  let b = list.findIndex((c, i) => i > a && isBack(c.label));
  if (b < 0) b = list.length;
  const out = [];
  for (let i = a; i < b; i++) {
    if (out.length && list[out[out.length - 1]].start === list[i].start) out[out.length - 1] = i; else out.push(i);
  }
  return out;
}
// Which numbered files are the story: { first, last } (indices), the intro and outro set aside when that makes the count
// equal to the ebook's; else the nearest within 10% (or 2); else null.
export function partsSpan(partCount, storyCount) {
  if (!partCount || !storyCount) return null;
  const ways = [[1, 1], [1, 0], [0, 1], [0, 0]].filter(([a, b]) => partCount - a - b >= 1)
    .map(([a, b]) => ({ first: a, last: partCount - 1 - b, diff: Math.abs(partCount - a - b - storyCount) }));
  const best = ways.reduce((x, w) => (x == null || w.diff < x.diff ? w : x), null);
  return best && best.diff <= Math.max(2, Math.round(storyCount * 0.1)) ? { first: best.first, last: best.last } : null;
}
const scaled = (k, from, to) => (from > 1 ? Math.max(0, Math.min(to - 1, Math.round(k * (to - 1) / (from - 1)))) : 0);

// The listening place → a fraction of the ebook. audio: { position, duration, chapters: [{ title, start, end }] };
// ebook: [{ label, start, end }] as book fractions. Returns { fraction, how: 'chapter' | 'story', label }.
export function audioToEbook(audio, ebook) {
  const total = audio.duration || 0;
  const ach = (audio.chapters || []).map(c => ({ label: c.title, start: c.start, end: c.end }));
  const at = placeIn(ach, audio.position || 0, total);
  if (!onlyParts(ach.map(c => c.label)) && at.index != null && ebook?.length) {
    const j = matchChapter({ label: at.label, index: at.index, count: ach.length }, ebook.map(c => c.label));
    if (j != null) {
      const s = ebook[j].start, e = endOf(ebook, j, 1), fraction = clamp01(s + (e - s) * Math.min(at.within, 0.98));
      // A match far from the same point in the story is a wrong one (a "Chapter 1" in each part, or a short contents).
      if (Math.abs(placeIn(ebook, fraction, 1).story - at.story) <= FAR) return { fraction, how: 'chapter', label: ebook[j].label };
    }
  }
  // Numbered files: each a chapter, in order.
  if (onlyParts(ach.map(c => c.label)) && at.index != null && ebook?.length) {
    const items = storyItems(ebook), ps = partsSpan(ach.length, items.length);
    if (ps) {
      if (at.index < ps.first) return { fraction: ebook[items[0]].start, how: 'chapter', label: ebook[items[0]].label };
      if (at.index > ps.last) { const lastItem = items[items.length - 1]; return { fraction: clamp01(endOf(ebook, lastItem, 1) - 1e-6), how: 'chapter', label: ebook[lastItem].label }; }
      const j = items[scaled(at.index - ps.first, ps.last - ps.first + 1, items.length)];
      const s = ebook[j].start, e = endOf(ebook, j, 1);
      return { fraction: clamp01(s + (e - s) * Math.min(at.within, 0.98)), how: 'chapter', label: ebook[j].label };
    }
  }
  const span = storySpan(ebook || [], 1);
  const story = onlyParts(ach.map(c => c.label)) || !ach.length ? (total ? clamp01(audio.position / total) : 0) : at.story;
  return { fraction: clamp01(span.start + (span.end - span.start) * story), how: 'story', label: null };
}

// The reading place → seconds in the audiobook. reading: { chapter, fraction, sync: { label, within, index, count, story,
// storyIndex, storyCount } };
// audio: { duration, chapters }. Returns { position, how, label }.
export function ebookToAudio(reading, audio) {
  const total = audio.duration || 0;
  const ach = (audio.chapters || []).map(c => ({ label: c.title, start: c.start, end: c.end }));
  const sync = reading?.sync || {};
  const label = sync.label || reading?.chapter;
  if (!onlyParts(ach.map(c => c.label)) && label && ach.length && sync.index != null) {
    const j = matchChapter({ label, index: sync.index, count: sync.count || 1 }, ach.map(c => c.label));
    if (j != null) {
      const s = ach[j].start, e = endOf(ach, j, total), position = Math.max(0, s + (e - s) * Math.min(sync.within ?? 0, 0.98));
      if (sync.story == null || Math.abs(placeIn(ach, position, total).story - sync.story) <= FAR) return { position, how: 'chapter', label: ach[j].label };
    }
  }
  // Numbered files: the reader's story chapter is the file at the same place in order (storyIndex of storyCount).
  const parts = onlyParts(ach.map(c => c.label)), ps = parts ? partsSpan(ach.length, sync.storyCount) : null;
  if (ps && sync.storyIndex != null) {
    const j = ps.first + scaled(sync.storyIndex, sync.storyCount, ps.last - ps.first + 1);
    const s = ach[j].start, e = endOf(ach, j, total);
    return { position: Math.max(0, s + (e - s) * Math.min(sync.within ?? 0, 0.98)), how: 'chapter', label: ach[j].label };
  }
  const story = sync.story ?? reading?.fraction ?? 0;
  const span = ps ? { start: ach[ps.first].start, end: endOf(ach, ps.last, total) } : parts ? { start: 0, end: total } : storySpan(ach, total);
  return { position: Math.max(0, span.start + (span.end - span.start) * clamp01(story)), how: 'story', label: null };
}
