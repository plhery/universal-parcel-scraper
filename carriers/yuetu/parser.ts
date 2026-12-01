import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { yuetuStage } from './status.js';

export const PROVIDER = 'Yuetu International Logistics';
/** Yuetu International Logistics's tenant of the Hualei platform, over plain HTTP only. */
export const YUETU_ORIGIN = 'http://www.yuetuexpress.com:8082';

/**
 * Yuetu International Logistics's (跃兔国际物流) tenant of the Hualei platform. No Yuetu International Logistics record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const YUETU: HualeiTenant = { carrier: 'yuetu', provider: PROVIDER, origin: YUETU_ORIGIN, stage: yuetuStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseYuetuTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, YUETU, readAt);

export const parseYuetuPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, YUETU, readAt);
