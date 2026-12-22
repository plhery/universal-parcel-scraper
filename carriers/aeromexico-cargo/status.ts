import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { code: string; wording: string; stage: string | null; note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;
/** The page's words for goods off their last flight, which it gives the code of any arrival. */
const AVAILABLE = 'Available for delivery';

const entryOf = (code: string, available: boolean): Entry | undefined =>
  ENTRIES.find((entry) => entry.code === code && (entry.wording === AVAILABLE) === available);

/** The page's English wording of a milestone, `available` once every piece is off its last flight. */
export const wordingOf = (code: string, available: boolean): string | undefined => entryOf(code, available)?.wording;

export const aeromexicoStage = (code: string, available: boolean): Stage | undefined =>
  (entryOf(code, available)?.stage ?? undefined) as Stage | undefined;

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? aeromexicoStage(code.toUpperCase(), wording.startsWith(AVAILABLE.toLowerCase())) : undefined),
  gaps: ENTRIES.filter((entry) => entry.stage === null).map((entry) => ({ code: entry.code, note: entry.note ?? '' })),
};
