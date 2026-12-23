import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap, IntentionalStatusGap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * Deliveright's codes, as its statuses.json records them from the tracking page's script: an
 * order's status as `status:<n>`, and each event type the page shows as `event:<n>`, with the name
 * the page gives it. Event types the page hides are not recorded, and are not read.
 */
interface Entry { readonly code: string; readonly wording: string; readonly stage?: string; readonly note: string }

const STAGES = new Map<string, Stage>();
const NAMES = new Map<string, string>();
const gaps: IntentionalStatusGap[] = [];
for (const { code, wording, stage, note } of statuses.entries as readonly Entry[]) {
  NAMES.set(code, wording);
  if (stage) STAGES.set(code, stage as Stage);
  else gaps.push({ code, note });
}

/** The stage of an order's status code. */
export const deliverightOrderStage = (status: number): Stage | undefined => STAGES.get(`status:${status}`);

/** The tracking page's name for an order's status code. */
export const deliverightOrderName = (status: number): string | undefined => NAMES.get(`status:${status}`);

/** The name the tracking page shows for an event type, or nothing for a type it hides. */
export const deliverightEventName = (type: number): string | undefined => NAMES.get(`event:${type}`);

/** The stage of an event type the tracking page shows. */
export const deliverightEventStage = (type: number): Stage | undefined => STAGES.get(`event:${type}`);

// An order sent back, until the vendor has it.
const WAY_BACK: ReadonlySet<string> = new Set(['status:13', 'status:14', 'status:16', 'event:15', 'event:35', 'event:64', 'event:65', 'event:79']);

/** Whether an order's status or an event has the order on its way back to the vendor. */
export const deliverightWayBack = (code: string): boolean => WAY_BACK.has(code);

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? STAGES.get(code) : undefined),
  gaps,
};
