import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, statusGapNote, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The event numbers SkyNet's tracker tags each scan with. Only numbers seen
 * in replies are mapped; another number falls to the wording rules.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['1', 'delivered'],
  ['2', 'accepted'], // Collection: picked up from the sender.
  ['3', 'in_transit'], // In Transit to Destination.
  ['4', 'in_transit'], // Arrived Hub.
  ['10', 'customs'], // On Hold - Customs - Awaiting Customs Clearance.
  ['14', 'in_transit'], // Delayed Linehaul Departure: it waits for the next departure.
  ['15', 'out_for_delivery'],
  ['18', 'failed_attempt'], // Attempted Delivery - No One Available/Home.
  ['23', 'in_transit'], // Sorted to Destination.
  ['37', 'in_transit'], // Released from Customs.
  ['52', 'customs'], // On Hold - Pending Customs Inspection, before the clearance and the release.
  ['53', 'failed_attempt'], // Attempted Delivery - Unable to Deliver - Please Contact Customer Services.
  ['85', 'exception'], // On Hold - Delivery Needs To Be (Re)Scheduled For/With Consignee.
  ['90', 'registered'], // Documentation Prepared, days before the first departure.
  ['91', 'registered'], // Shipment Finalised, in the same minute.
  ['262', 'in_transit'], // Scheduled for Delivery, at the delivering station.
  ['1556', 'customs'], // Received from Airline by Customs Agent: with the agent who clears it, before the release (37).
  ['1557', 'in_transit'], // Received from Customs Agent: back with SkyNet after the release.
  ['1558', 'in_transit'], // Collected by Courier Provider: fetched from the bonded warehouse after the release (37), before SkyNet's hub (4).
]);

// The number SkyNet puts on every scan of the partner network that carries the parcel on: its words decide.
const PARTNER = '309';
const PARTNER_WORDINGS: ReadonlyMap<string, Stage> = new Map([
  ['shipment processed', 'in_transit'],
  ['processed at hub', 'in_transit'],
  ['received at depot', 'in_transit'],
  ['received at local depot', 'in_transit'],
]);

/** The stage SkyNet's event number gives a scan, or its words under the partner network's number. */
export function skynetMappedStage(code: string, wording: string): Stage | undefined {
  const event = code.trim();
  return event === PARTNER ? PARTNER_WORDINGS.get(normalizeStatusWording(wording)) : CODES.get(event);
}

const HOLD = 'A hold at a branch. The histories seen show it at the origin before the parcel moved on, and it names no problem, so it moves nothing.';
const NOTICE = 'A message sent to the recipient; it moves nothing.';
const GAPS: CarrierStatusMap['gaps'] = [
  { code: '19', note: HOLD },
  { code: '124', note: HOLD },
  { code: '45', note: 'Shipment Returned to Sending Station, seen at the destination after a failed attempt and before the delivery: the parcel went back to the depot. The wording also fits a return to the origin, so it moves nothing.' },
  { code: '148', note: NOTICE },
  { code: '149', note: NOTICE },
  { code: PARTNER, wording: 'consignee notified: by email', note: NOTICE },
  { code: '66', note: "A record of the shipment's data, minutes after a hub took the parcel in; it moves nothing." },
];

/** A scan's stage: its event number, else the shared wording rules, else nothing. */
export function skynetStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = skynetMappedStage(code, wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (statusGapNote(statusMap, code.trim(), normalizeStatusWording(wording))) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? skynetMappedStage(code, wording) : undefined),
  gaps: GAPS,
};
