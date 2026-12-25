import type { ClassifiedStatus } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

// DELIVERY_CHANGED and NOTIFICATION_SENT record a request or a message, not a
// movement, so they carry no stage.
const groups: Array<[string[], ClassifiedStatus]> = [
  [['PRE_NOTIFIED', 'READY_FROM_SENDER', 'DELIVERY_ORDERED'], { status: 'pending', stage: 'registered' }],
  [['HANDED_IN', 'COLLECTED', 'COURIER_PICK_UP', 'PICKUP_FROM_MAILBOX'], { status: 'in_transit', stage: 'accepted' }],
  [['TERMINAL', 'INTERNATIONAL', 'IN_TRANSIT'], { status: 'in_transit', stage: 'in_transit' }],
  [['CUSTOMS'], { status: 'in_transit', stage: 'customs' }],
  [['TRANSPORT_TO_RECIPIENT'], { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  [['READY_FOR_PICKUP'], { status: 'in_transit', stage: 'ready_for_pickup' }],
  [['DELIVERED'], { status: 'delivered', stage: 'delivered' }],
  [['DELIVERED_SENDER'], { status: 'exception', stage: 'returned' }],
  [['ATTEMPTED_DELIVERY'], { status: 'exception', stage: 'failed_attempt' }],
  // On its way back to its sender, not back yet: DELIVERED_SENDER ends the return.
  [['RETURN', 'DEVIATION', 'DELIVERY_CANCELLED'], { status: 'exception', stage: 'exception' }],
];
const codes = new Map(groups.flatMap(([names, status]) => names.map(name => [name, status] as const)));

/** Deviation causes worded by what the scan says, by its cause code. */
const CAUSES = new Map([['28', 'Handed in after the deadline'], ['41', 'Delayed']]);

/** The sentence of a letter given to the postman for the coming days: it is on no round yet. */
const COMING_DAYS = /\bwill be delivered within the next few days\b/i;

/** The sentence of a parcel that missed the day's lorry at a terminal: it goes with the next one, as a delayed parcel does. */
const TOO_LATE_AT_TERMINAL = /\barrived too late at the terminal\b/i;

export function bringStatus(code: string, cause = '', sentence = ''): ClassifiedStatus | undefined {
  if (code === 'TRANSPORT_TO_RECIPIENT' && COMING_DAYS.test(sentence)) return { status: 'in_transit', stage: 'in_transit' };
  // A parcel handed in after the day's deadline is accepted and leaves the next working day.
  if (code === 'DEVIATION' && cause === '28') return { status: 'in_transit', stage: 'accepted' };
  // A delayed parcel goes with the first possible dispatch.
  if (code === 'DEVIATION' && (cause === '41' || TOO_LATE_AT_TERMINAL.test(sentence))) return { status: 'in_transit', stage: 'in_transit' };
  return codes.get(code);
}

const labels = new Map([
  ['PRE_NOTIFIED', 'Shipment information received'], ['READY_FROM_SENDER', 'Ready for collection'],
  ['DELIVERY_ORDERED', 'Delivery requested'], ['HANDED_IN', 'Handed in'], ['COLLECTED', 'Collected'],
  ['COURIER_PICK_UP', 'Collected by courier'], ['PICKUP_FROM_MAILBOX', 'Collected from mailbox'],
  ['TERMINAL', 'At terminal'], ['INTERNATIONAL', 'International transport'], ['IN_TRANSIT', 'In transit'],
  ['CUSTOMS', 'Customs clearance'], ['RETURN', 'Returning to sender'], ['DELIVERY_CHANGED', 'Delivery details changed'],
  ['TRANSPORT_TO_RECIPIENT', 'Out for delivery'], ['READY_FOR_PICKUP', 'Ready for pickup'],
  ['DELIVERED', 'Delivered'], ['DELIVERED_SENDER', 'Returned to sender'], ['ATTEMPTED_DELIVERY', 'Delivery attempted'],
  ['DEVIATION', 'Delivery exception'], ['DELIVERY_CANCELLED', 'Home delivery cancelled'], ['NOTIFICATION_SENT', 'Notification sent'],
]);
export function bringWording(code: string, cause = ''): string {
  return (code === 'DEVIATION' ? CAUSES.get(cause) : undefined)
    ?? labels.get(code) ?? code.replaceAll('_', ' ').toLowerCase().replace(/^./, letter => letter.toUpperCase());
}

/** The codes whose sentence says where the parcel was left, who took it, or why it was not delivered. */
const TOLD = new Set(['TRANSPORT_TO_RECIPIENT', 'READY_FOR_PICKUP', 'DELIVERED', 'DELIVERED_SENDER', 'ATTEMPTED_DELIVERY',
  'DEVIATION', 'DELIVERY_CHANGED', 'DELIVERY_CANCELLED']);

/**
 * A scan's words: Bring's own sentence where it tells more than the label, else the label. A deviation keeps its label
 * before the sentence, since the label tells its cause. A sentence that gives a pickup code is not shown.
 */
export function bringDescription(code: string, cause: string, sentence: string): string {
  const label = bringWording(code, cause);
  if (!TOLD.has(code) || !/\p{L}/u.test(sentence) || /\b(?:pin|\w*(?:code|kode))\b/i.test(sentence)) return label;
  return code === 'DEVIATION' ? `${label} (${sentence.replace(/\.$/, '')})` : sentence;
}

/** A deviation's cause, by the wording it gives the scan. */
const CAUSE_BY_WORDING = new Map([...CAUSES].map(([cause, wording]) => [normalizeStatusWording(wording), cause]));

/**
 * What the map says about one scan: its event code, as the parser reads it, with a deviation's
 * cause told by the label its wording starts with, and a delivery due in the coming days or a parcel too late at
 * its terminal by the sentence. The wording is ours, not Bring's, so a copy without a code stays open.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? bringStatus(code, CAUSE_BY_WORDING.get(wording.replace(/ \(.*\)$/, '')), wording)?.stage : undefined),
  gaps: [
    { code: 'DELIVERY_CHANGED', note: 'A delivery change or added delivery details, which move nothing: the parcel keeps the stage of the scan before it, which the stored scan does not keep.' },
    { code: 'NOTIFICATION_SENT', note: 'A message to the recipient, which moves nothing: the parcel keeps the stage of the scan before it, which the stored scan does not keep.' },
  ],
};
