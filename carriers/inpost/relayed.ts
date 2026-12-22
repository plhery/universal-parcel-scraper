import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';

/**
 * How the sentence of each of InPost's Polish statuses opens, in the English InPost publishes
 * (https://api-shipx-pl.easypack24.net/v1/statuses?lang=en_GB), and its stage: null for a sentence that moves nothing.
 * Forwarders copy the status's title and then its sentence, "On the road., Your parcel is on its way to the next
 * intermediate hub.". The title alone says too little: "In delivery." opens a round and a round that found nobody.
 * Lower case; the ones marked are InPost's earlier wording, which some forwarders still show.
 */
const SENTENCES: readonly (readonly [string, Stage | null])[] = [
  ['parcel created, but not ready for shipment', 'registered'],
  ['offers for the parcel are prepared', 'registered'],
  ['the client chose one of the proposed offers', 'registered'],
  ['the parcel will soon be handed over to us', 'registered'],
  ['the parcel is waiting for the delivery man to take it out of the parcel machine', 'accepted'],
  ['the sender handed the parcel over to an employee of inpost point', 'accepted'],
  ['courier collected the parcel from the sender', 'accepted'],
  ['the parcel was received from the sender', 'accepted'],
  ['an inpost delivery man collected the parcel shipped at the customer service point', 'in_transit'],
  ['your parcel has been received at one of our logistics centres', 'in_transit'],
  ['the parcel has been delivered to an inpost branch, from where', 'in_transit'], // Earlier: "Accepted at an InPost branch.".
  ['your parcel is on its way to the next intermediate hub', 'in_transit'],
  ['parcel is being carried between inpost branches', 'in_transit'], // Earlier.
  ['the parcel is waiting to be transferred to the destination town', 'in_transit'],
  ["the parcel is going to the recipient's town", 'in_transit'],
  ["the parcel is already in the recipient's town", 'in_transit'],
  // Too big for its locker: InPost takes it elsewhere, as its hub's LMD.9003 says.
  ['the parcel does not fit into the locker', 'in_transit'],
  ['the shipment will reach the recipient on the next working day', 'out_for_delivery'],
  ['the parcel is already on the last stage of its journey', 'out_for_delivery'],
  // It ends with what happens if nobody collects the parcel, "it will be returned to the Sender", as does the reminder.
  ['the parcel will wait for the collection in the parcel machine', 'ready_for_pickup'],
  ['you still have 12 hours to collect the parcel', 'ready_for_pickup'],
  ['please collect your parcel from the inpost point', 'ready_for_pickup'],
  ['the parcel was advised at the parcel service point', 'ready_for_pickup'],
  ['the parcel is returned to the inpost branch. in a text message', 'ready_for_pickup'],
  ['the parcel has arrived at an inpost branch. in a text message', 'ready_for_pickup'],
  // Kept near a full locker for the same code, then taken back to the locker the recipient chose.
  ['click and learn more about parcel storage at parcel service points', 'ready_for_pickup'],
  ['click and find out more about storing parcels in temporary parcel machines', 'ready_for_pickup'],
  ['the deadline for collecting the parcel from the parcel service point has passed, but', 'in_transit'],
  ['the deadline for collecting the parcel from the temporary parcel machine has passed, but', 'in_transit'],
  ['the courier is carrying your parcel to a parcel machine', 'in_transit'],
  ['the journey of the parcel from the sender to the recipient has ended', 'delivered'],
  ['inpost courier did not find the recipient', 'failed_attempt'],
  ['no delivery possible today', 'failed_attempt'],
  ['the recipient has refused to accept the parcel', 'failed_attempt'],
  // The time to collect it is over; the return has not started.
  ['the time for you to collect the parcel from the parcel machine has passed', 'exception'],
  ['the time for you to collect the parcel has passed. it has been picked up by a courier', 'exception'],
  ['the parcel has set off on its way back to the sender', 'exception'],
  ['transfer of undeliverable parcels to the warehouse', 'exception'],
  ['the shipping label has been canceled or expired', 'exception'],
  // Another place or day chosen, a delay announced, a complaint opened, the sender's receipt.
  ['the recipient of this courier parcel used the free option of dynamic rerouting', null],
  ['rerouting this courier parcel to an inpost parcel machine turned out to be impossible', null],
  ['the courier parcel was rerouted to another address', null],
  ['delivery will be delayed - our sincerest apologies', null],
  ['please complete the complaint process by filling out the form on the inpost website', null],
  ['the parcel has been collected. the return receipt', null],
  ['the parcel is in an unrecognized status', null],
];

/** The status's title before its sentence, as long as InPost's longest, with the mark or two the forwarder leaves between them. */
const TITLE = /^(?=\S)[^.]{2,60}(?:\.,?|,)? (?:it's done! )?$/;

/**
 * The stage of one of InPost's Polish statuses as a forwarder copies it in InPost's English, title then sentence.
 * Null for one that moves nothing, undefined for any other wording.
 */
export function inpostRelayedStage(wording: string): Stage | null | undefined {
  const text = normalizeStatusWording(wording).replace(/’/g, "'");
  return SENTENCES.find(([sentence]) => {
    const start = text.lastIndexOf(sentence);
    return start > 0 && TITLE.test(text.slice(0, start));
  })?.[1];
}

/** Why such a row has no stage of its own. */
export const INPOST_NOTICE = "One of InPost's notices, copied: another place chosen, a delay or a receipt. It moves nothing, so the parcel keeps the stage of the scan before it.";
