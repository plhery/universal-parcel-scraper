import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { beiyiStage } from './status.js';

export const PROVIDER = 'Beiyi Logistics';
/** Beiyi Logistics's tenant of the Hualei platform, over plain HTTP only. */
export const BEIYI_ORIGIN = 'http://www.beiyiguoji56.com:8082';

/**
 * Beiyi Logistics's (贝乙物流) tenant of the Hualei platform. No Beiyi Logistics record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const BEIYI: HualeiTenant = { carrier: 'beiyi', provider: PROVIDER, origin: BEIYI_ORIGIN, stage: beiyiStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseBeiyiTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, BEIYI, readAt);

export const parseBeiyiPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, BEIYI, readAt);
