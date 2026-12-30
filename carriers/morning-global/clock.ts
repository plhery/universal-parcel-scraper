import { DateTime } from 'luxon';
import { countryTimeZone, firstOccurrence } from '../../core/time/index.js';

// A scan's location: the country code and the offset of the scan's clock, as "CA (UTC-4)", in quarters of an hour with a
// decimal, as "LK (UTC+5.5)".
const PLACE = /^([A-Z]{2})\s*\(UTC(?:([+-])(\d{1,2})(?::?(\d{2})|(\.(?:5|25|75)))?)?\)$/;

/** A place as Morning Global writes it: the country code and the offset of the scan's clock, in minutes. */
export interface MorningGlobalPlace {
  code: string;
  minutes: number;
}

/** The code and offset of a location written as Morning Global writes them, "CA (UTC-4)"; anything else is not one. */
export function morningGlobalPlace(label: string): MorningGlobalPlace | null {
  const place = PLACE.exec(label.trim());
  return place ? { code: place[1]!, minutes: (place[2] === '-' ? -1 : 1) * (Number(place[3] ?? 0) * 60 + Number(place[4] ?? 0) + Number(place[5] ?? 0) * 60) } : null;
}

/** Whether the offset is one a clock can have, from UTC-12 to UTC+14. */
export const possibleOffset = (minutes: number): boolean => minutes >= -12 * 60 && minutes <= 14 * 60;

/**
 * The offset the place states for the scan at `local`, an offset-less wall clock, as "+02:00". None when no clock
 * has it, or when the country keeps one zone whose clock had another offset then: that scan keeps its wall clock.
 * Universal providers that copy Morning Global's scans keep its places, so they read them the same way.
 */
export function morningGlobalOffset(place: MorningGlobalPlace, local: string): string | null {
  if (!possibleOffset(place.minutes)) return null;
  const zone = countryTimeZone(place.code);
  if (zone && firstOccurrence(DateTime.fromISO(local, { zone })).offset !== place.minutes) return null;
  const minutes = Math.abs(place.minutes);
  return `${place.minutes < 0 ? '-' : '+'}${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}
