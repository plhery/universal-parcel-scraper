import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { zhenghaoStage } from './status.js';

export const PROVIDER = 'Zhenghao Freight';
/** Zhenghao Freight's tenant of the Hualei platform, over plain HTTP only. */
export const ZHENGHAO_ORIGIN = 'http://www.cn11185.com:8082';

/**
 * Zhenghao Freight's (政豪货运) tenant of the Hualei platform. No Zhenghao Freight record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const ZHENGHAO: HualeiTenant = { carrier: 'zhenghao', provider: PROVIDER, origin: ZHENGHAO_ORIGIN, stage: zhenghaoStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseZhenghaoTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, ZHENGHAO, readAt);

export const parseZhenghaoPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, ZHENGHAO, readAt);
