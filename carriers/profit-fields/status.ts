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

export function profitFieldsStage(code: string | null, wording: string): Stage | undefined {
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
