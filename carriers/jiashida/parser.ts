import type { CarrierResult } from '../../core/result/index.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { jiashidaStage } from './status.js';

export const PROVIDER = 'Jiashida Supply Chain';
/** Jiashida Supply Chain's tenant of the Hualei platform, over plain HTTP only. */
export const JIASHIDA_ORIGIN = 'http://www.szjsdgyl.com:8082';

/**
 * Jiashida Supply Chain's (佳仕达) tenant of the Hualei platform. No Jiashida Supply Chain record has been seen, so the tenant
 * names no number shape, partner or row of its own; rows from abroad can come on their country's
 * clocks, which the record does not state, so every row keeps its wall clock.
 */
export const JIASHIDA: HualeiTenant = { carrier: 'jiashida', provider: PROVIDER, origin: JIASHIDA_ORIGIN, stage: jiashidaStage, wallClocks: true };

/** The track interface's reply, or null when it holds no row for the number. */
export const parseJiashidaTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, JIASHIDA, readAt);

export const parseJiashidaPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, JIASHIDA, readAt);
