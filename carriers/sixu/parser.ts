import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { sixuStage } from './status.js';

export const PROVIDER = 'Sixu International';
/** Sixu International's tenant of the Hualei platform, over plain HTTP only. */
export const SIXU_ORIGIN = 'http://www.sxexp.cn:8082';

/**
 * Sixu International's (斯旭国际) tenant of the Hualei platform. No Sixu International record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const SIXU: HualeiTenant = { carrier: 'sixu', provider: PROVIDER, origin: SIXU_ORIGIN, stage: sixuStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseSixuTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, SIXU, readAt);

export const parseSixuPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, SIXU, readAt);
