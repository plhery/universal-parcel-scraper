import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { shifengStage } from './status.js';

export const PROVIDER = 'Shifeng International';
/** Shifeng International's tenant of the Hualei platform, over plain HTTP only. */
export const SHIFENG_ORIGIN = 'http://www.gzsfgj.com:8082';

/**
 * Shifeng International's (时丰国际) tenant of the Hualei platform. No Shifeng International record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const SHIFENG: HualeiTenant = { carrier: 'shifeng', provider: PROVIDER, origin: SHIFENG_ORIGIN, stage: shifengStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseShifengTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, SHIFENG, readAt);

export const parseShifengPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, SHIFENG, readAt);
