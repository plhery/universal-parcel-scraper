import { describe, expect, it } from 'vitest';
import { finishAdapterAnswer } from '../core/adapter/run.js';
import type { CarrierEvent, CarrierResult } from '../core/result/index.js';
import { readPartnerPreAdvice } from './preAdvice.js';

// Synthetic histories shaped like USPS's partner rows: the partner's pickup, arrival and departure written at set
// intervals while the parcel is still in Shenzhen, then its real arrival at the same town after the flight.
const scan = (time: string, description: string, stage: string, location = ''): CarrierEvent => ({ time, description, stage, location });
const stages = (result: CarrierResult) => (result.events ?? []).map((event) => [event.description, event.stage]);

const uspsAnswer = (returnedAt: string): CarrierResult => ({
  status: 'in_transit', current_stage: 'in_transit',
  events: [
    scan(returnedAt, 'Arrived Shipping Partner Facility', 'in_transit', 'EXAMPLE TOWN, TX 75000'),
    scan('2026-01-06T02:50:00-06:00', 'Departed Shipping Partner Facility', 'in_transit', 'EXAMPLE TOWN, TX 75000'),
    scan('2026-01-06T01:26:00-06:00', 'Arrived Shipping Partner Facility', 'in_transit', 'EXAMPLE TOWN, TX 75000'),
    scan('2026-01-05T23:20:00-06:00', 'Picked up by Shipping Partner', 'accepted', 'EXAMPLE TOWN, TX 75000'),
    scan('2026-01-05T10:44:00-06:00', 'Shipping Label Created', 'registered', 'EXAMPLE TOWN, TX 75000'),
  ],
});

describe('a USPS partner\'s rows written ahead of the parcel', () => {
  it('reads the pickup, arrival and departure before the partner\'s real arrival at the same town as pre-advice', () => {
    const result = finishAdapterAnswer('usps', uspsAnswer('2026-01-08T10:21:00-06:00'));
    expect(stages(result)).toEqual([
      ['Arrived Shipping Partner Facility', 'in_transit'],
      ['Departed Shipping Partner Facility', 'registered'],
      ['Arrived Shipping Partner Facility', 'registered'],
      ['Picked up by Shipping Partner', 'registered'],
      ['Shipping Label Created', 'registered'],
    ]);
    expect(result.events?.[1]).toMatchObject({ stage_source: 'carrier_map' });
    expect(result.current_stage).toBe('in_transit');
  });

  it('keeps a partner that is back at the town within hours, and one whose history shows nothing later', () => {
    expect(stages(readPartnerPreAdvice('usps', uspsAnswer('2026-01-06T09:00:00-06:00')))).toEqual(stages(uspsAnswer('2026-01-06T09:00:00-06:00')));
    const alone = { ...uspsAnswer(''), events: uspsAnswer('').events!.slice(1) };
    expect(readPartnerPreAdvice('usps', alone)).toBe(alone);
  });

  // A line's record that copies USPS's rows beside its own: the parcel leaves Shenzhen after the partner's rows.
  const relayed = (destination: string | undefined, partnerPlace: string, later: CarrierEvent[] = []): CarrierResult => ({
    status: 'in_transit', current_stage: 'in_transit', ...destination ? { destination_country: destination } : {},
    events: [
      scan('2026-01-05T10:44:51+08:00', 'Parcel picked up', 'accepted', 'Shenzhen'),
      scan('2026-01-05T15:20:00+08:00', 'Picked up by Shipping Partner, USPS Awaiting Item', 'in_transit', partnerPlace),
      scan('2026-01-05T17:26:00+08:00', 'Arrived Shipping Partner Facility, USPS Awaiting Item', 'in_transit', partnerPlace),
      scan('2026-01-05T18:50:00+08:00', 'Departed Shipping Partner Facility, USPS Awaiting Item', 'in_transit', partnerPlace),
      scan('2026-01-05T19:17:40+08:00', 'Parcel received at Shenzhen Sorting Centre.', 'in_transit', 'Shenzhen'),
      ...later,
    ],
  });

  it('reads the partner\'s rows in the destination before a scan in the origin country as pre-advice', () => {
    expect(stages(readPartnerPreAdvice('sxw-express', relayed('US', 'DALLAS, TX 75201'))).map(([, stage]) => stage))
      .toEqual(['accepted', 'registered', 'registered', 'registered', 'in_transit']);
  });

  it('needs the parcel back in the rows\' country when the record names no destination', () => {
    const away = relayed(undefined, 'DALLAS, TX 75201');
    expect(readPartnerPreAdvice('sxw-express', away)).toBe(away);
    const back = relayed(undefined, 'DALLAS, TX 75201', [scan('2026-01-09T08:15:47-06:00', 'Accepted at USPS Facility', 'in_transit', 'DALLAS, TX 75201')]);
    expect(stages(readPartnerPreAdvice('sxw-express', back)).map(([, stage]) => stage))
      .toEqual(['accepted', 'registered', 'registered', 'registered', 'in_transit', 'in_transit']);
  });

  it('keeps a partner\'s rows outside the destination, and another carrier\'s partner', () => {
    // A parcel leaving the United States for Canada: the partner had it before Canada's scans.
    const outbound = relayed('CA', 'DALLAS, TX 75201');
    expect(readPartnerPreAdvice('usps', outbound)).toBe(outbound);
    // A line's own pickup in China under the same words.
    const pickup = relayed('US', 'Shenzhen');
    expect(readPartnerPreAdvice('sxw-express', pickup)).toBe(pickup);
    const gofo: CarrierResult = { ...uspsAnswer('2026-01-08T10:21:00-06:00') };
    gofo.events = gofo.events!.map((event) => ({ ...event, description: `${event.description}, GOFO Awaiting Item` }));
    expect(readPartnerPreAdvice('gofo', gofo)).toBe(gofo);
  });
});
