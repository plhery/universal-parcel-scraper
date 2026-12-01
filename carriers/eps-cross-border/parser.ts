import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { epsCrossBorderStage } from './status.js';

export const PROVIDER = 'EPS Cross Border';
/** EPS Cross Border's tenant of the Hualei platform, over plain HTTP only. */
export const EPS_CROSS_BORDER_ORIGIN = 'http://www.eps56.com:8082';

/**
 * EPS Cross Border's (易办事跨境) tenant of the Hualei platform. No EPS Cross Border record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const EPS_CROSS_BORDER: HualeiTenant = { carrier: 'eps-cross-border', provider: PROVIDER, origin: EPS_CROSS_BORDER_ORIGIN, stage: epsCrossBorderStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseEpsCrossBorderTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, EPS_CROSS_BORDER, readAt);

export const parseEpsCrossBorderPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, EPS_CROSS_BORDER, readAt);
