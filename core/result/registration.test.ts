import { describe, expect, it, vi } from 'vitest';
import type { AdapterRegistry } from '../adapter/index.js';
import { trackCarrier } from '../adapter/track.js';
import { UniversalTracker } from '../../providers/universal.js';
import type { CarrierEvent, CarrierResult } from './index.js';
import { readLateRegistrations } from './registration.js';
import { resolveResult } from './resolve.js';

const scan = (time: string, description: string, stage?: string, stage_source?: string): CarrierEvent =>
  ({ time, description, ...(stage ? { stage, stage_source: stage_source ?? 'carrier_map' } : {}) });
const result = (events: CarrierEvent[], current: Partial<CarrierResult> = {}): CarrierResult =>
  ({ status: 'in_transit', current_stage: 'in_transit', last_status_text: events[0]?.description ?? '', last_update: events[0]?.time ?? null,
    expected_delivery: null, ...current, events });
const stages = (answer: CarrierResult) => answer.events!.map(event => [event.description, event.stage ?? null, event.stage_source ?? null]);

describe('late registrations', () => {
  it.each([
    { carrier: 'DHL instruction data', events: [
      scan('2030-01-11T09:12:00+01:00', 'The instruction data for this shipment have been provided by the sender to DHL electronically', 'registered'),
      scan('2030-01-10T21:40:00+01:00', 'The shipment has been processed in the parcel center of origin', 'in_transit'),
      scan('2030-01-10T17:05:00+01:00', 'The shipment has been picked up', 'accepted')], late: 'in_transit', source: 'carrier_map' },
    { carrier: 'iMile', events: [
      scan('2030-01-11T10:00:00+04:00', 'Order submitted, pending to receive.', 'registered'),
      scan('2030-01-11T08:30:00+04:00', 'Picked up by courier', 'accepted'),
      scan('2030-01-10T12:00:00+04:00', 'Order submitted, pending to receive.', 'registered')], late: 'accepted', source: 'none' },
    { carrier: '4PX', events: [
      scan('2030-01-12T03:00:00+08:00', 'Order data transmitted', 'registered'),
      scan('2030-01-11T20:00:00+08:00', 'Departed from facility', 'in_transit'),
      scan('2030-01-11T09:00:00+08:00', 'Label creation', 'registered')], late: 'in_transit', source: 'carrier_map' },
    { carrier: 'La Poste', events: [
      scan('2030-01-12T11:30:00+01:00', 'Votre Colissimo va bientôt nous être confié ! Il est en cours de préparation chez l\'expéditeur.', 'registered'),
      scan('2030-01-12T11:05:00+01:00', 'Votre colis est livré.', 'delivered'),
      scan('2030-01-10T08:00:00+01:00', 'Votre Colissimo va bientôt nous être confié ! Il est en cours de préparation chez l\'expéditeur.', 'registered')],
    late: 'delivered', source: 'none' },
    { carrier: 'Spring GDS on Swiss Post', events: [
      scan('2030-01-11T16:00:00+01:00', 'Consignment recorded by the foreign sender (data delivered)', 'registered'),
      scan('2030-01-11T12:00:00+01:00', 'Item received by the foreign post', 'accepted'),
      scan('2030-01-10T12:00:00+01:00', 'Consignment recorded by the foreign sender (data delivered)', 'registered')], late: 'accepted', source: 'none' },
  ])('reads $carrier registration after the first movement as $late ($source) and keeps the first one', ({ events, late, source }) => {
    // A registration told again word for word is a notice on the stage the parcel had; a new one is in transit.
    const answer = readLateRegistrations(result(events));
    expect(stages(answer)[0]).toEqual([events[0]!.description, late, source]);
    expect(answer.events!.slice(1)).toEqual(events.slice(1));
  });

  it("reads a provider's copy by the stage its wording gives when it declares none", () => {
    const events = [scan('2030-01-11T06:00:00Z', 'Shipment information received'), scan('2030-01-10T22:00:00Z', 'Departed from facility'),
      scan('2030-01-10T10:00:00Z', 'Shipping label created')];
    expect(stages(readLateRegistrations(result(events)))).toEqual([['Shipment information received', 'in_transit', 'carrier_map'],
      ['Departed from facility', null, null], ['Shipping label created', null, null]]);
    // Through the universal map, as a provider returns it.
    const relayed = [scan('2030-01-11T06:00:00Z', 'Shipment information received', 'registered', 'wording:provider'),
      scan('2030-01-10T22:00:00Z', 'Departed from facility', 'in_transit', 'wording:provider')];
    expect(stages(readLateRegistrations(result(relayed)))[0]).toEqual(['Shipment information received', 'in_transit', 'carrier_map']);
  });

  it('leaves a registration at the instant of the first movement, and every scan without a movement before it', () => {
    const events = [scan('2030-01-10T10:00:00Z', 'Shipping label created', 'registered'), scan('2030-01-10T10:00:00Z', 'Picked up', 'accepted'),
      scan('2030-01-09T10:00:00Z', 'Shipment information received', 'registered')];
    expect(readLateRegistrations(result(events))).toEqual(result(events));
  });

  it('leaves a registration within a minute after the first movement, and reads one later in transit', () => {
    const events = [scan('2030-01-10T10:01:01Z', 'Shipment information received', 'registered'),
      scan('2030-01-10T10:01:00Z', 'Shipping label created', 'registered'), scan('2030-01-10T10:00:04Z', 'Order data received', 'registered'),
      scan('2030-01-10T10:00:00Z', 'Arrived at the sorting centre', 'in_transit'), scan('2030-01-09T10:00:00Z', 'Order created', 'registered')];
    expect(stages(readLateRegistrations(result(events))).map(([, stage]) => stage))
      .toEqual(['in_transit', 'registered', 'registered', 'in_transit', 'registered']);
    // Newest, it stays registered, and the result does not step back.
    const newest = events.slice(2);
    const answer = readLateRegistrations(result(newest, { status: 'pending', current_stage: 'registered' }));
    expect(stages(answer).map(([, stage]) => stage)).toEqual(['registered', 'in_transit', 'registered']);
    expect(answer).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(readLateRegistrations(answer)).toEqual(answer);
  });

  it('keeps a parcel accepted when its newest scan is a registration within the minute after its acceptances', () => {
    // A destination partner's order, on its own clock, created two seconds after the pickup scan.
    const events = [scan('2030-01-10T05:00:02-05:00', 'Synthetic last-mile order created', 'registered'),
      scan('2030-01-10T18:00:00+08:00', 'Picked up', 'accepted'), scan('2030-01-10T18:00:00+08:00', 'Processing information input', 'accepted'),
      scan('2030-01-03T12:00:00+08:00', 'Shipment information received', 'registered')];
    const answer = readLateRegistrations(result(events, { status: 'pending', current_stage: 'registered' }));
    expect(answer).toMatchObject({ status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map' });
    expect(answer.events).toEqual(events);
    expect(readLateRegistrations(answer)).toEqual(answer);
    // A minute after the acceptance, or after a scan that moved the parcel further, it is in transit.
    const later = [scan('2030-01-10T05:01:01-05:00', 'Synthetic last-mile order created', 'registered'), ...events.slice(1)];
    expect(readLateRegistrations(result(later, { status: 'pending', current_stage: 'registered' }))).toMatchObject({ current_stage: 'in_transit' });
    const further = [events[0]!, scan('2030-01-10T18:00:01+08:00', 'Departed from facility', 'in_transit'), ...events.slice(1)];
    expect(readLateRegistrations(result(further, { status: 'pending', current_stage: 'registered' }))).toMatchObject({ current_stage: 'in_transit' });
  });

  it('takes no movement from a customs filing, a problem or a scan no rule read', () => {
    const events = [scan('2030-01-11T10:00:00Z', 'Shipping label created', 'registered'),
      scan('2030-01-10T12:00:00Z', 'Electronic customs data sent', 'customs'), scan('2030-01-10T11:00:00Z', 'Label voided', 'exception'),
      scan('2030-01-10T10:00:00Z', 'Synthetic notice', 'in_transit', 'none'), scan('2030-01-10T09:00:00Z', 'Synthetic note no rule reads')];
    expect(readLateRegistrations(result(events))).toEqual(result(events));
    // A registration no map or rule read is left too.
    const unread = [scan('2030-01-11T10:00:00Z', 'Synthetic order row', 'registered', 'none'), scan('2030-01-10T10:00:00Z', 'Picked up', 'accepted')];
    expect(readLateRegistrations(result(unread))).toEqual(result(unread));
  });

  it('orders scans by their instants, or by wall clocks in a history without one, and skips a wall clock among instants', () => {
    const walls = [{ local_time: '2030-01-11T10:00:00', description: 'Shipping label created', stage: 'registered' },
      { local_time: '2030-01-10T10:00:00', description: 'Picked up', stage: 'accepted' }];
    expect(stages(readLateRegistrations(result(walls)))[0]).toEqual(['Shipping label created', 'in_transit', 'carrier_map']);
    const mixed = [walls[0]!, scan('2030-01-10T10:00:00Z', 'Picked up', 'accepted')];
    expect(readLateRegistrations(result(mixed))).toEqual(result(mixed));
    const dated = [scan('2030-01-11', 'Shipping label created', 'registered'), scan('2030-01-10T10:00:00Z', 'Picked up', 'accepted')];
    expect(readLateRegistrations(result(dated))).toEqual(result(dated));
  });

  it('gives the current stage of a newest late registration to the result, and only that one', () => {
    const events = [scan('2030-01-11T10:00:00Z', 'Shipping label created', 'registered'), scan('2030-01-10T10:00:00Z', 'Picked up', 'accepted')];
    expect(readLateRegistrations(result(events, { status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map' })))
      .toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    const older = [scan('2030-01-12T10:00:00Z', 'Synthetic summary row', 'registered'), ...events];
    expect(readLateRegistrations(result(older, { status: 'pending', current_stage: 'registered' })))
      .toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    const first = [scan('2030-01-10T10:00:00Z', 'Shipping label created', 'registered')];
    expect(readLateRegistrations(result(first, { status: 'pending', current_stage: 'registered' }))).toMatchObject({ current_stage: 'registered' });
  });

  it('gives the result the newest state before a late label, a problem or customs step after the last movement too', () => {
    // Synthetic history: a delivery the carrier then withdrew, saying the parcel is missing, and a partner's label after it.
    const events = [scan('2030-01-12T10:00:00Z', 'Synthetic partner label created', 'registered'),
      scan('2030-01-11T18:00:00Z', 'Delivery cancelled, the parcel is missing', 'exception'),
      scan('2030-01-11T10:00:00Z', 'Delivered', 'delivered'), scan('2030-01-10T10:00:00Z', 'Picked up', 'accepted')];
    expect(readLateRegistrations(result(events, { status: 'pending', current_stage: 'registered' })))
      .toMatchObject({ current_stage: 'exception', current_stage_source: 'carrier_map' });
    const held = [events[0]!, scan('2030-01-11T18:00:00Z', 'Held by customs', 'customs'), scan('2030-01-11T10:00:00Z', 'Arrived in the destination country', 'in_transit'),
      events[3]!];
    expect(readLateRegistrations(result(held, { status: 'pending', current_stage: 'registered' }))).toMatchObject({ current_stage: 'customs' });
    // A problem before the parcel moved is no state after it.
    const before = [events[0]!, scan('2030-01-10T11:00:00Z', 'Picked up', 'accepted'), scan('2030-01-10T10:00:00Z', 'Address problem', 'exception')];
    expect(readLateRegistrations(result(before, { status: 'pending', current_stage: 'registered' }))).toMatchObject({ current_stage: 'in_transit' });
  });

  it.each(['delivered', 'returned'])('leaves a registration dated after the parcel was %s as it is, and the result at that step', (last) => {
    // A shop's preparation notice filed the day after the door scan.
    const events = [scan('2030-01-12T10:00:00Z', 'Sender preparing parcel', 'registered'), scan('2030-01-11T10:00:00Z', 'Synthetic last scan', last),
      scan('2030-01-10T10:00:00Z', 'Picked up', 'accepted')];
    const answer = readLateRegistrations(result(events, { status: 'pending', current_stage: 'registered' }));
    expect(answer.events).toEqual(events);
    expect(answer).toMatchObject({ current_stage: last, current_stage_source: 'carrier_map' });
    expect(readLateRegistrations(answer)).toEqual(answer);
    // Between the acceptance and that step it is still in transit.
    const between = [events[1]!, scan('2030-01-10T18:00:00Z', 'Sender preparing parcel', 'registered'), events[2]!];
    expect(stages(readLateRegistrations(result(between))).map(([, stage]) => stage)).toEqual([last, 'in_transit', 'accepted']);
  });

  it('gives a notice that kept registered from a late registration the stage the parcel had', () => {
    const events = [
      scan('2026-12-18T03:38:00Z', 'Estimated departure is December 20th', 'registered', 'none'),
      scan('2026-12-15T12:15:00Z', 'The instruction data for this shipment have been provided by the sender', 'registered', 'carrier_map'),
      scan('2026-12-15T03:31:00Z', 'Cargo handed over to the airline', 'in_transit', 'carrier_map'),
      scan('2026-12-14T09:08:20Z', 'Order data updated', 'registered', 'none'),
      scan('2026-12-14T09:08:00Z', 'Arrived at the receiving point', 'accepted', 'carrier_map'),
      scan('2026-12-12T08:02:00Z', 'Order notice', 'registered', 'none'),
    ];
    const answer = readLateRegistrations(result(events, { status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map' }));
    expect(stages(answer).map(([, stage, source]) => [stage, source])).toEqual([['in_transit', 'none'], ['in_transit', 'carrier_map'],
      ['in_transit', 'carrier_map'], ['registered', 'none'], ['accepted', 'carrier_map'], ['registered', 'none']]);
    expect(answer).toMatchObject({ current_stage: 'in_transit' });
    // After an acceptance alone, a registration and a notice after it read in transit too.
    expect(stages(readLateRegistrations(result([events[0]!, events[1]!, events[4]!]))).map(([, stage]) => stage)).toEqual(['in_transit', 'in_transit', 'accepted']);
    expect(readLateRegistrations(answer)).toEqual(answer);
  });

  it('reads a result the same a second time', () => {
    const events = [scan('2030-01-12T10:00:00Z', 'Shipping label created', 'registered'), scan('2030-01-11T10:00:00Z', 'Departed', 'in_transit'),
      scan('2030-01-11T09:00:00Z', 'Shipment information received', 'registered'), scan('2030-01-10T10:00:00Z', 'Picked up', 'accepted')];
    const once = readLateRegistrations(result(events, { current_stage: 'registered', status: 'pending' }));
    expect(stages(once).map(([, stage]) => stage)).toEqual(['in_transit', 'in_transit', 'in_transit', 'accepted']);
    expect(readLateRegistrations(once)).toEqual(once);
  });

  it("reads every adapter's and provider's answer so", async () => {
    const events = [scan('2030-01-11T10:00:00Z', 'Shipping label created', 'registered'), scan('2030-01-10T10:00:00Z', 'Picked up', 'accepted')];
    const registry = { for: () => ({ steps: ['direct'], recordsSteps: true, track: async () => result(events) }) } as unknown as AdapterRegistry;
    const universal = {} as UniversalTracker;
    expect(stages(await trackCarrier('dhl', { number: '00340434000000000001' }, { registry, universal }))[0]![1]).toBe('in_transit');
    const browserLookup = vi.fn().mockResolvedValue(result(events));
    const tracker = new UniversalTracker({ providers: ['Ship24'], fetcher: vi.fn<typeof fetch>(), browserLookup });
    expect(stages(await tracker.fetchSource('Ship24', 'ZZ12340678900'))[0]![1]).toBe('in_transit');
    expect(resolveResult(result(events)).events[0]).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
  });
});

it.each(['delivered', 'returned', 'out_for_delivery'] as const)('keeps %s after a partner label', stage => {
  const events = [scan('2030-01-10T12:00:30Z', 'Shipping label created', 'registered'),
    scan('2030-01-10T12:00:00Z', stage, stage)];
  const answer = resolveResult(result(events, { status: 'pending', current_stage: 'registered' }));
  expect(answer.current_stage).toBe(stage);
  expect(answer.status).toBe(stage === 'returned' ? 'exception' : stage);
});
