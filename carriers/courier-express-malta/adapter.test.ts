import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, lookupUrl } from './adapter.js';
import { parseCourierExpressMaltaReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withReply = (data: Record<string, unknown>, order: Record<string, unknown> = {}) =>
  JSON.stringify({ ...reply, data: { ...reply.data, ...data, order: { ...reply.data.order, ...order } } });
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Courier Express Malta', () => {
  it('reads the events newest first, once each, and the stage from the order status', () => {
    const result = parseCourierExpressMaltaReply(found, ' TEST 0000000001 ');
    expect(result.events!.map(({ time, description, stage }) => [time, description, stage])).toEqual([
      ['2026-03-03T11:58:20.000Z', 'Delivered', 'delivered'],
      ['2026-03-03T07:12:00.000Z', 'Out for delivery', 'out_for_delivery'],
      ['2026-03-02T10:41:30.000Z', 'Picked up', 'accepted'],
      ['2026-03-02T08:05:00.000Z', 'Order created', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: '2026-03-03T11:58:20.000Z', expected_delivery: null });
    expect(result.events!.every((event) => !event.local_time && !event.location)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/fullName|phone|address|driver|courier/i);
  });

  it('reads the driver of the round, the sender’s name and the single stop’s recipient, without the senders’ and recipients’ phones', () => {
    const { pickup, dropoffs, driver } = reply.data.order;
    const people = { driver: { ...driver, name: 'Synthetic Driver', phone: '+356 0000 0001' },
      pickup: { ...pickup, fullName: 'Synthetic Shop', phone: '+356 0000 0002', address: '2 Synthetic Dock' },
      dropoffs: [{ ...dropoffs[0], fullName: 'Synthetic Recipient', phone: '+356 0000 0003', address: '1 Synthetic Street, Valletta' }] };
    const read = (order: Record<string, unknown>) => parseCourierExpressMaltaReply(withReply({}, { ...people, ...order }), 'TEST0000000001');
    const result = read({});
    expect(result).toMatchObject({ sender_name: 'Synthetic Shop', receiver_name: 'Synthetic Recipient', receiver_address: '1 Synthetic Street, Valletta',
      courier_name: 'Synthetic Driver', courier_phone: '+356 0000 0001' });
    expect(JSON.stringify(result)).not.toMatch(/0000 000[23]|Synthetic Dock/);
    expect(viewerText(result)).not.toMatch(/Synthetic Driver|0000 0001|Synthetic Recipient|Synthetic Street/);
    // Several stops name no single recipient, and before the round the driver only collects.
    expect(read({ dropoffs: [people.dropoffs[0], people.dropoffs[0]] })).not.toHaveProperty('receiver_name');
    expect(read({ status: 'PickupRouted' })).not.toHaveProperty('courier_name');
  });

  it('reads Onro order statuses, the reply language, a delivery link code and a stop lookup', () => {
    const status = (code: string) => parseCourierExpressMaltaReply(withReply({}, { status: code, statusDescription: { en: code } }), 'TEST0000000001');
    expect(status('OutForDelivery')).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    expect(status('AtDeliveryServicePoint')).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup' });
    expect(status('NotDelivered')).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    expect(status('Returned')).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(status('SupportCanceled')).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(status('PickupRouted')).toMatchObject({ status: 'pending', current_stage: 'registered' });
    // A status Onro's tracker does not name leaves the stage to the events.
    expect(status('Rerouted')).toMatchObject({ current_stage: 'delivered', last_status_text: 'Rerouted' });
    expect(parseCourierExpressMaltaReply(withReply({ language: 'it' }, { statusDescription: { it: 'Consegnato' } }), 'TEST0000000001'))
      .toMatchObject({ last_status_text: 'Consegnato', events: expect.arrayContaining([expect.objectContaining({ description: 'In consegna' })]) });
    expect(parseCourierExpressMaltaReply(found, 'TEST0TRK01', 200, 'trackCode')).toMatchObject({ current_stage: 'delivered' });
    expect(parseCourierExpressMaltaReply(found, 'AnyStop01', 200, 'dropoff')).toMatchObject({ current_stage: 'delivered' });
    expect(() => parseCourierExpressMaltaReply(found, 'TEST0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads "Order not found" as not found, an order without events as its status alone, and other refusals as inconclusive', () => {
    expect(() => parseCourierExpressMaltaReply(missing, 'CEM0000000001', 400)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseCourierExpressMaltaReply(JSON.stringify({ code: -401, message: 'Unauthorized', data: {} }), 'CEM0000000001', 400))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseCourierExpressMaltaReply(JSON.stringify({ code: -422, message: 'Invalid code', data: {} }), 'CEM0000000001', 422))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseCourierExpressMaltaReply(withReply({ events: [] }, { type: 'Ondemand', status: 'Started', statusDescription: { en: 'Started' } }),
      'TEST0000000001')).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Started', last_update: null,
      provider_code: 'Started', summary_only: true, events: [] });
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ code: 0, data: {} }), withReply({}, { status: null }), withReply({ events: {} }),
      withReply({ events: ['x'] }), withReply({ events: [{ orderStatusDescription: { en: 'Delivered' }, createdAt: '03/03/2026 11:58' }] }),
      withReply({ events: [{ orderStatusDescription: { en: 'Delivered' }, createdAt: 12 }] })]) {
      expect(() => parseCourierExpressMaltaReply(body, 'TEST0000000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks by order code, then by delivery link code, then by stop link code, and reads a throttle and another HTTP answer apart', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(missing, 400));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'CEM 0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      lookupUrl('CEM0000000001', 'code'), lookupUrl('CEM0000000001', 'trackCode'), lookupUrl('CEM0000000001', 'dropoff'),
    ]);
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      'https://track.courierexpressmalta.com/api/v1/customer/order/track?code=CEM0000000001&language=en',
      'https://track.courierexpressmalta.com/api/v1/customer/order/track?trackCode=CEM0000000001&language=en',
      'https://track.courierexpressmalta.com/api/v1/customer/order/track-dropoffs?trackCode=CEM0000000001&language=en',
    ]);
    await expect(tracker.recognize!('CEM0000000001')).resolves.toEqual({ known: false });

    const byLink = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url).includes('?trackCode=') ? json(found) : json(missing, 400)));
    await expect(adapter(environment(byLink)).track({ number: 'tEsT0trK01' })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(byLink).toHaveBeenCalledTimes(2);
    await expect(adapter(environment(vi.fn<typeof fetch>().mockImplementation(async () => json(found)))).recognize!('TEST0000000001'))
      .resolves.toMatchObject({ known: true });
    for (const number of ['TEST0000000001,TEST0000000002', 'AB1', 'a/b/c/d']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }

    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const page = vi.fn<typeof fetch>().mockResolvedValue(new Response('<!doctype html><div id="root"></div>', { status: 200, headers: { 'Content-Type': 'text/html' } }));
    await expect(adapter(environment(page)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'transport' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(moved)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'transport' });
    const checked = vi.fn<typeof fetch>().mockResolvedValue(new Response('<title>Just a moment...</title>', { status: 403 }));
    await expect(adapter(environment(checked)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'challenge' });
  });
});
