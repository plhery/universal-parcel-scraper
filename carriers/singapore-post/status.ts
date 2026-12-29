import { languageStageStatus, type ClassifiedStatus } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

const CODES = new Map<string, ClassifiedStatus>([
  ['HC', { status: 'in_transit', stage: 'customs' }],
  ['DGS', { status: 'in_transit', stage: 'customs' }],
  ['CS', { status: 'in_transit', stage: 'customs' }],
  // "Released from Custom": the destination's customs let the item go on.
  ['DI', { status: 'in_transit', stage: 'in_transit' }],
  // "Customs Release", Speedpost's scan for the same.
  ['CU', { status: 'in_transit', stage: 'in_transit' }],
  ['HE', { status: 'in_transit', stage: 'in_transit' }],
  ['LL', { status: 'in_transit', stage: 'in_transit' }],
  ['AD', { status: 'in_transit', stage: 'in_transit' }],
  // "Receive item at delivery office": the destination post's delivery office, before its round.
  ['RO', { status: 'in_transit', stage: 'in_transit' }],
  ['DA', { status: 'in_transit', stage: 'in_transit' }],
  // "Receive item at sorting centre": the destination post's sorting centre, after its customs.
  ['LS', { status: 'in_transit', stage: 'in_transit' }],
  ['DO', { status: 'in_transit', stage: 'in_transit' }],
  ['PO', { status: 'in_transit', stage: 'accepted' }],
  ['PL', { status: 'in_transit', stage: 'in_transit' }],
  ['DP', { status: 'in_transit', stage: 'accepted' }],
  // "Item collected by SingPost courier": taken from the sender, before the processing centre has it.
  ['AC', { status: 'in_transit', stage: 'accepted' }],
  ['HQ', { status: 'in_transit', stage: 'in_transit' }],
  ['IR', { status: 'pending', stage: 'registered' }],
  ['AL', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // "Receive item at collection point for pick-up": the destination post holds the item for its recipient.
  ['CP', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['UA', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // "Attempted/Failed Delivery": the destination post's round did not deliver.
  ['DF', { status: 'exception', stage: 'failed_attempt' }],
  ['FD', { status: 'delivered', stage: 'delivered' }],
  // The destination post's sorting centre once it let the item go, and its round.
  ['DS', { status: 'in_transit', stage: 'in_transit' }],
  ['OD', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
]);

// "Item returning in progress" and "Returned from overseas", back in Singapore: the way back to the sender starts there.
const RETURNING: ReadonlySet<string> = new Set(['RS', 'RT']);
/** The delivery that ends a return, under the delivery code. */
const TO_SENDER = /\breturned to sender\b/i;

/**
 * Indonesia's post writes the collection point's scan minutes after the customs release, as it collects the item there:
 * it then carries the item through its own hubs for a day, so nothing waits for the recipient.
 */
const COLLECTED_FROM_CUSTOMS = /\(country: id\)$/i;

/** Whether a scan starts the way back to the sender, or continues it from the post abroad. */
export function isSingaporePostReturn(code: string): boolean {
  return RETURNING.has(code);
}

/** A scan's stage. `returning` says a scan before it sent the item back, so its movements are the return's. */
export function singaporePostStatus(code: string, wording = '', returning = false): ClassifiedStatus | undefined {
  if (RETURNING.has(code)) return { status: 'exception', stage: 'exception' };
  const mapped = code === 'CP' && COLLECTED_FROM_CUSTOMS.test(wording.trim()) ? CODES.get('RO') : CODES.get(code);
  if (!mapped || !(returning || TO_SENDER.test(wording))) return mapped;
  const stage = returnLegStage(mapped.stage);
  return { status: languageStageStatus(stage), stage };
}

// SingPost's event codes are two or three capitals. 17TRACK relays SingPost's own scans under its codes, such as
// `InTransit_Arrival`: those read by SingPost's wording, which ends with the destination country.
const EVENT_CODE = /^[A-Z]{2,3}$/;
const RELAYED = /^(?:arrival at (?:processing center|destination post)|despatched to overseas)(?: \(country(?: code)?: [a-z]{2}\))?$/;

/** What the map says about one scan: its event code, as the adapter stores it, and the wording that ends a return. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    if (!code) return undefined;
    if (EVENT_CODE.test(code)) return singaporePostStatus(code, wording)?.stage;
    return RELAYED.test(wording) ? 'in_transit' : undefined;
  },
  gaps: [],
};
