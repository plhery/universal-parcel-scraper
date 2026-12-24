import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseBftReply } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };
import { statusMap } from './status.js';
import { viewerText } from '../../testing/viewerText.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.txt');
const shipment = JSON.parse(found);
const withShipment = (fields: Record<string, unknown>) => JSON.stringify({ ...shipment, ...fields });
const withScans = (statuses: unknown) => withShipment({ packages: [{ ...shipment.packages[0], statuses }] });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('BFT Logistik', () => {
  it('reads the scans of every package newest first at their wall clocks, once each, and the stage from the shipment status', () => {
    const result = parseBftReply(found, ' TEST000 0000001 ');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-14T11:02:44', 'Leveret', undefined],
      ['2026-03-14T07:15:00', 'På vej til dig', undefined],
      ['2026-03-12T06:41:17', 'Forsendelse modtaget på terminal', undefined],
      ['2026-03-10T09:00:00', 'Data modtaget', undefined],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Leveret', last_update: null, last_update_local: '2026-03-14T11:02:44', expected_delivery: null });
    expect(result.events!.every((event) => !event.time && !event.location)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/00000000"|EXAMPLE-ORDER|Example goods|example\.com/);
  });

  it('reads the sender, the recipient, the place chosen for the delivery, the services and the weight', () => {
    const result = parseBftReply(withShipment({ placement: 'I carporten' }), 'TEST0000000001');
    expect(result).toMatchObject({ sender_name: 'Example Shop', receiver_name: 'Example Recipient', receiver_address: 'Examplevej 1\n0000 Example City',
      delivery_note: 'I carporten', service_name: 'Levering til kantsten', weight_kg: 15.5 });
    expect(result).not.toHaveProperty('unread_estimates');
    expect(viewerText(result)).not.toMatch(/Example Recipient|Examplevej|carporten/);
    // Before the delivery the headline's day and hours are named only; details of another type are none.
    const early = parseBftReply(withShipment({ deliveryStatus: 4, partnerName: 5, recipient: 'x', services: {}, packages: [{ ...shipment.packages[0], weight: '12' }] }), 'TEST0000000001');
    expect(early).toMatchObject({ expected_delivery: null, unread_estimates: ['currentStatusDate', 'currentStatusTime'] });
    for (const field of ['receiver_name', 'receiver_address', 'delivery_note', 'service_name', 'weight_kg']) expect(early).not.toHaveProperty(field);
  });

  it('stages each status of the progress rail, a cancelled order as an exception, and leaves an unnamed status unstaged', () => {
    const stage = (deliveryStatus: unknown) => parseBftReply(withShipment({ deliveryStatus }), 'TEST0000000001').current_stage;
    expect([1, 2, 3, 4, 5, 6].map(stage)).toEqual(['registered', 'accepted', 'in_transit', 'out_for_delivery', 'delivered', 'exception']);
    expect(parseBftReply(withShipment({ deliveryStatus: 0 }), 'TEST0000000001')).toMatchObject({ status: 'unknown' });
    expect(parseBftReply(withShipment({ deliveryStatus: 0 }), 'TEST0000000001')).not.toHaveProperty('current_stage');
    for (const entry of statuses.entries) expect(statusMap.stage(entry.code, ''), entry.code).toBe(entry.stage);
    const instant = parseBftReply(withScans([{ dateTime: '2026-03-14T10:02:44Z', comments: 'Leveret' }]), 'TEST0000000001');
    expect(instant).toMatchObject({ last_update: '2026-03-14T10:02:44.000Z', last_status_text: 'Leveret' });
  });

  it('reads a shipment without scans as no history, and a reply for another shipment as inconclusive', () => {
    expect(() => parseBftReply(withShipment({ packages: [] }), 'TEST0000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseBftReply(withScans([]), 'TEST0000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseBftReply(found, 'TEST0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseBftReply(withShipment({ shipmentId: 'test0000000001' }), 'TEST0000000001').events).toHaveLength(4);
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', 'null', '[]', withShipment({ shipmentId: null }), withShipment({ packages: {} }), withShipment({ deliveryStatus: '5' }),
      withShipment({ packages: ['x'] }), withScans({}), withScans(['x']), withScans([{ dateTime: '14.03.2026 11:02', comments: 'Leveret' }]),
      withScans([{ dateTime: '2026-02-30T11:02:44', comments: 'Leveret' }])]) {
      expect(() => parseBftReply(body, 'TEST0000000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the shipment id as the tracking page does, reads its worded 404 as not found, and another answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'ZZ00 000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('ZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}ZZ00000001`);
    expect(init?.method ?? 'GET').toBe('GET');
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('TEST0000000001')).resolves.toMatchObject({ known: true });
    for (const number of ['TEST/0001', 'ABC', '-TEST0001', `T${'0'.repeat(64)}`]) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    for (const [body, status] of [['', 404], ['Not Found', 404], ['', 403], ['', 302]] as const) {
      const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }));
      await expect(adapter(environment(moved)).track({ number: 'TEST0000000001' }), `${status} ${body}`).rejects.toMatchObject({ kind: 'transport' });
    }
  });
});
