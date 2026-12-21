import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Precision's scan codes. Amazon parcels carry Amazon's codes, built on the
 * EDI shipment statuses (X4 at the terminal, OD out for delivery, D1
 * delivered, A3 returned to shipper) and a reason. The codes seen in replies
 * are mapped, with the delivery, out-for-delivery and Amazon return codes the
 * tracking page's own table files under those steps; another code falls to
 * the wording rules.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['1', 'registered'], // Manifest Scan: the shipper's manifest, before any physical scan.
  ['INBOUND_RCVD', 'accepted'], // First Mile Inbound: received from the shipping platform.
  ['X4NS1', 'accepted'], // Received at Terminal.
  ['LINEHAUL_OUT', 'in_transit'], // "Your Shipment is on its way !": the line haul from the first-mile inbound.
  ['AMZ_INBOUND_X4_NS', 'accepted'], // Received at Terminal, for an Amazon parcel.
  ['AMNS1', 'out_for_delivery'],
  ['AMZ_OUTBOUND_OD_NS', 'out_for_delivery'],
  ['D1NS1', 'delivered'],
  ['D1NS2', 'delivered'], // Delivered - Mailroom/Mailbox.
  ['D1NS4', 'delivered'],
  ['D1NS5', 'delivered'],
  ['D1NS6', 'delivered'],
  ['AMZ_DELIVERY_D1_CX', 'delivered'],
  ['AMZ_DELIVERY_D1_DP', 'delivered'],
  ['AMZ_DELIVERY_D1_FP', 'delivered'],
  ['AMZ_DELIVERY_D1_LX', 'delivered'], // Delivered - Mailroom/Mailbox.
  ['AMZ_DELIVERY_D1_NE', 'delivered'],
  ['AMZ_DELIVERY_D1_RN', 'delivered'],
  ['AMZ_DELIVERY_D1_SI', 'delivered'],
  ['AMZ_DELIVERY_D1_SP', 'delivered'], // Delivered - Safe location.
  // Amazon's A3 codes, EDI's shipment returned to shipper, which the page's table files under returns:
  // "Return to FC" sends the parcel back to Amazon's fulfillment center.
  ['AMZ_DELIVERY_A3_NS', 'returned'],
  ['AMZ_DELIVERY_A3_NS_GEN', 'returned'],
  ['AMZ_SUPERVISOR_A3_NS', 'returned'],
  ['AMZ_DELIVERY_A3_G6', 'returned'],
  ['AMZ_DELIVERY_A3_G6_SUP', 'returned'],
  ['AMZ_DELIVERY_SH_DM', 'exception'], // Package is Damaged: found damaged after the round left, so it is not delivered.
  ['AMZ_INBOUND_SH_DM', 'exception'], // The same damage recorded at the terminal the round came back to, before the return.
]);

/** Received at Terminal, Precision's and Amazon's code: the parcel's first physical scan at a Precision terminal. */
export const TERMINAL_RECEIPTS: ReadonlySet<string> = new Set(['X4NS1', 'AMZ_INBOUND_X4_NS']);

/** The stage Precision's codes give a scan code. */
export function precisionMappedStage(code: string): Stage | undefined {
  return CODES.get(code.trim().toUpperCase());
}

/** A scan's stage: its code, else the shared wording rules, else nothing. */
export function precisionStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = precisionMappedStage(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? precisionMappedStage(code) : undefined),
  // A sort scan that names no sort ("NA"), written at the manifest's minute: no sign the parcel was scanned at all.
  gaps: [{ code: 'SCANSORT_NA', note: 'A sort scan naming no sort, written with the manifest before any terminal scan: the parcel keeps the stage of the scan before it.' },
    { code: 'SCANSORT_EXCEPTION', note: 'A sort scan filing the exception recorded seconds before it: the parcel keeps the stage of the scan before it.' }],
};
