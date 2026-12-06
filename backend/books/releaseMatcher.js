'use strict';
const { catalogEvidence, compareReleases } = require('./releaseCatalogEvidence');
const { judgeLanguage, languagesNamed } = require('./releaseLanguage');

const normalize = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const contains = (text, term) => !!term && (' ' + text + ' ').includes(' ' + term + ' ');

function interpret(book, peers = []) {
  const target = normalize(book.title);
  const subtitle = normalize(book.subtitle);
  const series = [...new Set([...(book.series || []), ...Object.keys(book.seriesPositions || {})].map(normalize))];
  const credits = [...(book.authors || []), ...(book.narrators || [])].map(normalize);
  const catalog = [target, subtitle, ...series, ...credits].join(' ');
  const rivals = [...new Set(peers.map(normalize))].filter(name => name.length >= 3 && !contains(catalog,name))
    .sort((a,b) => b.length-a.length);
  return { book, target, subtitle, series, credits, rivals };
}

function unresolvedBracket(text, context) {
  for (const match of text.matchAll(/\[([^\]]+)\]|\(([^)]+)\)|\{([^}]+)\}/g)) {
    const label = match[1] || match[2] || match[3];
    let extra = normalize(label);
    for (const term of [context.target, context.subtitle, ...context.series.flatMap(s => [s,s.replace(/^the /,'')]), ...context.credits]) {
      if (term) extra = (' ' + extra + ' ').replace(' ' + term + ' ', ' ').trim();
    }
    extra = extra.replace(/\b(?:the|book|vol|volume|part|disc|cd|series|by|read|narrated|and|edition|retail|unabridged|full|cast|audio|audiobook|epub|mobi|azw3|pdf|mp3|m4b|m4a|opus|ogg|aac|flac|vbr|cbr|kbps|khz|illustrated|illus|anniversary|english|eng|en|\d+(?:th|st|nd|rd|kbps|k)?)\b/g,' ').trim();
    if (extra && !extra.split(/\s+/).every(word => languagesNamed(word,context.book).codes.length)) return label;
  }
  return null;
}

function evaluateRelease(row, context, language) {
  const {book, target, rivals} = context;
  const sourceTitle = row.listingTitle || row.title;
  const text = normalize(sourceTitle);
  const reviewed = catalogEvidence({...row, title:sourceTitle},book);
  reviewed.title = row.title;
  const result = judgeLanguage(reviewed,book,language);
  let identityText = ' ' + text + ' ';
  for (const credit of [...(book.authors || []), ...(book.narrators || [])]) identityText = identityText.replace(' '+normalize(credit)+' ',' ');
  const rival = rivals.find(name => contains(identityText.trim(),name));
  const colon = sourceTitle?.indexOf(':') ?? -1;
  const subtitleOnly = colon > 0 && contains(text,target) && !contains(normalize(sourceTitle.slice(0,colon)),target)
    && !contains(normalize((book.authors || []).join(' ')),normalize(sourceTitle.slice(0,colon)))
    && row.titleEvidence === 'ambiguous';
  const bracket = unresolvedBracket(sourceTitle || '', context);
  if (rival || subtitleOnly || reviewed.titleEvidence === 'conflict') {
    result.decision = 'other';
    result.confident = false;
    result.titleEvidence = 'conflict';
    if (rival || subtitleOnly) result.doubts.unshift(rival ? 'another catalog title: ' + rival : 'requested title appears in a different title’s subtitle');
  } else {
    if (bracket && !row.listingTitle) {
      result.doubts.push('unverified title detail: ' + bracket);
      result.titleEvidence = 'ambiguous';
      result.confident = false;
    }
    // A specifically named series and position can independently establish the work.
    // A bare "Book 1" or a short/common title cannot replace a missing author.
    if (row.titleEvidence === 'title' && reviewed.namedPositionMatch && target.length >= 5
        && contains(text,target) && result.doubts.length === 1 && result.doubts[0] === 'author not named') {
      result.doubts = [];
      result.confident = true;
      result.why.push('title and numbered series identify this work');
    }
    if (row.kind === 'audio' && row.why?.includes('ISBN matches') && !contains(text,target)) {
      result.confident = false;
      result.doubts.push('work ISBN found, recording title unconfirmed');
    }
    result.decision = result.confident ? 'automatic' : 'review';
  }
  return result;
}

function recommend(rows) {
  const candidates = rows.filter(r => !r.otherLanguage && !r.fewSeeders && !r.previouslyTried && r.decision !== 'other');
  return candidates.find(r => r.confident) || candidates.find(r => ['title','corroborated','possible'].includes(r.titleEvidence)) || null;
}

module.exports = { interpret, evaluateRelease, recommend, compareReleases };
