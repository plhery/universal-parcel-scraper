import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The tracking page's status codes, as its statuses.json records them. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.stage)
  .map((entry) => [entry.code, entry.stage as Stage]));
/** The page's notices that move nothing: the scan before keeps the stage. */
const NOTICES: ReadonlyMap<string, string> = new Map(statuses.entries
  .filter((entry) => !entry.stage)
  .map((entry) => [entry.code, entry.note ?? 'A notice: the scan before keeps the stage.']));

/** The tracking page's English label for a code, from its statuses.json. */
const LABELS: ReadonlyMap<string, string> = new Map(statuses.entries.map((entry) => [entry.code, entry.wording]));

/** Whether the page knows the code, so it can word a scan that comes without words. */
export const blueskyLabel = (code: string): string | undefined => LABELS.get(code);

/** A scan's stage: its code's, unless the code is a notice, else the shared rules on its words, else nothing. */
export function blueskyStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = CODES.get(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (NOTICES.has(code)) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODES.get(code) : undefined),
  gaps: [...NOTICES].map(([code, note]) => ({ code, note })),
};
