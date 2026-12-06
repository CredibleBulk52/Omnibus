'use strict';

// Use only a provider's explicit information page. Download URLs can carry client credentials.
function listingUrl(hit) {
  if (!hit.infoUrl || !URL.canParse(hit.infoUrl)) return null;
  const page = new URL(hit.infoUrl);
  if (!['http:', 'https:'].includes(page.protocol) || page.username || page.password) return null;
  if ([...page.searchParams.keys()].some(key => /key|token|pass|auth|signature|ticket/i.test(key))) return null;
  if (/\.(?:nzb|torrent|epub|mobi|azw3|pdf)\/?$/i.test(page.pathname)) return null;
  return page.href;
}
module.exports = { listingUrl };
