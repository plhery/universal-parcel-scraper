import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { withoutCarrierNote } from '../aliexpress/status.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly wording: string; readonly stage?: string; readonly unmapped?: boolean; readonly note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

/**
 * Rongding's own rows carry a code beside their English and Chinese; SwiftX's rows, which the
 * tracker copies, carry none. The English wording decides. The map is the wording recorded in
 * `statuses.json`.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.flatMap((entry) => entry.stage
  ? [[normalizeStatusWording(entry.wording), entry.stage as Stage] as const] : []));

/** SwiftX's label, made once the line's facility has the parcel: no scan of it, so no stage. */
const GAPS = ENTRIES.filter((entry) => entry.unmapped)
  .map((entry) => ({ wording: normalizeStatusWording(entry.wording), note: entry.note ?? '' }));
const GAP_WORDINGS = new Set(GAPS.map((gap) => gap.wording));

// A last-mile network's facility taking the parcel in, named by a code that varies: "Parcel received by ABC01.".
const FACILITY_RECEIPT = /^parcel received by [a-z]{2,6}\d{1,3}\.?$/;

// Cainiao's action for a last mile that sends a parcel back up its own line, which the tracker can give as the
// note in place of the sentence Cainiao writes for it.
const SENT_BACK_ACTION = /^last_mile_exception_return_callback$/i;
const SENT_BACK = 'Returned due to reasons such as (misplaced to the wrong site, damaged, undeliverable, etc.)';

/**
 * A scan's wording as Cainiao's own tracker shows it. On the European line the last mile's rows are Cainiao's steps
 * with the courier's note after them, mostly the step again: "Shipment on the way, Carrier note: Shipment on the
 * way", "Carrier update, Carrier note: …".
 */
export function shownRongdingWording(wording: string): string {
  const shown = withoutCarrierNote(wording);
  return SENT_BACK_ACTION.test(shown) ? SENT_BACK : shown;
}

/** The map's stage for a wording, with the courier's note after it or without, null for one that moves nothing. */
function mappedStage(wording: string): Stage | null | undefined {
  const text = normalizeStatusWording(shownRongdingWording(wording));
  if (GAP_WORDINGS.has(text)) return null;
  return WORDINGS.get(text) ?? (FACILITY_RECEIPT.test(text) ? 'in_transit' : undefined);
}

/** A scan's stage: the map, else the shared wording rules, else nothing. */
export function rongdingStage(wording: string): ClassifiedWording | null {
  const mapped = mappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (mapped === null) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** The map reads the scans' wording; a code decides nothing. */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => mappedStage(wording) ?? undefined,
  gaps: GAPS,
};
