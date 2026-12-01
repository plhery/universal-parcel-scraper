import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { xinyanStage } from './status.js';

export const PROVIDER = 'Xinyan International Logistics';
/** Xinyan International Logistics's tenant of the Hualei platform, over plain HTTP only. */
export const XINYAN_ORIGIN = 'http://106.55.142.147:8082';

/**
 * Xinyan International Logistics's (心妍国际物流) tenant of the Hualei platform. No Xinyan International Logistics record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const XINYAN: HualeiTenant = { carrier: 'xinyan', provider: PROVIDER, origin: XINYAN_ORIGIN, stage: xinyanStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseXinyanTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, XINYAN, readAt);

export const parseXinyanPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, XINYAN, readAt);
