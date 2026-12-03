/**
 * Tclogx's (唐朝物流) tracking page, `track.tclogx.com/tracking.html?track=<n>`, posts the number to
 * `wl.tclogx.com/index/Index/trajectoryOrderDetail` as `order_number[]`, read by the system's shared trajectory reader.
 */
import type { CarrierResult } from '../../core/result/index.js';
import type { StepRecorder } from '../../core/telemetry/index.js';
import { parseTrajectoryReply, trajectoryAdapter, trajectoryNumber, TrajectoryTracker, type TrajectoryTenant } from './trajectory.js';

export const TENANT: TrajectoryTenant = {
  carrier: 'tclogx',
  provider: 'Tclogx',
  lookup: 'https://wl.tclogx.com/index/Index/trajectoryOrderDetail',
  page: 'https://track.tclogx.com/tracking.html?track=',
};

/** A Tclogx number, upper case and without spaces. */
export const normalizeTclogxNumber = (raw: string): string => trajectoryNumber(TENANT, raw);

/** The reply for one number, as the shared reader reads it. */
export const parseTclogxReply = (body: string, raw: string): CarrierResult => parseTrajectoryReply(TENANT, body, raw);

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class TclogxTracker extends TrajectoryTracker {
  constructor(options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {
    super(TENANT, options);
  }
}

export const adapter = trajectoryAdapter(TENANT);
