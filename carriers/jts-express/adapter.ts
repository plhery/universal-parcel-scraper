import type { CarrierResult } from '../../core/result/index.js';
import { parseTrackingprod, trackingprodAdapter, type TrackingprodTenant } from '../best-overnite-express/trackingprod.js';
import { jtsStage } from './status.js';

/** The lookup the tracking widget on jtsexpress.com makes for a PRO number. */
export const JTS_API = 'https://trackingprod.jtsexpress.com/api/Tracking/GetTrackingDetails';

export const JTS_TENANT: TrackingprodTenant = {
  id: 'jts-express', provider: 'jts-express', name: 'JTS Express', api: JTS_API, stage: jtsStage,
};

/** The reply of the widget's lookup for one PRO number. */
export const parseJts = (payload: unknown, raw: string): CarrierResult => parseTrackingprod(JTS_TENANT, payload, raw);

export const adapter = trackingprodAdapter(JTS_TENANT);
