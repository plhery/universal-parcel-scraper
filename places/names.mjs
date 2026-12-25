// Place-name keys shared by the gazetteer generator and the server lookup, so
// both sides spell every name the same way. Plain JavaScript on purpose: the
// generator runs in Node without a TypeScript build.

const letters = { ß: 'ss', æ: 'ae', Æ: 'ae', ø: 'o', Ø: 'o', œ: 'oe', Œ: 'oe', ł: 'l', Ł: 'l', đ: 'd', Đ: 'd', ı: 'i', þ: 'th', ð: 'd' };
// German, Swedish, Danish and Norwegian letters as carriers without them write them: "KOELN", "Koege", "Aalesund".
const spelledOut = { ä: 'ae', ö: 'oe', ü: 'ue', ø: 'oe', å: 'aa', Ä: 'ae', Ö: 'oe', Ü: 'ue', Ø: 'oe', Å: 'aa' };
// Halves that only point within a town ("Neustadt/Süd"), not a name of their own.
const directions = new Set(['nord', 'sud', 'ost', 'west', 'north', 'south', 'east', 'mitte', 'zentrum', 'centre', 'center']);

/**
 * Lower case, no accents, words separated by single spaces:
 * "Zürich" and "ZURICH" both become "zurich", "St. Gallen" becomes "st gallen".
 * Chinese, Japanese, Korean, Cyrillic, Greek and Thai script stays as written: "深圳",
 * "тюмень", "αθηνα", "เชียงใหม่", Thai with its vowel and tone marks.
 * @param {string} name
 * @returns {string}
 */
export function nameKey(name) {
  return name
    .replace(/[ßæÆøØœŒłŁđĐıþð]/g, (letter) => letters[/** @type {keyof typeof letters} */ (letter)])
    .normalize('NFD')
    // Kana voicing marks and Thai vowels and tone marks are part of the word, not accents.
    .replace(/(?![\u3099\u309a\u0e00-\u0e7f])\p{Mn}/gu, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^a-z0-9\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Thai}]+/gu, ' ')
    .trim();
}

/**
 * Every key a name answers to, including the transliteration carriers
 * print without its letters ("ZUERICH", "KOELN", "Koege") and each half of a bilingual name
 * ("Biel/Bienne"). A half of three Latin letters or fewer, or a direction, is
 * no name.
 * @param {string} name
 * @returns {string[]}
 */
export function nameKeys(name) {
  const keys = new Set([nameKey(name), nameKey(name.replace(/[äöüøåÄÖÜØÅ]/g, (letter) => spelledOut[/** @type {keyof typeof spelledOut} */ (letter)]))]);
  if (name.includes('/')) {
    for (const part of name.split('/').map(nameKey)) {
      if ((part.length > 3 || /[^a-z0-9 ]/.test(part)) && !directions.has(part)) keys.add(part);
    }
  }
  keys.delete('');
  return [...keys];
}
