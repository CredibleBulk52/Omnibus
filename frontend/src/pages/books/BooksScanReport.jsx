import React, { useCallback, useEffect, useState } from 'react';
import { BkTitle, BkBack, BkLoading, BkError } from './ui';
import { getJson, sqlTime } from './booksApi';

// What the last scan of the books folder found and what it could not settle (admins; phase 1a, 2026-11-25).
// Nothing in the folder is changed by a scan.
const LEVELS = [['conflict', 'Sources disagree', 'The metadata files and the book itself name different books. The first source in the order metadata.opf, metadata.json, the EPUB, the file name was used.'],
  ['error', 'Could not be read', 'Files or folders the scan could not open.'],
  ['warning', 'Worth a look', 'Folders holding several books, shared metadata files, duplicate files, books found from the file name only or with no author.'],
  ['skipped', 'Not books', 'Files in the books folder that are not a book format.']];

export default function BooksScanReport() {
  const [r, setR] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(() => {
    setError(null);
    return getJson('/api/admin/bookshelf/scan').then(setR, e => setError(e.message));
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (!r?.running) return undefined; const t = setInterval(load, 3000); return () => clearInterval(t); }, [r?.running, load]);
  const scan = () => getJson('/api/admin/bookshelf/scan', { method: 'POST' }).then(load, e => setError(e.message));
  useEffect(() => { document.title = 'Books scan report · Omnibus'; }, []);
  if (error) return <div className="bks-wrap"><BkError onRetry={load}>{error}</BkError></div>;
  if (!r) return <div className="bks-wrap"><BkLoading /></div>;
  const s = r.run?.stats;
  const rows = s ? [
    ['Book files', `${s.files} (${Object.entries(s.formats || {}).sort((a, b) => b[1] - a[1]).map(([f, n]) => `${n} ${f.toUpperCase()}`).join(', ')})`],
    ['Books', s.books], ['Authors', s.people], ['Series', s.series],
    ['Identified from', Object.entries(s.identifiedBy || {}).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(' · ')],
    ['Folders with several books', s.multiBookFolders], ['Duplicate files', s.duplicates || 0], ['Unreadable EPUBs', s.unreadable], ['Audio files (for the Audio side later)', s.audioFiles],
  ] : [];
  return (
    <div className="bks-wrap">
      <div>
        <BkTitle icon="report" back={<BkBack to="/books/admin?group=folder" label="Manage library" />} title="Books scan report" note="Results from the latest scan of your books folder." />
        <div className="bks-adminbar">
          <button className="bks-btn bks-btn-primary" onClick={scan} disabled={r.running}>{r.running ? 'Scanning…' : 'Scan books folder'}</button>
          <span className="bks-muted">Folder {r.root}{r.rootFound ? '' : ' — not found (is it mounted?)'}</span>
        </div>
        {!r.run && <p className="bks-muted">No scan yet.</p>}
        {r.run && (
          <>
            <p className="bks-muted">Scan {r.run.id}: started {sqlTime(r.run.startedAt)}{r.run.finishedAt ? `, finished ${sqlTime(r.run.finishedAt)}` : ' (running)'}{r.run.error ? ` — failed: ${r.run.error}` : ''}</p>
            {s && <table className="bks-table bks-stats"><tbody>{rows.map(([k, v]) => <tr key={k}><th>{k}</th><td>{v}</td></tr>)}</tbody></table>}
            {LEVELS.map(([level, title, help]) => {
              const list = r.notes[level] || [];
              if (!list.length) return null;
              return (
                <details key={level} className="bks-notes" open={level === 'conflict' || level === 'error'}>
                  <summary><strong>{title}</strong> <span className="bks-count">{list.length}</span></summary>
                  <p className="bks-muted">{help}</p>
                  <ul>{list.map((n, i) => <li key={i}><span className="bks-file">{n.path}</span><span>{n.message}</span></li>)}</ul>
                </details>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}
