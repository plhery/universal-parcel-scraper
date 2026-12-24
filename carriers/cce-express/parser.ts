import type { CarrierResult } from '../../core/result/index.js';
import type { TrackingByNosTenant } from '../cttyex/adapter.js';
import { normalizeTrackingByNosNumber, parseTrackingByNos } from '../cttyex/parser.js';
import { CCE_EXPRESS_NOT_FOUND, cceExpressMappedStage, cceExpressStage } from './status.js';

export const PROVIDER = 'CCE Express';
export const CARRIER = 'cce-express';
/** The lookup the tracking page on api.szcce.cn makes. */
export const CCE_EXPRESS_API = 'https://api.szcce.cn/index/tracknumber/getTrackingByNos';

/** A number for CCE Express's tracker, in capitals. No CCE Express number is public, so the rule is the system's. */
export function normalizeCceExpressNumber(raw: string): string {
  return normalizeTrackingByNosNumber(raw, PROVIDER);
}

/**
 * CCE Express's tracker, CTTYEX's system on CCE Express's host. Its rows are on Beijing time, abroad too: it lists a scan in
 * Los Angeles hours before its wall clock comes round there. Its array is read whether it comes as it is or encoded once more,
 * as the system's trackers send it.
 */
export const CCE_EXPRESS: TrackingByNosTenant = { carrier: CARRIER, provider: PROVIDER, api: CCE_EXPRESS_API,
  normalize: normalizeCceExpressNumber, stage: cceExpressStage, summaryStage: cceExpressMappedStage, notFound: CCE_EXPRESS_NOT_FOUND, encodedTwice: true };

/** CCE Express's reply for one number, in the system's form. */
export const parseCceExpress = (payload: unknown, raw: string): CarrierResult => parseTrackingByNos(payload, raw, CCE_EXPRESS);
