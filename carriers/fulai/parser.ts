import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { fulaiStage } from './status.js';

export const PROVIDER = 'Fulai International';
/** Fulai International's tenant of the Hualei platform, over plain HTTP only. */
export const FULAI_ORIGIN = 'http://www.fly-cnexp.com:8082';

/**
 * Fulai International's (富莱国际) tenant of the Hualei platform. No Fulai International record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const FULAI: HualeiTenant = { carrier: 'fulai', provider: PROVIDER, origin: FULAI_ORIGIN, stage: fulaiStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseFulaiTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, FULAI, readAt);

export const parseFulaiPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, FULAI, readAt);
