// ─── The Offline page in reading order (2026-12-06; user: "when we save stuff offline like a comic reading lists or even
// a series … make sure it displays in reading order on the offline page") ───
// Saved issues, shown as shelves: each group saved as a whole (a series, a reading list, an Essential, an event, a run,
// the club's read) in its own reading order; then the issues saved one by one, a shelf per series in issue order.
// An issue in two groups shows on both. Shelves saved most recently come first.
const num = v => { const n = parseFloat(String(v ?? '').replace(/[^\d.\-]/g, '')); return Number.isFinite(n) ? n : Infinity; };
const latest = items => items.reduce((t, c) => (String(c.savedAt || '') > t ? String(c.savedAt || '') : t), '');

export function offlineShelves(comics) {
  const groups = new Map(), loose = new Map();
  for (const c of comics || []) {
    if (c.groups?.length) {
      for (const g of c.groups) {
        if (!groups.has(g.key)) groups.set(g.key, { key: g.key, title: g.title, kind: g.kind, link: g.link || null, items: [] });
        groups.get(g.key).items.push({ ...c, index: g.index });
      }
      continue;
    }
    const s = c.seriesTitle || 'Other issues';
    if (!loose.has(s)) loose.set(s, { key: 'loose:' + s, title: s, kind: c.seriesTitle ? 'Single issues' : '', link: null, items: [] });
    loose.get(s).items.push(c);
  }
  for (const g of groups.values()) g.items.sort((a, b) => a.index - b.index);
  for (const g of loose.values()) g.items.sort((a, b) => num(a.issueNumber) - num(b.issueNumber) || String(a.title).localeCompare(String(b.title)));
  const byRecent = list => list.sort((a, b) => latest(b.items).localeCompare(latest(a.items)));
  return [...byRecent([...groups.values()]), ...byRecent([...loose.values()])];
}
