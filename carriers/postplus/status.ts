import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The event codes the tracking page's script names, with the stage statuses.json gives each. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.stage)
  .map((entry) => [entry.code, entry.stage as Stage]));

/** The codes of notices, which the page shows greyed out and which move nothing. */
const NOTICE_NOTE = 'A notice the tracking page shows greyed out: it keeps the stage of the scan before it.';
const GAPS = statuses.entries.filter((entry) => !entry.stage).map((entry) => ({ code: entry.code, note: NOTICE_NOTE }));
const NOTICES: ReadonlySet<string> = new Set(GAPS.map(({ code }) => code));

/**
 * The stage of each event category, for a code the page's script does not name. Customs is a
 * customs step; the others are movements. The page reads `Info` as a notice.
 */
const CATEGORIES: ReadonlyMap<string, Stage> = new Map([
  ['Creation', 'registered'],
  ['AirTransport', 'in_transit'],
  ['Terminal', 'in_transit'],
  ['Customs', 'customs'],
  ['Transit', 'in_transit'],
  ['AtDestination', 'in_transit'],
  ['LastMileDelivery', 'in_transit'],
  ['ReturnHandling', 'in_transit'],
]);

/** The codes that start the trip back to the sender: later movements are the return. */
export const RETURN_CODES: ReadonlySet<string> = new Set(['RETURNED', 'RETURN_ARRIVAL_SCAN']);

/** Whether the page reads the event as a notice: an INFO code or the `Info` category. */
export const isPostPlusNotice = (code: string, category: string): boolean => NOTICES.has(code) || category === 'Info';

/**
 * An event's stage: its code, else its message by the shared rules, else its category; a
 * notice has none.
 */
export function postPlusStage(code: string, category: string, message: string): ClassifiedWording | null {
  if (isPostPlusNotice(code, category)) return null;
  const mapped = CODES.get(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = message ? classifyWording(message, 'in_transit') : null;
  if (worded && worded.source !== 'none') return worded;
  const grouped = CATEGORIES.get(category);
  return grouped ? { stage: grouped, source: 'carrier_map' } : null;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODES.get(code) : undefined),
  gaps: GAPS,
};
