import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, lookupUrl } from './adapter.js';
import { parseCollicareReply } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const order = reply.orders[0];
const withOrder = (fields: Record<string, unknown>, rest: Record<string, unknown> = {}) =>
  JSON.stringify({ ...reply, ...rest, orders: [{ ...order, ...fields }] });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('ColliCare', () => {
  it('reads the shipment\'s steps newest first at their instants, and a partial delivery as on its way, as the page does', () => {
    const parsed = parseCollicareReply(found, '7000 0000 0000 00101');
    expect(parsed.events!.map(({ time, description, provider_code, stage }) => [time, description, provider_code, stage])).toEqual([
      ['2026-03-12T12:41:00.000Z', 'Delivered', 'delivered', 'delivered'],
      ['2026-03-12T05:30:00.000Z', 'Avgangsregistrering Terminal 1000 Oslo', undefined, undefined],
      ['2026-03-11T17:41:00.000Z', 'Arrived Terminal 1000 Oslo', 'terminal_arrived', 'in_transit'],
      ['2026-03-11T17:20:00.000Z', 'Confirmed at Terminal 1000 Oslo', 'terminal_scanned', 'in_transit'],
      ['2026-03-11T09:35:00.000Z', 'Booking received', 'created', 'registered'],
    ]);
    expect(parsed).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered (1/2)', last_update: '2026-03-12T12:41:00.000Z', expected_delivery: '2026-03-12T15:00:00.000Z',
      expected_delivery_from: '2026-03-11T23:00:00.000Z', weight_kg: 120.5 });
    expect(parsed).toMatchObject({ sender_name: 'Eksempel Avsender AS', receiver_name: 'Eksempel Mottaker', receiver_address: 'Prøvegata 2\n0002 Oslo' });
    // A package is still on its way, so nobody has signed for the shipment.
    for (const field of ['signed_by', 'delivery_note']) expect(parsed).not.toHaveProperty(field);
    expect(viewerText(parsed)).not.toMatch(/Mottaker|Prøvegata|0002/u);
    expect(JSON.stringify(parsed)).not.toMatch(/Eksempelveien|EKSEMPEL-REF|example\.invalid|døren|59\.91|0001 Oslo/u);
  });

  it('reads a package number by its own steps, and a shipment with every package delivered as delivered', () => {
    const first = parseCollicareReply(found, '370000000000001011');
    expect(first.events!.map(({ description, stage }) => [description, stage])).toEqual([
      ['Delivered', 'delivered'], ['Leveringsregistrering', undefined], ['Avgangsregistrering Terminal 1000 Oslo', undefined],
      ['Arrived Terminal 1000 Oslo', 'in_transit'], ['Confirmed at Terminal 1000 Oslo', 'in_transit'], ['Booking received', 'registered'],
    ]);
    expect(first).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', expected_delivery: null });
    expect(first.weight_kg).toBeUndefined();
    expect(first).toMatchObject({ signed_by: 'Eksempel Mottaker', delivery_note: 'Satt ved døren; Eksempel kommentar' });
    expect(viewerText(first)).not.toMatch(/Mottaker|døren|kommentar/u);
    for (const nobody of ['-', 'Mottaker']) expect(parseCollicareReply(found.replaceAll('"podName": "Eksempel Mottaker"', `"podName": "${nobody}"`), '370000000000001011'), nobody).not.toHaveProperty('signed_by');
    for (const words of ['ok', 'Signert av Eksempel Mottaker']) {
      expect(parseCollicareReply(found.replaceAll('Satt ved døren', words), '370000000000001011').delivery_note, words).toBe('Eksempel kommentar');
    }
    const second = parseCollicareReply(found, '370000000000001028');
    expect(second).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Avgangsregistrering Terminal 1000 Oslo',
      last_update: '2026-03-12T05:32:00.000Z', expected_delivery: '2026-03-12T15:00:00.000Z' });
    expect(second).not.toHaveProperty('signed_by');
    const statuses = [{ ...order.orderStatuses[0], packageIds: order.orderStatuses[1].packageIds, packageCount: 2 }, ...order.orderStatuses.slice(1)];
    expect(parseCollicareReply(withOrder({ orderStatuses: statuses }), '70000000000000101'))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', expected_delivery: null });
    const wall = parseCollicareReply(withOrder({ orderStatuses: [{ ...order.orderStatuses[2], dateAndTime: '2026-03-11T18:41:00' },
      { ...order.orderStatuses[4], dateAndTime: '0000-12-31T23:06:32.000Z' }] }), '70000000000000101');
    expect(wall.events!.map(({ time, local_time }) => [time, local_time])).toEqual([[undefined, '2026-03-11T18:41:00']]);
    expect(wall).toMatchObject({ last_update: null, last_update_local: '2026-03-11T18:41:00' });
    expect(statusMap.stage('terminal_arrived', '')).toBe('in_transit');
    expect(statusMap.stage('unknown', '')).toBeUndefined();
  });

  it('reads an empty search as not found, a shipment without steps as no history, and other answers as inconclusive', () => {
    expect(() => parseCollicareReply(missing, '70000000000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseCollicareReply(JSON.stringify({ orders: [], partialResult: true }), '70000000000000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseCollicareReply(withOrder({ orderStatuses: [] }), '70000000000000101')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    // The search also matches references, which do not name the shipment.
    expect(() => parseCollicareReply(found, 'EKSEMPELREF1')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseCollicareReply(found, '70000000000000102')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ orders: {} }), JSON.stringify({ orders: ['x'] }), withOrder({ details: null }),
      withOrder({ orderStatuses: {} }), withOrder({ orderStatuses: ['x'] }), withOrder({ packages: {} }),
      withOrder({ orderStatuses: [{ ...order.orderStatuses[2], dateAndTime: '12.03.2026 08:05' }] }),
      withOrder({ orderStatuses: [{ ...order.orderStatuses[2], dateAndTime: '2026-02-30T08:05:00.000Z' }] })]) {
      expect(() => parseCollicareReply(body, '70000000000000101'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the public search with the page\'s key, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '70000000000000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('70000000000000001')).resolves.toEqual({ known: false });
    expect(String(fetcher.mock.calls[0]![0])).toBe(lookupUrl('70000000000000001'));
    expect(lookupUrl('70000000000000001'))
      .toBe('https://ttapiv1.collicare.com/collicare-tnt/v1beta1/public-search?keyword=70000000000000001&key=collicare-tt-prod&lang=en');
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('70000000000000101')).resolves.toMatchObject({ known: true });
    for (const number of ['12345', 'ABCDEFGH', '7000000000000010/1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '70000000000000101' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const refused = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"statusCode":401,"error":"Unauthorized","message":"Invalid API key"}', { status: 401 }));
    await expect(adapter(environment(refused)).track({ number: '70000000000000101' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
