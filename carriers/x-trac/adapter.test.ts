import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseXtracReply } from './parser.js';
import { viewerText } from '../../testing/viewerText.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const sample = JSON.parse(found).data[0];
const withRow = (row: Record<string, unknown>) => JSON.stringify({ code: 200, message: 'Success', data: [{ ...sample, ...row }] });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('X-TRAC', () => {
  it('takes the firm’s names and its number layout', () => {
    for (const name of ['X-TRAC', 'XTRAC Express']) expect(carrierIdFromName(name), name).toBe('x-trac');
    expect(detectCarrierMatch('EXTRA02507913918').candidates).toContain('x-trac');
  });

  it('reads the scans newest first on UTC, and the parcel’s stage from a newer scan than its in-transit code', () => {
    const result = parseXtracReply(found, ' extra00000000017 ');
    expect(result.events!.map(({ time, location, description, stage }) => [time, location, description, stage])).toEqual([
      ['2025-11-23T13:05:00.000Z', 'Example City IL', 'Out for Delivery', 'out_for_delivery'],
      ['2025-11-22T09:30:00.000Z', 'Example IL', 'Departed from Facility', 'in_transit'],
      ['2025-11-22T03:10:00.000Z', 'Example IL', 'Arrived at Facility', 'in_transit'],
      // The documentation's example scan gives the label's creation as its place.
      ['2025-11-21T14:45:10.000Z', undefined, 'InfoReceived', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery',
      last_status_text: 'Out for Delivery', last_update: '2025-11-23T13:05:00.000Z', expected_delivery: null });
  });

  it('reads the country and the town with its postcode that the tracking page shows as the destination', () => {
    const read = (row: Record<string, unknown>) => parseXtracReply(withRow(row), 'EXTRA00000000017');
    const result = read({ deliveryCity: 'Inventedville', deliveryState: 'IL', postCode: '00000' });
    expect(result).toMatchObject({ destination_country: 'US', receiver_address: 'Inventedville, IL 00000' });
    expect(viewerText(result)).not.toContain('Inventedville');
    expect(read({ deliveryCity: 'Inventedville', deliveryState: 'IL' })).toMatchObject({ receiver_address: 'Inventedville, IL' });
    // A scan already names the town.
    expect(read({ deliveryCity: 'Example City', deliveryState: 'IL' })).not.toHaveProperty('receiver_address');
    const bare = read({ deliveryCountry: null });
    expect(bare).not.toHaveProperty('receiver_address');
    expect(bare).not.toHaveProperty('destination_country');
  });

  it('reads the parcel’s stage from its status code', () => {
    expect(parseXtracReply(withRow({ status: 7 }), 'EXTRA00000000017')).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map' });
    expect(parseXtracReply(withRow({ status: 8 }), 'EXTRA00000000017')).toMatchObject({ status: 'exception', current_stage: 'exception' });
    const label = withRow({ status: 1, details: [{ createTime: '2025-11-21 14:45:10', trackContent: 'InfoReceived', trackLocation: 'Shipping Label Created' }] });
    expect(parseXtracReply(label, 'EXTRA00000000017')).toMatchObject({ status: 'pending', current_stage: 'registered' });
  });

  it('reads no row, another number’s row or the not-found code as not found, a refusal as inconclusive and scans without words as no history', () => {
    expect(() => parseXtracReply(missing, 'EXTRA00000000025')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseXtracReply(JSON.stringify({ code: 200, data: null }), 'EXTRA00000000025')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseXtracReply(found, 'EXTRA00000000025')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseXtracReply(withRow({ status: 0, details: [] }), 'EXTRA00000000017')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseXtracReply(JSON.stringify({ code: 500, message: 'Internal error', data: null }), 'EXTRA00000000017'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseXtracReply(withRow({ details: [{ createTime: '2025-11-21 14:45:10', trackContent: '' }] }), 'EXTRA00000000017'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseXtracReply('<html><title>Just a moment...</title></html>', 'EXTRA00000000017')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ code: 200, data: {} }), JSON.stringify({ code: 200, data: ['x'] }),
      withRow({ details: {} }), withRow({ status: '2' }), withRow({ details: [{ createTime: '21/11/2025', trackContent: 'x' }] }), withRow({ details: ['x'] })]) {
      expect(() => parseXtracReply(body, 'EXTRA00000000017'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the number alone as the tracking page does, and reads a throttle and another HTTP answer apart', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { headers: { 'Content-Type': 'application/json' } }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'EXTRA00000000025' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('EXTRA00000000025')).resolves.toEqual({ known: false });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${LOOKUP}?trackNumbers=EXTRA00000000025`);
    await expect(tracker.track({ number: 'EXTRA00000000017,EXTRA00000000025' })).rejects.toMatchObject({ kind: 'invalid_input' });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'EXTRA00000000017' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(moved)).track({ number: 'EXTRA00000000017' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
