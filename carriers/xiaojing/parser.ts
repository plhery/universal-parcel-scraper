import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { xiaojingStage } from './status.js';

export const PROVIDER = 'XJ Express';
/** XJ Express's tenant of the Hualei platform, over plain HTTP only. */
export const XIAOJING_ORIGIN = 'http://119.29.246.12:8082';

/**
 * XJ Express's (小鲸物流) tenant of the Hualei platform. No XJ Express record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const XIAOJING: HualeiTenant = { carrier: 'xiaojing', provider: PROVIDER, origin: XIAOJING_ORIGIN, stage: xiaojingStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseXiaojingTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, XIAOJING, readAt);

export const parseXiaojingPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, XIAOJING, readAt);
