import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { shanggengStage } from './status.js';

export const PROVIDER = 'Shanggeng Supply Chain';
/** Shanggeng Supply Chain's tenant of the Hualei platform, over plain HTTP only. */
export const SHANGGENG_ORIGIN = 'http://www.shsgexp.com:8082';

/**
 * Shanggeng Supply Chain's (尚庚供应链) tenant of the Hualei platform. No Shanggeng Supply Chain record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const SHANGGENG: HualeiTenant = { carrier: 'shanggeng', provider: PROVIDER, origin: SHANGGENG_ORIGIN, stage: shanggengStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseShanggengTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, SHANGGENG, readAt);

export const parseShanggengPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, SHANGGENG, readAt);
