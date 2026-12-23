import { countryCode } from '../../core/time/index.js';

/**
 * The Korean leg of an international item. One posted in Korea, its number ending in KR: its scans until the last one
 * that takes it out of Korea, before any scan of the post that delivers it, and all of them when Korea Post delivers
 * it itself. One posted abroad: its scans from its arrival at Korea's office of exchange on, until those that take it
 * out of Korea again. Korea Post dates them on
 * Korea's one clock, and the adapter reads them so rather than by their places: some Korean offices share a name with
 * a town abroad, and some are written as codes ("KG.", "GH." or "CN." and the office) whose letters a reader would
 * take for a country.
 * Ship24 and 17TRACK relay the same rows with the same wordings, newest first.
 */

/** The scans that take an international item out of Korea. */
const DEPARTURES = new Set(['Handed over to a transport company', 'Received by Air carriers', 'Departure from the Airport']);
/** The scans of the post that delivers it. */
const ABROAD = new Set(['Arrival at Destination Airport', 'Delivered to Destination Post', 'Arrival at inward office of exchange',
  'Ready for customs clearance', 'Unsuccessful delivery', 'Delivery complete']);

/** The scan with which an item from abroad enters Korea. */
const ENTRY = 'Arrival at inward office of exchange';
/** The morning's scan of the office that delivers in Korea. A post abroad relays none like it. */
const KOREAN_ROUND = 'Delivery preparation';

export const KOREA_ZONE = 'Asia/Seoul';

/** For each scan of a history given newest first, whether Korea Post dates it on Korea's clock. */
export function koreanLeg(descriptions: readonly string[], number: string): boolean[] {
  // A failed delivery goes on with its reason in brackets.
  const statuses = descriptions.map((description) => description.trim().replace(/\s*\(.*$/, ''));
  if (!number.trim().toUpperCase().endsWith('KR')) {
    const entry = statuses.lastIndexOf(ENTRY);
    // One that leaves Korea again, sent back or on, is off Korea's clock after the scans that take it out.
    let exit = entry;
    while (exit > 0 && !DEPARTURES.has(statuses[exit - 1]!)) exit -= 1;
    while (exit > 0 && DEPARTURES.has(statuses[exit - 1]!)) exit -= 1;
    return statuses.map((_, index) => index <= entry && index >= exit);
  }
  if (statuses.includes(KOREAN_ROUND) && !statuses.some((status) => DEPARTURES.has(status) || status === ENTRY)) return statuses.map(() => true);
  let end = statuses.length;
  while (end > 0 && !ABROAD.has(statuses[end - 1]!)) end -= 1;
  let leg = end;
  while (leg < statuses.length && !DEPARTURES.has(statuses[leg]!)) leg += 1;
  if (leg === statuses.length) leg = end;
  return statuses.map((_, index) => index >= leg);
}

/** The clock of each scan of Korea Post's history, newest first: Korea's on its Korean leg, else none. */
export const koreanLegZones = (descriptions: readonly string[], number: string): (string | null)[] =>
  koreanLeg(descriptions, number).map((korean) => (korean ? KOREA_ZONE : null));

/** A UPU office of exchange's code ("USJECS"): its country's two letters, then its town and its kind. */
const OFFICE_CODE = /^([A-Z]{2})[A-Z]{3}[A-Z0-9]$/;

/** The country an office of exchange's code names, where the scan's place is one. */
export function officeCountry(location: string): string | null {
  const code = OFFICE_CODE.exec(location.trim())?.[1];
  return code ? countryCode(code) : null;
}

/**
 * A Korean office as its place: one written as its province's code, a dot and its town ("KG.EXAMPLE6", in Gyeonggi) by the
 * town and Korea, as the code's letters are also a country's (Kyrgyzstan's). Any other stands as written.
 */
export const koreanOffice = (location: string): string => location.trim().replace(/^[A-Z]{2}\.([A-Z][A-Z -]{2,}\d*)$/, '$1, KR');
