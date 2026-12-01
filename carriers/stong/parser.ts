import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { stongStage } from './status.js';

export const PROVIDER = 'STONG';
/** STONG's tenant of the Hualei platform, over plain HTTP only. */
export const STONG_ORIGIN = 'http://www.kgy58.com:8082';

/**
 * STONG's (世通国际货运) tenant of the Hualei platform. No STONG record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const STONG: HualeiTenant = { carrier: 'stong', provider: PROVIDER, origin: STONG_ORIGIN, stage: stongStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseStongTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, STONG, readAt);

export const parseStongPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, STONG, readAt);
