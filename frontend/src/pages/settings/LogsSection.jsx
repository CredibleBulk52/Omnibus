import React, { useState, useEffect, useRef } from 'react';
// Settings › LogsSection (moved unchanged from SettingsPage.jsx, 2026-12 clean-up).

// ─── Logs Section ────────────────────────────────────────────────
const LOG_LEVEL_COLORS = {
  error: '#cc5050', warn: '#f5c518', info: '#7aaa88', debug: '#555'
};

export function LogsSection() {
  const [entries, setEntries] = useState([]);
  const [filter, setFilter]   = useState('all'); // all | error | warn | info | debug
  const [paused, setPaused]   = useState(false);
  const [search, setSearch]   = useState('');
  const bottomRef = useRef(null);
  const pausedRef = useRef(false);
  pausedRef.current = paused;

  useEffect(() => {
    const es = new EventSource('/api/logs/stream?token=' + encodeURIComponent(localStorage.getItem('omnibus_token') || ''));
    es.onmessage = (e) => {
      if (pausedRef.current) return;
      const entry = JSON.parse(e.data);
      setEntries(prev => {
        const next = [...prev, entry];
        return next.length > 500 ? next.slice(-500) : next;
      });
    };
    es.onerror = () => {};
    return () => es.close();
  }, []);

  useEffect(() => {
    if (!paused) bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [entries, paused]);

  const displayed = entries.filter(e => {
    if (filter !== 'all' && e.level !== filter) return false;
    if (search && !`${e.category} ${e.message}`.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  return (
    <section className="settings-section" style={{ borderBottom: 'none' }}>
      <div className="settings-section-header">
        <div>
          <h2 className="settings-section-title">Live Logs</h2>
          <p className="settings-section-sub">Real-time server log stream. Last 500 entries.</p>
        </div>
        <div className="a-flex a-gap-8 a-ai-c a-noshrink">
          <button
            onClick={() => setPaused(p => !p)}
            className="a-ptr a-fs-12"
            style={{
              padding: '6px 14px',
              borderRadius: 5,
              border: '1px solid var(--adm-g4)',
              background: paused ? 'color-mix(in srgb, var(--om-base) 90%, white)' : 'transparent',
              color: paused ? 'var(--td-yellow)' : 'color-mix(in srgb, var(--om-text) 55%, var(--om-base))',
            }}
          >
            {paused ? '▶ Resume' : '⏸ Pause'}
          </button>
          <button
            onClick={() => setEntries([])}
            className="a-faint a-ptr a-fs-12"
            style={{ padding: '6px 14px', borderRadius: 5, border: '1px solid var(--adm-g4)', background: 'transparent' }}
          >
            Clear
          </button>
        </div>
      </div>

      {/* Toolbar */}
      <div className="a-flex a-gap-8 a-mb-10 a-wrap a-ai-c">
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Filter by category or message…"
          className="a-grow a-text2 a-fs-12"
          style={{ minWidth: 180, padding: '5px 10px', background: 'var(--adm-g0)', border: '1px solid var(--adm-g3)', borderRadius: 5 }}
        />
        {['all', 'error', 'warn', 'info', 'debug'].map(l => (
          <button
            key={l}
            onClick={() => setFilter(l)}
            className="a-fs-11 a-ptr"
            style={{
              padding: '4px 10px',
              borderRadius: 4,
              border: '1px solid',
              borderColor: filter === l ? LOG_LEVEL_COLORS[l] || 'var(--td-yellow)' : 'color-mix(in srgb, var(--om-base) 90%, white)',
              background: filter === l ? `${LOG_LEVEL_COLORS[l] || 'var(--td-yellow)'}22` : 'transparent',
              color: filter === l ? LOG_LEVEL_COLORS[l] || 'var(--td-yellow)' : 'color-mix(in srgb, var(--om-text) 30%, var(--om-base))',
            }}
          >
            {l}
          </button>
        ))}
        <span className="a-dim a-fs-11 a-ml-auto">{displayed.length} entries</span>
      </div>

      {/* Log output */}
      <div
        className="a-mono a-fs-11"
        style={{ background: 'var(--adm-g0)', border: '1px solid var(--adm-g1)', borderRadius: 6, height: 480, overflowY: 'auto' }}
      >
        {displayed.length === 0 && (
          <div className="a-dim a-ta-c" style={{ padding: 20 }}>
            No log entries yet — events will appear here in real-time.
          </div>
        )}
        {displayed.map((entry, i) => (
          <div
            key={i}
            className="a-flex a-gap-10"
            style={{
              padding: '3px 12px',
              borderBottom: '1px solid var(--adm-g1)',
              background:
                entry.level === 'error'
                  ? 'color-mix(in srgb, color-mix(in srgb, var(--om-base) 90%, black) 27%, transparent)'
                  : 'transparent',
            }}
          >
            <span className="a-dim a-noshrink" style={{ minWidth: 170 }}>
              {entry.ts}
            </span>
            <span
              className="a-noshrink"
              style={{
                color: LOG_LEVEL_COLORS[entry.level] || 'color-mix(in srgb, var(--om-text) 55%, var(--om-base))',
                minWidth: 50,
                fontWeight: entry.level === 'error' || entry.level === 'warn' ? 700 : 400,
              }}
            >
              {entry.level?.toUpperCase()}
            </span>
            <span className="a-noshrink" style={{ color: '#5a8a6a', minWidth: 100 }}>
              [{entry.category}]
            </span>
            <span className="a-text2 a-grow a-breakword">
              {entry.message}
              {entry.data && (
                <span className="a-faint a-ml-6">{typeof entry.data === 'string' ? entry.data : JSON.stringify(entry.data)}</span>
              )}
            </span>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
    </section>
  );
}
