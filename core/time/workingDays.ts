/**
 * The next days a courier delivers on, for a scan that promises "the next working day" and names none.
 */
import { DateTime } from 'luxon';

interface Holidays {
  /** The holidays on a fixed date, "MM-dd". */
  fixed: ReadonlySet<string>;
  /** The holidays that move with Easter, in days after Easter Sunday. */
  easter: readonly number[];
}

/**
 * The public holidays a whole country keeps. A region's or a town's own are not known, so they count as working days: a
 * Corpus Christi in Bavaria, a patron saint's day in Milan.
 */
const HOLIDAYS = {
  DE: { fixed: new Set(['01-01', '05-01', '10-03', '12-25', '12-26']), easter: [-2, 1, 39, 50] },
  FR: { fixed: new Set(['01-01', '05-01', '05-08', '07-14', '08-15', '11-01', '11-11', '12-25']), easter: [1, 39, 50] },
  IT: { fixed: new Set(['01-01', '01-06', '04-25', '05-01', '06-02', '08-15', '11-01', '12-08', '12-25', '12-26']), easter: [1] },
} satisfies Readonly<Record<string, Holidays>>;

/** The two days off nearly everywhere, for a courier whose country is not one of those above. */
const ANYWHERE: Holidays = { fixed: new Set(['01-01', '12-25']), easter: [] };

/** Easter Sunday of a year of the Gregorian calendar, by the anonymous algorithm. */
function easterSunday(year: number): DateTime {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return DateTime.utc(year, month, ((h + l - 7 * m + 114) % 31) + 1);
}

/**
 * The `count`-th working day after `day` ("2026-05-20"), without the holidays of `country`: Monday to Friday, and
 * Saturday where the courier `saturdays` too. A country without a list here keeps Christmas Day and New Year's Day.
 */
export function workingDayAfter(day: string, country: string | null, { count = 1, saturdays = false } = {}): string {
  const { fixed, easter }: Holidays = country && Object.hasOwn(HOLIDAYS, country) ? HOLIDAYS[country as keyof typeof HOLIDAYS] : ANYWHERE;
  let date = DateTime.fromISO(day, { zone: 'utc' });
  for (let left = count; left > 0;) {
    date = date.plus({ days: 1 });
    if (date.weekday === 7 || (date.weekday === 6 && !saturdays) || fixed.has(date.toFormat('MM-dd'))) continue;
    if (easter.includes(date.diff(easterSunday(date.year), 'days').days)) continue;
    left -= 1;
  }
  return date.toISODate()!;
}
