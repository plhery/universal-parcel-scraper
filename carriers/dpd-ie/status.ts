import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The tracking page's scan wording, mapped whole. The page gives no status
 * code. The shared classifier leaves most of these without a stage, and it
 * would read a pickup point's hand-over to DPD as a delivery.
 */
export const DPD_IE_SCANS: Readonly<Record<string, Stage>> = {
  // The sender's data, before DPD has the parcel.
  'Order received / DPD awaiting parcel': 'registered',
  'Order data received from sender': 'registered',
  'Parcel data received from sender': 'registered',
  // The sender left the parcel at a Pickup shop: in the tracker's words, or in a system label for a paid drop-off
  // ("Pup-Cust": Pickup shop, customer).
  'Customer dropped parcel at Pick Up Point': 'accepted',
  'Pup-Cust drop off - paid': 'accepted',
  'Your parcel is travelling through the DPD network': 'in_transit',
  'International Hub - In Transit': 'in_transit',
  // A parcel from DPD's UK network arriving at an Irish depot.
  'DPD IE UK Inbound': 'in_transit',
  'Scanned out of HUB': 'in_transit',
  'Security Scan': 'in_transit',
  // The security scan as the parcel comes into a depot, and as it leaves one before its round.
  'Security Inbound': 'in_transit',
  'Security Outbound': 'in_transit',
  'Parcel going through Customs process': 'customs',
  // A round's scan withdrawn before the van's own out-for-delivery scan: it moves nothing.
  'Cancelled OFD scan': 'pending',
  // The delivery depot's word that the parcel is on the day's round, which comes before the van's scan.
  'Your parcel is due for delivery later today': 'in_transit',
  // The page cuts the delivery window after this wording; the parser removes it.
  'Your parcel is on a van and due for delivery': 'out_for_delivery',
  "We tried to deliver but you weren't home": 'failed_attempt',
  Delivered: 'delivered',
  'Delivered Consignee': 'delivered',
  'Delivered Recipient': 'delivered',
  'Delivered Letterbox': 'delivered',
  'Delivered Safe Place': 'delivered',
};

/** A DPD driver's collection: it accepts the parcel, unless an earlier scan already did or moved it. */
export const DPD_IE_DRIVER_COLLECTION = 'Parcel collected by DPD Driver';

/**
 * A Pickup shop handing a parcel over. After the sender dropped it at the
 * shop, it is the shop or DPD taking the sender's parcel, which can come a
 * minute after the drop-off and hours before the driver's collection; any
 * other time it may be the recipient's collection, which the wording alone
 * does not tell.
 */
export const DPD_IE_POINT_COLLECTION = 'Your parcel has been collected from the Pickup Point';

/** The sender's drop-off at a Pickup shop, after which the shop's hand-over is the sender's parcel taken in. */
const POINT_DROP_OFFS = new Set(['Customer dropped parcel at Pick Up Point', 'Pup-Cust drop off - paid'].map(normalizeStatusWording));

export function isDpdIePointDropOff(wording: string): boolean {
  return POINT_DROP_OFFS.has(normalizeStatusWording(wording));
}

// A new delivery day, not a movement: the parcel keeps its stage.
const NOTICES = ['Delivery of your parcel has been rescheduled'];

const SCANS = new Map(Object.entries(DPD_IE_SCANS).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));
const NOTICE_KEYS = new Set(NOTICES.map(normalizeStatusWording));

/** The stage the wording alone gives a scan, if any. */
export function dpdIeScanStage(wording: string): Stage | undefined {
  return SCANS.get(normalizeStatusWording(wording));
}

export function isDpdIeNotice(wording: string): boolean {
  return NOTICE_KEYS.has(normalizeStatusWording(wording));
}

/**
 * What the map says about one scan. The two collections take their stage
 * from the scans before them, so the map does not know it from their
 * wording: the driver's is not listed, and the Pickup shop's is a gap, as
 * notices are.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => code ? undefined : SCANS.get(wording),
  gaps: [...[...NOTICE_KEYS].map(wording => ({
    wording, note: 'A new delivery day, not a movement: the parcel keeps the stage it had.',
  })), {
    wording: normalizeStatusWording(DPD_IE_POINT_COLLECTION),
    note: "A Pickup shop's hand-over, which the wording alone does not place: it reads the sender's drop-off taken in as well as a "
      + "recipient's collection. The parser stages it from the scans before it, accepted after the sender's drop-off at the shop.",
  }],
};
