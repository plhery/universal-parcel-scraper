import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { hongHaiChainStage } from './status.js';

export const PROVIDER = 'Hong Hai Chain';
/** Hong Hai Chain's tenant of the Hualei platform, over plain HTTP only. */
export const HONG_HAI_CHAIN_ORIGIN = 'http://www.gzbtygj.com:8082';

/**
 * Hong Hai Chain's (宏海供应链) tenant of the Hualei platform. No Hong Hai Chain record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const HONG_HAI_CHAIN: HualeiTenant = { carrier: 'hong-hai-chain', provider: PROVIDER, origin: HONG_HAI_CHAIN_ORIGIN, stage: hongHaiChainStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseHongHaiChainTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, HONG_HAI_CHAIN, readAt);

export const parseHongHaiChainPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, HONG_HAI_CHAIN, readAt);
