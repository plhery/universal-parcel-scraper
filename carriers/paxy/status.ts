import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

type Entry = { code?: string; wording: string; stage?: string; note: string };
const entries: readonly Entry[] = statuses.entries;

/** The tracker's states, by code, and the tracking page's English label for each. */
const CODES: ReadonlyMap<string, Stage> = new Map(entries.filter((entry) => entry.code && entry.stage)
  .map((entry) => [entry.code!, entry.stage as Stage]));
const LABELS: ReadonlyMap<string, string> = new Map(entries.filter((entry) => entry.code).map((entry) => [entry.code!, entry.wording]));
const WORDINGS: ReadonlyMap<string, Stage> = new Map(entries.filter((entry) => entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** The tracking page's English label for a state, or undefined for a state the page does not show. */
export const paxyStateLabel = (code: string): string | undefined => LABELS.get(code);

/** The stage of a state, or undefined for a state that says nothing of where the parcel is. */
export const paxyStateStage = (code: string): Stage | undefined => CODES.get(code);

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) : WORDINGS.get(wording)),
  wholeWording: true,
  gaps: entries.filter((entry) => entry.code && !entry.stage).map((entry) => ({ code: entry.code!, note: entry.note })),
};
