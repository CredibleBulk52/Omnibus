import React, { useEffect, useRef, useState } from 'react';
import { clothFor } from '../BookCard';

// ─── The club's roulette wheel (2026-12-05; claude/BOOKS_CLUB_PLAN.md) ───
// The server draws the book; the wheel only shows it. A spin lands on slice `chosen`, at a spot inside it taken from
// the round's id, so every member who replays the spin sees the same one. Reduced motion: no spin, the slice is shown.
const SIZE = 320, R = 150, C = SIZE / 2;
const reduced = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const hash = s => { let h = 0; for (const ch of String(s || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; };
const short = (t, n) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);

export function landing(count, chosen, roundId, turns = 6) {
  const seg = 360 / count;
  const jitter = ((hash(roundId) % 1000) / 1000 - 0.5) * seg * 0.6;
  return turns * 360 + (360 - (chosen + 0.5) * seg) - jitter;
}

export default function Wheel({ entries, chosen = null, roundId = null, spin = 0, onSpun = null, label = 'The wheel' }) {
  const [angle, setAngle] = useState(() => (chosen != null && entries.length ? landing(entries.length, chosen, roundId, 0) : 0));
  const [moving, setMoving] = useState(false);
  const base = useRef(0);
  useEffect(() => {
    if (!spin || chosen == null || !entries.length) return undefined;
    if (reduced()) { setMoving(false); setAngle(landing(entries.length, chosen, roundId, 0)); onSpun?.(); return undefined; }
    // From where it stands, forward to the landing spot (several whole turns).
    const from = base.current % 360;
    setMoving(false); setAngle(from);
    const t1 = requestAnimationFrame(() => requestAnimationFrame(() => { setMoving(true); setAngle(from - (from % 360) + landing(entries.length, chosen, roundId)); }));
    const t2 = setTimeout(() => { setMoving(false); onSpun?.(); }, 5600);
    return () => { cancelAnimationFrame(t1); clearTimeout(t2); };
  }, [spin]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { base.current = angle; }, [angle]);
  const n = Math.max(1, entries.length), seg = 360 / n;
  const font = n <= 6 ? 13 : n <= 10 ? 11.5 : n <= 16 ? 10 : 8.5, chars = n <= 6 ? 22 : n <= 12 ? 20 : 16;
  const point = (deg, r = R) => { const a = (deg - 90) * Math.PI / 180; return [C + r * Math.cos(a), C + r * Math.sin(a)]; };
  return (
    <figure className={`bkc-wheel${moving ? ' is-spinning' : ''}`} aria-label={label}>
      <span className="bkc-wheel-pointer" aria-hidden="true" />
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-hidden="true">
        <g style={{ transform: `rotate(${angle}deg)`, transformOrigin: '50% 50%', transition: moving ? 'transform 5.5s cubic-bezier(.12,.62,.08,1)' : 'none' }}>
          {entries.map((e, i) => {
            const [x1, y1] = point(i * seg), [x2, y2] = point((i + 1) * seg);
            const [a, b] = clothFor(e.title);
            const mid = i * seg + seg / 2;
            return <g key={e.id}>
              {n === 1 ? <circle cx={C} cy={C} r={R} fill={a} />
                : <path d={`M${C},${C} L${x1},${y1} A${R},${R} 0 ${seg > 180 ? 1 : 0} 1 ${x2},${y2} Z`} fill={i % 2 ? b : a} stroke="#0008" strokeWidth="1" />}
              {/* Read from the hub outwards; on the left half, turned over so it is not upside down at rest. */}
              {mid > 180
                ? <text x={C - 26} y={C} textAnchor="end" transform={`rotate(${mid + 90} ${C} ${C})`} fontSize={font} className={chosen === i && !moving ? 'is-chosen' : ''} dominantBaseline="middle">{short(e.title, chars)}</text>
                : <text x={C + 26} y={C} transform={`rotate(${mid - 90} ${C} ${C})`} fontSize={font} className={chosen === i && !moving ? 'is-chosen' : ''} dominantBaseline="middle">{short(e.title, chars)}</text>}
            </g>;
          })}
        </g>
        <circle cx={C} cy={C} r={R + 4} fill="none" className="bkc-wheel-rim" strokeWidth="8" />
        <circle cx={C} cy={C} r="18" className="bkc-wheel-hub" />
      </svg>
      <figcaption className="bks-sr-only">{entries.length} books on the wheel{chosen != null && !moving ? `; it chose ${entries[chosen]?.title}` : ''}</figcaption>
    </figure>
  );
}
