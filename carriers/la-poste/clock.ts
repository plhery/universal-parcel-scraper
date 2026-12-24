import { DateTime } from 'luxon';
import { countryTimeZone, explicitOffsetTime, isoTime, mislabeledLocalTime } from '../../core/time/index.js';

/** France, Monaco, whose post La Poste runs, and the overseas places where La Poste scans items itself. */
export const LA_POSTE_COUNTRIES: ReadonlySet<string> = new Set(['FR', 'MC', 'GP', 'MQ', 'GF', 'RE', 'YT', 'PM', 'BL', 'MF']);

/** An international tracked letter La Poste sends abroad: `L`, a letter, nine digits and `FR`. */
export const EXPORTED_LETTER = /^L[A-Z]\d{9}FR$/;

/** Imported tracked mail, as La Poste names the product. */
export const IMPORT = 'lettre et ppi import suivi';

/**
 * The wall clock a partner post's scan abroad shows under La Poste's label:
 * Colissimo gives it Paris's offset, and tracked mail, imported or an
 * international tracked letter sent from France, reads it as UTC and shows it on
 * Paris's clock (a Dutch scan of such a letter reached the feed before the
 * instant it was labelled). Null for other products, whose partner scans have
 * not been compared with the partner's own.
 */
export function partnerWall(raw: string, product: string, exportedLetter: boolean): string | null {
  const labelled = DateTime.fromISO(raw, { setZone: true });
  const shown = product === 'colissimo' ? labelled
    : product === IMPORT || (exportedLetter && product !== 'chronopost') ? labelled.toUTC() : null;
  return shown?.toISO({ includeOffset: false, suppressMilliseconds: true }) ?? null;
}

/**
 * A partner post's scan abroad, read in the country's zone, or kept as a wall
 * clock when the country has several. Null at home, where an imported item's
 * arrival and transit keep the instant the relaying post shows to the minute,
 * and where `partnerWall` gives none.
 */
export function partnerClock(raw: string, country: string, product: string, exportedLetter: boolean): { time: string; local_time?: string } | null {
  if (!country || LA_POSTE_COUNTRIES.has(country) || !explicitOffsetTime(raw)) return null;
  const wall = partnerWall(raw, product, exportedLetter);
  if (!wall) return null;
  const zone = countryTimeZone(country);
  const placed = zone ? isoTime(wall, zone) : null;
  return placed ? { time: placed.iso } : { time: '', local_time: wall };
}

/**
 * The product a postal number names, for a provider's copy of La Poste's feed that leaves it out: a tracked letter
 * (the L series) or a Colissimo parcel (the C series). Empty for any other number.
 */
export function numberProduct(number: string): string {
  return /^L[A-Z]\d{9}[A-Z]{2}$/.test(number) ? IMPORT : /^C[A-Z]\d{9}[A-Z]{2}$/.test(number) ? 'colissimo' : '';
}

/**
 * The clock of a scan abroad or overseas in a copy that turns La Poste's instant into the wall clock of the country it
 * names and labels it UTC, as ParcelsApp does: a deposit in China at 10:13 there, which La Poste shows as 10:13 UTC on a
 * tracked letter, comes as 18:13. The digits go back to that instant, then to the partner post's wall clock
 * (`partnerWall`), as the wall time to read in `zone`. La Poste's own scan overseas keeps its instant, on that place's
 * clock. A country of several clocks leaves the digits as they are, with no zone: which clock the copy took is unknown.
 */
export function copiedAbroadClock(digits: unknown, country: string, number: string): { zone: string | null; wall: string } | null {
  const zone = countryTimeZone(country);
  const shown = mislabeledLocalTime(digits, zone ?? 'UTC');
  if (!shown) return null;
  const labelled = DateTime.fromMillis(shown.timestamp, { zone: 'Europe/Paris' });
  const partner = zone && !LA_POSTE_COUNTRIES.has(country) ? partnerWall(labelled.toISO()!, numberProduct(number), false) : null;
  return { zone, wall: partner ?? labelled.setZone(zone ?? 'UTC').toISO({ includeOffset: false, suppressMilliseconds: true })! };
}
