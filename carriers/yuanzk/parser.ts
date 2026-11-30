import type { CarrierResult } from '../../core/result/index.js';
import type { TrackingByNosTenant } from '../cttyex/adapter.js';
import { normalizeTrackingByNosNumber, parseTrackingByNos } from '../cttyex/parser.js';
import { YUANZK_NOT_FOUND, yuanzkMappedStage, yuanzkStage } from './status.js';

export const PROVIDER = 'Yuanzk';
export const CARRIER = 'yuanzk';
/** The lookup the tracking page on www.yzk56.com makes; the bare domain does not answer. */
export const YUANZK_API = 'https://www.yzk56.com/index/tracknumber/getTrackingByNos';

/** A number for Yuanzk's tracker, in capitals. No Yuanzk number is public, so the rule is the system's. */
export function normalizeYuanzkNumber(raw: string): string {
  return normalizeTrackingByNosNumber(raw, PROVIDER);
}

/**
 * Yuanzk's tracker, CTTYEX's system on Yuanzk's host. No Yuanzk reply with scans has been seen:
 * its rows keep their wall clocks, and its array is read whether it comes as it is or encoded once
 * more, as the system's trackers send it.
 */
export const YUANZK: TrackingByNosTenant = { carrier: CARRIER, provider: PROVIDER, api: YUANZK_API,
  normalize: normalizeYuanzkNumber, stage: yuanzkStage, summaryStage: yuanzkMappedStage, notFound: YUANZK_NOT_FOUND,
  wallClocks: true, encodedTwice: true };

/** Yuanzk's reply for one number, in the system's form. */
export const parseYuanzk = (payload: unknown, raw: string): CarrierResult => parseTrackingByNos(payload, raw, YUANZK);
