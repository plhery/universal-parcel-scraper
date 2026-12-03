/**
 * KYM's (跨运马) tracking page, `track.kymexpress.com/?track=<n>`, runs on the tracking system Tclogx uses and posts the
 * number to `wl.kymexpress.com/index/Index/trajectoryOrderDetail` as `order_number[]`, read by that system's shared
 * trajectory reader.
 */
import type { CarrierResult } from '../../core/result/index.js';
import type { StepRecorder } from '../../core/telemetry/index.js';
import { parseTrajectoryReply, trajectoryAdapter, trajectoryNumber, TrajectoryTracker, type TrajectoryTenant } from '../tclogx/trajectory.js';

export const TENANT: TrajectoryTenant = {
  carrier: 'kym-express',
  provider: 'KYM Express',
  lookup: 'https://wl.kymexpress.com/index/Index/trajectoryOrderDetail',
  page: 'https://track.kymexpress.com/?track=',
};

/** A KYM number, upper case and without spaces. */
export const normalizeKymExpressNumber = (raw: string): string => trajectoryNumber(TENANT, raw);

/** The reply for one number, as the shared reader reads it. */
export const parseKymExpressReply = (body: string, raw: string): CarrierResult => parseTrajectoryReply(TENANT, body, raw);

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class KymExpressTracker extends TrajectoryTracker {
  constructor(options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {
    super(TENANT, options);
  }
}

export const adapter = trajectoryAdapter(TENANT);
