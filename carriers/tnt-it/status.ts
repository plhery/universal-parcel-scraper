import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * tnt.it's scan codes (`StatusCode`). The wording is Italian prose; the code
 * decides. Only codes seen in replies are mapped; another code has no stage.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  // Booked, not yet handed to FedEx: the only scan of a shipment that has not moved.
  ['0', 'registered'],
  ['P', 'accepted'], // Left at a FedEx Location for the courier to collect.
  ['00', 'in_transit'], // Ready at a depot for its next departure.
  ['07', 'in_transit'], // Left the origin depot.
  ['12', 'in_transit'],
  ['16', 'in_transit'], // Being handled at the depot of the transit scan before it.
  ['14', 'out_for_delivery'],
  // Held at the destination depot for collection.
  ['20', 'ready_for_pickup'],
  // The destination depot is behind and did not take the parcel out: a delay, not an attempt.
  ['65', 'in_transit'],
  ['70', 'failed_attempt'], // The recipient was out.
  ['90', 'delivered'],
]);

/**
 * Code `13` says when the parcel will come: usually as the recipient agreed, which is no scan, but also
 * "Destinatario chiuso per ferie", a round that found the recipient closed for holidays.
 */
const CLOSED_FOR_HOLIDAYS = /^destinatario chiuso per ferie\b/i;

/** The stage tnt.it's code gives a scan; its wording tells code `13`'s two notices apart. */
export function tntItalyStage(code: string, wording = ''): Stage | undefined {
  const key = code.trim().toUpperCase();
  if (key === '13' && CLOSED_FOR_HOLIDAYS.test(wording.trim())) return 'failed_attempt';
  return CODES.get(key);
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? tntItalyStage(code, wording) : undefined),
  gaps: [{
    code: '13',
    note: 'The delivery the recipient agreed with TNT, still to come: not a scan, so the parcel keeps the stage it had.',
  }],
};
