import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parsePaxyReply } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withData = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, data: { ...reply.data, ...fields } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const NUMBER = 'PX2026030200001';

describe('Paxy', () => {
  it('reads the states newest first, once each, labelled and staged by their codes, and the courier it hands the parcel to', () => {
    const result = parsePaxyReply(found, ' px2026030200001 ');
    expect(result.events!.map(({ time, location, description, provider_code, stage }) => [time, location, description, provider_code, stage])).toEqual([
      ['2026-03-05T12:48:00.000Z', 'Ostrava, CZ', 'Delivered', 'delivered', 'delivered'],
      ['2026-03-05T06:31:00.000Z', 'Ostrava, CZ', 'In delivery', 'delivery', 'out_for_delivery'],
      ['2026-03-04T09:12:00.000Z', 'Ostrava, CZ', 'In transit', 'transport', 'in_transit'],
      ['2026-03-03T16:02:44.000Z', 'PL', 'In transit', 'transport', 'in_transit'],
      ['2026-03-03T06:40:12.000Z', 'Wodzisław Śląski, PL', 'In warehouse', 'scanned', 'in_transit'],
      ['2026-03-02T08:15:27.000Z', 'Wodzisław Śląski, PL', 'Created', 'created', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: '2026-03-05T12:48:00.000Z', expected_delivery: null,
      delivery_carrier: 'ppl', delivery_tracking_number: '40012345678' });
    expect(JSON.stringify(result)).not.toMatch(/logo|png/);
  });

  it('keeps a time without an offset as a wall clock, and passes over a claim after the delivery', () => {
    const items = [
      { state: 'delivered', date: '2026-03-05 13:48:00', carrierDate: null, country: 'CZ', city: 'Ostrava' },
      { state: 'complained', date: '2026-03-07 09:00', carrierDate: '', country: 'PL', city: '' },
    ];
    const result = parsePaxyReply(withData({ items }), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Complained', last_update: null,
      last_update_local: '2026-03-07T09:00:00' });
    expect(result.events!.map((event) => [event.local_time, event.stage])).toEqual([['2026-03-07T09:00:00', undefined], ['2026-03-05T13:48:00', 'delivered']]);
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(statusMap.gaps.map((gap) => gap.code)).toEqual(['preparation', 'complained', 'in_complaint']);
    expect(statusMap.stage(null, 'at pick-up point')).toBe('ready_for_pickup');
  });

  it('names the courier only from a link that opens its tracking for another number, and agrees with its name', () => {
    const partner = (fields: Record<string, unknown>) => {
      const { delivery_carrier, delivery_tracking_number } = parsePaxyReply(withData(fields), NUMBER);
      return [delivery_carrier, delivery_tracking_number];
    };
    expect(partner({ carrier: { name: 'Zásilkovna' }, trackingLink: 'https://tracking.packeta.com/cs/?id=Z1234567890' })).toEqual(['packeta', 'Z1234567890']);
    expect(partner({ carrier: { name: 'DPD' }, trackingLink: 'https://tracktrace.dpd.com.pl/parcelDetails?typ=1&p1=1000123456789U' }))
      .toEqual(['dpd-pl', '1000123456789U']);
    expect(partner({ carrier: { name: 'GLS' }, trackingLink: 'https://tracktrace.dpd.com.pl/parcelDetails?typ=1&p1=1000123456789U' }))
      .toEqual([undefined, undefined]);
    expect(partner({ carrier: { name: 'Packeta' } })).toEqual([undefined, undefined]);
    expect(partner({ carrier: { name: 'Packeta' }, trackingLink: 'https://www.ppl.cz/vyhledat-zasilku?shipmentId=40012345678' })).toEqual([undefined, undefined]);
    expect(partner({ trackingLink: 'https://www.example.com/track?id=40012345678' })).toEqual([undefined, undefined]);
    expect(partner({ trackingLink: 'javascript:alert(1)' })).toEqual([undefined, undefined]);
  });

  it('reads an empty reply as not found, a courier without states as no history, and a refusal as inconclusive', () => {
    expect(() => parsePaxyReply(missing, 'PXZZ0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parsePaxyReply(JSON.stringify({ status: 'ok', data: {} }), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    let waiting: unknown;
    try {
      parsePaxyReply(withData({ items: [] }), NUMBER);
    } catch (error) {
      waiting = error;
    }
    expect(waiting).toMatchObject({ name: 'NoHistoryError', deliveryCarrier: 'ppl', deliveryTrackingNumber: '40012345678' });
    expect(() => parsePaxyReply(withData({ items: [{ state: 'sorted', date: '2026-03-05T08:00:00Z' }] }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parsePaxyReply(JSON.stringify({ status: 'error', message: 'error_api' }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePaxyReply(JSON.stringify({ status: 'error', message: 'error_invalid_format' }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    expect(() => parsePaxyReply('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('refuses replies it cannot read', () => {
    const item = reply.data.items[0];
    for (const body of ['<html></html>', '[]', JSON.stringify({ status: 'ok', data: [] }), JSON.stringify({ status: 'busy', data: {} }),
      withData({ items: {} }), withData({ items: ['x'] }), withData({ carrier: 'PPL' }),
      withData({ items: [{ ...item, date: '02/03/2026 08:15' }] }), withData({ items: [{ ...item, date: '2026-02-30 08:15:00' }] })]) {
      expect(() => parsePaxyReply(body, NUMBER), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number alone as JSON as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'pxzz 0000 0000 01' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('PXZZ0000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String(init!.body))).toEqual({ tracking_number: 'PXZZ0000000001' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    for (const number of ['PX2026,0001', 'PX2026;0001', 'ABCDEFGH', 'PX1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    const checked = vi.fn<typeof fetch>().mockImplementation(async () => new Response('<title>Just a moment...</title>', { status: 403 }));
    await expect(adapter(environment(checked)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    const moved = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});
