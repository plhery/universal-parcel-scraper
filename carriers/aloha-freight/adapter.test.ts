import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { milestoneClock, parseAlohaReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withData = (fields: Record<string, unknown>, api: unknown = reply.api) => JSON.stringify({ ...reply, data: { ...reply.data, ...fields }, api });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const APRIL = Date.UTC(2026, 3, 1);
const NUMBER = '1234567';

describe('Aloha Freight', () => {
  it('reads the milestones newest first on their days, without a time or an offset', () => {
    const result = parseAlohaReply(found, ` ${NUMBER} `, APRIL);
    expect(result).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivered',
      last_update: null, last_update_local: '2026-03-11', expected_delivery: null,
      events: [
        { local_time: '2026-03-11', description: 'Delivered', stage: 'delivered', stage_source: 'carrier_map' },
        { local_time: '2026-03-09', description: 'Unloaded from the vessel', stage: 'in_transit', stage_source: 'carrier_map' },
        { local_time: '2026-03-02', description: 'Sailed on EXAMPLE VESSEL 123', stage: 'in_transit', stage_source: 'carrier_map' },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(/HONOLULU|10\.11/);
  });

  it('keeps the dates still to come as planned steps, and the estimate and appointment until the delivery', () => {
    const afloat = withData({ delivery_date: {} });
    expect(parseAlohaReply(afloat, NUMBER, Date.UTC(2026, 2, 10))).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Unloaded from the vessel', last_update_local: '2026-03-09',
      planned_events: [{ local_time: '2026-03-09', description: 'Estimated arrival' },
        { local_time: '2026-03-11', description: 'Delivery appointment', stage: 'delivered' }],
    });
    // Guam's 2 March has begun at 14:00 UTC on 1 March, and the sailing then counts.
    expect(parseAlohaReply(afloat, NUMBER, Date.UTC(2026, 2, 1, 14))).toMatchObject({ last_status_text: 'Sailed on EXAMPLE VESSEL 123',
      planned_events: expect.arrayContaining([{ local_time: '2026-03-09', description: 'Unloading planned', stage: 'in_transit' }]) });
    expect(() => parseAlohaReply(afloat, NUMBER, Date.UTC(2026, 2, 1))).toThrow(expect.objectContaining({ name: 'NoHistoryError',
      plannedEvents: expect.arrayContaining([expect.objectContaining({ description: 'Sailing planned on EXAMPLE VESSEL 123' })]) }));
    expect(() => parseAlohaReply(withData({ sail_date: '', unload_date: '', delivery_date: '', eta: 'TBA', appointment_date: null, vsl_vyg: '' }), NUMBER, APRIL))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('reads the day layouts a US system writes, and a time of day when one comes', () => {
    expect(['3/2/26', '03-02-2026', '2026-03-02', '02 MAR 2026', '02MAR26', 'Mar 2, 2026', 'March 2 2026'].map(milestoneClock))
      .toEqual(Array(7).fill('2026-03-02'));
    expect(milestoneClock('03/11/2026 2:05 PM')).toBe('2026-03-11T14:05:00');
    expect(milestoneClock('2026-03-11 07:30')).toBe('2026-03-11T07:30:00');
    expect(milestoneClock('TBA')).toBeNull();
    expect(milestoneClock('')).toBeNull();
    for (const text of ['13/45/2026', '2026-02-30', '02/30/26', '1999-01-01', '03/11/2026 13:05 PM', '11.03.2026', '5']) {
      expect(() => milestoneClock(text), text).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads the search error as not found, and a refusal or another shipment as inconclusive', () => {
    expect(() => parseAlohaReply(missing, '99999901', APRIL)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseAlohaReply(JSON.stringify({ data: { status: '0', error: ['Please try again later.'] } }), NUMBER, APRIL))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAlohaReply(JSON.stringify({ data: { status: '0' } }), NUMBER, APRIL)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAlohaReply(found, '7654321', APRIL)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAlohaReply(withData({ pro: '7654321' }, []), NUMBER, APRIL)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // An invoice or quote number finds the shipment under its freight bill; the reply echoes the number asked.
    const invoice = withData({ pro: '7654321' }, [{ parameters: { keyword: 'inv-5550' } }]);
    expect(parseAlohaReply(invoice, 'INV-5550', APRIL)).toMatchObject({ current_stage: 'delivered' });
  });

  it('refuses replies it cannot read', () => {
    expect(() => parseAlohaReply('<html><title>Just a moment...</title></html>', NUMBER, APRIL)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '[]', JSON.stringify({ data: null }), withData({ status: '2' }), withData({ sail_date: 20260302 }),
      withData({ unload_date: ['03/09/2026'] }), withData({ delivery_date: '11.03.2026' }), withData({ vsl_vyg: { name: 'X' } })]) {
      expect(() => parseAlohaReply(body, NUMBER, APRIL), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number as the portal does, and treats another HTTP answer as an unavailable portal', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200, headers: { 'Content-Type': 'text/html' } }));
    const tracker = adapter(environment(fetcher));
    expect(tracker).toMatchObject({ id: 'aloha-freight', recordsSteps: true, steps: ['direct', 'retry'] });
    await expect(tracker.track({ number: ' 9999 9901 ' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('99999901')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', headers: expect.objectContaining({ 'X-Requested-With': 'XMLHttpRequest' }) });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body))))
      .toEqual({ task: 'shipments/lookup', keyword: '99999901', callback: 'shipmentLookup', uuid: 'web', version: '1.0' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    for (const number of ['123', '1234;567', 'ABCDEFGH', '1'.repeat(21)]) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/portal/login' } }));
    await expect(adapter(environment(moved)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});
