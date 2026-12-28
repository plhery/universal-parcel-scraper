import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

interface Entry { wording?: string; language?: string; template?: string }

// `mul` is for a wording in several languages.
const LANGUAGES = new Set(['ar', 'az', 'bg', 'bn', 'bs', 'ca', 'cs', 'da', 'de', 'el', 'en', 'es', 'fa', 'fi', 'fo', 'fr', 'he', 'hi', 'hr',
  'hu', 'id', 'is', 'it', 'ja', 'ko', 'lo', 'lt', 'mk', 'mn', 'mul', 'my', 'nb', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sq', 'sr', 'sv',
  'th', 'tr', 'uk', 'uz', 'vi', 'zh', 'zh-Hant']);
// The letters of each language not written in Latin ones. Serbian, Bosnian and Uzbek are written in both.
const LETTERS: Readonly<Record<string, RegExp>> = {
  ar: /\p{Script=Arabic}/u, bg: /\p{Script=Cyrillic}/u, bn: /\p{Script=Bengali}/u, bs: /[\p{Script=Latin}\p{Script=Cyrillic}]/u,
  el: /\p{Script=Greek}/u, fa: /\p{Script=Arabic}/u, he: /\p{Script=Hebrew}/u, hi: /\p{Script=Devanagari}/u,
  ja: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u, ko: /\p{Script=Hangul}/u, lo: /\p{Script=Lao}/u, mk: /\p{Script=Cyrillic}/u,
  mn: /\p{Script=Cyrillic}/u, mul: /\p{L}/u, my: /\p{Script=Myanmar}/u, ru: /\p{Script=Cyrillic}/u, sr: /[\p{Script=Latin}\p{Script=Cyrillic}]/u,
  th: /\p{Script=Thai}/u, uk: /\p{Script=Cyrillic}/u, uz: /[\p{Script=Latin}\p{Script=Cyrillic}]/u, zh: /\p{Script=Han}/u, 'zh-Hant': /\p{Script=Han}/u,
};
// Its page writes Macedonian for a font that shows Latin letters and signs as Cyrillic ("Ispora~ana").
const OWN_FONT = new Set(['carriers/posta-north-macedonia']);

const root = new URL('../../', import.meta.url);
const lists = ['carriers', 'providers'].flatMap((folder) => readdirSync(new URL(`${folder}/`, root)).map((id) => `${folder}/${id}`))
  .map((path) => ({ path, file: new URL(`${path}/statuses.json`, root) })).filter(({ file }) => existsSync(file))
  .map(({ path, file }) => ({ path, entries: (JSON.parse(readFileSync(file, 'utf8')) as { entries?: Entry[] }).entries ?? [] }));

/** Readers of the tag's language see the carrier's own words, and the others the template's text: a wrong tag shows the first words they can't read. */
it('tags every wording with a known language, and one with a template with a language written in its letters', () => {
  expect(lists.length).toBeGreaterThan(1000);
  const wrong = lists.flatMap(({ path, entries }) => entries.filter(({ wording, language, template }) => language !== undefined
    && (!LANGUAGES.has(language) || (template && wording && /\p{L}/u.test(wording) && !OWN_FONT.has(path)
      && !(LETTERS[language] ?? /\p{Script=Latin}/u).test(wording)))).map(({ wording, language }) => `${path}: ${language} "${wording}"`));
  expect(wrong).toEqual([]);
});
