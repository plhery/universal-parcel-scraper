import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { haoyuStage } from './status.js';

export const PROVIDER = 'Haoyu Supply Chain';
/** Haoyu Supply Chain's tenant of the Hualei platform, over plain HTTP only. */
export const HAOYU_ORIGIN = 'http://www.haoyuwms.com:8082';

/**
 * Haoyu Supply Chain's (皓宇供应链) tenant of the Hualei platform. No Haoyu Supply Chain record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const HAOYU: HualeiTenant = { carrier: 'haoyu', provider: PROVIDER, origin: HAOYU_ORIGIN, stage: haoyuStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseHaoyuTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, HAOYU, readAt);

export const parseHaoyuPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, HAOYU, readAt);
