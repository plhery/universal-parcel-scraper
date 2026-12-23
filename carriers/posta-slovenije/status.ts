import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Pošta Slovenije names each scan with a short code of its own, such as VL,
 * and words it in Slovenian and English, with a detail line and, after a
 * failed delivery, what happens next. The Slovenian wording is the more exact
 * one, and the notes below follow it.
 */
const CODES: Readonly<Record<string, Stage>> = {
  // The sender's data arrived; the item is not handed over yet.
  NAJ: 'registered',
  // The item arrived at Pošta Slovenije and was sent on.
  S: 'accepted',
  // UPU's events in the origin country: the item posted, at the outward office of exchange,
  // then leaving it for abroad.
  EMA: 'accepted',
  EMB: 'in_transit',
  EMC: 'in_transit',
  // UPU's events at the destination's inward office of exchange: the item arrived from abroad,
  // then left it on its way to delivery, and its arrival at the delivery office.
  EMD: 'in_transit',
  EMJ: 'in_transit',
  EMK: 'in_transit',
  EMF: 'in_transit',
  EMG: 'in_transit',
  // Between its own postal facilities, and sent on to the post office where it will soon wait: on its way, not yet there.
  NU: 'in_transit',
  PRE: 'in_transit',
  // UPU's attempted, unsuccessful delivery at the address, with the customer notified.
  EMH: 'failed_attempt',
  // UPU's final delivery to the recipient, after the inward events above.
  EMI: 'delivered',
  // UPU's arrival at the point where the recipient collects the item.
  EDH: 'ready_for_pickup',
  // "Pošiljka bo predvidoma dostavljena danes": with the postman, on its way to the address.
  N: 'out_for_delivery',
  // The item goes on to be delivered as the recipient chose, such as to a parcel locker, before its round.
  MDMI: 'in_transit',
  // On its way to the parcel locker the recipient chose, then waiting in it.
  VLPAKP: 'out_for_delivery',
  VLPKTM: 'ready_for_pickup',
  // Put in the recipient's letterbox or post office box, or handed over at the address.
  VL: 'delivered',
  // Nobody collected it from the parcel locker in time; it goes to a post office.
  POTPKTM: 'failed_attempt',
  // "Pošiljka ni bila prevzeta": not collected. What follows is in the scan's next step.
  V: 'failed_attempt',
  // It could not be delivered and goes to the post office, where it can be collected.
  VDO: 'failed_attempt',
  PIP: 'failed_attempt',
  // Waiting at the post office for the recipient.
  IZR: 'ready_for_pickup',
  PVI: 'ready_for_pickup',
  VDI: 'ready_for_pickup',
  // "Pošiljka je bila prevzeta": the recipient collected it at the post office, a delivery.
  VR: 'delivered',
};

/**
 * Records that move nothing: "Status pošiljke je bil posodobljen", written seconds after a collection the service
 * then cancelled, before the collection is recorded again. Each keeps the stage of the scan before it.
 */
const NOTICES: Readonly<Record<string, string>> = {
  X: "\"The status has been updated\": the service's record that it changed the item's status, as between a cancelled collection and the collection recorded again. It moves nothing, so it keeps the stage of the scan before it.",
};

/** Whether a scan's code is a notice, which keeps the stage of the scan before it. */
export function isPostaSlovenijeNotice(code: string): boolean {
  return Object.hasOwn(NOTICES, code);
}

/** The next step a failed delivery names when the item goes back to its sender. */
const RETURNING = /\breturned to the sender\b/i;

/** The next step a failed delivery names when the item already waits at the post office. */
const WAITING = /\. the item is ready for pickup at the post office\b/i;

/** Whether a scan sends the item back to its sender: a delivery after it reaches the sender. */
export function startsReturn(code: string, wording: string): boolean {
  return code === 'V' && RETURNING.test(wording);
}

/** The stage the carrier's code gives a scan, if the map knows it. */
export function postaSlovenijeCodeStage(code: string, wording: string): Stage | undefined {
  if (startsReturn(code, wording)) return 'exception';
  if (code === 'V' && WAITING.test(wording)) return 'ready_for_pickup';
  return Object.hasOwn(CODES, code) ? CODES[code] : undefined;
}

/**
 * A scan's stage from its code, else from the shared rules for its English
 * wording. Wording neither knows stays without a stage, so it remains visible.
 */
export function postaSlovenijeStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = postaSlovenijeCodeStage(code, wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (isPostaSlovenijeNotice(code)) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** Every scan carries a code; V reads its next step from the wording. Notices are left without a stage on purpose. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? postaSlovenijeCodeStage(code, wording) : undefined),
  gaps: Object.entries(NOTICES).map(([code, note]) => ({ code, note })),
};
