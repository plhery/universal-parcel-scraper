import { describe, expect, it } from 'vitest';
import { finishAdapterAnswer } from '../adapter/run.js';
import { sameInstantIdentityPolicy } from '../catalog/eventIdentity.js';
import { uspsLabelled } from './uspsSentence.js';

const DEPARTED = 'Departed USPS Facility -> Your item departed our USPS facility in EXAMPLE NY DISTRIBUTION CENTER on December 12, 2026 at 12:05 pm. The item is currently in transit to the destination.';
const DELIVERED = 'Delivered, In/At Mailbox -> Your item was delivered in or at the mailbox at 10:42 am on December 13, 2026 in EXAMPLE CITY, NY 10001.';

describe('a USPS scan copied with its sentence', () => {
  it('reads as its label, at its place or, without one, at the place its sentence names', () => {
    for (const [copied, location, label, place] of [
      [DEPARTED, 'EXAMPLE NY DISTRIBUTION CENTER, US', 'Departed USPS Facility', 'EXAMPLE NY DISTRIBUTION CENTER, US'],
      [`On the Way, ${DEPARTED}`, '', 'Departed USPS Facility', 'EXAMPLE NY DISTRIBUTION CENTER'],
      [DELIVERED, '', 'Delivered, In/At Mailbox', 'EXAMPLE CITY, NY 10001'],
      [`EXAMPLE CITY, NY 10001, ${DELIVERED}`, 'us', 'Delivered, In/At Mailbox', 'EXAMPLE CITY, NY 10001'],
      ['Arrived at Facility -> Your item arrived at our EXAMPLE IL LOGISTICS CENTER 60502 origin facility on December 3, 2026 at 9:32 am.', '', 'Arrived at Facility', 'EXAMPLE IL LOGISTICS CENTER'],
      ['Acceptance -> Your item was accepted at 1:00 pm on November 25, 2026 in CHINA.', '', 'Acceptance', 'CHINA'],
      ['On the Way In Transit, Arriving On Time -> Your package is moving within the USPS network and is on track to be delivered.', 'US', 'In Transit, Arriving On Time', 'US'],
      ['EXAMPLE CITY, NY, USPS Awaiting Item, Shipping Label Created -> A shipping label has been prepared for your item.', '', 'USPS Awaiting Item, Shipping Label Created', 'EXAMPLE CITY, NY'],
    ] as const) expect(uspsLabelled(copied, location), copied).toEqual({ description: label, location: place });
  });

  it('keeps a sentence that says more than its label, and any other arrow', () => {
    for (const wording of [
      'Available for Pickup -> Your item arrived at the EXAMPLE CITY, NY post office at 10:19 am on December 10, 2026 and is ready for pickup.',
      'Awaiting Delivery -> We now anticipate delivery of your package the next business day.',
      'Delivered -> Your item was delivered at the front door or porch at 1:20 pm on December 10, 2026 in EXAMPLE CITY, NY 10001.',
      'Notice Left (No Authorized Recipient Available) -> We attempted to deliver your item.', 'London -> Paris', 'Departed USPS Facility',
    ]) expect(uspsLabelled(wording, ''), wording).toBeUndefined();
  });

  it('leaves the package as its label with the whole text beside it, and takes over the row stored with its sentence', () => {
    const answer = finishAdapterAnswer('jcex', { status: 'delivered', last_status_text: DELIVERED, last_update: null, events: [
      { local_time: '2026-12-13T10:42:00', description: DELIVERED, stage: 'delivered' },
      { local_time: '2026-12-12T12:05:00', description: DEPARTED, location: 'EXAMPLE NY DISTRIBUTION CENTER', stage: 'in_transit' }] });
    expect(answer.last_status_text).toBe('Delivered, In/At Mailbox');
    expect(answer.events).toMatchObject([
      { description: 'Delivered, In/At Mailbox', original_description: DELIVERED, location: 'EXAMPLE CITY, NY 10001' },
      { description: 'Departed USPS Facility', original_description: DEPARTED, location: 'EXAMPLE NY DISTRIBUTION CENTER' }]);
    const scan = (description: string, location: string) => ({ stage: 'delivered', description, location, providerCode: '' });
    for (const carrier of ['jcex', 'shouwu', 'techlink', 'unknown']) {
      const { matches } = sameInstantIdentityPolicy(carrier, { supportsScanMatching: true })!;
      expect(matches!(scan('Delivered, In/At Mailbox', 'EXAMPLE CITY, NY 10001'), scan(DELIVERED, '')), carrier).toBe(true);
      expect(matches!(scan('Delivered, Front Door/Porch', 'EXAMPLE CITY, NY 10001'), scan(DELIVERED, '')), carrier).toBe(false);
    }
  });
});
