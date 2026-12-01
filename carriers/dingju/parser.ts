import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { dingjuStage } from './status.js';

export const PROVIDER = 'DingJu Supply Chain';
/** DingJu Supply Chain's tenant of the Hualei platform, over plain HTTP only. */
export const DINGJU_ORIGIN = 'http://118.25.195.193:8082';

/**
 * DingJu Supply Chain's (鼎桔供应链) tenant of the Hualei platform. No DingJu Supply Chain record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const DINGJU: HualeiTenant = { carrier: 'dingju', provider: PROVIDER, origin: DINGJU_ORIGIN, stage: dingjuStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseDingjuTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, DINGJU, readAt);

export const parseDingjuPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, DINGJU, readAt);
