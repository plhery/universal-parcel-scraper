import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseDeliverightReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const order = JSON.parse(found).data;
const withOrder = (fields: Record<string, unknown>) => JSON.stringify({ data: { ...order, ...fields } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Deliveright', () => {
  it('takes the firm’s names', () => {
    for (const name of ['Deliveright', 'Deliveright Logistics']) expect(carrierIdFromName(name), name).toBe('deliveright');
  });

  it('reads the public tracking items newest first by their event types, the order status and the scheduled day', () => {
    const result = parseDeliverightReply(found, ' TEST0000A1 ');
    expect(result.events!.map(({ time, description, provider_code, stage }) => [time, description, provider_code, stage])).toEqual([
      ['2026-03-10T12:30:00.000Z', 'Order delivery window confirmed by customer', 'event:50', undefined],
      ['2026-03-09T16:00:00.000Z', 'Request to schedule text message sent', 'event:53', undefined],
      ['2026-03-09T15:45:30.000Z', 'Item received at final-mile terminal', 'event:5', 'in_transit'],
      ['2026-03-05T08:10:00.000Z', 'Order in transit', 'event:52', 'in_transit'],
      ['2026-03-04T19:20:00.000Z', 'Item pickup up from manufacturer', 'event:34', 'accepted'],
      ['2026-03-02T14:06:40.000Z', 'Order paid online', 'event:84', undefined],
      ['2026-03-02T14:05:11.000Z', 'Order Created', 'event:41', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Order delivery window confirmed by customer', last_update: '2026-03-10T12:30:00.000Z', expected_delivery: '2026-03-12' });
    expect(result).toMatchObject({ sender_name: 'Example Shipper', receiver_name: 'Example Recipient', service_name: 'White Glove',
      receiver_address: '000 Example Street\nDoor code 0000\nExampleville, NC 00000' });
    // The driver is the round's. E-mails, phones, the retailer's address, photos and the line items are never read.
    expect(JSON.stringify(result)).not.toMatch(/Example Driver|Example Road|example\.com|0000000000|sofa|chair|Milkrun/);
    // An order that tells the page to mask its customer gives neither the name nor the address.
    const masked = parseDeliverightReply(withOrder({ customer: { ...order.customer, mask: true } }), 'TEST0000A1');
    for (const theirs of ['receiver_name', 'receiver_address']) expect(masked).not.toHaveProperty(theirs);
  });

  it('reads the estimated arrival on the delivery round, and no estimate once the order is finished', () => {
    const out = parseDeliverightReply(withOrder({ status: 4, delivery: { ...order.delivery, estimated_eta: '2026-03-12T15:20:00.000Z' },
      tracking: [...order.tracking, { event_type_id: 43, date: '2026-03-12T11:02:00.000Z' }] }), 'TEST0000A1');
    expect(out).toMatchObject({ status: 'out_for_delivery', last_status_text: 'Order is out for delivery', expected_delivery: '2026-03-12T15:20:00.000Z', courier_name: 'Example Driver' });
    expect(viewerText(out)).not.toMatch(/Example Driver|Example Recipient|Example Street|Door code/);
    const delivered = parseDeliverightReply(withOrder({ status: 5,
      tracking: [...order.tracking, { event_type_id: 44, date: '2026-03-12T15:41:00.000Z' }] }), 'TEST0000A1');
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', expected_delivery: null, last_status_text: 'Order Delivered' });
    expect(delivered.events![0]).toMatchObject({ stage: 'delivered', stage_source: 'carrier_map' });
    const failed = parseDeliverightReply(withOrder({ status: 20 }), 'TEST0000A1');
    expect(failed).toMatchObject({ current_stage: 'failed_attempt', expected_delivery: null });
  });

  it('reads an order sent back as on its way until the vendor has it, without the scheduled day', () => {
    const loaded = { event_type_id: 79, date: '2026-03-16T09:00:00.000Z' };
    const back = parseDeliverightReply(withOrder({ status: 14, tracking: [...order.tracking, { event_type_id: 35, date: '2026-03-14T09:00:00.000Z' }, loaded] }), 'TEST0000A1');
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception', expected_delivery: null });
    expect(back.events!.slice(0, 2).map((event) => [event.stage, event.return_state])).toEqual([['exception', 'under_way'], ['exception', 'under_way']]);
    const arrived = parseDeliverightReply(withOrder({ status: 11, tracking: [loaded, { event_type_id: 48, date: '2026-03-20T09:00:00.000Z' }] }), 'TEST0000A1');
    expect(arrived).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(arrived.events!.map((event) => [event.stage, event.return_state])).toEqual([['returned', undefined], ['exception', 'under_way']]);
  });

  it('leads by the newest staged event when the order status has no stage, and keeps a wall clock without an offset', () => {
    const result = parseDeliverightReply(withOrder({ status: 21,
      tracking: [{ event_type_id: 36, date: '2026-03-09 10:45:00' }, { event_type_id: 61, date: '2026-03-09 11:00:00' }] }), 'TEST0000A1');
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update: null, last_update_local: '2026-03-09T11:00:00' });
    expect(result.events![1]).toMatchObject({ local_time: '2026-03-09T10:45:00', description: 'Order received at final-mile terminal' });
  });

  it('reads a missing order as not found, another order as inconclusive and an order without tracking as no history', () => {
    expect(() => parseDeliverightReply('{"data":null}', 'TEST0000B2')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDeliverightReply(found, 'TEST0000B2')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseDeliverightReply(withOrder({ status: -10, tracking: [{ event_type_id: 25, date: '2026-03-02T14:05:11.000Z' }] }), 'TEST0000A1'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(parseDeliverightReply(withOrder({ status: 1, tracking: [] }), 'TEST0000A1'))
      .toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Pending Arrival', events: [] });
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseDeliverightReply('<html><title>Just a moment...</title></html>', 'TEST0000A1')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '[]', '{"data":[]}', withOrder({ order_tracking_id: 7 }), withOrder({ tracking: {} }), withOrder({ tracking: ['x'] }),
      withOrder({ tracking: [{ event_type_id: 41, date: '02/03/2026' }] })]) {
      expect(() => parseDeliverightReply(body, 'TEST0000A1'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the tracking id alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'TEST0000B2' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('TEST0000B2')).resolves.toEqual({ known: false });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${LOOKUP}?order_tracking_id=TEST0000B2`);
    await expect(tracker.track({ number: 'TEST0000A1, TEST0000B2' })).rejects.toMatchObject({ kind: 'invalid_input' });
    const ok = vi.fn<typeof fetch>().mockResolvedValue(new Response(found, { status: 200 }));
    await expect(adapter(environment(ok)).track({ number: 'TEST0000A1' })).resolves.toMatchObject({ status: 'in_transit' });
    const page = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Not Found</html>', { status: 404 }));
    await expect(adapter(environment(page)).track({ number: 'TEST0000A1' })).rejects.toMatchObject({ kind: 'transport' });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'TEST0000A1' })).rejects.toMatchObject({ kind: 'rate_limited' });
  });
});
