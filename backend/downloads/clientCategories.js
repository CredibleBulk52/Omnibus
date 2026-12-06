'use strict';
// ─── The SABnzbd category for a download (2026-12-05) ───
// User: one SABnzbd card for comics, manga, books and audiobooks ("sab could have manga too"). Manga NZBs went to the
// comics category; a manga category set in Settings › Connections › SABnzbd now takes them (empty: the comics one, as
// before). Books use their own setting (books/downloadSettings.js books_sab_category).
function sabCategory(getSetting, seriesType) {
  const comics = getSetting('sabnzbd_category') || 'comics';
  return seriesType === 'manga' ? (getSetting('sabnzbd_manga_category') || comics) : comics;
}

module.exports = { sabCategory };
