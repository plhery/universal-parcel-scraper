import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { xianghuiStage } from './status.js';

export const PROVIDER = 'Xianghui International';
/** Xianghui International's tenant of the Hualei platform, over plain HTTP only. */
export const XIANGHUI_ORIGIN = 'http://www.gzxhgj.com:8082';

/**
 * Xianghui International's (祥辉国际) tenant of the Hualei platform. No Xianghui International record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const XIANGHUI: HualeiTenant = { carrier: 'xianghui', provider: PROVIDER, origin: XIANGHUI_ORIGIN, stage: xianghuiStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseXianghuiTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, XIANGHUI, readAt);

export const parseXianghuiPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, XIANGHUI, readAt);
