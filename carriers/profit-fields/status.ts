import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { imileRelayedStage } from '../imile/status.js';

const TRANSIT = new Set(['IN_TRANSIT_TRANSFER', 'STARTED_DELIVERY', 'DELIVERED_TO_CARRIER', 'CLEARED',
  'ARRIVED_PORT', 'IN_TRANSIT', 'DELIVERED_TO_PORT']);

// A consolidated line's scans come without a code, the newest included: its order rows, and its customs, flight and
// transit-facility rows on the way.
const REGISTERED = new Set(['shipment info confirmed', 'shipping label created', 'parcel data received', 'order submitted.']);
const LINE_TRANSIT = new Set(['custom clearance completed', 'customs declaration completed', 'parcel is leaving airport, parcel leaving port',
  'parcel arrives at airport, parcel arrival', 'parcel departed from the transit facility'].map(normalizeStatusWording));
// The line's scans up to the take-off, all of them on the origin's side.
const BEFORE_LANDING = new Set(['parcel data received', 'order submitted.', 'customs declaration completed',
  'parcel departed from the transit facility', 'parcel is leaving airport, parcel leaving port'].map(normalizeStatusWording));
// The line's sorting centre in China, named by its town: "Parcel processed at … sorting centre.", then its departure.
const SORTING_CENTRE = /^parcel (?:processed at|departure in) [a-z][a-z .-]{1,40} sorting cent(?:re|er)\.?$/;

/** Whether the consolidated line words a scan that comes before the parcel lands in its destination country. */
export const beforeLanding = (wording: string): boolean => BEFORE_LANDING.has(normalizeStatusWording(wording));

/**
 * The stage of a scan by its state and wording. iMile's scans on the last mile come first, as its own tracker words
 * them after its centre in 【】, which this portal gives as the place: a hub's "Received." comes as SIGNED, the state
 * of a delivery, a day or more before the parcel is handed over.
 */
export function profitFieldsStage(code: string | null, wording: string): Stage | undefined {
  const imile = code === null || code === 'SIGNED' || code === 'LAST_MILE_DELIVERY' ? imileRelayedStage(`【…】${wording}`) : undefined;
  if (imile) return imile;
  if (code === 'SIGNED') return 'delivered';
  if (code === 'LAST_MILE_DELIVERY') return normalizeStatusWording(wording) === 'out for delivery' ? 'out_for_delivery' : 'in_transit';
  if (code && TRANSIT.has(code)) return 'in_transit';
  if (code) return undefined;
  const text = normalizeStatusWording(wording);
  if (REGISTERED.has(text)) return 'registered';
  if (text === 'departed facility in china' || LINE_TRANSIT.has(text) || SORTING_CENTRE.test(text)) return 'in_transit';
  return undefined;
}

export const statusMap: CarrierStatusMap = { stage: (code, wording) => profitFieldsStage(code, wording), gaps: [] };
