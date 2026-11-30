import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { yingtuStage } from './status.js';

export const PROVIDER = 'Yingtu Supply Chain';
/** Yingtu Supply Chain's tenant of the Hualei platform, on a host of its own, over HTTPS. */
export const YINGTU_ORIGIN = 'https://tms.yingtu56.com';

/**
 * Yingtu Supply Chain's (盈途供应链) tenant of the Hualei platform. No Yingtu record has been seen,
 * so the tenant names no number shape, partner or row of its own; rows from the United States can
 * come on that country's clocks, which the record does not state, so every row keeps its wall clock.
 */
export const YINGTU: HualeiTenant = { carrier: 'yingtu', provider: PROVIDER, origin: YINGTU_ORIGIN, stage: yingtuStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseYingtuTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, YINGTU, readAt);

export const parseYingtuPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, YINGTU, readAt);
