import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The booked flight's times are written after the label, by month and day or with the year: "Estimated Time of
// Departure11/30 03:35". They become an ellipsis.
const ESTIMATED_TIME = /^(estimated time of (?:departure|arrival)) ?(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}) \d{1,2}:\d{2}(?::\d{2})?$/;
const key = (wording: string): string => normalizeStatusWording(wording).replace(ESTIMATED_TIME, '$1…');

const { ROWS, NOTICES } = (() => {
  const rows = new Map<string, Stage>();
  const notices = new Map<string, string>();
  for (const entry of statuses.entries as readonly { wording: string; stage?: string; note?: string }[]) {
    if (entry.stage) rows.set(key(entry.wording), entry.stage as Stage);
    else notices.set(key(entry.wording), entry.note!);
  }
  return { ROWS: rows as ReadonlyMap<string, Stage>, NOTICES: notices as ReadonlyMap<string, string> };
})();

/**
 * A row's stage: OCK's rows by their recorded wording, else the shared wording rules, else nothing. A notice, recorded
 * without a stage, has none: the parcel keeps the one it had.
 */
export function ockStage(wording: string): ClassifiedWording | null {
  const row = key(wording);
  const seen = ROWS.get(row);
  if (seen) return { stage: seen, source: 'carrier_map' };
  if (NOTICES.has(row)) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => ROWS.get(key(wording)),
  gaps: [],
  gapNote: (_code, wording) => NOTICES.get(key(wording)),
};
