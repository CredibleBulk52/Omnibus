'use strict';
const READER_IMAGE = /^\/books\/[^/]+\/(?:pages|page-thumbs)\/[^/]+\/?$/i;
// An audiobook's parts (books/listenRoutes.js, 2026-12-06): an <audio> element cannot send a header either, so the same
// sign-in goes in a second cookie that only reaches this path.
const READER_AUDIO = /^\/bookshelf\/audio\/[^/]+\/\d+\/?$/i;
const COOKIE = 'omnibus_reader';
const LISTEN_COOKIE = 'omnibus_listen';
const options = req => ({ httpOnly: true, sameSite: 'strict', secure: !!req.secure, path: '/api/books' });
const listenOptions = req => ({ ...options(req), path: '/api/bookshelf/audio' });
function setReaderCookie(req, res, token, payload) {
  const maxAge = Math.max(0, payload.exp * 1000 - Date.now());
  res.cookie(COOKIE, token, { ...options(req), maxAge });
  res.cookie(LISTEN_COOKIE, token, { ...listenOptions(req), maxAge });
  res.set('Cache-Control', 'no-store');
}
function clearReaderCookie(req, res) { res.clearCookie(COOKIE, options(req)); res.clearCookie(LISTEN_COOKIE, listenOptions(req)); }
function readerToken(req, name = COOKIE) {
  const header = req.headers.authorization;
  if (header) return header.replace(/^Bearer /, '');
  const value = String(req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith(name + '='));
  if (!value) return '';
  try { return decodeURIComponent(value.slice(name.length + 1)); } catch { return ''; }
}
function protectReader(req, res, next, tokens, name = COOKIE) {
  res.set('Cache-Control', 'private, no-store');
  res.vary('Cookie'); res.vary('Authorization');
  try { req.user = tokens.verify(readerToken(req, name)); }
  catch { return res.status(401).json({ error: 'Unauthorised' }); }
  next();
}
module.exports = { READER_IMAGE, READER_AUDIO, LISTEN_COOKIE, setReaderCookie, clearReaderCookie, protectReader };
