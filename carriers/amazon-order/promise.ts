import { DateTime } from 'luxon';
import type { CarrierResult } from '../../core/result/index.js';
import { firstOccurrence } from '../../core/time/index.js';

/** The days Amazon's promise line names, as the result's estimate: its last day, and its first when it names two. */
export type AmazonPromiseWindow = Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'>;

// The furthest ahead a promise is read: a seller's parcel from abroad is promised some weeks out.
const MAX_DAYS_AHEAD = 120;
// The furthest back a delivery is read: a shared link stops working some weeks after it.
const MAX_DAYS_BACK = 120;
// The most a weekday and the date it names may stand apart ("Monday, 22 December", "lunes 22 de diciembre").
const BESIDE = 3;

const fold = (value: string) => value.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ');
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Scripts written without spaces between words, where a word's edge is not a letter's.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
const word = (phrase: string) => (UNSPACED.test(phrase) ? escape(phrase) : `(?<![\\p{L}\\d])${escape(phrase)}(?![\\p{L}])`);
const longestFirst = (names: readonly string[]) => [...names].sort((a, b) => b.length - a.length);

// How a date pattern writes its day, month and year.
type DateKind = 'dayRange' | 'monthRange' | 'dayMonth' | 'monthDay' | 'marked';

interface Words {
  readonly relative: RegExp | null;
  readonly relativeDays: ReadonlyMap<string, number>;
  readonly weekday: RegExp;
  readonly weekdays: ReadonlyMap<string, number>;
  readonly months: ReadonlyMap<string, number>;
  readonly dates: readonly { readonly kind: DateKind; readonly pattern: RegExp }[];
}

const LANGUAGES = new Map<string, Words | null>();

/**
 * How a language writes the days a promise names, from the engine's own calendar data (Intl), so no language is
 * written here: its words for yesterday, today, tomorrow and the day after, its weekdays, and its months, alone and
 * beside a day (Polish "grudnia"), in full and short ("sept."). Null for a language the engine does not know.
 */
function wordsOf(locale: string): Words | null {
  if (LANGUAGES.has(locale)) return LANGUAGES.get(locale)!;
  let words: Words | null;
  try {
    const relativeDays = new Map<string, number>();
    const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
    for (const days of [-2, -1, 0, 1, 2]) {
      const name = fold(relative.format(days, 'day'));
      // "In 2 days" is no word of its own.
      if (!/\d/.test(name) && !relativeDays.has(name)) relativeDays.set(name, days);
    }
    const weekdays = new Map<string, number>();
    const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' });
    // 4 January 2021 was a Monday, Luxon's weekday 1.
    for (let day = 0; day < 7; day++) weekdays.set(fold(weekday.format(Date.UTC(2021, 0, 4 + day))), day + 1);
    const months = new Map<string, number>();
    const forms: Intl.DateTimeFormatOptions[] = [{ month: 'long' }, { month: 'short' }, { day: 'numeric', month: 'long' }, { day: 'numeric', month: 'short' }];
    for (let month = 0; month < 12; month++) {
      for (const form of forms) {
        for (const part of new Intl.DateTimeFormat(locale, { ...form, timeZone: 'UTC' }).formatToParts(Date.UTC(2021, month, 15))) {
          const name = fold(part.value).trim().replace(/\.$/, '');
          if (part.type === 'month' && name.length >= 3 && !/\d/.test(name) && !months.has(name)) months.set(name, month + 1);
        }
      }
    }
    const month = `(${longestFirst([...months.keys()]).map(escape).join('|')})`;
    const day = String.raw`(?<!\d)(\d{1,2})(?:\.|er|º|°|st|nd|rd|th)?`;
    const year = String.raw`(?:,?\s*(?:de\s+)?(\d{4})(?!\d))?`;
    const dash = String.raw`\s*[-–—]\s*`;
    words = {
      relative: relativeDays.size ? new RegExp(longestFirst([...relativeDays.keys()]).map(word).join('|'), 'gu') : null,
      relativeDays,
      weekday: new RegExp(longestFirst([...weekdays.keys()]).map(word).join('|'), 'gu'),
      weekdays,
      months,
      // Languages whose months the engine names in numbers (Japanese 12月) have only the dates with marks.
      dates: [
        ...(months.size ? [
          // A range in one month: "22 - 24 December", "Dec 22-24".
          { kind: 'dayRange', pattern: new RegExp(`${day}${dash}${day}\\s*(?:de\\s+)?${month}\\.?(?![\\p{L}])${year}`, 'gu') },
          { kind: 'monthRange', pattern: new RegExp(`(?<![\\p{L}])${month}\\.?\\s*(\\d{1,2})${dash}(\\d{1,2})(?!\\d)${year}`, 'gu') },
          // One day: "4 September", "4 de septiembre", "22. Dezember", "December 23, 2026".
          { kind: 'dayMonth', pattern: new RegExp(`${day}\\s*(?:de\\s+|of\\s+)?${month}\\.?(?![\\p{L}])${year}`, 'gu') },
          { kind: 'monthDay', pattern: new RegExp(`(?<![\\p{L}])${month}\\.?\\s*(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)${year}`, 'gu') },
        ] as const : []),
        // Days in numbers with their marks: "12月23日", "12월 23일".
        { kind: 'marked', pattern: /(?:(\d{4})\s*[年년]\s*)?(\d{1,2})\s*[月월]\s*(\d{1,2})\s*[日일]?/gu },
      ],
    };
  } catch {
    words = null;
  }
  LANGUAGES.set(locale, words);
  return words;
}

/** The day `day` of `month` nearest the read day, in the year given or the one that puts it nearest. */
function nearest(today: DateTime, month: number, day: number, year?: number): DateTime | null {
  const years = year ? [year] : [today.year - 1, today.year, today.year + 1];
  const days = years.map((candidate) => firstOccurrence(DateTime.fromObject({ year: candidate, month, day }, { zone: today.zone })))
    .filter((candidate) => candidate.isValid && candidate.month === month && candidate.day === day);
  return days.sort((a, b) => Math.abs(a.diff(today).as('days')) - Math.abs(b.diff(today).as('days')))[0] ?? null;
}

interface Mark { readonly start: number; readonly end: number; readonly days: readonly (DateTime | null)[]; readonly weekday?: number }

/** The days the promise names, in the order it writes them, each with where it stands in the text. */
function marksOf(text: string, words: Words, today: DateTime): Mark[] {
  const marks: Mark[] = [];
  const free = (start: number, end: number) => !marks.some((mark) => start < mark.end && mark.start < end);
  const months = (name: string) => words.months.get(name)!;
  for (const { kind, pattern } of words.dates) {
    for (const match of text.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      if (!free(start, end)) continue;
      const year = (value: string | undefined) => (value ? Number(value) : undefined);
      let days: (DateTime | null)[];
      if (kind === 'dayRange') {
        const to = nearest(today, months(match[3]!), Number(match[2]), year(match[4]));
        const first = Number(match[1]);
        // A first day after the last is in the month before: "30 - 2 January".
        const from = to && (first <= to.day ? to : to.minus({ months: 1 })).set({ day: first });
        days = [from?.day === first ? from : null, to];
      } else if (kind === 'monthRange') {
        const to = nearest(today, months(match[1]!), Number(match[3]), year(match[4]));
        const first = Number(match[2]);
        days = [to && first <= to.day ? to.set({ day: first }) : null, to];
      } else if (kind === 'dayMonth') days = [nearest(today, months(match[2]!), Number(match[1]), year(match[3]))];
      else if (kind === 'monthDay') days = [nearest(today, months(match[1]!), Number(match[2]), year(match[3]))];
      else days = [nearest(today, Number(match[2]), Number(match[3]), year(match[1]))];
      marks.push({ start, end, days });
    }
  }
  for (const match of words.relative ? text.matchAll(words.relative) : []) {
    const start = match.index;
    if (free(start, start + match[0].length)) marks.push({ start, end: start + match[0].length, days: [today.plus({ days: words.relativeDays.get(match[0])! })] });
  }
  for (const match of text.matchAll(words.weekday)) {
    const start = match.index;
    if (free(start, start + match[0].length)) marks.push({ start, end: start + match[0].length, days: [], weekday: words.weekdays.get(match[0])! });
  }
  return marks.sort((a, b) => a.start - b.start);
}

/** Whether a date stands beside a weekday, and is that weekday's. */
function datedWeekday(mark: Mark, marks: readonly Mark[]): { dated: boolean; agrees: boolean } {
  const date = marks.find((other) => other.weekday === undefined && other.days.length === 1
    && (Math.abs(other.start - mark.end) <= BESIDE || Math.abs(mark.start - other.end) <= BESIDE));
  return { dated: !!date, agrees: date?.days[0]?.weekday === mark.weekday };
}

/**
 * The days Amazon's promise line ("Arriving tomorrow", "Llega el lunes", "Arriving 4 September - 9 September") names,
 * counted from the read's day on the page's clock, in the page's language. A day and month without a year is the one
 * nearest the read; a weekday is the next one to come; a weekday beside a date must be that date's. Null when the
 * line names no day in that language (`found` false), and when what it names is unclear, already past or too far
 * ahead (`found` true): a wrong day is worse than none. A window under way keeps its first day.
 */
export function amazonPromiseDays(line: string, locale: string, zone: string, readAt: number): { found: boolean; window: AmazonPromiseWindow | null } {
  const words = wordsOf(locale);
  const today = DateTime.fromMillis(readAt, { zone }).startOf('day');
  if (!words || !today.isValid) return { found: false, window: null };
  const marks = marksOf(fold(line), words, today);
  if (!marks.length) return { found: false, window: null };
  const days: DateTime[] = [];
  for (const mark of marks) {
    if (mark.weekday === undefined) {
      if (mark.days.some((day) => !day)) return { found: true, window: null };
      days.push(...(mark.days as DateTime[]));
      continue;
    }
    // A weekday beside a date names that date.
    const { dated, agrees } = datedWeekday(mark, marks);
    if (dated && !agrees) return { found: true, window: null };
    if (dated) continue;
    // A weekday is the next one to come; today's own would have been "today".
    const ahead = (mark.weekday - today.weekday + 7) % 7;
    if (!ahead) return { found: true, window: null };
    days.push(today.plus({ days: ahead }));
  }
  // Days written out of order, as weekdays across a weekend, are unclear.
  if (days.some((day, index) => index > 0 && day < days[index - 1]!)) return { found: true, window: null };
  const distinct = [...new Set(days.map((day) => day.toISODate()!))].sort();
  const [first, last] = [distinct[0], distinct.at(-1)];
  // A window under way keeps its first day; one that has ended is past.
  const ended = !last || last < today.toISODate() || last > today.plus({ days: MAX_DAYS_AHEAD }).toISODate();
  if (!first || !last || distinct.length > 2 || ended) return { found: true, window: null };
  return { found: true, window: { expected_delivery: last, ...(first < last ? { expected_delivery_from: first } : {}) } };
}

/**
 * The one day Amazon's line gives a delivery ("Delivered today", "Zugestellt: 9. Dezember"), read as a promise's days
 * are: a day and month without a year is the one nearest the read, so "28 December" read in January is last year's.
 * Null when the line names no day in that language (`found` false), and when what it names is unclear (several days, a
 * weekday that disagrees with its date or stands alone), still to come or too far back (`found` true).
 */
export function amazonDeliveryDay(line: string, locale: string, zone: string, readAt: number): { found: boolean; day: string | null } {
  const words = wordsOf(locale);
  const today = DateTime.fromMillis(readAt, { zone }).startOf('day');
  const marks = words && today.isValid ? marksOf(fold(line), words, today) : [];
  if (!marks.length) return { found: false, day: null };
  const days = new Set<string | null>();
  for (const mark of marks) {
    if (mark.weekday === undefined) for (const day of mark.days) days.add(day?.toISODate() ?? null);
    else if (!datedWeekday(mark, marks).agrees) days.add(null);
  }
  const [day] = days;
  const read = days.size === 1 && day && day <= today.toISODate()! && day >= today.minus({ days: MAX_DAYS_BACK }).toISODate()!;
  return { found: true, day: read ? day : null };
}
