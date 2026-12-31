import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NotFoundError } from '../../core/errors/index.js';
import { parseTracking } from './parser.js';
import { stageForWording } from './status.js';

const found = readFileSync(new URL('./fixtures/collected.json', import.meta.url), 'utf8');
const missing = readFileSync(new URL('./fixtures/missing.json', import.meta.url), 'utf8');

describe('RaySpeed Asia guest history', () => {
  it('checks the whole waybill and keeps the carrier’s day-only and timed scans', () => {
    const result = parseTracking(found, 'RAY8991695905349');
    expect(result).toMatchObject({ current_stage: 'delivered', last_update_local: '2025-09-05T13:47:00' });
    expect(result.events).toHaveLength(9);
    expect(result.events?.[1]).toMatchObject({ local_time: '2025-09-05' });
    expect(result.events?.[1]?.stage).toBeUndefined();
  });

  it('gives the destination’s country, of which RaySpeed names two parts of Malaysia', () => {
    const bound = (destination: string) => {
      const reply = JSON.parse(found);
      for (const row of reply.RAY8991695905349.data) row.destination = destination;
      return parseTracking(JSON.stringify(reply), 'RAY8991695905349');
    };
    expect(bound('MALAYSIA WEST')).toMatchObject({ destination_country: 'MY' });
    expect(bound('SINGAPORE')).toMatchObject({ destination_country: 'SG' });
    expect(bound('SAMPLE TOWN')).not.toHaveProperty('destination_country');
  });

  it('reads the scans it copies from SPX, with a hub or a reason after a colon', () => {
    const reply = JSON.parse(found);
    const rows = reply.RAY8991695905349.data;
    const scans = [
      ['Parcel has been delivered', 'delivered'],
      ['Parcel has departed from sorting facility', 'in_transit'],
      ['Parcel has arrived at sorting facility: ABC sorting centre', 'in_transit'],
      ['Pickup attempt was unsuccessful: Not ready', 'in_transit'],
      ['Shipment is on customs clearance process', 'customs'],
    ] as const;
    const at = (index: number) => {
      reply.RAY8991695905349.data = [
        ...scans.slice(index).map(([details], row) => ({ awb: 'RAY8991695905349', details, date: `September 4, 2025 - ${20 - row}:07` })),
        ...rows.slice(6),
      ];
      return parseTracking(JSON.stringify(reply), 'RAY8991695905349');
    };
    scans.forEach(([, stage], index) => expect(at(index)).toMatchObject({ current_stage: stage }));
    expect(at(0).events?.slice(0, 5).map((event) => event.stage)).toEqual(scans.map(([, stage]) => stage));
    // SPX's own words for a step it says in one word are not a parcel's sentence.
    expect(stageForWording('received')).toBeUndefined();
  });

  it('reads SPX’s failed round, and its hubs on the way back to the sender as that way', () => {
    const reply = JSON.parse(found);
    const rows = reply.RAY8991695905349.data;
    const read = (...details: string[]) => {
      reply.RAY8991695905349.data = [
        ...details.map((text, row) => ({ awb: 'RAY8991695905349', details: text, date: `September 9, 2025 - ${20 - row}:07` })),
        ...rows.slice(3),
      ];
      return parseTracking(JSON.stringify(reply), 'RAY8991695905349').current_stage;
    };
    const hub = 'Parcel has arrived at sorting facility: ABC sorting centre';
    expect(read('Delivery attempt was unsuccessful: Not at home', 'Parcel is out for delivery')).toBe('failed_attempt');
    const back = 'Your parcel is being returned to seller';
    expect(read(hub, back)).toBe('exception');
    expect(read(hub, 'Parcel is out for delivery to sender')).toBe('exception');
    expect(read('Parcel has been returned to sender', hub, back)).toBe('returned');
    // A round to the recipient after it is the way out again, as is a hub after a failed round.
    expect(read('Parcel is out for delivery', hub, back)).toBe('out_for_delivery');
    expect(read(hub, 'Your parcel is on-hold. Reason: Not at home')).toBe('in_transit');
  });

  it('requires the exact waybill even on the empty answer', () => {
    expect(() => parseTracking(missing, 'RAY8999999991379')).toThrow(NotFoundError);
    expect(() => parseTracking(missing, 'RAY8991695905349')).toThrow(/another waybill/i);
    expect(() => parseTracking(found.replace('"awb": "RAY8991695905349"', '"awb": "RAY8999999991379"'),
      'RAY8991695905349')).toThrow(/history includes another waybill/i);
  });
});
