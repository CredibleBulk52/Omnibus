// Cloth colours for a title (a stand-in cover, a spine, a wheel slice). Kept apart from BookCard so the Comics side's
// club page can use them without the Books shell (2026-12-05).
const CLOTH = [['#7A3030', '#3A1515'], ['#29476A', '#101E30'], ['#2F5A44', '#12281C'], ['#80602A', '#3A2A0E'], ['#54397A', '#221532'],
  ['#2C5C60', '#11292B'], ['#4A4F57', '#1C1E22'], ['#6B3A52', '#2C1421']];
export function clothFor(title) {
  let h = 0;
  for (const ch of String(title || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return CLOTH[h % CLOTH.length];
}
