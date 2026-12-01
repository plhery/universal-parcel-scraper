import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { haibeitongStage } from './status.js';

export const PROVIDER = 'Seashells Tong';
/** Seashells Tong's tenant of the Hualei platform, over plain HTTP only. */
export const HAIBEITONG_ORIGIN = 'http://www.hbtgj56.com:8082';

/**
 * Seashells Tong's (海贝通) tenant of the Hualei platform. No Seashells Tong record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const HAIBEITONG: HualeiTenant = { carrier: 'haibeitong', provider: PROVIDER, origin: HAIBEITONG_ORIGIN, stage: haibeitongStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseHaibeitongTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, HAIBEITONG, readAt);

export const parseHaibeitongPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, HAIBEITONG, readAt);
