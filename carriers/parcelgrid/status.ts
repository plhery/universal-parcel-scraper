import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap, type IntentionalStatusGap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code: string; readonly wording: string; readonly stage?: string; readonly note: string }

const ENTRIES = statuses.entries as readonly Entry[];

/** ParcelGrid's status codes, as its statuses.json records them. */
const CODES: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.stage).map((entry) => [entry.code, entry.stage as Stage]));
/** The label the tracker gives each code, which a step keeps as its wording. */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
const LABELS: ReadonlyMap<string, string> = new Map(ENTRIES.filter((entry) => entry.stage).map((entry) => [entry.code, entry.wording]));

// The tracker's not-found answer, which is not a scan.
const gaps: IntentionalStatusGap[] = ENTRIES.filter((entry) => !entry.stage)
  .map(({ code, note }) => ({ code, note }));

/** The label ParcelGrid gives a status code, when its statuses.json records it. */
export const parcelgridLabel = (code: string): string | undefined => LABELS.get(code);

/** A step's stage: its status code, else ParcelGrid's own label, else the shared rules, else nothing. */
export function parcelgridStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = CODES.get(code) ?? WORDINGS.get(normalizeStatusWording(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) : undefined) ?? WORDINGS.get(wording),
  gaps,
};
