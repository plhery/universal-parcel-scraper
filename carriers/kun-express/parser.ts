import type { CarrierResult } from '../../core/result/index.js';
import { escapeRegExp } from '../../core/transport/index.js';
import { dateHualeiGofoRows, isHualeiSwiftxRow, isHualeiUsPartnerRow, writtenBeforeUsScan } from '../gzyl/gofo-rows.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiRow, type HualeiTenant } from '../gzyl/hualei.js';
import { repeatsUspsFacilityStep } from './copies.js';
import { kunExpressStage } from './status.js';

export const PROVIDER = 'Kun Express';
export const KUN_EXPRESS_ORIGIN = 'http://1.117.249.36:8082';

// USPS's explanation of a row, which the tracker copies after an arrow. It repeats the
// place, and on a delivery the recipient's town and ZIP code.
const EXPLANATION = /\s+->(?:\s[\s\S]*)?$/u;
// The explanation itself, after the arrow.
const EXPLAINED = /->\s+([\s\S]+)$/u;

// The delivery carrier's name ahead of Kun Express's own row, at the flight's airports and before USPS has the parcel.
const COURIER_LABEL = /^U\.S\. Postal Service,\s*(?=The goods are in transit$)/;

/**
 * A row copied from USPS can lead with its place and end with USPS's
 * explanation after an arrow. Both are cut, and the place's commas are spaced
 * one way, so the copies of one scan read alike.
 * Kun Express's own row at the airports of the flight names USPS, which does
 * not have the parcel yet: it reads without that name.
 * A row copied without USPS's status before the arrow (", -> Your item could
 * not be delivered …") reads as its explanation, the only words it has.
 */
export function splitKunExpressRow(content: string, location: string): { content: string; location: string } {
  const parts = location.split(',').map((part) => part.trim()).filter(Boolean);
  const text = content.replace(EXPLANATION, '').trim().replace(COURIER_LABEL, '');
  const lead = parts.length ? new RegExp(`^${parts.map(escapeRegExp).join('\\s*,\\s*')}\\s*,\\s*`, 'u') : null;
  const status = lead ? text.replace(lead, '') : text;
  const wording = /\p{L}/u.test(status) ? status : EXPLAINED.exec(content)?.[1]?.trim() ?? status;
  return { content: wording, location: parts.join(', ') };
}

// GOFO's move between two of its sites, which names neither.
const BETWEEN_SITES = /^in transit to next facility$/i;

/**
 * Kun Express writes its own rows to the second, on the platform's Beijing
 * clock. The rows it copies from USPS come to the minute on the facility's
 * clock, as USPS's explanation of them shows, and keep their wall clocks; one
 * at midnight carries only its day. GOFO's come to the second on its station's
 * clock: read on Beijing's, a parcel out for delivery at 06:56 in New Jersey
 * would have left the evening before and been delivered before dawn.
 */
export function kunExpressClock({ clock, content, location, written }: HualeiRow): 'platform' | 'wall' | 'day' {
  if (clock.endsWith(':00')) return clock.endsWith(' 00:00:00') ? 'day' : 'wall';
  return (isHualeiUsPartnerRow(content, location) || BETWEEN_SITES.test(content.trim())) && !writtenBeforeUsScan(clock, written) ? 'wall' : 'platform';
}

/**
 * The clock of a row among the record's others: SwiftX's scans, which the tracker copies under "US", the town and the hub
 * ("US, EXAMPLE TOWN, EWR HUB"), are to the second on the hub's clock. On Beijing's, its first hub would send the truck
 * off in the afternoon, where every other tracker has it leave before dawn.
 */
function kunExpressRowClock(row: HualeiRow, rows: readonly HualeiRow[]): ReturnType<typeof kunExpressClock> {
  const clock = kunExpressClock(row);
  return clock === 'platform' && isHualeiSwiftxRow(row, rows) ? 'wall' : clock;
}

/**
 * The tracker can copy one USPS scan three times: alone, after its place, and
 * with USPS's explanation, which can add the scan's category before it
 * ("On the Way, Arrived at USPS Facility"). At one clock and place, a wording
 * that ends with another after a comma is that scan again.
 */
export const repeatsKunExpressRow = (wording: string, other: string): boolean => wording.endsWith(`, ${other}`);

// USPS's step between two facilities under its category, with the forecast it has while it is the newest scan.
const FORECAST_STEP = /^on the way, in transit(?: to next facility)?, arriving (?:on time|late)$/i;

/** Copied again after a later scan, that step has no forecast: the row without one is the scan as USPS keeps it. */
const repeatsForecastStep = (wording: string, other: string): boolean => FORECAST_STEP.test(wording) && BETWEEN_SITES.test(other);

// USPS's label for a parcel that came back: the sender sends it again on the same record.
const NEW_LABEL = /^shipping label created$/i;

// The departure from its origin warehouse, which a record can carry again weeks after USPS's delivery.
export const KUN_EXPRESS: HualeiTenant = { carrier: 'kun-express', provider: PROVIDER, origin: KUN_EXPRESS_ORIGIN, stage: kunExpressStage,
  split: splitKunExpressRow, clock: kunExpressRowClock, departure: 'SHIPMENT', returnArrives: true, sentAgain: NEW_LABEL,
  repeats: (wording, other) => repeatsKunExpressRow(wording, other) || repeatsUspsFacilityStep(wording, other) || repeatsForecastStep(wording, other) };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseKunExpressTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null => {
  const result = parseHualeiTrack(payload, number, KUN_EXPRESS, readAt);
  return result && dateHualeiGofoRows(result);
};
export const parseKunExpressPage = (html: string, number: string, readAt?: number): CarrierResult =>
  dateHualeiGofoRows(parseHualeiPage(html, number, KUN_EXPRESS, readAt));
