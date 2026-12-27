import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { isTuodatongNotice, tuodatongStage } from './status.js';

export const PROVIDER = 'Tuodatong';
/** Tuodatong's install of the Hualei platform, under the `/tms` base path of its HTTPS host. */
export const TUODATONG_ORIGIN = 'https://www.tuodatong56.com/tms';

/**
 * Tuodatong's (拓达通物流) install of the Hualei platform. Its own numbers are TDT, ten digits and
 * CN, so a tracking number of another shape is the delivery carrier's, as on the platform's other
 * tenants. A record names no delivery carrier, even once it copies that carrier's rows, so the tenant
 * names no partner. Rows from abroad come on their place's clock, which the record does not state, so
 * every row keeps its wall clock.
 */
export const TUODATONG: HualeiTenant = {
  carrier: 'tuodatong', provider: PROVIDER, origin: TUODATONG_ORIGIN, stage: tuodatongStage, notice: isTuodatongNotice, wallClocks: true,
  ownNumber: /^TDT\d{10}CN$/,
};

/** An own number given without its `CN`. */
const WITHOUT_ENDING = /^TDT\d{10}$/;

/**
 * The number with the `CN` of an own number given without it put back: the tracker is asked for the whole
 * number. Any other number is returned normalized. The tracking link's form is `urlForms` in carrier.json.
 */
export function tuodatongNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  return WITHOUT_ENDING.test(number) ? `${number}CN` : number;
}

/** The track interface's reply, or null when it holds no row for the number. */
export const parseTuodatongTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, TUODATONG, readAt);

export const parseTuodatongPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, TUODATONG, readAt);
