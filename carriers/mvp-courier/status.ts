import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The platform's status codes, with the Greek wording the tracking page shows for each, as statuses.json records them. */
const LABELS: ReadonlyMap<string, string> = new Map(statuses.entries.map((entry) => [entry.code, entry.wording]));
const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.stage)
  .map((entry) => [entry.code, entry.stage as Stage]));
const GAPS = statuses.entries.filter((entry) => !entry.stage);

/** The route rows the tracking page hides: the route's assignment, preparation finished and end. */
const HIDDEN_ROUTE_CODES: ReadonlySet<string> = new Set(['RouteEnd', 'WebAssigned', 'PickingCompleted']);

/** The Greek wording the tracking page shows for a status code, or undefined for a code it does not name. */
export const mvpLabel = (code: string): string | undefined => LABELS.get(code);

/** The stage of a status code, or undefined for a code that sets none. */
export const mvpCodeStage = (code: string): Stage | undefined => STAGES.get(code);

/** Whether the tracking page hides the row: a route's assignment, finished preparation or end. */
export const isHiddenMvpRow = (code: string, table: string): boolean => table === 'routes' && HIDDEN_ROUTE_CODES.has(code);

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? STAGES.get(code) : undefined),
  gaps: GAPS.map((entry) => ({ code: entry.code, note: entry.note })),
};
