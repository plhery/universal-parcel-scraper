import type { CarrierResult } from '../../core/result/index.js';
import { normalizeHualeiNumber, parseHualeiPage, parseHualeiTrack, type HualeiRow, type HualeiTenant } from '../gzyl/hualei.js';
import { wiioStage } from './status.js';

export const PROVIDER = 'Wiio';
export const WIIO_ORIGIN = 'http://www.hzpdex.com:8082';

// The line's own words for the flight leaving China, and the airline's.
const DEPARTURE = /^(?:flight departure|shipment departed from airport)\.?$/i;

/** When the flight left, by its earliest row's wall clock; undefined before it has. */
const departedAt = (rows: readonly HualeiRow[]): string | undefined =>
  rows.filter((row) => DEPARTURE.test(row.content.trim())).map((row) => row.clock).sort()[0];

/**
 * How a row's clock reads. The rows PD Express copies from the airline and the
 * delivery carrier come to the minute on their own clocks, such as a delivery
 * in the United Kingdom at 13:20. Its own rows keep their seconds: up to the
 * flight they follow the platform's Beijing clock, and from its departure on the
 * local clock of the place abroad, the same digits the delivery carrier's tracker gives.
 */
export const wiioClock = (row: HualeiRow, rows: readonly HualeiRow[]): 'platform' | 'wall' => {
  const departed = departedAt(rows);
  return row.clock.endsWith(':00') || (departed !== undefined && row.clock > departed) ? 'wall' : 'platform';
};

// A row from the delivery carrier's own centres opens with its place: "【Langenhagen,DE】Out for delivery".
const PLACE = /^【([^【】]{1,80})】\s*(?=\S)/u;

/** A row's wording without the place that opens it, which is the row's place where the record gives none. */
export function splitWiioRow(content: string, location: string): { content: string; location: string } {
  const place = PLACE.exec(content);
  return place ? { content: content.slice(place[0].length), location: location.trim() || place[1]!.trim().replace(/\s*,\s*/g, ', ') } : { content, location };
}

/** Whether a wording says another's again in more words: "Shipment in transit. Thanks for your waiting." beside "In transit". */
const repeats = (wording: string, other: string): boolean =>
  /^in transit$/i.test(other.trim()) && /^shipment in transit\. thanks for your waiting\.?$/i.test(wording.trim());

// The record's tracking number is the delivery carrier's once it has one.
export const WIIO: HualeiTenant = { carrier: 'wiio', provider: PROVIDER, origin: WIIO_ORIGIN, stage: wiioStage, clock: wiioClock,
  split: splitWiioRow, repeats, ownNumber: /^ZLX[A-Z]{2}\d{10}[A-Z]{2}$/ };

export const normalizeWiioNumber = (raw: string): string => normalizeHualeiNumber(raw, PROVIDER);
/** The track interface's reply, or null when it holds no row for the number. */
export const parseWiioTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, WIIO, readAt);
export const parseWiioPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, WIIO, readAt);
