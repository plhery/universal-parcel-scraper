import type { CarrierResult } from '../../core/result/index.js';
import { hualeiGofoClock } from '../gzyl/gofo-rows.js';
import { normalizeHualeiNumber, parseHualeiPage, parseHualeiTrack, type HualeiRow, type HualeiTenant, type HualeiZoneClock } from '../gzyl/hualei.js';
import { sptexpStage } from './status.js';

export const PROVIDER = 'SPT Express';
export const SPTEXP_ORIGIN = 'http://106.52.159.115:8082';

/**
 * SPT's own rows are on the platform's Beijing clock, those at the destination's airport and customs included: one
 * was written an hour and a half after its clock read that way, and on the airport's clock it would have been written
 * before it happened. Its copies of GOFO's scans, in GOFO's words at a station GOFO names, keep GOFO's wall clock and
 * are read on the station's zone: read on Beijing time, the arrival at GOFO's regional hub came fourteen hours before
 * GOFO's own row of it.
 */
export const sptexpClock = (row: HualeiRow): 'platform' | HualeiZoneClock => hualeiGofoClock(row) ?? 'platform';

// Its line to the US gives GOFO's waybill as the invoice number, without a channel.
export const SPTEXP: HualeiTenant = {
  carrier: 'sptexp', provider: PROVIDER, origin: SPTEXP_ORIGIN, stage: sptexpStage, clock: sptexpClock, unlabelledPartners: ['gofo'],
};

export const normalizeSptexpNumber = (raw: string): string => normalizeHualeiNumber(raw, PROVIDER);
/** The track interface's reply, or null when it holds no row for the number. */
export const parseSptexpTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, SPTEXP, readAt);
export const parseSptexpPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, SPTEXP, readAt);
