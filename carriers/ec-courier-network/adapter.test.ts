import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { statusGapNote } from '../../core/status/statusMap.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseEcnReply } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import { viewerText } from '../../testing/viewerText.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withOrder = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, order: { ...reply.order, ...fields } });
const scan = (eventStatus: string, eventDateTime: string, eventReason?: string) => ({ eventStatus, eventDateTime, ...(eventReason ? { eventReason } : {}) });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('EC Express Courier Network', () => {
  it('reads the reached events newest first at their instants, once each, named and staged by their code and reason', () => {
    const result = parseEcnReply(found, ' ecn0000000017 ');
    expect(result.events!.map(({ time, location, description, provider_code, stage }) => [time, location, description, provider_code, stage])).toEqual([
      ['2026-10-10T19:00:00Z', undefined, 'Shipment pending logistics updates', 'PL/NS', undefined],
      ['2026-10-10T13:05:00Z', 'Manchester, Greater Manchester, GB', 'Delivery attempted but unsuccessful. Attempted delivery - recipient unavailable', 'DE/A1', 'failed_attempt'],
      ['2026-10-10T07:41:00Z', 'Manchester, Greater Manchester, GB', 'Shipment out for delivery', 'OD/NS', 'out_for_delivery'],
      ['2026-10-09T18:30:00Z', 'Manchester, Greater Manchester, GB', 'Delay in delivery. Carrier delay', 'K1/CA', 'in_transit'],
      ['2026-10-09T12:02:00+01:00', 'Manchester, Greater Manchester, GB', 'Shipment arrived at the local facility', 'L1/NS', 'in_transit'],
      ['2026-10-09T05:10:00Z', 'Ilford, Essex, GB', 'Shipment departed from origin facility', 'AP/NS', 'in_transit'],
      ['2026-10-08T16:40:00Z', 'Ilford, Essex, GB', 'Shipment received by carrier', 'AF/NS', 'accepted'],
      ['2026-10-08T09:12:00Z', 'Ilford, Essex, GB', 'Shipment label created, awaiting carrier pickup', 'A9/NS', 'registered'],
    ]);
    // The pending notice moves nothing: the failed attempt sets the stage.
    expect(result).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', current_stage_source: 'carrier_map',
      last_status_text: 'Shipment pending logistics updates', last_update: '2026-10-10T19:00:00Z', expected_delivery: '2026-10-11' });
    expect(result).toMatchObject({ sender_name: 'Example Sender Ltd', receiver_name: 'Alex Example', receiver_address: 'Manchester, Greater Manchester M1 1AE',
      destination_country: 'GB' });
    expect(viewerText(result)).not.toMatch(/Alex Example|Example Road|M1 1AE/);
    // The contacts, the sender's address, the events' postcodes, the images, the map and the notes stay out.
    expect(JSON.stringify(result)).not.toMatch(/Example Street|example\.com|7700|IG1|53\.48|signature|note|card left/i);
  });

  it('reads as many events as the order has reached, as the page marks them', () => {
    const all = parseEcnReply(withOrder({ activeEvent: undefined }), 'ECN0000000017');
    expect(all).toMatchObject({ current_stage: 'out_for_delivery', last_update: '2026-10-11T07:00:00Z' });
    expect(parseEcnReply(withOrder({ activeEvent: 'D1/NS' }), 'ECN0000000017')).toMatchObject({ last_update: '2026-10-11T07:00:00Z' });
    expect(parseEcnReply(withOrder({ activeEvent: '3' }), 'ECN0000000017')).toMatchObject({ current_stage: 'in_transit', last_update: '2026-10-09T05:10:00Z' });
    const first = parseEcnReply(withOrder({ activeEvent: 0 }), 'ECN0000000017');
    expect(first.events).toHaveLength(1);
    expect(first).toMatchObject({ current_stage: 'registered' });
  });

  it('records every code the page names, keyed without its reason, and leaves the notices without a stage', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(`${entry.code}/NS`, 'any'), entry.code).toBe('stage' in entry ? entry.stage : undefined);
    expect(statusMap.gaps.map(({ code }) => code)).toEqual(['PL', 'ZZ']);
    expect(statusGapNote(statusMap, 'ZZ/NS', 'unknown shipment status')).toBeDefined();
    const unknown = parseEcnReply(withOrder({ activeEvent: 2, trackingEvents: [scan('A9/NS', '2026-10-08T09:12:00Z'), scan('XQ/J9', '2026-10-09T09:12:00Z')] }), 'ECN0000000017');
    expect(unknown.events![0]).toMatchObject({ provider_code: 'XQ/J9', description: 'XQ/J9. Shipment returned to sender', stage: 'returned' });
    const gap = parseEcnReply(withOrder({ activeEvent: 2, trackingEvents: [scan('A9/NS', '2026-10-08T09:12:00Z'), scan('ZZ', '2026-10-09T09:12:00Z')] }), 'ECN0000000017');
    expect(gap.events![0]).toMatchObject({ description: 'Unknown shipment status' });
    expect(gap.events![0]).not.toHaveProperty('stage');
    expect(gap).toMatchObject({ current_stage: 'registered' });
  });

  it('names a reason by the code it comes with', () => {
    const events = [scan('CB/NS', '2026-10-08T09:00:00Z', 'NS'), scan('CA/CA', '2026-10-08T12:00:00Z', 'CA'),
      scan('K1/BD', '2026-10-09T09:00:00Z'), scan('X6/QQ', '2026-10-09T12:00:00Z', 'QQ'), scan('d1', '2026-10-10T12:00:00Z')];
    const result = parseEcnReply(withOrder({ activeEvent: 'all', trackingEvents: events }), 'ECN0000000017');
    expect(result.events!.map(({ description, stage }) => [description, stage])).toEqual([
      ['Shipment delivered', 'delivered'],
      ['Delivery attempted - recipient unavailable', 'failed_attempt'],
      ['Delay in delivery. Bad weather conditions', 'in_transit'],
      ['Collection Attempted. Collection attempt made but unsuccessful', 'registered'],
      ['Collection Booked', 'registered'],
    ]);
    expect(result).toMatchObject({ current_stage: 'delivered', expected_delivery: null });
  });

  it('reads the expected delivery as the London day, the rescheduled one first, while a delivery is ahead', () => {
    expect(parseEcnReply(withOrder({ rescheduledDeliveryDate: '2026-10-12T23:30:00.000Z' }), 'ECN0000000017')).toMatchObject({ expected_delivery: '2026-10-13' });
    expect(parseEcnReply(withOrder({ estimatedDeliveryDate: '2026-10-14' }), 'ECN0000000017')).toMatchObject({ expected_delivery: '2026-10-14' });
    for (const estimatedDeliveryDate of ['2026-02-30', '2026-10-14 10:00', 'soon', null]) {
      expect(parseEcnReply(withOrder({ estimatedDeliveryDate }), 'ECN0000000017'), String(estimatedDeliveryDate)).toMatchObject({ expected_delivery: null });
    }
    expect(parseEcnReply(withOrder({ isForCollection: true }), 'ECN0000000017')).toMatchObject({ expected_delivery: null });
  });

  it('binds the order to the number asked', () => {
    expect(() => parseEcnReply(found, 'ECN0000000025')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseEcnReply(withOrder({ trackingNumber: 'ecn 0000000017' }), 'ECN0000000017')).toMatchObject({ current_stage: 'failed_attempt' });
    expect(() => parseEcnReply(withOrder({ trackingNumber: undefined }), 'ECN0000000017')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads the 404 "Order not found" as not found, and keeps refusals, browser checks and outages apart from it', () => {
    expect(() => parseEcnReply(missing, 'ECN0000000001', 404)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseEcnReply('{"success":false,"message":"Invalid tracking number"}', 'ECN0000000001', 404)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseEcnReply('<html><body>404 Not Found</body></html>', 'ECN0000000001', 404)).toThrow(expect.objectContaining({ kind: 'transport', status: 404 }));
    expect(() => parseEcnReply('{"success":false,"message":"Bad request"}', 'ECN0000000001', 400)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseEcnReply('<html><script src="/.lsrecap/recaptcha.js"></script></html>', 'ECN0000000001', 403)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseEcnReply('<html><title>Just a moment...</title></html>', 'ECN0000000001')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseEcnReply('<html>Service Unavailable</html>', 'ECN0000000001', 503)).toThrow(expect.objectContaining({ kind: 'transport', status: 503 }));
    expect(() => parseEcnReply('{"success":false,"message":"Order not found"}', 'ECN0000000001', 503)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseEcnReply('{"success":false,"message":"Something went wrong"}', 'ECN0000000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseEcnReply(withOrder({ trackingEvents: [] }), 'ECN0000000017')).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    expect(() => parseEcnReply(withOrder({ trackingEvents: null }), 'ECN0000000017')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses replies it cannot read', () => {
    // The route the tracker's catch-all answers when the lookup is gone.
    for (const body of ['{"message":"Server is working !!!!"}', '<html></html>', '[]', '{"order":"x"}', withOrder({ trackingEvents: {} }),
      withOrder({ trackingEvents: ['x'] }), withOrder({ activeEvent: 1, trackingEvents: [scan('A9/NS', '2026-10-08 09:12:00')] }),
      withOrder({ activeEvent: 1, trackingEvents: [scan('A9/NS', '2026-02-30T09:12:00Z')] })]) {
      expect(() => parseEcnReply(body, 'ECN0000000017'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the backend for the number, as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'ecn 0000 0000 01' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('ECN0000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}/ECN0000000001`);
    expect(init?.method ?? 'GET').toBe('GET');
    expect(init).toMatchObject({ headers: expect.objectContaining({ Origin: 'https://www.ecnetwork.co.uk' }) });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('ECN0000000017')).resolves.toMatchObject({ known: true });
    for (const number of ['ECN00;0001', 'ABCDEFGH', 'E1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'ECN0000000017' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/' } }));
    await expect(adapter(environment(moved)).track({ number: 'ECN0000000017' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
