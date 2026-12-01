import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { yingshunStage } from './status.js';

export const PROVIDER = 'Yingshun Express';
/** Yingshun Express's tenant of the Hualei platform, over plain HTTP only. */
export const YINGSHUN_ORIGIN = 'http://www.yingshunexpress.com:8082';

/**
 * Yingshun Express's (盈顺国际快递) tenant of the Hualei platform. No Yingshun Express record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const YINGSHUN: HualeiTenant = { carrier: 'yingshun', provider: PROVIDER, origin: YINGSHUN_ORIGIN, stage: yingshunStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseYingshunTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, YINGSHUN, readAt);

export const parseYingshunPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, YINGSHUN, readAt);
