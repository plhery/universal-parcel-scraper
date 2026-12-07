import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code?: string; readonly wording?: string; readonly stage?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

// The tracker's shipment status (`shipmentTrackingStatus`), which its status bar reads in lower case.
const CODES: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.code && entry.stage)
  .map((entry) => [entry.code!.toLowerCase(), entry.stage as Stage]));
// Scan wordings recorded beside the codes.
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => !entry.code && entry.wording && entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording!), entry.stage as Stage]));

/** The stage of the tracker's shipment status, such as `created` or `in transit`. */
export const purolatorInternationalStatusStage = (code: string): Stage | undefined => CODES.get(code.trim().toLowerCase());

/** A scan's stage: the wording recorded in `statuses.json`, else the shared wording rules, else nothing. */
export function purolatorInternationalScanStage(wording: string): ClassifiedWording | null {
  const mapped = WORDINGS.get(normalizeStatusWording(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? purolatorInternationalStatusStage(code) : undefined) ?? WORDINGS.get(wording),
  gaps: [],
};
