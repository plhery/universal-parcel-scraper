import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { tuodatongStage } from './status.js';

export const PROVIDER = 'Tuodatong';
/** Tuodatong's install of the Hualei platform, under the `/tms` base path of its HTTPS host. */
export const TUODATONG_ORIGIN = 'https://www.tuodatong56.com/tms';

/**
 * Tuodatong's (拓达通物流) install of the Hualei platform. Its own numbers are TDT, ten digits and
 * CN, so a tracking number of another shape is the delivery carrier's, as on the platform's other
 * tenants. No Tuodatong record has been seen, so the tenant names no partner or row of its own;
 * rows from abroad can come on their country's clocks, which the record does not state, so every
 * row keeps its wall clock.
 */
export const TUODATONG: HualeiTenant = {
  carrier: 'tuodatong', provider: PROVIDER, origin: TUODATONG_ORIGIN, stage: tuodatongStage, wallClocks: true,
  ownNumber: /^TDT\d{10}CN$/,
};

/** The track interface's reply, or null when it holds no row for the number. */
export const parseTuodatongTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, TUODATONG, readAt);

export const parseTuodatongPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, TUODATONG, readAt);
