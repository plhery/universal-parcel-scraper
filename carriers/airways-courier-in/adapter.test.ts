import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NotFoundError } from '../../core/errors/index.js';
import { facilityName, parseTracking } from './parser.js';

const found = readFileSync(new URL('./fixtures/delivered.html', import.meta.url), 'utf8');
const missing = readFileSync(new URL('./fixtures/missing.html', import.meta.url), 'utf8');

describe('Airways Courier public waybill page', () => {
  it('reads every scan at its own precision, and the shipping details without phone numbers', () => {
    const result = parseTracking(found, '222453221');
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', last_status_text: 'DELIVERED at 17:27:56 (SIGN STAMP)', last_update_local: '2026-03-06T17:27:56',
      sender_name: 'FLY KING COURIER - DELHI', receiver_name: 'mr sample recipient', receiver_address: 'GURGAON',
      service_name: 'NORMAL', canonical_tracking_number: '97000130171',
    });
    expect(result.events?.map(scan => [scan.local_time, scan.location, scan.description, scan.stage])).toEqual([
      ['2026-03-06T17:27:56', 'AIRWAYS-GURGAON', 'DELIVERED at 17:27:56 (SIGN STAMP)', 'delivered'],
      ['2026-03-06', 'AIRWAYS-GURGAON', 'SHIPMENT OUT FOR DELIVERY', 'out_for_delivery'],
      ['2026-03-03', 'AIRWAYS-GURGAON', 'ARRIVED AT DESTINATION', 'in_transit'],
      ['2026-03-03', 'AIRWAYS DELHI(APO)', 'PROCESS FOR AIRWAYS-GURGAON', 'in_transit'],
      ['2026-03-02', 'AIRWAYS DELHI(APO)', 'ARRIVED AT DESTINATION', 'in_transit'],
      ['2026-02-27', 'FLY KING COURIER - DELHI', 'PROCESS FOR AIRWAYS DELHI(APO)', 'in_transit'],
      ['2026-02-27', 'FLY KING COURIER - DELHI', 'SHIPMENT BOOKED', 'registered'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/0{6}/);
    expect(facilityName('AIRWAYS-GURGAON-0124-1234567 / 1234567890')).toBe('AIRWAYS-GURGAON');
  });

  it('takes the waybill as well as its reference, and either date separator', () => {
    const result = parseTracking(found.replaceAll(/(\d{2})-(\d{2})-(2026)/g, '$1/$2/$3'), '97000130171');
    expect(result.events).toEqual(parseTracking(found, '222453221').events);
    expect(result).not.toHaveProperty('canonical_tracking_number');
  });

  it('refuses a history row it cannot date', () => {
    for (const date of ['2026-03-02', '31-02-2026', '']) {
      expect(() => parseTracking(found.replace('<td>02-03-2026</td>', `<td>${date}</td>`), '222453221')).toThrow(/invalid airways courier history row/i);
    }
  });

  it('distinguishes explicit missing, mismatched and invalid results', () => {
    expect(() => parseTracking(missing, '000000000')).toThrow(NotFoundError);
    expect(() => parseTracking(found, '999999993')).toThrow(/another consignment/i);
    expect(() => parseTracking('<html></html>', '999999993')).toThrow(/missing airways courier tracking results/i);
  });
});
