import { DateTime } from 'luxon';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import { firstOccurrence, usStateTimeZone, usZipState } from '../../core/time/index.js';
import { splitRegionTownZone } from '../../places/index.js';
import { uspsStage } from './status.js';

/** A place that ends its town with a state: "EXAMPLE CITY, NY 10001". */
export const STATE_PATTERN = /,\s*([A-Z]{2})\b/;
/**
 * The kind a USPS facility names after its state: "EXAMPLE CITY NY DISTRIBUTION CENTER",
 * "EXAMPLE CITY PA PACKAGE SORTING CENTER", "EXAMPLE CITY LA PROCESSING CENTER", "EXAMPLE CITY IL LOGISTICS CENTER",
 * "ISC EXAMPLE CITY NY (USPS)".
 */
export const USPS_FACILITY_KIND = String.raw`(?:\(USPS\)|(?:(?:NETWORK|REGIONAL|INTERNATIONAL)\s+)?DISTRIBUTION\s+CENTER|PACKAGE\s+SORTING\s+CENTER|(?:PROCESSING|LOGISTICS)\s+CENTER)`;
const FACILITY_STATE = new RegExp(String.raw`\s([A-Z]{2})\s*${USPS_FACILITY_KIND}$`);
// A place that gives only its ZIP code, after its town or alone: "EXAMPLE CITY 10001", "10001".
const ZIP_ONLY = /^(?:[A-Z][A-Z .'-]*?,?\s+)?(\d{5}(?:-\d{4})?)$/i;

// Canada Post's scans in USPS's feed, placed in the country alone or at an office of its ("VANCOUVER PACIFIC PROCESSING CENTRE, CANADA").
const CANADA = /(?:^|,\s*)CANADA$/i;

/**
 * The zone of a USPS scan's wall clock: that of the state its place names,
 * the facility's own, or else the state its ZIP code is in, in the state's
 * majority zone, or the town's where part of the state keeps another clock
 * (Florida's Panhandle keeps Central time). A scan placed in Canada is on
 * Eastern time wherever Canada Post made it: an acceptance in Alberta or
 * British Columbia, customs at Richmond and the dispatch from Vancouver's
 * processing centre come at Canada Post's own minutes on it. Null when the
 * place gives neither.
 */
export function uspsScanZone(location: string): string | null {
  if (CANADA.test(location.trim())) return 'America/Toronto';
  const named = STATE_PATTERN.exec(location) ?? FACILITY_STATE.exec(location);
  const state = named?.[1];
  if (!state) return usStateTimeZone(usZipState(ZIP_ONLY.exec(location.trim())?.[1]));
  return splitRegionTownZone('US', state, location.slice(0, named.index)) ?? usStateTimeZone(state);
}

// UPS's own number, or the package barcode its Ground Saver and Mail Innovations services print, after its ZIP code or alone.
const UPS_NUMBER = /^(?:1Z[0-9A-Z]{16}|(?:420\d{5}(?:\d{4})?)?926129\d{20})$/;
const PARTNER_FACILITY = /\bshipping partner facility\b/i;
const PARTNER_ARRIVAL = /\barrived(?: at(?: a)?)? shipping partner facility\b/i;

// The Mailer IDs of one label service, in a package barcode of channel 92, after its ZIP code or alone.
const FIXED_CLOCK_MAILER = /^(?:420\d{5}(?:\d{4})?)?92\d{3}9041642\d{10}$/;
const LABEL_CREATED = /^shipping label created\b/i;

/**
 * The zone of a shipping partner's row that is not on its place's clock. UPS dates the one facility scan it sends USPS
 * for a Ground Saver parcel ("Departed Shipping Partner Facility") on Eastern time wherever it happens: its own tracker
 * has a parcel's scan in Texas an hour, and one in California three hours, before their digits on the town's clock, and
 * one in North Carolina at the same minute. The row names no partner, so the number says that it is UPS. UPS's Mail
 * Innovations parcels have the same numbers, but their scans are on the place's clock, as UPS's own tracker lists them,
 * and `history`, the wordings of the reply, has their arrival at a facility, which a Ground Saver parcel's never has.
 * Other partners' scans are on their place's clock too.
 *
 * One label service writes "Shipping Label Created" four hours behind UTC in winter too, whatever facility the row
 * names: Yanwen, JRT and Lingdong, which order its labels, date the same label at those digits, to the minute, for
 * parcels to Eastern, Central and Pacific facilities alike. The Mailer ID in the number says that it is that service.
 * Null for any other row.
 */
export function uspsPartnerZone(number: string, description: string, history: readonly string[]): string | null {
  if (LABEL_CREATED.test(description) && FIXED_CLOCK_MAILER.test(number)) return 'Etc/GMT+4';
  return PARTNER_FACILITY.test(description) && UPS_NUMBER.test(number) && !history.some((wording) => PARTNER_ARRIVAL.test(wording))
    ? 'America/New_York' : null;
}

/**
 * The zone of a row's wall clock, given its facility's zone. A label row ("Shipping Label
 * Created", "Shipping Label Created, USPS Awaiting Item", "Pre-Shipment Info Sent") is mostly
 * on the facility's clock: DHL eCommerce, 4PX and JS Express date the mailer's own label at those
 * digits on the facility's clock, to the minute. Some mailers write it on UTC: one that the
 * facility's zone dates after `readAt`, and UTC does not, is read on UTC. Any other row keeps
 * the facility's zone, and so does such a label older than the gap between the two, which
 * nothing tells apart.
 */
export function uspsRowZone(wall: string, facility: string, description: string, readAt: number): string {
  if (uspsStage(description) !== 'registered') return facility;
  const ahead = (zone: string) => firstOccurrence(DateTime.fromISO(wall, { zone })).toMillis() > readAt + CLOCK_SKEW_MS;
  return ahead(facility) && !ahead('UTC') ? 'UTC' : facility;
}
