import React, { useEffect, useState } from 'react';
import SaveGroupOffline from '../../../components/SaveGroupOffline';
import { SaveBooksButton } from '../reader/saveOffline';
import { getJson } from '../booksApi';
import { API } from './clubCore';

// ─── The club's read on this device (2026-12-06; both club pages) ───
// A book: its ebook and audiobook. A comic (a series, an event, a run, a reading list or an Essential): the issues the
// library has (GET /api/bookshelf/club/pool/:id/issues), one time.
export default function ClubOffline({ entry, className }) {
  if (!entry || entry.unavailable) return null;
  if (entry.type === 'book') return <SaveBooksButton books={[{ ...entry.book, formats: (entry.book.formats || []).map(f => String(f).toLowerCase()) }]}
    what="the club's book" audiobooks className={className} label="⤓ Save offline" />;
  if (entry.type === 'comic') return <ComicOffline id={entry.id} className={className}
    group={{ key: `${entry.comic.kind}:${entry.comic.id}`, title: entry.title, kind: entry.comic.label, link: entry.comic.link }} />;
  return null;
}

function ComicOffline({ id, className, group }) {
  const [issues, setIssues] = useState(null);
  useEffect(() => {
    let live = true;
    getJson(`${API}/pool/${encodeURIComponent(id)}/issues`).then(list => { if (live) setIssues(Array.isArray(list) ? list : []); }, () => { if (live) setIssues([]); });
    return () => { live = false; };
  }, [id]);
  return issues?.length ? <SaveGroupOffline issues={issues} what="the club's read" className={className} group={group} /> : null;
}
