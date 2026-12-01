import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { yamaxunStage } from './status.js';

export const PROVIDER = 'Yamaxun International Logistics';
/** Yamaxun International Logistics's tenant of the Hualei platform, over plain HTTP only. */
export const YAMAXUN_ORIGIN = 'http://www.ymxgz.cn:8082';

/**
 * Yamaxun International Logistics's (亚马迅国际物流) tenant of the Hualei platform. No Yamaxun International Logistics record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const YAMAXUN: HualeiTenant = { carrier: 'yamaxun', provider: PROVIDER, origin: YAMAXUN_ORIGIN, stage: yamaxunStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseYamaxunTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, YAMAXUN, readAt);

export const parseYamaxunPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, YAMAXUN, readAt);
