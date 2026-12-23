import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Suhu's scan codes. The first digit is the leg: 1 in China, 2 the export and
 * the flight, 3 the destination's last mile, save a stopover's landing and
 * connecting flight (3020, 3021). Another code falls to the shared wording rules.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['1004', 'registered'], // Shipment data received.
  ['1002', 'accepted'], // Domestic sorting center inbound: Suhu has the parcel.
  ['1003', 'in_transit'],
  ['1009', 'in_transit'],
  ['1010', 'in_transit'],
  ['1099', 'in_transit'],
  ['2001', 'in_transit'],
  // Export clearance success. The destination's clearance also gets it, after the arrival scan.
  ['2003', 'in_transit'],
  ['2004', 'in_transit'],
  ['2005', 'in_transit'],
  ['2006', 'in_transit'],
  ['2007', 'customs'], // Import clearance start, after the landing.
  // Arrive at the destination and clear the customs: the clearance has started.
  ['2008', 'customs'],
  ['3020', 'in_transit'], // Initial landing: the flight's stopover, before its connecting flight.
  ['3021', 'in_transit'], // Connecting flights flight takeoff, from the stopover.
  ['3099', 'in_transit'], // Delivery to local courier.
  ['3041', 'in_transit'], // Prepared for the last mile's hand-over, minutes after the destination's clearance started.
  ['3001', 'in_transit'], // Accepted by last-mile carrier.
  ['3002', 'in_transit'], // The package left sorting center: the last mile's sorting centre sending the parcel on.
  ['3009', 'out_for_delivery'], // The last mile's round.
  ['3010', 'delivered'], // Delivered by the last mile's postman, after its round.
  ['3016', 'in_transit'], // Received at the last mile's local depot, before its round.
  ['3017', 'failed_attempt'], // The last mile's delivery attempt, after its round.
]);

/**
 * Rows without a scan code, by their `normalizeStatusWording` wording: a partner line's order data, then its
 * collection of the parcel after Suhu's sorting centre sent it out, the line's allocation before its export,
 * the destination airport's handling agent announcing the flight's arrival, and the last mile's receipt after
 * its hub processed the parcel.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(([
  ['Electronic notification of order creation received.', 'registered'],
  ['Item has been collected', 'in_transit'],
  ['Domestic allocation has begun', 'in_transit'],
  ['NOA-Notification of arrival from GHA', 'in_transit'],
  ['SHIPMENT RECEIVED', 'in_transit'],
] as const).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));

/** The stage Suhu's map gives a scan's code, or a row without one by its wording. */
export function suhuMappedStage(code: string | null, wording = ''): Stage | undefined {
  return code ? CODES.get(code) : WORDINGS.get(normalizeStatusWording(wording));
}

/** A scan's stage: its code, else the shared wording rules, else nothing. */
export function suhuStage(code: string | null, wording: string): ClassifiedWording | null {
  const mapped = suhuMappedStage(code, wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** Every code seen is mapped, and the rows seen without one. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => suhuMappedStage(code, wording),
  gaps: [],
};
