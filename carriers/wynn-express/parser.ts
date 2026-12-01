import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { wynnExpressStage } from './status.js';

export const PROVIDER = 'Wynn Express';
/** Wynn Express's tenant of the Hualei platform, over plain HTTP only. */
export const WYNN_EXPRESS_ORIGIN = 'http://www.wynn-express.com:8082';

/**
 * Wynn Express's (永利运通) tenant of the Hualei platform. No Wynn Express record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const WYNN_EXPRESS: HualeiTenant = { carrier: 'wynn-express', provider: PROVIDER, origin: WYNN_EXPRESS_ORIGIN, stage: wynnExpressStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseWynnExpressTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, WYNN_EXPRESS, readAt);

export const parseWynnExpressPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, WYNN_EXPRESS, readAt);
