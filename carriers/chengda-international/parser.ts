import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { chengdaInternationalStage } from './status.js';

export const PROVIDER = 'Chengda International Logistics';
/** Chengda International Logistics's tenant of the Hualei platform, over plain HTTP only. */
export const CHENGDA_INTERNATIONAL_ORIGIN = 'http://www.chengdaguoji.com.cn:8082';

/**
 * Chengda International Logistics's (成达国际物流) tenant of the Hualei platform. No Chengda International Logistics record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const CHENGDA_INTERNATIONAL: HualeiTenant = { carrier: 'chengda-international', provider: PROVIDER, origin: CHENGDA_INTERNATIONAL_ORIGIN, stage: chengdaInternationalStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseChengdaInternationalTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, CHENGDA_INTERNATIONAL, readAt);

export const parseChengdaInternationalPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, CHENGDA_INTERNATIONAL, readAt);
