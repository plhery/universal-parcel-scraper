import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

// ConsumerShipmentStatusMain in Posti's public parcels bundle, inspected
// 2026-09-21. The way back to the sender is a problem, not the parcel still coming; only its end is a return.
const MAIN: Record<string, ClassifiedStatus> = {
  ORDER_RECEIVED: { status: 'pending', stage: 'registered' },
  WAITING: { status: 'pending', stage: 'registered' },
  RECEIVED: { status: 'in_transit', stage: 'accepted' },
  IN_TRANSPORT: { status: 'in_transit', stage: 'in_transit' },
  IN_DELIVERY: { status: 'out_for_delivery', stage: 'out_for_delivery' },
  READY_FOR_PICKUP: { status: 'in_transit', stage: 'ready_for_pickup' },
  DELIVERED: { status: 'delivered', stage: 'delivered' },
  RETURN_WAITING: { status: 'exception', stage: 'exception' },
  RETURN_IN_TRANSPORT: { status: 'exception', stage: 'exception' },
  RETURN_READY_FOR_PICKUP: { status: 'exception', stage: 'exception' },
  RETURN_DELIVERED: { status: 'exception', stage: 'returned' },
};

export function postiStatus(main: string, subStatus: string[]): ClassifiedStatus | undefined {
  if (main === 'IN_TRANSPORT' && subStatus.some((code) => ['IN_CUSTOMS_PROCESS', 'UNDECLARED'].includes(code))) {
    return { status: 'in_transit', stage: 'customs' };
  }
  return MAIN[main];
}

/**
 * Labels of Posti's published event list (https://api.posti.fi/tracking/7/events.json) that no pattern of
 * `postiEventStage` reads, in `labelKey` form, by stage.
 */
const LABELS: ReadonlyMap<string, Stage> = new Map(Object.entries({
  registered: [
    'booking received',
    'sending code has been created',
    'pickup time scheduled with the sender',
    'planning pickup from the customer',
    // Posti could not collect the item, which its sender still has.
    'pickup of the item failed',
    'unsuccessful pick-up',
  ],
  accepted: [
    'item accepted for handling',
    'item picked up from the sender',
    'picked up from sender',
    'pick-up',
    'partial pickup',
    'rest of the shipment picked up',
    'dropped off at sending point',
    "the address label has been printed and the parcel has been sent via posti's self-service",
  ],
  in_transit: [
    'received at the terminal',
    'dispatched from the terminal',
    'load to linehaul',
    'unload from linehaul',
    'unload to domestic hub',
    'unload to pickup terminal',
    'partially unloaded at pickup terminal',
    'rest of the shipment unloaded at pickup terminal',
    'inbound',
    'outbound',
    'handling',
    'unloaded to terminal',
    'loaded from terminal',
    'unloaded to sea transportation',
    'unloaded from sea transportation',
    'in transit',
    'submitted to partner transportation',
    'the item has been passed on to another transport company',
    'item has been sorted in country of origin',
    // "The item has been sorted" in the list's Finnish.
    'print sorting',
    'origin, out of access point',
    'origin, pick-up event at access point',
    'origin arrival at facility',
    'origin, sorting in facility',
    'origin, departure from facility',
    'transit, sorting at transit gateway',
    'destination, sorting facility',
    'destination, redirection',
    'item returned from export customs/security',
    'the item has released from customs in the destination country',
    'item arrived in warehouse',
    'item has arrived to warehouse',
    'item ready for transport from the warehouse',
    'item has departed from the warehouse',
    'the item has been redirected',
    'the item was sorted incorrectly but has now been directed to the correct pick-up location',
    'your item will arrive soon',
    'the item will continue on its way the next working day',
    'shipment waits for delivery',
    // Its reason: the item can be collected once the tracking says it is ready.
    'the item will be delivered to a outlet for pickup',
    // A terminal, not the recipient.
    'the item has been delivered to the åland islands terminal',
    // A part of the shipment is still to come.
    'delivered partially',
    'the shipment has been partially delivered',
  ],
  customs: [
    'the item has been directed to customs',
    'the item has been submitted to customs clearance',
    'the item has been submitted to customs clearance in the destination country',
    'item presented to customs in the destination country',
    'item presented to export customs/security',
    'item held by export customs/security',
    'shipment directed to bonded warehouse',
    'complete the missing information for your item for declaration',
    'the shipment has not been customs cleared, clear customs at https://tulli.fi/en/declare-your-parcel',
  ],
  out_for_delivery: [
    'out for delivery',
    'loaded for delivery',
    'loaded for delivery partially',
    'rest of the shipment loaded for delivery',
  ],
  ready_for_pickup: [
    'item delivered to an outlet for pickup',
    'item is ready for pick up at a collection point',
    'shelved in pickup point',
    'shipment is still available for pickup',
    // "The item can be collected at the pickup point" in the list's Finnish.
    'destination, takeover by access point',
  ],
  failed_attempt: [
    'delivery attempt made',
    'delivery attempt made, addressee not reached',
    'delivery attempt made, but the recipient was not reached',
    'unsuccessful delivery',
    'unsuccessful delivery in destination country',
    'delivery failed, posti agrees with recipient new delivery time window',
    // The pickup point was closed; a second attempt follows.
    'destination, unsuccessful handover to parcelshop',
  ],
  delivered: [
    'the item has been delivered to the recipient',
    'the shipment has been delivered to the recipient',
    'delivered to mailbox',
    'handed over to customer',
    'collected from pickup point',
    'leaving parcel at the door',
    'impossible to remove the receipt slip, item handed over to the recipient',
    'delivered. picked up before return',
    'rest of the shipment delivered',
    // "Handed over" in the list's short name and Finnish.
    'delivery',
  ],
  exception: [
    'exception',
    'deviation in transport',
    'deviation, other reason',
    'shipment held',
    'delivery of the item has been interrupted',
    'receipt suspended',
    'the item has been damaged and cannot be delivered',
    'one or more packages missing',
    'import shipment completely missing',
    'import shipment partly missing',
    'export shipment completely missing',
    'export shipment partly missing',
    'item delivery or return failed',
    'the item could not be delivered to the recipient or returned to the sender',
    'item forwarded as undeliverable to the finnish communications regulatory authority',
    "the item is no longer in posti's possession",
    'the shipment is no longer at the postal outlet. if the recipient has not received the shipment, the posti customer service should be contacted',
    'the shipment can no longer be cleared for customs. the processing time (90 days) for customs clearance has expired',
  ],
} satisfies Partial<Record<Stage, string[]>>).flatMap(([stage, labels]) => labels.map((label) => [label, stage as Stage] as const)));

/** A label in lower case, single spaces and straight apostrophes, without its full stop. */
function labelKey(label: string): string {
  return label.replace(/\s+/g, ' ').replace(/\u2019/g, "'").trim().toLowerCase().replace(/ ?\.+$/, '').replace('unsuccesful', 'unsuccessful');
}

/** The labels Posti writes as the item leaves for its sender, never as the sender gets it. */
const LEAVES_FOR_SENDER = new RegExp(`^(?:${[
  '(?:the )?item has been returned to (?:the )?sender',
  'item (?:has not been|was not) collected\\. ?returned to (?:sender|consignor)',
  'the item was not collected within the storage period and the shipment has been returned to sender\\b.*',
  'delivery failed[,;] the shipment is being returned to the sender',
  'small parcel return',
  'returned from pickup point',
].join('|')})$`);

/** A damage is a problem; a delay alone is the item still on its way. */
const DAMAGED = /^a damage has been detected in the item\b|^delivery may be delayed by one day\. the packaging or cover has been damaged\b/;

/** Whether a scan's label starts the way back to the sender. */
export function postiStartsReturn(label: string): boolean {
  return LEAVES_FOR_SENDER.test(labelKey(label));
}

/** Map each scan's own label, never the current parcel state or explanatory reason text. */
export function postiEventStage(description: string): Stage {
  const text = labelKey(description);
  if (postiStartsReturn(text)) return 'exception';
  if (/^(?:the )?item (?:has been delivered|delivered to the recipient)$/.test(text)) return 'delivered';
  if (/^(?:the )?item is ready for (?:a )?pick ?up$/.test(text)) return 'ready_for_pickup';
  // The notice says where the item waits, whether it reached the recipient or not.
  if (/^(?:(?:a|the) notice of arrival|it was not possible to deliver the notice of arrival)\b.*\. the item can be picked up\b/.test(text)) return 'ready_for_pickup';
  if (/^(?:the )?item is (?:out for|in) delivery(?: transportation)?$/.test(text)) return 'out_for_delivery';
  // The declaration, its fee, and the reminder to clear customs and pay the fee: the item waits on customs.
  if (/^declare the item|^the item has been declared|^handling fee for item|^remember to clear customs/.test(text)) return 'customs';
  if (/^(?:the )?item (?:has been registered|has arrived to destination country|is on the way to the recipient|is ready for delivery in destination country|in process in office of exchange|is on its way to the destination country)$/.test(text)) return 'in_transit';
  if (/^(?:the )?item (?:is in (?:sorting|transport)|accepted from transport|has been released for delivery|arrived in the destination country|has departed from country of origin)/.test(text)) return 'in_transit';
  if (/^(?:the )?item (?:has been received|has been accepted)/.test(text)) return 'accepted';
  if (/^(?:the )?item received for transport$/.test(text)) return 'accepted';
  if (/^we have received information about an upcoming delivery from the sender$/.test(text)) return 'registered';
  if (DAMAGED.test(text)) return 'exception';
  if (/^(?:the )?delivery (?:of the shipment )?(?:may|will) be (?:slightly )?delayed\b|^a deviation has been detected in the item's delivery\b/.test(text)) return 'in_transit';
  // Notifications and unmapped wording prove no new movement.
  return LABELS.get(text) ?? 'pending';
}

/** Labels of the same list that say nothing of where the item is, by what they are. */
const NOTICES: readonly (readonly [RegExp, string])[] = [
  [/^(?:we (?:sent the recipient|have tried to reach|were unable to reach|have not received) |an attempt has been made to (?:contact|reach) |a (?:reminder|notice of arrival) has been |customer has been contacted|the customer has been called|waiting for recipient contact|the recipient's phone number|recipient telephone number|recipient's mobile phone number|destination, notification for recipient)/,
    'A message to the recipient, or an attempt to reach them'],
  [/^(?:(?:a|my) pickup (?:location|point) has been selected|the pickup location will change|pickup point confirmed|item is routed (?:in|to) |locker reservation|redirection to closest locker|the item has a reservation|item's storage time extended|the item is too large for the parcel point|home delivery (?:confirmed|ordered|purchased)|delivery method changed|the recipient has changed the delivery method|the delivery type could not be changed|method of picking up or returning|recipient selected additional service|extra service$|shipment information updated by recipient|(?:a|the) delivery time (?:has been|will soon be)|the item delivery time has been)/,
    'A delivery time, a pickup location or a service chosen for the item'],
  [/^(?:customer service\b|data has been updated|missing shipment details|the dispatch information has been amended|no digital signature|other damages not to the item|item's cod has been paid|cash on delivery|the amount of the cash on delivery|the pre-payment fee|vat on the shipment|posti's authorization to make the customs declaration|the shipment does not require customs clearance)/,
    'A record of the item\'s data, payments, customs papers or customer service'],
];

/** The parts of a stored wording that can be its label: its start up to each sentence end, shortest first, then the whole. */
function possibleLabels(wording: string): string[] {
  return [...wording.matchAll(/[.!?](?= )/g)].map((stop) => stop.index + 1).concat(wording.length).map((end) => wording.slice(0, end));
}

/**
 * What the map says about one scan: its label, as the adapter reads it. The adapter stores a
 * label with its reason after it as a sentence of its own, so the map reads the wording's start up
 * to each sentence end, shortest first, then the whole wording; the reason alone is never read.
 * Notices are gaps and unknown labels stay open: both read as pending there.
 */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => DAMAGED.test(labelKey(wording)) ? 'exception'
    : possibleLabels(wording).map(postiEventStage).find((stage) => stage !== 'pending'),
  gaps: [],
  gapNote: (_code, wording) => {
    const notice = NOTICES.find(([words]) => words.test(labelKey(wording)));
    return notice && `${notice[1]}: the item has not moved.`;
  },
};
