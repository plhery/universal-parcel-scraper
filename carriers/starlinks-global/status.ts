import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { countryCode } from '../../core/time/index.js';
import { regionZone } from '../../places/zones.js';

/**
 * Starlinks Global's event titles, a short list, and the texts beside them,
 * which carry no code. A text can end with the place and its country; the map
 * reads it without them. Another wording falls to the shared wording rules.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(([
  ['Accepted at Processing Hub', 'accepted'],
  ['Processed at Carrier Origin Hub', 'in_transit'],
  ['Prepared for Export', 'in_transit'],
  ['Despatched to Destination', 'in_transit'],
  ['Linehaul Export to Destination', 'in_transit'],
  ['Linehaul Export to Destination Country', 'in_transit'],
  ['Arrived at Destination Hub', 'in_transit'],
  ['Received in Destination Country', 'in_transit'],
  ['Customs cleared', 'in_transit'],
  ['Customs Clearance - Complete', 'in_transit'],
  // The last-mile courier has the parcel.
  ['Received by carrier', 'in_transit'],
  ['Received by Final Mile Carrier', 'in_transit'],
  ['Processed in carrier facility', 'in_transit'],
  ['Arrived at sorting hub', 'in_transit'],
  ['In customs', 'customs'],
  ['In transit', 'in_transit'],
  ['In Transit, with carrier', 'in_transit'],
  ['In Transit, with delivery carrier', 'in_transit'],
  ['In Transit, with delivery partner', 'in_transit'],
  // The postal service has the label, not yet the parcel.
  ['In Transit, USPS awaiting item', 'in_transit'],
  ['Arrived at Post Office', 'in_transit'],
  ['Delivery Scheduled', 'in_transit'],
  ['Item to be Redirected DHL ServicePoint', 'in_transit'],
  ['Out for Delivery', 'out_for_delivery'],
  ['Delivery Attempted', 'failed_attempt'],
  ['Delivery awaiting collection', 'ready_for_pickup'],
  ['Item Available at Pick-up Point', 'ready_for_pickup'],
  ['Delivered', 'delivered'],
  // The delivery courier sends the parcel back; the text beside it says how far it is.
  ['Return to sender', 'exception'],
  ['Returned to Origin', 'returned'],
  ['Shipment Returned to Origin', 'returned'],
] as const).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));

// "Processed in carrier facility at Sampleville, US", "Delivered at US": the
// wording, then the place, if any, and its country, after the last "at".
const PLACED = /^(.+) at (?:((?:(?! at ).)+), )?([A-Z]{2})$/;

// A place that ends with its own country before the code the text appends: "VOORBEELD, ZUID-HOLLAND, NL, FR"
// on a parcel bound for France was scanned in the Netherlands. A state before its country ("Sampleville, FL, US",
// "Sampleville, Sample County, FL, US") is the place's state.
const SWISS_CANTONS = new Set('AG AI AR BE BL BS FR GE GL GR JU LU NE NW OW SG SH SO SZ TG TI UR VD VS ZG ZH'.split(' '));
const OWN_COUNTRY = /^(.+?, .+), ([A-Z]{2})$/;

/** A text split into its wording and, when it ends with them, the place and its country. */
export function starlinksGlobalPlace(description: string): { wording: string; place?: string; country?: string } {
  const placed = PLACED.exec(description);
  if (!placed) return { wording: description };
  const own = placed[2] ? OWN_COUNTRY.exec(placed[2]) : null;
  if (own && own[2] !== placed[3] && countryCode(own[2]) && !(placed[3] === 'CH' && SWISS_CANTONS.has(own[2]!))
    && !regionZone(placed[3]!, own[2]!)) return { wording: placed[1]!, place: own[1]!, country: own[2]! };
  return { wording: placed[1]!, ...(placed[2] ? { place: placed[2] } : {}), country: placed[3]! };
}

// The same ending in a wording the map is given in lower case.
const PLACED_WORDING = new RegExp(PLACED.source, 'i');

/** The stage Starlinks Global's map gives a wording, with or without its place. */
export function starlinksGlobalMappedStage(wording: string): Stage | undefined {
  return WORDINGS.get(normalizeStatusWording(wording)) ?? WORDINGS.get(normalizeStatusWording(PLACED_WORDING.exec(wording)?.[1] ?? wording));
}

/** Whether an event's title sends the parcel back: the scans after it are its way to the sender. */
export const startsReturn = (title: string): boolean => normalizeStatusWording(title) === 'return to sender';

/** An event's stage: its title's, else its text's, else the shared wording rules', else nothing. */
export function starlinksGlobalStage(title: string, description: string): ClassifiedWording | null {
  const mapped = starlinksGlobalMappedStage(title) ?? starlinksGlobalMappedStage(description);
  if (mapped && startsReturn(title)) {
    return classifyWording(description, 'in_transit').stage === 'returned' ? { stage: 'returned', source: 'wording:language' } : { stage: mapped, source: 'carrier_map' };
  }
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(description, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** Every wording seen is mapped. */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => starlinksGlobalMappedStage(wording),
  gaps: [],
};
