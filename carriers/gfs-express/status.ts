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

/** GFS's notice, repeated every few days whatever happens, that it is trying to deliver the order. */
export function gfsTrying(description: string): boolean {
  return normalizeStatusWording(description).startsWith('we are trying to deliver your order');
}

/** The stage of a GFS Express scan by its `normalizeStatusWording` wording. */
export function gfsStage(wording: string): Stage | undefined {
  return STAGES.get(wording);
}

const CALL_NOTE = "GFS's call centre calling the customer after a round that did not deliver: a notice, not a movement, so the parcel keeps the stage it had.";

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => gfsStage(wording),
  gaps: ['Callcenter call - Start', 'Callcenter call - Phone call']
    .map(wording => ({ wording: normalizeStatusWording(wording), note: CALL_NOTE })),
  gapNote: (_code, wording) => (gfsEstimate(wording) ? ESTIMATE_NOTE : undefined),
  wholeWording: true,
};
