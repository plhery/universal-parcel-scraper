import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** One of a shipment's summary statuses: the tracker's name for it and its stage. */
interface CjPacketSummary {
  readonly wording: string;
  readonly stage: Stage;
  /** A summary that spans several legs: the newest scan says which, when it is no earlier. */
  readonly scansDecide?: boolean;
}

/**
 * The shipment's `status`, as the tracker's tabs name and describe it.
 * Dispatched is the parcel leaving CJ's warehouse with the line; En Route
 * covers the export airport, the flight and the destination's airport;
 * Arrived Courier Facility covers the destination's sorting centre and its
 * customs clearance. Unsuccessful Delivery is a parcel the courier could not
 * deliver for a wrong address or recipient.
 */
const SUMMARIES = new Map<number, CjPacketSummary>([
  [0, { wording: 'Processing', stage: 'registered', scansDecide: true }],
  [1, { wording: 'Dispatched', stage: 'accepted', scansDecide: true }],
  [2, { wording: 'En Route', stage: 'in_transit', scansDecide: true }],
  [3, { wording: 'Arrived Courier Facility', stage: 'in_transit', scansDecide: true }],
  [4, { wording: 'Out for Delivery', stage: 'out_for_delivery' }],
  [5, { wording: 'Available for Pickup', stage: 'ready_for_pickup' }],
  [6, { wording: 'Unsuccessful Delivery', stage: 'exception' }],
  [7, { wording: 'Delivered', stage: 'delivered' }],
]);

export function cjPacketSummary(code: number): CjPacketSummary | undefined {
  return SUMMARIES.get(code);
}

// The stages a summary that spans several legs leaves to the scans, in order.
const LEGS: readonly Stage[] = ['registered', 'accepted', 'in_transit', 'customs'];

/** The shipment's stage: its summary, or the newest staged scan within a summary that spans several legs. */
export function cjPacketCurrentStage(summary: CjPacketSummary | undefined, scanned: Stage | undefined): Stage | undefined {
  if (!summary) return scanned;
  if (summary.scansDecide && scanned && LEGS.indexOf(scanned) >= LEGS.indexOf(summary.stage)) return scanned;
  return summary.stage;
}

// A clause that sends the reader to someone's support, with whatever follows it.
const CONTACT = /\s*[,，;；]\s*(?=[^,，;；]*\b(?:contact|support|customer service|hotline)\b)[\s\S]*$/i;
// A run of nine or more digits, with spaces, brackets, dots or hyphens
// between them, as phone numbers are written; a date stays.
const PHONE = /(?<![A-Z\d])(?!\d{4}-\d{2}-\d{2}(?!\d))\+?\d(?:[\s().-]{0,2}\d){8,}(?![A-Z\d])/gi;

/** The words a scan is staged by: its wording without the support contact a courier appends to it, nor phone numbers. */
export function cjPacketStageWording(wording: string): string {
  return wording.replace(CONTACT, '').replace(PHONE, '').replace(/\s+([,，;；.。])/g, '$1').replace(/[\s,，;；:\-–]+$/, '');
}

interface Entry { readonly code?: string; readonly wording: string; readonly stage?: string | null; readonly note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

// The Chinese express network's station or business point that opens its rows, in 【】:
// "【Example Point,Example City,Example Province,CN】Shipment loaded, prepare to send to next station.".
// The map keys the row with an ellipsis for it, and for the centre a courier's row sends the parcel to:
// "【Example Center】Parcel shipped to【Example City 01】.".
const STATION = /^【[^【】]{1,120}】\s*/;
const NEXT_STATION = /(?<=\bshipped to)\s*【[^【】]{1,120}】/;
// The flight's planned take-off and landing, whose day and time become an ellipsis, and the number the parcel goes on
// under, whose digits alone are gone with the phone numbers and which the map keys without it.
const FLIGHT_PLAN = /^(your parcel is expected to (?:take off|arrive at the destination airport) at )\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/;
const NEW_NUMBER = /^(new tracking number assigned) \S+$/;
// CJ's facility abroad, named by its airport's code and a number: "Parcel received by LAX01.".
const FACILITY = /^(parcel received by )[a-z]{3}\d{1,3}\.?$/;
const scanKey = (wording: string): string => normalizeStatusWording(cjPacketStageWording(wording)).replace(STATION, '【…】')
  .replace(NEXT_STATION, '【…】').replace(FLIGHT_PLAN, '$1…').replace(NEW_NUMBER, '$1').replace(FACILITY, '$1…');

/**
 * Scans carry wording only: CJ's own label line, then the lines of the
 * forwarder, of the Chinese express network that takes the parcel to it and
 * of the destination's courier, relayed as each words them. The map is the
 * wordings recorded in `statuses.json`, the summary statuses' codes aside.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.flatMap((entry) => (entry.code === undefined && entry.stage
  ? [[scanKey(entry.wording), entry.stage as Stage]] : [])));

// Notices that move nothing.
const NOTICES = ENTRIES.filter((entry) => entry.code === undefined && !entry.stage)
  .map((entry) => ({ wording: scanKey(entry.wording), note: entry.note ?? '' }));
const NOTICE_NOTES = new Map(NOTICES.map(({ wording, note }) => [wording, note]));

export function cjPacketMappedStage(wording: string): Stage | undefined {
  return WORDINGS.get(scanKey(wording));
}

/** A scan's stage: the map, else the shared wording rules, else nothing. */
export function cjPacketStage(wording: string): ClassifiedWording | null {
  const mapped = cjPacketMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (NOTICE_NOTES.has(scanKey(wording))) return null;
  const worded = classifyWording(cjPacketStageWording(wording), 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** Scans carry no code; a summary status is the provider code of a shipment without scans. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => code === null ? cjPacketMappedStage(wording)
    : /^\d$/.test(code) ? SUMMARIES.get(Number(code))?.stage : undefined,
  gaps: NOTICES,
  // A notice whose wording carries a day or a number.
  gapNote: (code, wording) => (code === null ? NOTICE_NOTES.get(scanKey(wording)) : undefined),
};
