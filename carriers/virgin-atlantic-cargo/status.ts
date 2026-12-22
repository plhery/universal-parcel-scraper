import type { Stage } from '../../core/status/index.js';
import statuses from './statuses.json' with { type: 'json' };

// Each milestone names its Cargo-IMP status code; the reply words it with the station and flight.
const ENTRIES: ReadonlyMap<string, { wording: string; stage: Stage | null }> = new Map(statuses.entries
  .map(entry => [entry.code, { wording: entry.wording, stage: entry.stage as Stage | null }]));

export const virginAtlanticCargoStage = (code: string): Stage | undefined => ENTRIES.get(code)?.stage ?? undefined;
export const virginAtlanticCargoWording = (code: string): string | undefined => ENTRIES.get(code)?.wording;
