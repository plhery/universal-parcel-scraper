import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { code: string; wording: string; stage?: string; note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

const BY_CODE: ReadonlyMap<string, Entry> = new Map(ENTRIES.map(entry => [entry.code, entry]));
const BY_WORDING: ReadonlyMap<string, Entry> = new Map(ENTRIES.map(entry => [normalizeStatusWording(entry.wording), entry]));

/** A move's name on the tracking page, or its code when the page has no name for it either. */
export const hapagMove = (code: string): string => BY_CODE.get(code)?.wording ?? code;

/** The stage of a container's move by its code, when the code alone decides it. */
export const hapagStage = (code: string): Stage | undefined => BY_CODE.get(code)?.stage as Stage | undefined;

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? hapagStage(code) : BY_WORDING.get(wording)?.stage as Stage | undefined),
  gaps: ENTRIES.filter(entry => !entry.stage).flatMap(entry => [{ code: entry.code, note: entry.note ?? '' },
    { wording: normalizeStatusWording(entry.wording), note: entry.note ?? '' }]),
  wholeWording: true,
};
