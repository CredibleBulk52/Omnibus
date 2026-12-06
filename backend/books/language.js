'use strict';
// ─── Books: is a title in another language? (2026-11-30) ───
// Hardcover keeps translations as books and series of their own ("Pán prstenů", "Il Signore degli Anelli", "O Senhor dos
// Anéis" under J.R.R. Tolkien) and gives no language for a book or series. A short title says enough most of the time:
// more of another language's little words ("il", "degli", "dos", "der", "om") than English ones, or letters English
// does not use with no English word beside them. Names keep their accents ("Beren and Lúthien", "The Fall of Númenor":
// the English words decide); a title the rule cannot read ("Hobit", "Dune") counts as English.
const ENGLISH = new Set(('the of and a an in to for with at on by from or my your our his her their its it is are was be not no all ' +
  'into over under out up down after before between about this that what how why who when where you we he she they me i as do ' +
  'one two man men woman night day time death life love dead die old house dark black red blood star stars ' +   // "die": "Die Trying" is English; German needs a second word
 
  'book books series novels novel trilogy saga tales tale chronicles story stories lord rings king queen war world last first new').split(' '));
const FOREIGN = new Set((
  'il lo la le les l gli degli della delle dei del dello nel nella una uno un une des du au aux et est di dans avec ' +   // Italian, French
  'el los las y con por para sobre nunca ' +                                                               // Spanish
  'o os da das dos em na nos nas um uma não ' +                                                            // Portuguese
  'der die und den dem ein eine einer im vom zum zur mit von auf nicht für über ohne ' +                   // German
  'de het een van voor en op ' +                                                                           // Dutch
  'om och ett för på af og av ' +                                                                          // Swedish, Danish, Norwegian
  'pán w z se je ze od').split(' '));                                                                      // Czech, Polish
const NOT_ENGLISH_LETTERS = /[àâãäåæçèêëìîïñòôõöøùûüýÿčďěňřšťůžąćęłńśźżőűşğıđ]/i;   // é, á, í, ó, ú alone turn up in English names
// Letters of Polish, Czech, Hungarian, Turkish and their neighbours: not in the names English titles carry (Zoë, Brontë,
// Señor), so one word is enough ("Nieskończoność", the Polish Infinity, listed as a series' book one: user, 2026-12-02).
const NEVER_ENGLISH_LETTERS = /[čďěňřšťůžąćęłńśźżőűşğıđ]/i;

const words = text => String(text || '').normalize('NFC').toLowerCase().split(/[^\p{L}']+/u).filter(Boolean);
// → true when the text reads as another language than English.
function looksForeign(text) {
  // A volume numeral at the end is no English word ("Señores De Roma I", 2026-12-06).
  const w = words(text).filter((x, i, all) => !(i === all.length - 1 && all.length > 1 && /^[ivxlc]+$/.test(x)));
  if (!w.length) return false;
  if (!/^[\p{Script=Latin}\p{N}\p{P}\p{S}\p{Zs}]+$/u.test(String(text))) return true;
  const english = w.filter(x => ENGLISH.has(x)).length, foreign = w.filter(x => FOREIGN.has(x)).length;
  if (foreign > english) return true;
  if (english) return false;
  return NEVER_ENGLISH_LETTERS.test(String(text)) || (NOT_ENGLISH_LETTERS.test(String(text)) && w.length >= 2);
}
module.exports = { looksForeign };
