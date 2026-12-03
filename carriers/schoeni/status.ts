import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The order's status codes and the adapter's wording for a leg's loading, as statuses.json records them. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.code !== undefined && entry.stage)
  .map((entry) => [entry.code!, entry.stage as Stage]));
const WORDINGS: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.code === undefined && entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
/** The German label the page shows for each status code. */
const LABELS: ReadonlyMap<string, string> = new Map(statuses.entries
  .filter((entry) => entry.code !== undefined && entry.language === 'de')
  .map((entry) => [entry.code!, entry.wording]));

/** The stage Schöni gives an order's status code. */
export const schoeniCodeStage = (code: string): Stage | undefined => CODES.get(code);

/** The page's German label for a status code. */
export const schoeniLabel = (code: string): string | undefined => LABELS.get(code);

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) : WORDINGS.get(normalizeStatusWording(wording))),
  gaps: statuses.entries.filter((entry) => !entry.stage).map((entry) => (entry.code !== undefined
    ? { code: entry.code, note: entry.note }
    : { wording: normalizeStatusWording(entry.wording), note: entry.note })),
};
