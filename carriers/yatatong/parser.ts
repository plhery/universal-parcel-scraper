import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { splitYatatongRow, yatatongStage } from './status.js';

export const PROVIDER = 'Yatatong International Logistics';
/** Yatatong International Logistics's tenant of the Hualei platform, over plain HTTP only. */
export const YATATONG_ORIGIN = 'http://www.yttgj.com:8082';

/**
 * Yatatong International Logistics's (亚塔通国际) tenant of the Hualei platform. It names no number shape or partner of
 * its own; its map reads the rows it words in English. Rows from abroad can come on their country's clocks, which the
 * record does not state, so every row keeps its wall clock.
 */
export const YATATONG: HualeiTenant = { carrier: 'yatatong', provider: PROVIDER, origin: YATATONG_ORIGIN, stage: yatatongStage,
  split: splitYatatongRow, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseYatatongTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, YATATONG, readAt);

export const parseYatatongPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, YATATONG, readAt);
