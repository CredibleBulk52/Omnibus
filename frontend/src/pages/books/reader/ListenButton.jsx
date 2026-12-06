import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useAudioPlayer } from '../../../audio/AudioPlayer';

// ─── Listen, beside Read (2026-12-05; user: "plan for a Listen button along side Read for the upcoming audiobooks") ───
// Shown only for a book with an audio copy (the same formats the scanner knows as audio, names.js AUDIO_FORMATS), so it
// stays out of sight until the Audiobooks stream adds those copies and the player (/books/listen/:id).
export const AUDIO = ['m4b', 'mp3', 'm4a', 'aac', 'ogg', 'opus', 'flac'];
export function canListenBook(book) {
  return !!book && (book.listenable === true || (book.copies || []).some(c => AUDIO.includes(String(c.format).toLowerCase()))
    || (book.formats || []).some(f => AUDIO.includes(String(f).toLowerCase())));
}

// The player (stage 2, 2026-12-06; AudioPlayer.jsx, BookListen.jsx): Listen opens it and starts playing.
export const PLAYER_READY = true;
export default function ListenButton({ book, label = 'Listen', className = 'bks-btn bks-btn-primary bks-read-btn bks-listen-btn', onGo = null }) {
  const navigate = useNavigate();
  const player = useAudioPlayer();
  if (!PLAYER_READY || !canListenBook(book)) return null;
  return <button type="button" className={className} onClick={() => { onGo?.(); player?.open(book.id, { autoplay: true }); navigate(`/books/listen/${encodeURIComponent(book.id)}`); }}>
    {label}</button>;
}
