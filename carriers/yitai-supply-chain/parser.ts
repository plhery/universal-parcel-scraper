import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { yitaiSupplyChainStage } from './status.js';

export const PROVIDER = 'Yitai Supply Chain';
/** Yitai Supply Chain's tenant of the Hualei platform, over plain HTTP only. */
export const YITAI_SUPPLY_CHAIN_ORIGIN = 'http://tms.etscp.com:8082';

/**
 * Yitai Supply Chain's (亿泰供应链) tenant of the Hualei platform. No Yitai Supply Chain record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const YITAI_SUPPLY_CHAIN: HualeiTenant = { carrier: 'yitai-supply-chain', provider: PROVIDER, origin: YITAI_SUPPLY_CHAIN_ORIGIN, stage: yitaiSupplyChainStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseYitaiSupplyChainTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, YITAI_SUPPLY_CHAIN, readAt);

export const parseYitaiSupplyChainPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, YITAI_SUPPLY_CHAIN, readAt);
