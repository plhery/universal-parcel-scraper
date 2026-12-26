import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code?: string; readonly stage?: string | null; readonly note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

/** The stages of the scans Lindao's rows name, as recorded in `statuses.json`. */
const CODES: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter(entry => entry.code && entry.stage)
  .map(entry => [entry.code!, entry.stage as Stage]));

// The flight due at the airport named: listed without a stage, as it is still to come.
const NOTICES = ENTRIES.flatMap(entry => (entry.code && !entry.stage ? [{ code: entry.code, note: entry.note ?? '' }] : []));

export function lindaoStage(code: string): Stage | undefined {
  return CODES.get(code);
}

export const statusMap: CarrierStatusMap = { stage: code => (code ? CODES.get(code) : undefined), gaps: NOTICES };
