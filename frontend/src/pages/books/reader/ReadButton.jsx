import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getJson } from '../booksApi';
import { savedMeta, offlineSupported } from './offlineBooks';
// Read, or carry on where this reader stopped (2026-12-01, the Books reader). Saved on this device: says so.
const READABLE = ['epub', 'azw3', 'mobi', 'pdf'];
export function canReadBook(book) {
  return book?.copies?.some(copy => READABLE.includes(String(copy.format).toLowerCase()));
}

export default function ReadButton({ book, revision = 0, children = null }) {
  const navigate = useNavigate();
  const [place, setPlace] = useState(undefined), [onDevice, setOnDevice] = useState(false);
  useEffect(() => {
    let live = true;
    getJson(`/api/bookshelf/books/${encodeURIComponent(book.id)}/reading`).then(d => { if (live) setPlace(d.place || null); }, () => { if (live) setPlace(null); });
    if (offlineSupported()) savedMeta(book.id).then(m => { if (live) setOnDevice(!!m); }, () => {});
    return () => { live = false; };
  }, [book.id, revision]);
  const label = place?.finished ? 'Read again' : place?.fraction > 0 ? `Continue reading · ${Math.round(place.fraction * 100)}%` : 'Read';
  return <>
    <button type="button" className="bks-btn bks-btn-primary bks-read-btn" onClick={() => navigate(`/books/read/${encodeURIComponent(book.id)}`)}>{label}</button>
    {children}
    {place?.chapter && !place.finished && <span className="bks-read-where">{place.chapter}</span>}
    {onDevice && <span className="bks-read-device" title="Opens without a connection">On this device</span>}
  </>;
}


