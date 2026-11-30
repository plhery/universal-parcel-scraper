import type { CarrierResult } from '../../core/result/index.js';
import type { TrackingByNosTenant } from '../cttyex/adapter.js';
import { normalizeTrackingByNosNumber, parseTrackingByNos } from '../cttyex/parser.js';
import { HANBANG_NOT_FOUND, hanbangMappedStage, hanbangStage } from './status.js';

export const PROVIDER = 'Hanbang';
export const CARRIER = 'hanbang';
/** The lookup the tracking page on www.hbgyl.site makes; the bare domain does not answer. */
export const HANBANG_API = 'https://www.hbgyl.site/index/tracknumber/getTrackingByNos';

/** A number for Hanbang's tracker, in capitals. No Hanbang number is public, so the rule is the system's. */
export function normalizeHanbangNumber(raw: string): string {
  return normalizeTrackingByNosNumber(raw, PROVIDER);
}

/**
 * Hanbang's tracker, CTTYEX's system on Hanbang's host. No Hanbang reply with scans has been seen:
 * its rows keep their wall clocks, and its array is read whether it comes as it is or encoded once
 * more, as the system's trackers send it.
 */
export const HANBANG: TrackingByNosTenant = { carrier: CARRIER, provider: PROVIDER, api: HANBANG_API,
  normalize: normalizeHanbangNumber, stage: hanbangStage, summaryStage: hanbangMappedStage, notFound: HANBANG_NOT_FOUND,
  wallClocks: true, encodedTwice: true };

/** Hanbang's reply for one number, in the system's form. */
export const parseHanbang = (payload: unknown, raw: string): CarrierResult => parseTrackingByNos(payload, raw, HANBANG);
