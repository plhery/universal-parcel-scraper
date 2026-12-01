import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { jiazhiStage } from './status.js';

export const PROVIDER = 'Jiazhi International Supply Chain';
/** Jiazhi International Supply Chain's tenant of the Hualei platform, over plain HTTP only. */
export const JIAZHI_ORIGIN = 'http://1.14.254.247:8082';

/**
 * Jiazhi International Supply Chain's (嘉至国际供应链) tenant of the Hualei platform. No Jiazhi International Supply Chain record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const JIAZHI: HualeiTenant = { carrier: 'jiazhi', provider: PROVIDER, origin: JIAZHI_ORIGIN, stage: jiazhiStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseJiazhiTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, JIAZHI, readAt);

export const parseJiazhiPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, JIAZHI, readAt);
