import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The rows' wordings the map stages; none has been seen yet.
const ENTRIES = statuses.entries as ReadonlyArray<{ wording: string; stage: string }>;
const WORDED: ReadonlyMap<string, Stage> = new Map(ENTRIES.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** The stage HKA Express's map gives a row by its wording; other rows take the shared wording rules. */
export const statusMap: CarrierStatusMap = { stage: (_code, wording) => WORDED.get(normalizeStatusWording(wording)), gaps: [] };
