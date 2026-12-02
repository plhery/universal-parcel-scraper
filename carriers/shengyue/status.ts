import type { Stage } from '../../core/status/index.js';

// The Hualei platform's own rows Shengyue's tracker relays, by their `normalizeStatusWording` wording. The rest, the
// line's and the delivery carrier's English, take the shared wording rules.
const WORDINGS: ReadonlyMap<string, Stage> = new Map([
  // The order's data, sent before the parcel reaches a warehouse.
  ['货物电子信息已经收到', 'registered'],
  // The parcel leaving the warehouse that took it in, on its way to the export.
  ['货物离开操作中心', 'in_transit'],
  // The export's clearance at the origin, then the flight's departure and arrival.
  ['出口报关已放行', 'in_transit'],
  ['航班已离港', 'in_transit'],
  ['航班已抵达', 'in_transit'],
]);

/** The stage Shengyue's map gives a row, by its `normalizeStatusWording` wording; its rows come without a code. */
export function shengyueStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.get(wording);
}
