import type { CarrierResult } from '../../core/result/index.js';
import type { TrackingByNosTenant } from '../cttyex/adapter.js';
import { normalizeTrackingByNosNumber, parseTrackingByNos } from '../cttyex/parser.js';
import { CHUANSHANJIA_NOT_FOUND, chuanshanjiaMappedStage, chuanshanjiaStage } from './status.js';

export const PROVIDER = 'Chuanshanjia';
export const CARRIER = 'chuanshanjia';
/** The lookup the tracking page on api.szcsjwl.cn makes, over HTTPS; the company site serves plain HTTP only. */
export const CHUANSHANJIA_API = 'https://api.szcsjwl.cn/index/tracknumber/getTrackingByNos';

/** A number for Chuanshanjia's tracker, in capitals. No Chuanshanjia number is public, so the rule is the system's. */
export function normalizeChuanshanjiaNumber(raw: string): string {
  return normalizeTrackingByNosNumber(raw, PROVIDER);
}

/**
 * Chuanshanjia's tracker, CTTYEX's system on Chuanshanjia's host, on Beijing time for the rows
 * abroad too: read on Georgia's clock, its import centre's acceptance at Norcross would come nine
 * hours after the tracker first listed it. Its array is read whether it comes as it is or encoded
 * once more, as the system's trackers send it.
 */
export const CHUANSHANJIA: TrackingByNosTenant = { carrier: CARRIER, provider: PROVIDER, api: CHUANSHANJIA_API,
  normalize: normalizeChuanshanjiaNumber, stage: chuanshanjiaStage, summaryStage: chuanshanjiaMappedStage,
  notFound: CHUANSHANJIA_NOT_FOUND, encodedTwice: true };

/** Chuanshanjia's reply for one number, in the system's form. */
export const parseChuanshanjia = (payload: unknown, raw: string): CarrierResult => parseTrackingByNos(payload, raw, CHUANSHANJIA);
