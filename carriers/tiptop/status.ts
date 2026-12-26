import type { CarrierEvent } from '../../core/result/index.js';
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly wording: string; readonly stage: string }
const ENTRIES: readonly Entry[] = statuses.entries;

/**
 * The rows the tracker writes for a parcel to Europe from a plan, weeks ahead of their clocks, from the first stop after
 * the warehouse's departure to the delivery: the last of them carry lower row ids than parcels registered long before their clocks.
 * None is a scan, those whose clocks have passed included. A parcel to the United States gets other words, its carriers'.
 */
const TEMPLATE_ROWS = new Set([
  'Arrive at the next stop', 'Shipment arrived at airport', 'Hand over to airline', 'Shipment departed from airport',
  'Arrive at the destination country', 'Arrive in the destination country', 'Arrived in the destination country',
  'Arriving at the destination country', 'Customs inspection', 'Customs clearance completed',
  'Delivered to the local post office for delivery', 'Send it to the next stop', "We're processing your parcel at our hub",
  "Your parcel is at the delivery depot and we'll let you know when it's out for delivery",
  "Your parcel is at the delivery depot and we'll let you know when it's out for",
  'Transfer to the next station', 'Item out for delivery', 'Delivery',
].map(normalizeStatusWording));

/** Whether a row is one the tracker writes from its plan, by its wording. */
export const templateRow = (wording: string): boolean => TEMPLATE_ROWS.has(normalizeStatusWording(wording));

const ARRIVED = normalizeStatusWording('The package has arrived at the warehouse and scanning is complete');
const DEPARTED = normalizeStatusWording('Shipment departed from facility');
const HOUR_MS = 3_600_000;

/**
 * The warehouse's departure when it is the plan's first step, which only its clock tells: every parcel to Europe leaves
 * 28 to 29 hours after it arrived, late in the evening too, as the plan's next steps keep to an hour or so of theirs. A
 * parcel to the United States leaves within minutes of its arrival.
 */
export function plannedDeparture<T extends CarrierEvent>(events: readonly T[]): T[] {
  const clocks = (wording: string) => events.filter((event) => normalizeStatusWording(event.description ?? '') === wording)
    .map((event) => ({ event, at: Date.parse(event.time ?? '') }));
  const arrivals = clocks(ARRIVED);
  return clocks(DEPARTED).filter(({ at }) => arrivals.some((arrival) => at - arrival.at >= 28 * HOUR_MS && at - arrival.at < 29 * HOUR_MS))
    .map(({ event }) => event);
}

const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
// The place a Chinese row names among its words: "快件到达处理中心【SH】".
const PLACE = /【[^】]*】/g;

const mappedStage = (wording: string): Stage | undefined => WORDINGS.get(normalizeStatusWording(wording.replace(PLACE, '')));

/** A scan's stage: the map, else the shared wording rules, else nothing. */
export function tipTopStage(wording: string): ClassifiedWording | null {
  const mapped = mappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** The map reads the scans' wording: only the tracker's own rows carry a code. */
export const statusMap: CarrierStatusMap = { stage: (_code, wording) => mappedStage(wording), gaps: [] };
