import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { skuareStage } from './status.js';

export const PROVIDER = 'SKUARE';
/** SKUARE's tenant of the Hualei platform, over plain HTTP only. */
export const SKUARE_ORIGIN = 'http://www.skuare.com.cn:8082';

/**
 * SKUARE's (世宽国际供应链) tenant of the Hualei platform. No SKUARE record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const SKUARE: HualeiTenant = { carrier: 'skuare', provider: PROVIDER, origin: SKUARE_ORIGIN, stage: skuareStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseSkuareTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, SKUARE, readAt);

export const parseSkuarePage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, SKUARE, readAt);
