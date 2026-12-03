import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

type Entry = { code?: string; wording: string; stage?: string; note: string };
const ENTRIES = statuses.entries as Entry[];
// The record's status codes, with the page's label for each, and the wordings of the scans it relays.
const CODED: ReadonlyMap<string, Entry> = new Map(ENTRIES.filter((entry) => entry.code).map((entry) => [entry.code!, entry]));
const key = (wording: string) => wording.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
const WORDED: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => !entry.code && entry.stage)
  .map((entry) => [key(entry.wording), entry.stage as Stage]));

export const onlineWorldwideCodeStage = (code: string): Stage | undefined => CODED.get(code)?.stage as Stage | undefined;
export const onlineWorldwideCodeLabel = (code: string): string | undefined => CODED.get(code)?.wording;
export const onlineWorldwideScanStage = (wording: string): Stage | undefined => WORDED.get(key(wording));

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? onlineWorldwideCodeStage(code) : wording ? onlineWorldwideScanStage(wording) : undefined),
  gaps: [...CODED].filter(([, entry]) => !entry.stage).map(([code, entry]) => ({ code, note: entry.note })),
};
