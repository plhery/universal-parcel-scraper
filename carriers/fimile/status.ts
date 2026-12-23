import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The tracking page's event types, as its statuses.json records them: the page's English wording and the stage. */
const WORDINGS: ReadonlyMap<string, string> = new Map(statuses.entries.map((entry) => [entry.code, entry.wording]));
const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.stage)
  .map((entry) => [entry.code, entry.stage as Stage]));

/** An event type as the tracking page compares it: snake case, lower case. */
export const snakeCode = (value: string): string => value.trim()
  .replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[\s-]+/g, '_').toLowerCase();

/** The other names the tracking page reads as one of its event types, mostly its freight partner's codes. */
const ALIASES: ReadonlyMap<string, string> = new Map([
  ['cob', 'in_transit'],
  ['wpp', 'awaiting_pick_up'],
  ['enroutetodelivery', 'out_for_delivery'],
  ['driver_assigned', 'driverallocated'],
  ['picked_up', 'pick_up_completed'],
  ['pickup_completed', 'pick_up_completed'],
  ['in_transit_picked_up', 'pick_up_completed'],
  ['intransit_pickedup', 'pick_up_completed'],
]);

/** The event type the tracking page reads a code as. */
export function fimileCode(raw: string): string {
  const code = snakeCode(raw);
  if (WORDINGS.has(code)) return code;
  if (code.startsWith('departed_service_center_in_')) return 'departed_service_center';
  if (code.includes('arrived_in')) return 'at_stop';
  if (code.includes('pick_up_rescheduled')) return 'pick_up_rescheduled';
  return ALIASES.get(code) ?? code;
}

/** Whether the tracking page has its own wording for the event type. */
export const isFimileCode = (code: string): boolean => WORDINGS.has(fimileCode(code));

/** The tracking page's English wording for an event type. */
export const fimileWording = (code: string): string | undefined => WORDINGS.get(fimileCode(code));

/** The stage of an event type. */
export const fimileStage = (code: string): Stage | undefined => STAGES.get(fimileCode(code));

/** Whether an event type is a return whose words do not say so: back at Fimile's own warehouse, on its way to its sender. */
export const fimileReturnAtWarehouse = (code: string): boolean => fimileCode(code) === 'return_received';

/** The event types without a stage are notices: each keeps the stage of the scan before it. */
export const statusMap: CarrierStatusMap = {
  codeKey: fimileCode,
  stage: (code) => (code ? fimileStage(code) : undefined),
  gaps: statuses.entries.filter((entry) => !entry.stage)
    .map((entry) => ({ code: entry.code, note: entry.note ?? 'A notice: it keeps the stage of the scan before it.' })),
};
