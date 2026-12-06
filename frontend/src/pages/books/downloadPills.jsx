import React from 'react';

// ─── Status pills for Downloads (2026-12-06; user: "make things more readable and obvious in function"; mockup "Book
// Downloads Redesign") ───
// One colour per meaning, the same on the followed cards, Wanted, the Queue and Releases: gold needs you, grey Omnibus
// is on it, blue downloading, green owned, violet waiting for your pick, dashed skipped.
export const TONE_OF = {
  wanted: 'wait', review: 'need', setup: 'need', tracking: 'dl', unconfirmed: 'need', importing: 'dl',
  'import-review': 'need', 'transfer-review': 'need', 'pick-release': 'need', imported: 'ok',
};
const LABEL_OF = {
  wanted: 'Searching', review: 'Choose a release', setup: 'Check connection', tracking: 'Downloading', unconfirmed: 'Check client',
  importing: 'Importing', 'import-review': 'Check import', 'transfer-review': 'Check transfer', 'pick-release': 'Choose another release', imported: 'In library',
};
// A request's state in a few words and its tone. manual: You pick (never grabbed on its own).
export function jobState(status, manual = false) {
  if (manual && status === 'review') return { tone: 'pick', label: 'You pick' };
  if (manual && status === 'wanted') return { tone: 'pick', label: 'You pick · searching' };
  return { tone: TONE_OF[status] || 'wait', label: LABEL_OF[status] || status };
}
export const needsYou = (status, manual = false) => jobState(status, manual).tone === 'need' || (manual && status === 'review');

export function Pill({ tone = 'wait', children, title }) {
  return <span className={'bks-pill is-' + tone} title={title}>{children}</span>;
}
export function FormatBadge({ format }) {
  return <span className="bks-fmt">{format === 'audio' ? 'Audiobook' : 'Ebook'}</span>;
}
