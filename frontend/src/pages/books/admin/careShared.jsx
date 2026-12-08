import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { fmtCost } from '../../../components/AiInfo';
import { getJson } from '../booksApi';

// Helpers shared by the Manage library panels (LibraryCare.jsx) and the Catalog (Catalog.jsx, 2026-12-08).
export const post = (url, body) => getJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
export const plural = (n, w, many = null) => `${n.toLocaleString()} ${n === 1 ? w : many || `${w}s`}`;
export const estimate = (n, per) => { const c = n * (per || 0); return !c ? 'cost unknown until the first books are done' : c < 0.01 ? 'under 1¢' : `about ${fmtCost(c)}`; };

export function usePolled(url, running) {
  const [data, setData] = useState(null), [error, setError] = useState('');
  const load = useCallback(() => getJson(url).then(d => { setData(d); setError(''); }, e => setError(e.message)), [url]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    // One request at a time: the next is asked 2.5 s after the last answer (2026-11-27: overlapping polls slowed a write).
    if (!running(data)) return undefined;
    const t = setTimeout(load, 2500);
    return () => clearTimeout(t);
  }, [data, load, running]);
  return [data, error, load, setError];
}

export function NoKey({ ready, task = 'Book Enricher' }) {
  if (ready) return null;
  return <p className="bka-warn">No AI key for the {task}'s model. Add one, or choose another model, in <Link to="/books/settings?group=ai">Settings › AI</Link>.</p>;
}
