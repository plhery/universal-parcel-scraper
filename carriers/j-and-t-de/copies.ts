import { DateTime } from 'luxon';
import type { CarrierEvent } from '../../core/result/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';

/**
 * J&T Express Germany's rows in German, as the trackers of lines into Germany copy them once it is their
 * destination courier: its scans opening with the district in 【】, its round, its delivery, its record of the order's
 * data, a missed round at a depot named by its code with the reason in English ("【Sampletown】[C.BAW000] [address not
 * found]"), and a parcel back at a depot or hub, or sent back from it.
 */
const COPIED_ROW = /^【[^】]*】.*\b(?:Sendung|Paket)\b|^【[^】]*】\s*\[[A-Z]\.[A-Z]{3}\d{3}\]\s*\[|^Ihre Sendung ist zu ?\[[^\]]*\] ?zurückgekehrt\b|^Die Rücksendung wurde bei 【|^Die Sendung von 【[^】]*】 in 【[^】]*】 ist unterwegs zur Zustellung\b|^Ihr Paket wurde erfolgreich zugestellt\b|^Die Auftragsdaten für diese Sendung wurden elektronisch an J&T Express übermittelt\b/u;

/** Whether a row a line's tracker shows is J&T Express Germany's, copied in German. */
export const isJAndTGermanyCopy = (description: string): boolean => COPIED_ROW.test(description);

/**
 * The offset of those copies' wall clocks: an hour behind UTC, which gives the instant J&T Express Germany's
 * own tracker gives the same scan, to the second. Read on Berlin's clock, they would come two hours early.
 */
export const J_AND_T_GERMANY_COPY_OFFSET = '-01:00';

/**
 * A copy's time: its wall clock at the offset it states, or at the copies' offset, which gives the instant, shown on
 * Berlin's clock. Neither that wall clock nor that offset is Germany's; J&T Express Germany's sites are in Germany,
 * so its scans show their sites' clock at the instant its own tracker gives. Undefined for a clock it cannot read.
 */
export function jAndTGermanyCopyTime(local: string, offset: string = J_AND_T_GERMANY_COPY_OFFSET): string | undefined {
  const stated = explicitOffsetTime(`${local}${offset}`);
  return stated ? DateTime.fromISO(stated.iso, { setZone: true }).setZone('Europe/Berlin').toISO({ suppressMilliseconds: true }) ?? undefined : undefined;
}

/**
 * A scan a line's tracker gives as a wall clock without an offset: when it is J&T Express Germany's row copied in
 * German, its instant at the copies' offset, shown on Berlin's clock, in place of the wall clock.
 */
export const jAndTGermanyCopyClock = (event: CarrierEvent): CarrierEvent =>
  (isJAndTGermanyCopy(event.description ?? '') ? onJAndTGermanyCopyClock(event) : event);

/** A scan known to be one of those copies, whatever its words, as `jAndTGermanyCopyClock` dates one. */
export function onJAndTGermanyCopyClock(event: CarrierEvent): CarrierEvent {
  const time = event.local_time ? jAndTGermanyCopyTime(event.local_time) : undefined;
  if (!time) return event;
  const dated: CarrierEvent = { time, ...event };
  delete dated.local_time;
  return dated;
}

// The neighbour who took a delivered parcel, whom J&T Express Germany's delivered row names in 【】.
const NEIGHBOUR = /\s*Der Name des Nachbarn ist\s*【[^】]*(?:】|$)\s*\.?/gu;

/** A row's wording without the name of the neighbour who took the parcel, as J&T Express Germany's German row gives it. */
export const withoutJAndTGermanyNeighbour = (wording: string): string => wording.replace(NEIGHBOUR, ' ').replace(/\s+/g, ' ').trim();

/** A delivering depot's code, as the copies give it for the row's place: "C.BAW000". */
export const J_AND_T_GERMANY_DEPOT = /^C\.[A-Z]{3}\d{3}$/i;
// The district a copy names with its depot: before the sentence, which then names the site in it first ("【Example, Stadt】Die
// Sendung ist bei【C.BAW000】 angekommen."), or after it on the round ("Die Sendung von 【C.BAW000】 in 【Example, Stadt】 …").
const DISTRICT_FIRST = /^【([^】]+)】[^【[]*[【[](C\.[A-Z]{3}\d{3})[】\]]/iu;
const DISTRICT_AFTER = /【(C\.[A-Z]{3}\d{3})】 in 【([^】]+)】/iu;

/** The town or district of each delivering depot a parcel's copies name, by the depot's code. */
export function jAndTGermanyDepotTowns(wordings: readonly string[]): Map<string, string> {
  const towns = new Map<string, string>();
  for (const wording of wordings) {
    const [, before, site] = DISTRICT_FIRST.exec(wording) ?? [];
    const [, depot, after] = DISTRICT_AFTER.exec(wording) ?? [];
    const code = (site ?? depot)?.toUpperCase();
    // "Example, Stadt" is the town that is a district of its own.
    const district = (before ?? after)?.replace(/,\s*(?:Stadt|Landkreis|Kreis)$/iu, '').trim();
    if (code && district) towns.set(code, `${district}, DE`);
  }
  return towns;
}
