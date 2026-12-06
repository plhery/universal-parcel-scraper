import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .flatMap(entry => (entry.stage ? [[normalizeStatusWording(entry.wording), entry.stage as Stage] as const] : [])));

/**
 * GFS's estimates of the flight's departure and arrival, which it lists among the scans once the flight is
 * booked: dated when GFS wrote them, without the times they estimate.
 */
const ESTIMATE = /^estimated time of\b/;
const ESTIMATE_NOTE = "GFS's estimate of its flight, dated when GFS wrote it, without the time it estimates. An estimate, not a scan: the adapter leaves it out of the history.";

/** Whether a GFS row, by its `normalizeStatusWording` wording, is an estimate rather than a scan. */
export function gfsEstimate(wording: string): boolean {
  return ESTIMATE.test(wording);
}

/** The stage of a GFS Express scan by its `normalizeStatusWording` wording. */
export function gfsStage(wording: string): Stage | undefined {
  return STAGES.get(wording);
}

/** A scan of GFS's as a universal provider relays it under GFS's name: its own wording, read by this map. */
export function gfsRelayedScan(label: string): { stage: Stage; wording: string } | undefined {
  const stage = gfsStage(normalizeStatusWording(label));
  return stage && { stage, wording: label.trim() };
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => gfsStage(wording),
  gaps: [],
  gapNote: (_code, wording) => (gfsEstimate(wording) ? ESTIMATE_NOTE : undefined),
  wholeWording: true,
};
