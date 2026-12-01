import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { suerStage } from './status.js';

export const PROVIDER = 'SuE';
/** SuE's tenant of the Hualei platform, over plain HTTP only. */
export const SUER_ORIGIN = 'http://159.75.114.180:8082';

/**
 * SuE's (速俄) tenant of the Hualei platform. No SuE record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const SUER: HualeiTenant = { carrier: 'suer', provider: PROVIDER, origin: SUER_ORIGIN, stage: suerStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseSuerTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, SUER, readAt);

export const parseSuerPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, SUER, readAt);
