/**
 * A calendar day read without the date library, which detection would
 * otherwise bring into every browser that recognizes a number.
 */

/** A local calendar day as `YYYY-MM-DD`, validated; never a timestamp. */
export function calendarDay(year: number, month: number, day: number): string | null {
  if (![year, month, day].every(Number.isInteger)) return null;
  // Date.UTC reads a year below 100 as one of the last century; the setter takes it as it is.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().replace(/T.*$/, '');
}
