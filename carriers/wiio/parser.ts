import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { normalizeHualeiNumber, parseHualeiPage, parseHualeiTrack, type HualeiRow, type HualeiTenant, type HualeiZoneClock } from '../gzyl/hualei.js';
import { isJAndTGermanyCopy, J_AND_T_GERMANY_DEPOT, jAndTGermanyDepotTowns, withoutJAndTGermanyNeighbour } from '../j-and-t-de/copies.js';
import { readJsExpressDepotReturns } from '../js-express/status.js';
import { wiioStage } from './status.js';

export const PROVIDER = 'Wiio';
export const WIIO_ORIGIN = 'http://www.hzpdex.com:8082';

// The line's own words for the flight leaving China, and the airline's.
const DEPARTURE = /^(?:flight departure|shipment departed from airport)\.?$/i;

/** When the flight left, by its earliest row's wall clock; undefined before it has. */
const departedAt = (rows: readonly HualeiRow[]): string | undefined =>
  rows.filter((row) => DEPARTURE.test(row.content.trim())).map((row) => row.clock).sort()[0];

// PD Express writes the full stops of J&T Express Germany's rows as spaces, a depot code's among them: "C BAW000".
const withDepotStop = (text: string): string => text.replace(/\bC (?=[A-Z]{3}\d{3}\b)/g, 'C.');

/**
 * J&T Express Germany's rows in German, copied an hour behind UTC (`J_AND_T_GERMANY_COPY_OFFSET`) as on the other lines
 * into Germany. The platform's clock stands for them here, so that they show their sites' own.
 */
const J_AND_T_GERMANY_CLOCK: HualeiZoneClock = { zone: 'Europe/Berlin', basis: 'carrier', misread: { zone: 'Etc/GMT+1', as: 'Asia/Shanghai' } };

/**
 * How a row's clock reads. The rows PD Express copies from the airline and the
 * delivery carrier come to the minute on their own clocks, such as a delivery
 * in the United Kingdom at 13:20. Its own rows keep their seconds: up to the
 * flight they follow the platform's Beijing clock, and from its departure on the
 * local clock of the place abroad, the same digits the delivery carrier's tracker gives,
 * but for J&T Express Germany's.
 */
export const wiioClock = (row: HualeiRow, rows: readonly HualeiRow[]): 'platform' | 'wall' | HualeiZoneClock => {
  if (isJAndTGermanyCopy(withDepotStop(row.content.trim()))) return J_AND_T_GERMANY_CLOCK;
  const departed = departedAt(rows);
  return row.clock.endsWith(':00') || (departed !== undefined && row.clock > departed) ? 'wall' : 'platform';
};

// A row from the delivery carrier's own centres opens with its place: "【Langenhagen,DE】Out for delivery".
const PLACE = /^【([^【】]{1,80})】\s*(?=\S)/u;

/**
 * A row's wording without the place that opens it, which is the row's place where the record gives none. A row of J&T
 * Express Germany's at a delivering depot is at the town its words name with the depot's code, and names no neighbour.
 */
export function splitWiioRow(content: string, location: string): { content: string; location: string } {
  const copy = withDepotStop(content.trim());
  if (isJAndTGermanyCopy(copy)) {
    const site = withDepotStop(location.trim());
    return { content: withoutJAndTGermanyNeighbour(content.replace(PLACE, '')), location: jAndTGermanyDepotTowns([copy]).get(site.toUpperCase()) ?? site };
  }
  const place = PLACE.exec(content);
  return place ? { content: content.slice(place[0].length), location: location.trim() || place[1]!.trim().replace(/\s*,\s*/g, ', ') } : { content, location };
}

// The depot a row of J&T Express Germany's stands at: its arrival there, its round and its missed round.
const AT_DEPOT = /^(?:Die Sendung (?:ist bei|von) ?【|\[)(C\.[A-Z]{3}\d{3})[】\]]/i;

/** J&T Express Germany's parcel back at its depot, read by the scan before it, at the town the depot's other rows name. */
function readDepotReturns(events: CarrierEvent[]): void {
  const atDepot = (event: CarrierEvent): boolean => J_AND_T_GERMANY_DEPOT.test(event.location ?? '');
  const towns = new Map(events.flatMap((event) => {
    const depot = AT_DEPOT.exec(withDepotStop(event.description ?? ''))?.[1];
    return depot && event.location && !atDepot(event) ? [[depot.toUpperCase(), event.location] as const] : [];
  }));
  for (const event of events) if (atDepot(event)) event.location = towns.get(event.location!.toUpperCase()) ?? event.location;
  readJsExpressDepotReturns(events);
}

/** Whether a wording says another's again in more words: "Shipment in transit. Thanks for your waiting." beside "In transit". */
const repeats = (wording: string, other: string): boolean =>
  /^in transit$/i.test(other.trim()) && /^shipment in transit\. thanks for your waiting\.?$/i.test(wording.trim());

// The record's tracking number is the delivery carrier's once it has one.
export const WIIO: HualeiTenant = { carrier: 'wiio', provider: PROVIDER, origin: WIIO_ORIGIN, stage: wiioStage, clock: wiioClock,
  split: splitWiioRow, reread: readDepotReturns, repeats, ownNumber: /^ZLX[A-Z]{2}\d{10}[A-Z]{2}$/ };

export const normalizeWiioNumber = (raw: string): string => normalizeHualeiNumber(raw, PROVIDER);
/** The track interface's reply, or null when it holds no row for the number. */
export const parseWiioTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, WIIO, readAt);
export const parseWiioPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, WIIO, readAt);
