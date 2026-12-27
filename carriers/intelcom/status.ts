import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

// Codes observed in the public Canadian tracking service. The short labels
// are often marketing phrases rather than literal milestone names.
const STAGES: Readonly<Record<string, Stage>> = {
  '0': 'registered', '105': 'accepted', '106': 'in_transit', '108': 'in_transit', '155': 'in_transit',
  '300': 'out_for_delivery', '601': 'delivered', '860': 'exception',
  // A failed delivery, one that failed over the address, and the parcel brought back to the depot for another day, as the
  // Dutch and Australian services code them.
  '590': 'failed_attempt', '595': 'failed_attempt', '610': 'failed_attempt',
  // A return collected from the customer: the driver is coming, has it, and has
  // sent it on towards the merchant, where Intelcom's part ends.
  '200': 'registered', '602': 'accepted', '850': 'in_transit',
  // Not delivered: the parcel is to go back to the merchant.
  '825': 'exception',
};

// The other parcel of code 850: one that could not be delivered, on its way back to the merchant.
const SENT_BACK = /\bon its way back to the merchant\b/i;

/** The stage of a status code the tracking service is known to send, with the label beside it. */
export function intelcomCodeStage(code: string, label = ''): Stage | undefined {
  if (code === '850' && SENT_BACK.test(label)) return 'exception';
  return Object.hasOwn(STAGES, code) ? STAGES[code] : undefined;
}

/**
 * What the map says about one scan: its code, and its label where one code has two meanings. Another code is staged by the parcel's delivered
 * flag or the shared wording rules, and the stored scan does not keep the flag, so it stays open.
 */
export const statusMap: CarrierStatusMap = { stage: (code, wording) => (code ? intelcomCodeStage(code, wording) : undefined), gaps: [] };
