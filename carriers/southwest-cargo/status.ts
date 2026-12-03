import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

type Entry = { code?: string; wording: string; stage?: string };
const ENTRIES: readonly Entry[] = statuses.entries;

/** Southwest's air waybill and lot status codes, as its tracker's script names them. */
const CODES: ReadonlyMap<string, Entry> = new Map(ENTRIES.flatMap((entry) => (entry.code ? [[entry.code, entry] as const] : [])));
/** The steps of the tracking details page, which the adapter gives as scans. */
const STEPS: ReadonlyMap<string, Stage> = new Map(ENTRIES.flatMap((entry) => (!entry.code && entry.stage
  ? [[normalizeStatusWording(entry.wording), entry.stage as Stage] as const] : [])));

/** The status code Southwest gives a count or document mismatch: no stage of its own. */
export const DISCREPANCY = 'DISC';

/** The stage of a Southwest air waybill or lot status code. */
export const southwestCodeStage = (code: string): Stage | undefined => CODES.get(code.trim().toUpperCase())?.stage as Stage | undefined;

/** The tracker's name for a Southwest air waybill or lot status code. */
export const southwestCodeWording = (code: string): string | undefined => CODES.get(code.trim().toUpperCase())?.wording;

/** The stage of one of the tracking details page's steps. */
export const southwestStepStage = (wording: string): Stage | undefined => STEPS.get(normalizeStatusWording(wording));

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? southwestCodeStage(code) : southwestStepStage(wording)),
  gaps: [{ code: DISCREPANCY, note: 'A count or document mismatch a station records; the freight usually moves on, so it keeps the stage before it.' }],
  wholeWording: true,
};
