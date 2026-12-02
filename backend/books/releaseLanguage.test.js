'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { languagesNamed, judgeLanguage, wantedLanguage, reportedCode, languageName } = require('./releaseLanguage');

const book = { title: 'Leviathan Wakes', authors: ['James S. A. Corey'], series: ['The Expanse'], isbns: [] };
const named = (title, b = book, reported) => languagesNamed(title, b, reported).codes.sort();

test('a release names its language by word, by a code in brackets or capitals, or through its indexer', () => {
  assert.deepEqual(named('James S A Corey - Leviathan Wakes (Spanish) EPUB'), ['es']);
  assert.deepEqual(named('Leviathan Wakes James S A Corey Español epub'), ['es']);
  assert.deepEqual(named('Corey, James S. A. - Leviathan Wakes [SPA / EPUB]'), ['es']);
  assert.deepEqual(named('Leviathan.Wakes.James.S.A.Corey.GER.Retail.EPUB-GRP'), ['de']);
  assert.deepEqual(named('Leviathan Wakes - James S. A. Corey [ES]'), ['es']);
  assert.deepEqual(named('Leviathan Wakes James S A Corey epub', book, [{ id: 3, name: 'Spanish' }]), ['es']);
  assert.deepEqual(named('Leviathan Wakes James S A Corey epub', book, 'fre'), ['fr']);
  assert.deepEqual(named('Leviathan Wakes James S A Corey English Spanish epub'), ['en', 'es']);
  assert.equal(languagesNamed('Leviathan Wakes James S A Corey MULTI epub', book).many, true);
  // Nothing named: plain names, lower-case look-alikes, and all-capital names say nothing by a short code.
  assert.deepEqual(named('Leviathan Wakes James S A Corey retail epub'), []);
  assert.deepEqual(named('Leviathan Wakes by James S A Corey spa day edition'), []);
  assert.deepEqual(named('LEVIATHAN WAKES JAMES S A COREY DAN EPUB'), []);
  assert.deepEqual(named('Leviathan Wakes (It) James S A Corey'), []);
});

test('a language word in the book\'s own title, series or author says nothing about the release', () => {
  const patient = { title: 'The English Patient', authors: ['Michael Ondaatje'], isbns: [] };
  assert.deepEqual(named('Michael Ondaatje - The English Patient epub', patient), []);
  assert.deepEqual(named('Michael Ondaatje - The English Patient [German] epub', patient), ['de']);
  assert.deepEqual(named('The German Girl - Armando Lucas Correa', { title: 'The German Girl', authors: ['Armando Lucas Correa'] }), []);
  assert.deepEqual(named('French Lessons 1 - Ellen French', { title: 'Lessons', series: ['French Lessons'], authors: ['Ellen French'] }), []);
});

test('a release in another language than the one wanted is never picked on its own; an unnamed one passes only for English', () => {
  const rel = title => ({ id: title, title, confident: true, score: 1100, doubts: [], why: ['title and author match'] });
  const spanish = judgeLanguage(rel('James S A Corey - Leviathan Wakes (Spanish) EPUB'), book, 'en');
  assert.deepEqual([spanish.confident, spanish.score, spanish.language, spanish.otherLanguage, spanish.doubts], [false, 100, 'es', true, ['in Spanish, not English']]);
  const plain = judgeLanguage(rel('James S A Corey - Leviathan Wakes EPUB'), book, 'en');
  assert.deepEqual([plain.confident, plain.language, plain.doubts], [true, null, []]);
  const english = judgeLanguage(rel('James S A Corey - Leviathan Wakes English EPUB'), book, 'en');
  assert.deepEqual([english.confident, english.language, english.why], [true, 'en', ['title and author match', 'English']]);
  // Spanish wanted: the Spanish release is good, the English one is not, the unnamed one waits for a person.
  assert.equal(judgeLanguage(rel('James S A Corey - Leviathan Wakes (Spanish) EPUB'), book, 'es').confident, true);
  assert.deepEqual(judgeLanguage(rel('James S A Corey - Leviathan Wakes English EPUB'), book, 'es').doubts, ['in English, not Spanish']);
  assert.deepEqual(judgeLanguage(rel('James S A Corey - Leviathan Wakes EPUB'), book, 'es').doubts, ['language not named (Spanish wanted)']);
  // Both languages named: fine for either. Several, none named: a person decides.
  assert.equal(judgeLanguage(rel('Leviathan Wakes James S A Corey English Spanish EPUB'), book, 'en').confident, true);
  assert.deepEqual(judgeLanguage(rel('Leviathan Wakes James S A Corey MULTI EPUB'), book, 'en').doubts, ['several languages, English not named']);
  // Any language: marked, never held back. The release passed in is not changed.
  const before = rel('James S A Corey - Leviathan Wakes (Spanish) EPUB');
  const any = judgeLanguage(before, book, 'any');
  assert.deepEqual([any.confident, any.language, any.languageName, any.doubts], [true, 'es', 'Spanish', []]);
  assert.deepEqual(before.doubts, []);
  // A release with no score or doubts of its own (another source's shape) is handled too.
  assert.equal(judgeLanguage({ id: 'x', title: 'Leviathan Wakes', language: 'spa', confident: true }, book, 'en').confident, false);
});

test('wanted languages and reported codes', () => {
  assert.deepEqual(['EN', ' es ', 'any', 'xx', '', null].map(wantedLanguage), ['en', 'es', 'any', null, null, null]);
  assert.deepEqual(['es', 'es-MX', 'SPA', 'Spanish', { name: 'German' }, 'und', ''].map(reportedCode), ['es', 'es', 'es', 'es', 'de', null, null]);
  assert.equal(languageName('es'), 'Spanish');
});
