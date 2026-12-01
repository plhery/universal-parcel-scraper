import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { huanshiStage } from './status.js';

export const PROVIDER = 'Huanshi Freight';
/** Huanshi Freight's tenant of the Hualei platform, over plain HTTP only. */
export const HUANSHI_ORIGIN = 'http://140.143.11.202:8082';

/**
 * Huanshi Freight's (环世货运) tenant of the Hualei platform. No Huanshi Freight record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const HUANSHI: HualeiTenant = { carrier: 'huanshi', provider: PROVIDER, origin: HUANSHI_ORIGIN, stage: huanshiStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseHuanshiTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, HUANSHI, readAt);

export const parseHuanshiPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, HUANSHI, readAt);
