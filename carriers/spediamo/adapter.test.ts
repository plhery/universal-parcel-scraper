import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { spediamoRequestCode } from './number.js';
import { parseSpediamoReply, spediamoRefusal } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
// The example code on Spediamo's help page, https://spediamo.it/supporto.
const CODE = 'A936-220-379-403';
const withReply = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const scan = (fields: Record<string, unknown>) => ({ ...reply.tracking[0], ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Spediamo', () => {
  it('reads the dated scans newest first by day, staged by their status, and hands the shipment to the courier it is booked with', () => {
    const result = parseSpediamoReply(found, 'A936220379403');
    expect(result.events!.map(({ local_time, location, provider_code, stage }) => [local_time, location, provider_code, stage])).toEqual([
      ['2011-06-10', 'Caserta', 'DELIVERED', 'delivered'],
      ['2011-06-10', 'Caserta', 'DELIVERING', 'out_for_delivery'],
      ['2011-06-09', 'Caserta', 'IN_STOCK', 'exception'],
      ['2011-06-09', 'Caserta', 'DELIVERING', 'out_for_delivery'],
      ['2011-06-09', 'Caserta', 'NO_RECIPIENT', 'failed_attempt'],
      ['2011-06-08', 'Caserta', 'DELIVERING', 'out_for_delivery'],
      ['2011-06-08', 'Hub Espresso Milano', 'ONGOING', 'in_transit'],
      ['2011-06-08', 'Hub Espresso Milano', 'ONGOING', 'in_transit'],
      ['2011-06-07', 'Milano 2', 'ONGOING', 'in_transit'],
      ['2011-06-07', 'Hub Espresso Bologna (Sala Bolognese)', 'ONGOING', 'in_transit'],
      ['2011-06-07', 'Hub Espresso Bologna (Sala Bolognese)', 'ONGOING', 'in_transit'],
      ['2011-06-07', 'Padova', 'ONGOING', 'in_transit'],
      ['2011-06-07', 'Padova', 'PICKED_UP', 'accepted'],
      ['2011-06-03', 'Padova', 'PICKUP_SCHEDULED', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'La spedizione è stata consegnata', last_update: null, last_update_local: '2011-06-10', expected_delivery: null,
      delivery_carrier: 'poste-italiane', delivery_tracking_number: '3842192600002' });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    // The explanation behind the page's tooltip and the collection's booking code stay behind.
    expect(JSON.stringify(result)).not.toMatch(/citofono|232719887/);
  });

  it('reads the day the delivery is expected until it is delivered, on its way back, cancelled or past', () => {
    // The scans up to the first round, on the day the shipment was expected.
    const round = { status: 'DELIVERING', tracking: reply.tracking.slice(5) };
    const expected = (fields: Record<string, unknown>) => parseSpediamoReply(withReply({ ...round, ...fields }), CODE).expected_delivery;
    expect(expected({})).toBe('2011-06-08');
    expect(expected({ tracking: reply.tracking.slice(3) })).toBeNull();
    for (const status of ['COMING_BACK', 'CANCELLED']) expect(expected({ status }), status).toBeNull();
    for (const expectedDeliveryDate of [null, '2011-06-08', { value: '2011-02-30' }, { value: null }]) expect(expected({ expectedDeliveryDate })).toBeNull();
  });

  it('maps every status the page knows', () => {
    expect(statuses.entries).toHaveLength(24);
    for (const { code, stage } of statuses.entries) expect(statusMap.stage(code, ''), code).toBe(stage);
    expect(statusMap.stage(null, 'consegnato')).toBeUndefined();
  });

  it('reads a scan time when the reply gives one, a scan without a description by its status, and an unknown status by its wording', () => {
    const timed = parseSpediamoReply(withReply({ tracking: [scan({ time: '14:05' }), scan({ date: reply.tracking[1].date, time: { value: '09:30:12' },
      status: 'DELIVERING', description: null })] }), CODE);
    expect(timed.events!.map(({ local_time, description }) => [local_time, description]))
      .toEqual([['2011-06-10T14:05:00', 'La spedizione è stata consegnata'], ['2011-06-10T09:30:12', 'IN CONSEGNA']]);
    const unknown = parseSpediamoReply(withReply({ status: 'NEW_STATUS', tracking: [scan({ status: 'NEW_STATUS', description: 'Spedizione consegnata' })] }), CODE);
    expect(unknown.events![0]).toMatchObject({ provider_code: 'NEW_STATUS', stage: 'delivered' });
    expect(unknown).toMatchObject({ current_stage: 'delivered' });
  });

  it('reads a shipment on its way back as an exception until the sender has it', () => {
    const back = [scan({ status: 'COMING_BACK', description: 'Spedizione in transito' }), scan({ status: 'NO_RECIPIENT', description: null })];
    const moving = parseSpediamoReply(withReply({ status: 'COMING_BACK', tracking: back }), CODE);
    expect(moving).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(moving.events!.map(({ stage, return_state }) => [stage, return_state])).toEqual([['exception', 'under_way'], ['failed_attempt', undefined]]);
    const arrived = parseSpediamoReply(withReply({ status: 'DELIVERED_BACK', tracking: [scan({ status: 'DELIVERED_BACK', description: null }), ...back] }), CODE);
    expect(arrived).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(arrived.events!.map(({ stage }) => stage)).toEqual(['returned', 'exception', 'failed_attempt']);
  });

  it('names the courier only where the catalog tracks its waybills', () => {
    expect(parseSpediamoReply(withReply({ courier: 'BRT', trackingNumber: '0601 2345 6789' }), CODE))
      .toMatchObject({ delivery_carrier: 'brt', delivery_tracking_number: '060123456789' });
    expect(parseSpediamoReply(withReply({ courier: 'GLS', trackingNumber: 'AB123456789' }), CODE))
      .toMatchObject({ delivery_carrier: 'gls-it', delivery_tracking_number: 'AB123456789' });
    expect(parseSpediamoReply(withReply({ courier: 'TNT' }), CODE)).toMatchObject({ delivery_carrier: 'tnt-it' });
    for (const courier of ['GLS', 'TNT']) {
      expect(parseSpediamoReply(withReply({ courier, type: 'EXPORT' }), CODE), courier).not.toHaveProperty('delivery_carrier');
    }
    for (const courier of ['DHL', 'AWS', 'UNKNOWN', null]) {
      expect(parseSpediamoReply(withReply({ courier }), CODE), String(courier)).not.toHaveProperty('delivery_carrier');
    }
    expect(parseSpediamoReply(withReply({ trackingNumber: null }), CODE)).not.toHaveProperty('delivery_carrier');
  });

  it('reads a shipment without dated scans as no history, still handed to its courier, and a reply for another code as inconclusive', () => {
    const undated = reply.tracking.filter((row: { date: unknown }) => row.date === null);
    expect(() => parseSpediamoReply(withReply({ status: 'BOOKED', tracking: undated }), CODE)).toThrow(expect.objectContaining({
      name: 'NoHistoryError', reason: 'listed', deliveryCarrier: 'poste-italiane', deliveryTrackingNumber: '3842192600002' }));
    expect(() => parseSpediamoReply(withReply({ tracking: [] }), CODE)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseSpediamoReply(found, 'A936-220-379-404')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSpediamoReply(withReply({ code: null }), CODE)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads its own 404 as not found and any other refusal as an unavailable tracker', () => {
    expect(spediamoRefusal(404, missing)).toMatchObject({ kind: 'not_found' });
    expect(spediamoRefusal(404, JSON.stringify({ timestamp: { value: 0 }, status: 404, error: 'Not Found', message: 'No message available', path: '/v1/x' })))
      .toMatchObject({ kind: 'transport' });
    expect(spediamoRefusal(404, '<html>Not Found</html>')).toMatchObject({ kind: 'transport' });
    expect(spediamoRefusal(500, missing)).toMatchObject({ kind: 'transport' });
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseSpediamoReply('<html><title>Just a moment...</title></html>', CODE)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', 'null', '[]', withReply({ tracking: {} }), withReply({ tracking: ['x'] }),
      withReply({ tracking: [scan({ date: '2011-06-10' })] }), withReply({ tracking: [scan({ date: { value: '2011-02-30' } })] }),
      withReply({ tracking: [scan({ status: 'consegnato!' })] })]) {
      expect(() => parseSpediamoReply(body, CODE), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the hyphenated code as the tracking page does, takes only Spediamo codes, and reads a throttle apart', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404, headers: { 'Content-Type': 'application/json' } }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'a000000000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('A000000000001')).resolves.toEqual({ known: false });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${LOOKUP}?code=A000-000-000-001`);
    expect(spediamoRequestCode('a936 220 379 403')).toBe(CODE);
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).track({ number: CODE })).resolves.toMatchObject({ current_stage: 'delivered' });
    for (const number of ['3842192600002', 'A93622037940', 'AB36220379403', '1Z999AA10123456784', 'IT0000000001']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).toHaveBeenCalledTimes(2);
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: CODE })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(moved)).track({ number: CODE })).rejects.toMatchObject({ kind: 'transport' });
  });
});
