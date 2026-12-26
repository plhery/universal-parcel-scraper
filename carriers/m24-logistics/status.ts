import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import evidence from './statuses.json' with { type: 'json' };

interface Entry { readonly code: string; readonly stage: string | null; readonly note?: string }
const ENTRIES: readonly Entry[] = evidence.entries;
/** M24's parcel status ids, which every scan carries. */
const CODES: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.stage).map((entry) => [entry.code, entry.stage as Stage]));
// The id of a notice, the courier's delivery day, which moves nothing.
const NOTICES = ENTRIES.flatMap((entry) => (entry.stage ? [] : [{ code: entry.code, note: entry.note ?? '' }]));

/** A scan's stage: its status id, else the shared wording rules, else nothing. */
export function m24Stage(code: string, wording: string): ClassifiedWording | null {
  const mapped = CODES.get(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (NOTICES.some((notice) => notice.code === code)) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** The map reads a scan's status id. The shared wording rules are not the carrier's map. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    const staged = code ? m24Stage(code, wording) : null;
    return staged?.source === 'carrier_map' ? staged.stage : undefined;
  },
  gaps: NOTICES,
};
