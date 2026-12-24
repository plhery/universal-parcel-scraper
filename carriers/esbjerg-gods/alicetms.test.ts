import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { viewerText } from '../../testing/viewerText.js';
import { aliceCompanyKnown, aliceNumber, aliceResult, parseAliceTrace } from './alicetms.js';

const PROVIDER = 'Esbjerg Gods';
const NUMBER = 'EG0000000001';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const shipment = reply.Data[0];
const withShipments = (...shipments: Record<string, unknown>[]) => JSON.stringify({ ...reply, Data: shipments });
const withShipment = (fields: Record<string, unknown>) => withShipments({ ...shipment, ...fields });
const read = (body: string, number = NUMBER) => aliceResult([parseAliceTrace(body, number, PROVIDER)], PROVIDER);

describe('AliceTMS track and trace', () => {
  it('reads the events newest first as instants, once each, with the recipient’s town, and leaves notes, photos and the pickup’s signature out', () => {
    const result = read(found, ' eg 0000000001 ');
    expect(result.events!.map(({ time, description }) => [time, description])).toEqual([
      ['2026-03-10T14:05:00.000Z', 'Leveret'],
      ['2026-03-10T04:18:00.000Z', 'Ankommet til terminal'],
      ['2026-03-09T15:42:00.000Z', 'Afhentet'],
      ['2026-03-09T13:05:00.000Z', 'Oprettet'],
    ]);
    // The shared rules do not read Danish: an event they cannot stage leaves the status unknown.
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'Leveret', last_update: '2026-03-10T14:05:00.000Z', expected_delivery: null });
    expect(result.events!.every((event) => !event.local_time && !event.location && !event.stage)).toBe(true);
    expect(result).toMatchObject({ receiver_address: '0000 Example City', destination_country: 'DK' });
    // Nothing tells the delivery's signature from the pickup's while the event names are unknown.
    expect(result).not.toHaveProperty('signed_by');
    expect(JSON.stringify(result)).not.toMatch(/Example (?!City)|0000-0000|55\.5/);
  });

  it('names who signed on the event the shared rules read as the delivery', () => {
    const [created, collected] = shipment.Events;
    const events = [created, collected, { ...created, Date: '/Date(1773160000000)/', EventTypeName: 'Delivered', SignatureName: 'Ana Exemplu' }];
    const result = read(withShipment({ Events: events }));
    expect(result).toMatchObject({ current_stage: 'delivered', signed_by: 'Ana Exemplu' });
    expect(viewerText(result)).not.toContain('Ana Exemplu');
    expect(read(withShipment({ Events: [collected, { ...events[2], SignatureName: 7 }] }))).not.toHaveProperty('signed_by');
    for (const DeliveryPoint of [null, { Address: null }, { Address: { Zipcode: 1, City: null, Country: 'XX' } }]) {
      const bare = read(withShipment({ DeliveryPoint }));
      for (const field of ['receiver_address', 'destination_country']) expect(bare).not.toHaveProperty(field);
    }
  });

  it('stages an event the shared rules read', () => {
    const events = [...shipment.Events, { ...shipment.Events[0], Date: '/Date(1773160000000+0100)/', EventTypeName: 'Delivered' }];
    expect(read(withShipment({ Events: events }))).toMatchObject({ status: 'delivered', current_stage: 'delivered',
      current_stage_source: 'wording:language', last_update: '2026-03-10T16:26:40.000Z' });
  });

  it('binds the reply to the whole number by the shipment’s or the sender’s reference, or a customer reference', () => {
    expect(read(withShipment({ ShipmentRef: 'EG0000000002', SenderShipmentRef: 'eg-0000000001' }), 'EG-0000000001').events).toHaveLength(4);
    expect(read(found, 'example-order-1').events).toHaveLength(4);
    expect(() => parseAliceTrace(found, 'EG0000000002', PROVIDER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAliceTrace(found, 'EG000000000', PROVIDER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('keeps, of several shipments under the number, the one handed in from another company, as the page does', () => {
    const handedIn = { ...shipment, FK_Omex_In_ID: 4711, Events: [shipment.Events[5]] };
    expect(read(withShipments(shipment, handedIn)).events!.map((event) => event.description)).toEqual(['Leveret']);
    expect(() => parseAliceTrace(withShipments(shipment, shipment), NUMBER, PROVIDER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('merges what several companies hold, and reads an empty list everywhere as not found', () => {
    const first = parseAliceTrace(withShipment({ Events: shipment.Events.slice(0, 3) }), NUMBER, PROVIDER);
    const second = parseAliceTrace(withShipment({ Events: shipment.Events.slice(2) }), NUMBER, PROVIDER);
    expect(aliceResult([first, null, second], PROVIDER).events).toHaveLength(4);
    expect(parseAliceTrace(missing, '99000000017', PROVIDER)).toBeNull();
    expect(() => aliceResult([null, null], PROVIDER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('reads a shipment without dated events as known without history', () => {
    for (const events of [[], null, [{ ...shipment.Events[4] }], [{ ...shipment.Events[0], EventTypeName: ' ' }]]) {
      expect(() => read(withShipment({ Events: events })), JSON.stringify(events)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html><body>Server Error</body></html>', '[]', JSON.stringify({ Data: null }), JSON.stringify({ Data: {} }),
      withShipments(shipment, 'x' as unknown as Record<string, unknown>), withShipment({ Events: {} }), withShipment({ Events: ['x'] }),
      withShipment({ Events: [{ ...shipment.Events[0], Date: '2026-03-09 13:05' }] }), withShipment({ Events: [{ ...shipment.Events[0], Date: '/Date(1)/' }] })]) {
      expect(() => parseAliceTrace(body, NUMBER, PROVIDER), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('knows a company by the key its License call answers', () => {
    const license = (data: unknown) => JSON.stringify({ ContentEncoding: null, ContentType: null, Data: data, JsonRequestBehavior: 1 });
    expect(aliceCompanyKnown(license({ License1: '00000000-0000-0000-0000-000000000000', NamePrefix: 'EG' }))).toBe(true);
    for (const body of [license(null), license({ License1: '' }), '<html>Server Error</html>', '']) expect(aliceCompanyKnown(body), body).toBe(false);
  });

  it('asks for 5 to 40 letters, digits and hyphens, with a digit', () => {
    expect(aliceNumber(' eg 0000 0000 01 ', PROVIDER)).toBe(NUMBER);
    for (const number of ['EG01', 'ABCDEFGH', 'EG0000/0001', `EG${'0'.repeat(39)}`]) {
      expect(() => aliceNumber(number, PROVIDER), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});
