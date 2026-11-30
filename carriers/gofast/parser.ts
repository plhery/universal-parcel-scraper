import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { gofastStage } from './status.js';

export const PROVIDER = 'GoFast';
/** GoFast's tenant of the Hualei platform, on a host of its own, over HTTPS. */
export const GOFAST_ORIGIN = 'https://gzgk.hailei2018.com';

/**
 * GoFast's (够快供应链) tenant of the Hualei platform. No GoFast record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from the United States can come on that
 * country's clocks, which the record does not state, so every row keeps its wall clock.
 */
export const GOFAST: HualeiTenant = { carrier: 'gofast', provider: PROVIDER, origin: GOFAST_ORIGIN, stage: gofastStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseGofastTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, GOFAST, readAt);

export const parseGofastPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, GOFAST, readAt);
