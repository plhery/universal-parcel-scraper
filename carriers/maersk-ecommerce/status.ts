import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code: string; readonly wording: string; readonly stage?: string; readonly note?: string }
/** Maersk's own codes are five digits; TrackYourParcel's are the headings of its scans. */
const ENTRIES: readonly Entry[] = statuses.entries.filter((entry) => /^\d{5}$/.test(entry.code));
const HEADINGS: ReadonlyMap<string, Stage> = new Map(statuses.entries.filter((entry) => !/^\d{5}$/.test(entry.code))
  .map((entry) => [headingKey(entry.code, entry.wording), entry.stage as Stage]));

/**
 * Maersk eCommerce codes its own scans 70000 to 72999 and the scans it relays
 * from the last-mile carrier 77000 onwards. The map is the codes recorded in
 * `statuses.json`.
 */
const CODES: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.stage)
  .map((entry) => [entry.code, entry.stage as Stage]));

/** The codes recorded without a stage: notices that move nothing, so the scan before keeps its stage. */
const NOTICES: ReadonlyMap<string, string> = new Map(ENTRIES.filter((entry) => !entry.stage)
  .map((entry) => [entry.code, entry.note ?? '']));

/**
 * The groups of the tracker's progress rail, for a code the map does not
 * know whose wording says nothing. A delivery needs its code or its wording:
 * the group alone is not proof of one.
 */
const GROUPS: ReadonlyMap<string, Stage> = new Map([
  ['expecting parcel', 'registered'],
  ['in transit', 'in_transit'],
  ['out for delivery', 'out_for_delivery'],
]);

// A last-mile carrier's note on a parcel, "Lastmile Notice: Parcel data updated", says nothing of where it is.
const NOTICE = /^lastmile notice\b/i;

/**
 * A scan's stage: its code, else none for a notice, else what its wording says happened (the last-mile carriers' codes
 * for a delivery or a missed one are many), else its exception flag, else its group.
 */
export function maerskStage(code: string, description: string, group: string, exception: boolean): ClassifiedWording | null {
  const mapped = CODES.get(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (NOTICES.has(code)) return null;
  const worded = classifyWording(NOTICE.test(description) ? '' : description, 'in_transit');
  if (worded.source !== 'none' && worded.stage !== 'in_transit') return worded;
  if (exception) return { stage: 'exception', source: 'carrier_map' };
  const grouped = GROUPS.get(group.trim().toLowerCase());
  return grouped ? { stage: grouped, source: 'carrier_map' } : null;
}

function headingKey(heading: string, wording: string): string {
  return `${normalizeStatusWording(heading)}\n${normalizeStatusWording(wording)}`;
}

/**
 * The stage of a TrackYourParcel scan's heading, or of the words under it where they say more, as an arrival at a
 * pickup point under "In Transit". `statuses.json` records a heading alone with itself as its wording.
 */
function headingStage(heading: string, wording: string): Stage | undefined {
  return HEADINGS.get(headingKey(heading, wording)) ?? HEADINGS.get(headingKey(heading, heading));
}

const RETURN_DELIVERED = headingKey('Delivered', 'Delivered return');
const WAY_BACK: ReadonlySet<string> = new Set(['Unknown Return', 'Returned at Warehouse'].map(normalizeStatusWording));

/** "Returned to sender", under whichever heading but the shop's own, sends the parcel back. */
const isSentBack = (heading: string, wording: string): boolean =>
  normalizeStatusWording(wording) === 'returned to sender' && normalizeStatusWording(heading) !== 'returned to customer';

/**
 * Whether a TrackYourParcel scan is of a parcel on its way back to the shop: sent back, delivered back by the last-mile
 * carrier or at the warehouse. "Returned to Customer" is the shop having it.
 */
export function trackYourParcelWayBack(heading: string, wording: string): boolean {
  return WAY_BACK.has(normalizeStatusWording(heading)) || headingKey(heading, wording) === RETURN_DELIVERED || isSentBack(heading, wording);
}

/** A TrackYourParcel scan's stage: the map's, else what its words or its heading say, else none. */
export function trackYourParcelStage(heading: string, wording: string): ClassifiedWording | null {
  const mapped = isSentBack(heading, wording) ? 'exception' : headingStage(heading, wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  return [wording, heading].map((words) => classifyWording(words)).find((read) => read.source !== 'none') ?? null;
}

/** By code, or by TrackYourParcel's heading and the words under it. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) ?? headingStage(code, wording) : undefined),
  gaps: [...NOTICES].map(([code, note]) => ({ code, note })),
};
