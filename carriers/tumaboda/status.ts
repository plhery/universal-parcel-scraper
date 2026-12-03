import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap, type IntentionalStatusGap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code?: string; readonly wording: string; readonly stage?: string; readonly note: string }

const ENTRIES = statuses.entries as readonly Entry[];
const CODED = ENTRIES.filter((entry) => entry.code !== undefined && entry.stage);

/** TumaBoda's status codes, as its statuses.json records them. */
const CODES: ReadonlyMap<string, Stage> = new Map(CODED.map((entry) => [entry.code!, entry.stage as Stage]));
/** The step the tracking frame shows each code under. */
const LABELS: ReadonlyMap<string, string> = new Map(CODED.map((entry) => [entry.code!, entry.wording]));
const WORDINGS: ReadonlyMap<string, Stage> = new Map(CODED.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

// The tracker's not-found answer, which is not a scan.
const gaps: IntentionalStatusGap[] = ENTRIES.filter((entry) => !entry.stage)
  .map(({ wording, note }) => ({ wording: normalizeStatusWording(wording), note }));

/** The words the tracking frame shows for a status code: its step, or the code itself. */
export const tumabodaLabel = (code: string): string => LABELS.get(code) ?? code.replace(/_/g, ' ');

/** A status code's or a step's stage: TumaBoda's own map, else the shared rules on its words, else nothing. */
export function tumabodaStage(code: string | null, wording: string): ClassifiedWording | null {
  const mapped = (code ? CODES.get(code) : undefined) ?? WORDINGS.get(normalizeStatusWording(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) : undefined) ?? WORDINGS.get(wording),
  gaps,
};
