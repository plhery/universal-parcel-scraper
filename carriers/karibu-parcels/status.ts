import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap, type IntentionalStatusGap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code?: string; readonly wording: string; readonly stage?: string; readonly note: string }

const ENTRIES = statuses.entries as readonly Entry[];
const CODED = ENTRIES.filter((entry) => entry.code !== undefined);

/** Karibu Parcels' status codes, as its statuses.json records them. */
const CODES: ReadonlyMap<string, Stage> = new Map(CODED.filter((entry) => entry.stage).map((entry) => [entry.code!, entry.stage as Stage]));
/** The label the tracking form shows for each code, which a step keeps as its wording. */
const LABELS: ReadonlyMap<string, string> = new Map(CODED.map((entry) => [entry.code!, entry.wording]));
const WORDINGS: ReadonlyMap<string, Stage> = new Map(CODED.filter((entry) => entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

// Codes that keep the stage before them, and the tracker's not-found message, which is not a scan.
// A step's label keeps its code's gap when it comes without the code.
const gaps: IntentionalStatusGap[] = ENTRIES.filter((entry) => !entry.stage)
  .flatMap(({ code, wording, note }) => [...(code ? [{ code, note }] : []), { wording: normalizeStatusWording(wording), note }]);

/** The label the tracking form shows for a status code: its own, or the code itself. */
export const karibuLabel = (code: string): string => LABELS.get(code) ?? code.replace(/_/g, ' ');

/** A status code's stage: Karibu Parcels' own map, else the shared rules on its label, else nothing. */
export function karibuStage(code: string): ClassifiedWording | null {
  if (LABELS.has(code)) {
    const mapped = CODES.get(code);
    return mapped ? { stage: mapped, source: 'carrier_map' } : null;
  }
  const worded = classifyWording(karibuLabel(code), 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) : WORDINGS.get(wording)),
  gaps,
};
