import type { CarrierResult } from '../../core/result/index.js';
import { boeStage } from './status.js';
import { normalizeTrackingprodNumber, parseTrackingprod, TRACKINGPROD_MAX_BYTES, type TrackingprodTenant } from './trackingprod.js';

export const PROVIDER = 'Best Overnite Express';
export const BOE_MAX_BYTES = TRACKINGPROD_MAX_BYTES;

/** The lookup the tracking widget on bestovernite.com makes for a PRO number. */
export const BOE_API = 'https://trackingprod.bestovernite.com/api/Tracking/GetTrackingDetails';

export const BOE_TENANT: TrackingprodTenant = {
  id: 'best-overnite-express', provider: PROVIDER, name: 'Best Overnite', api: BOE_API, stage: boeStage,
};

/**
 * A Best Overnite PRO number in the nine digits the service gives it; anything
 * else is not one it issues. The service pads a shorter number with zeros and
 * answers for whichever PRO that makes, so only whole PRO numbers are sent.
 */
export const normalizeBoeNumber = (raw: string): string => normalizeTrackingprodNumber(BOE_TENANT, raw);

/** The reply of the widget's lookup for one PRO number; see [trackingprod.ts](trackingprod.ts). */
export const parseBoe = (payload: unknown, raw: string): CarrierResult => parseTrackingprod(BOE_TENANT, payload, raw);
