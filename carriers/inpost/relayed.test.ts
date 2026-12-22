import { describe, expect, it } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { trackingLanguageStage } from '../../core/status/index.js';
import { inpostRelayedStage } from './relayed.js';

const ROUND_FAILED = 'No delivery possible today.';
const BRANCH = 'Accepted at an InPost branch. The parcel has been delivered to an InPost branch, from where it will soon set off on its further journey.';

describe("InPost's Polish statuses as forwarders copy them in English", () => {
  it('takes the stage from the sentence after the title, whichever marks stand between them', () => {
    for (const [title, sentence, stage] of [
      ['Prepared by the Sender.', 'The parcel will soon be handed over to us to reach you as quickly as possible.', 'registered'],
      ['Picked up from Sender.', 'The parcel was received from the Sender and set off on its way.', 'accepted'],
      ['On the road.', 'Your parcel is on its way to the next intermediate hub.', 'in_transit'],
      ['Oversize parcel.', 'The parcel does not fit into the locker of the parcel machine.', 'in_transit'],
      ['Placed in the (collection) parcel machine.', 'It’s done! The parcel will wait for the collection in the Parcel Machine. If the parcel is not collected within this time, it will be returned to the Sender.', 'ready_for_pickup'],
      ['Reminder of a pending parcel.', 'You still have 12 hours to collect the parcel from the parcel machine. Then it will be returned to the Sender.', 'ready_for_pickup'],
      ["It's waiting to be collected at the Parcel Service Point.", 'Please collect your parcel from the InPost Point within 3 days.', 'ready_for_pickup'],
      // One title, two statuses: the round, and the round that found nobody.
      ['In delivery.', 'The parcel is already on the last stage of its journey - it has been handed over to a courier for delivery to the indicated address.', 'out_for_delivery'],
      ['In delivery.', 'InPost courier did not find the Recipient at the indicated address.', 'failed_attempt'],
      ['No delivery possible.', `${ROUND_FAILED} Reason: incorrect address details.`, 'failed_attempt'],
      ['No delivery possible.', 'The parcel has set off on its way back to the Sender.', 'exception'],
      ['Transfer of undeliverable parcels to the warehouse.', 'Transfer of undeliverable parcels to the warehouse.', 'exception'],
      ['The deadline for collecting has passed.', 'The time for you to collect the parcel from the parcel machine has passed. InPost delivery man will take the parcel to your branch at the next visit to the parcel machine.', 'exception'],
      ['Possible delay in delivery.', 'Delivery will be delayed - our sincerest apologies.', null],
      ['Rerouted to another address.', 'The courier parcel was rerouted to another address free of charge at the request of the Recipient.', null],
    ] as const) {
      expect(inpostRelayedStage(`${title}, ${sentence}`), sentence).toBe(stage);
      expect(inpostRelayedStage(`${title} ${sentence} Locker【ABC01M】`), sentence).toBe(stage);
    }
  });

  it('reads neither a title alone, nor a sentence without its title or far into another text', () => {
    for (const wording of ['Delivered.', 'In delivery.', 'On the road.', ROUND_FAILED, `The depot called the recipient twice. Then the driver wrote: ${ROUND_FAILED}`]) {
      expect(inpostRelayedStage(wording), wording).toBeUndefined();
    }
  });

  it('gives the forwarders that copy them the same stages, a branch on the way being no delivery', () => {
    for (const carrier of ['jrt', 'huaya-express', 'sxw-express']) {
      expect(statusMapAnswer({ carrier, providerCode: null, description: BRANCH }), carrier).toEqual({ kind: 'mapped', stage: 'in_transit' });
      expect(statusMapAnswer({ carrier, providerCode: null, description: `No delivery possible., ${ROUND_FAILED} Reason: no mailbox.` }), carrier)
        .toEqual({ kind: 'mapped', stage: 'failed_attempt' });
      expect(statusMapAnswer({ carrier, providerCode: null, description: 'Possible delay in delivery., Delivery will be delayed - our sincerest apologies.' }), carrier)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
    }
    expect(trackingLanguageStage(BRANCH)).toBe('in_transit');
  });
});
