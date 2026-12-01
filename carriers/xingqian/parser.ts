import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { xingqianStage } from './status.js';

export const PROVIDER = 'Xingqian Logistics';
/** Xingqian Logistics's tenant of the Hualei platform, over plain HTTP only. */
export const XINGQIAN_ORIGIN = 'http://erp.xqkjwl.com:8082';

/**
 * Xingqian Logistics's (星前物流) tenant of the Hualei platform. No Xingqian Logistics record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const XINGQIAN: HualeiTenant = { carrier: 'xingqian', provider: PROVIDER, origin: XINGQIAN_ORIGIN, stage: xingqianStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseXingqianTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, XINGQIAN, readAt);

export const parseXingqianPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, XINGQIAN, readAt);
