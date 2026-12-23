import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

const TRANSIT = new Set(['IN_TRANSIT_TRANSFER', 'STARTED_DELIVERY', 'DELIVERED_TO_CARRIER', 'CLEARED',
  'ARRIVED_PORT', 'IN_TRANSIT', 'DELIVERED_TO_PORT']);

// A consolidated line's scans come without a code, the newest included: its order rows, and its customs, flight and
// transit-facility rows on the way.
const REGISTERED = new Set(['shipment info confirmed', 'shipping label created', 'parcel data received', 'order submited.']);
const LINE_TRANSIT = new Set(['custom clearance completed', 'customs declaration completed', 'parcel is leaving airport, parcel leaving port',
  'parcel arrives at airport, parcel arrival', 'parcel departure in transit facility, parcel departure']);
// The line's sorting centre in China, named by its town: "Parcel processed at … sorting centre.", then its departure.
const SORTING_CENTRE = /^parcel (?:processed at|departure in) [a-z][a-z .-]{1,40} sorting cent(?:re|er)\.?$/;

// iMile's rows as the destination courier: its round, and its centre sending the parcel on to the next ("Parcel shipped to【…】.").
const ROUND = /^(?:shipment )?out for delivery\.?$/;
const SENT_ON = /^parcel shipped to ?【[^【】]{1,60}】\.?$/;

export function profitFieldsStage(code: string | null, wording: string): Stage | undefined {
  const text = normalizeStatusWording(wording);
  // The code of the signature also comes on iMile's receipt at its first centre, a day before its round: no delivery.
  if (code === 'SIGNED') return text === 'received.' ? 'in_transit' : 'delivered';
  if (code === 'LAST_MILE_DELIVERY') return ROUND.test(text) ? 'out_for_delivery' : 'in_transit';
  if (code && TRANSIT.has(code)) return 'in_transit';
  if (code) return undefined;
  if (REGISTERED.has(text)) return 'registered';
  if (text === 'departed facility in china' || LINE_TRANSIT.has(text) || SORTING_CENTRE.test(text) || SENT_ON.test(text)) return 'in_transit';
  return undefined;
}

export const statusMap: CarrierStatusMap = { stage: (code, wording) => profitFieldsStage(code, wording), gaps: [] };
