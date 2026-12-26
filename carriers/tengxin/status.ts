import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code: string; readonly stage: string | null; readonly note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;
const NAMES: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.stage).map((entry) => [entry.code, entry.stage as Stage]));
const NOTICES = ENTRIES.flatMap((entry) => (entry.stage ? [] : [{ code: entry.code, note: entry.note ?? '' }]));

/** Whether a label only names the day the vessel is expected to leave or arrive: a forecast, not a scan. */
export const isTengxinNotice = (name: string): boolean => NOTICES.some(({ code }) => code === name);

/**
 * TENGXIN's map: a row by its `trackName`, the tracker's label for the step, or an order by its `status`. Other
 * rows take the shared wording rules.
 */
export const statusMap: CarrierStatusMap = { stage: (code) => (code ? NAMES.get(code) : undefined), gaps: NOTICES };
