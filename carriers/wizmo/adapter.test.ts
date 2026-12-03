import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseWizmo } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const failure = fixture('upstream-failure.json');
const reply = JSON.parse(found);
const NUMBER = 'WD2026030201';
const withReply = (fields: Record<string, unknown>) => ({ ...reply, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

describe('Wizmo', () => {
  it('reads the events newest first at their wall clocks, and names the final-mile carrier the page sends the number to', () => {
    const result = parseWizmo(reply, ' wd 2026030201 ');
    expect(result.events!.map(({ local_time, provider_code, description, location, stage }) => [local_time, provider_code, description, location, stage])).toEqual([
      ['2026-03-06T14:12:00', 'DELIVERED', 'DELIVERED', 'Toronto ON', 'delivered'],
      ['2026-03-06T09:20:00', 'OUT_FOR_DELIVERY', 'Out for Delivery', 'Toronto ON', 'out_for_delivery'],
      ['2026-03-05T06:30:00', 'IN_TRANSIT', 'in_transit', 'Toronto ON', 'in_transit'],
      ['2026-03-04T08:03:41', 'IN_TRANSIT', 'Arrived at DHL eCommerce Distribution Center', 'Mississauga ON', expect.any(String)],
      ['2026-03-02T22:14:05', 'IN_TRANSIT', 'Processed', 'Vancouver BC', expect.any(String)],
      ['2026-03-02T01:50:00', 'PRE_TRANSIT', 'Shipment Data Received', 'Vancouver BC', 'registered'],
    ]);
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'DELIVERED', last_update: null,
      last_update_local: '2026-03-06T14:12:00', expected_delivery: null, delivery_carrier: 'dhl-ecommerce' });
  });

  it('keeps an instant with its offset, lets a stated delivery settle the parcel and names no carrier the catalog does not know', () => {
    const events = [{ status: 'in_transit', description: 'Processed', timestamp: '2026-03-05T06:30:00-05:00', location: '' },
      { status: 'in_transit', description: 'Arrived at facility', timestamp: '2026-03-05T12:00:00Z', location: null }];
    const result = parseWizmo(withReply({ carrier: 'Lettermail', carrierTrackingUrl: null, events }), NUMBER);
    expect(result.events!.map(({ time, local_time }) => time ?? local_time)).toEqual(['2026-03-05T12:00:00.000Z', '2026-03-05T11:30:00.000Z']);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_update: '2026-03-05T12:00:00.000Z' });
    expect(result).not.toHaveProperty('delivery_carrier');
    const moving = parseWizmo(withReply({ carrier: 'Wizmo', latestStatus: 'IN_TRANSIT', events }), NUMBER);
    expect(moving).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(moving).not.toHaveProperty('delivery_carrier');
  });

  it('reads an unknown reference as not found, a parcel without events by its status, and another number or a refusal as inconclusive', () => {
    expect(() => parseWizmo(JSON.parse(missing), 'WD0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseWizmo(JSON.parse(failure), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseWizmo({ error: 'ThrottlerException: Too Many Requests' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'rate_limited' }));
    expect(parseWizmo(withReply({ events: [], latestStatus: 'PRE_TRANSIT', latestDescription: 'Label created' }), NUMBER)).toMatchObject({
      status: 'pending', current_stage: 'registered', last_status_text: 'Label created', summary_only: true, events: [], delivery_carrier: 'dhl-ecommerce' });
    expect(() => parseWizmo(withReply({ events: null, latestStatus: null, latestDescription: null }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed', deliveryCarrier: 'dhl-ecommerce' }));
    expect(() => parseWizmo(reply, 'WD2026030202')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    const event = reply.events[0];
    for (const payload of [[], 'x', {}, withReply({ trackingNumber: null }), withReply({ events: {} }), withReply({ events: ['x'] }),
      withReply({ events: [{ ...event, timestamp: null }] }), withReply({ events: [{ ...event, timestamp: '02/03/2026 01:50' }] }),
      withReply({ events: [{ ...event, timestamp: '2026-02-30T01:50' }] }), withReply({ events: [{ ...event, timestamp: '2026-03-02T24:50' }] }),
      withReply({ events: [{ ...event, description: 7 }] }), withReply({ carrier: 7 })]) {
      expect(() => parseWizmo(payload, NUMBER), JSON.stringify(payload).slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the tracker as the page does, retries its HTTP 502 once and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(missing, 404));
    const tracker = adapter(environment(fetcher));
    expect(tracker.recognize).toBeUndefined();
    await expect(tracker.track({ number: 'wd-0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?tracking_code=WD0000000001`);
    expect(init).toMatchObject({ method: 'GET' });
    for (const number of ['WD000000001', 'WD00000000012', 'WX0000000001', '9400100000000000000000']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const flaky = vi.fn<typeof fetch>().mockResolvedValueOnce(json(failure, 502)).mockResolvedValueOnce(json(found));
    await expect(adapter(environment(flaky)).track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => json(failure, 502));
    await expect(adapter(environment(failing)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
    expect(failing).toHaveBeenCalledTimes(2);
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Cannot GET</html>', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
    const page = vi.fn<typeof fetch>().mockResolvedValue(new Response('<!DOCTYPE html><div id="root"></div>', { status: 200 }));
    await expect(adapter(environment(page)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
    const blocked = vi.fn<typeof fetch>().mockResolvedValue(new Response('<title>Just a moment...</title>', { status: 403 }));
    await expect(adapter(environment(blocked)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
  });
});
