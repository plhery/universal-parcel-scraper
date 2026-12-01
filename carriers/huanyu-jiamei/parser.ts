import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { huanyuJiameiStage } from './status.js';

export const PROVIDER = 'Huanyu Jiamei';
/** Huanyu Jiamei's tenant of the Hualei platform, over plain HTTP only. */
export const HUANYU_JIAMEI_ORIGIN = 'http://www.hyjmexpress.com:8082';

/**
 * Huanyu Jiamei's (环宇嘉美) tenant of the Hualei platform. No Huanyu Jiamei record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const HUANYU_JIAMEI: HualeiTenant = { carrier: 'huanyu-jiamei', provider: PROVIDER, origin: HUANYU_JIAMEI_ORIGIN, stage: huanyuJiameiStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseHuanyuJiameiTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, HUANYU_JIAMEI, readAt);

export const parseHuanyuJiameiPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, HUANYU_JIAMEI, readAt);
