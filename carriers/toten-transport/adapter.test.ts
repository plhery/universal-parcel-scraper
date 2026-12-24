import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseTotenReply, totenQuery } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withEvents = (events: unknown) => JSON.stringify({ ...reply, data: { ...reply.data, events } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Toten Transport', () => {
  it('reads the scans newest first at their wall clocks, without legs, logins and names, once each, staged by the page’s phrases', () => {
    const result = parseTotenReply(found);
    expect(result.events!.map(({ local_time, description, provider_code, stage }) => [local_time, description, provider_code, stage])).toEqual([
      ['2026-03-14T11:02:00', 'Delivery completed', 'POD', 'delivered'],
      ['2026-03-14T10:40:00', 'Truck arrived for delivery', 'ARR', 'out_for_delivery'],
      ['2026-03-13T06:15:00', 'Truck arrived terminal for delivery', 'ARR', 'in_transit'],
      ['2026-03-12T18:05:00', 'In transit', 'DEP', 'in_transit'],
      ['2026-03-12T15:20:00', 'Truck arrived terminal for pickup', 'ARR', 'in_transit'],
      ['2026-03-12T13:47:00', 'Cargo collected', 'PU', 'accepted'],
      ['2026-03-11T16:00:00', 'Booking opprettet', 'BOK', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivery completed', last_update: null, last_update_local: '2026-03-14T11:02:00', expected_delivery: null });
    expect(result.events!.every((event) => !event.time && !event.location)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/EXAMPLE (?:CITY|SENDER)|login|1234|#A|#L|0000/);
  });

  it('gives the town and postcode the page heads "Til", for the owner alone', () => {
    const result = parseTotenReply(found);
    expect(result.receiver_address).toBe('0001 EXAMPLE TOWN');
    expect(viewerText(result)).not.toMatch(/EXAMPLE TOWN|0001/);
    const to = (delivery: unknown) => parseTotenReply(JSON.stringify({ ...reply, data: { ...reply.data, delivery } }));
    expect(to({ city: 'EXAMPLE TOWN', zipcode: '0000' }).receiver_address).toBe('EXAMPLE TOWN');
    expect(to({ city: 'EXAMPLE TOWN', zipcode: 1234 }).receiver_address).toBe('1234 EXAMPLE TOWN');
    for (const none of [{ city: ' ', zipcode: '0001' }, { city: 7 }, { city: '-' }, {}, null, undefined]) expect(to(none)).not.toHaveProperty('receiver_address');
  });

  it('stages by the first phrase the status contains, then by the shared rules, and keeps a date without a time as a date', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(null, normalizeStatusWording(`${entry.wording} at the terminal`)), entry.wording).toBe(entry.stage);
    }
    const scan = (status: string, time = '09:00') => parseTotenReply(withEvents([{ status, statusCode: 'X', date: '2026-03-14', time }]));
    expect(scan('Levering OK')).toMatchObject({ current_stage: 'delivered', current_stage_source: 'carrier_map' });
    expect(scan('Shipment delivered')).toMatchObject({ current_stage: 'delivered', current_stage_source: 'wording:language' });
    expect(scan('Lastet på bil')).toMatchObject({ status: 'unknown' });
    expect(scan('Lastet på bil').events![0]).not.toHaveProperty('stage');
    expect(scan('In transit', '').events![0]).toMatchObject({ local_time: '2026-03-14' });
  });

  it('reads the tracker’s errors: an unknown GSIN or SSCC as not found, another error as inconclusive, no scans as no history', () => {
    expect(() => parseTotenReply(missing)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseTotenReply(fixture('not-found-sscc.json'))).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const refused = JSON.stringify({ success: false, data: null, error: 'Ugyldig sporingstype. Bruk "gsin" eller "sscc"' });
    expect(() => parseTotenReply(refused)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTotenReply(withEvents([]))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseTotenReply(JSON.stringify({ success: true, data: { pickup: {}, delivery: {} } }))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', 'null', '[]', '{"data":null}', JSON.stringify({ success: true, data: [] }), withEvents({}), withEvents(['x']),
      withEvents([{ status: 'In transit', date: '14.03.2026', time: '09:00' }]), withEvents([{ status: 'In transit', date: '2026-02-30', time: '09:00' }]),
      withEvents([{ status: 'In transit', date: '2026-03-14', time: '25:00' }])]) {
      expect(() => parseTotenReply(body), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('tells a GSIN from an SSCC by its prefix as the tracking page does', () => {
    expect(totenQuery('70 1234567890123456')).toEqual({ type: 'gsin', number: '701234567890123456' });
    expect(totenQuery('40170123456789012345')).toEqual({ type: 'gsin', number: '70123456789012345' });
    expect(totenQuery('401123456789')).toEqual({ type: 'gsin', number: '401123456789' });
    expect(totenQuery('370123456789012345')).toEqual({ type: 'sscc', number: '00370123456789012345' });
    expect(totenQuery('00370123456789012345')).toEqual({ type: 'sscc', number: '00370123456789012345' });
    expect(totenQuery('TEST0000000001')).toEqual({ type: 'gsin', number: 'TEST0000000001' });
    for (const number of ['7012/3456', 'ABCDEFGH', '12345', `7${'0'.repeat(40)}`]) expect(() => totenQuery(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });

  it('asks for the number with its type, reads the worded 404 as not found, and another answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '70999999999999999' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('370999999999999999')).resolves.toEqual({ known: false });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([`${LOOKUP}?type=gsin&number=70999999999999999`,
      `${LOOKUP}?type=sscc&number=00370999999999999999`]);
    expect(fetcher.mock.calls[0]![1]?.method ?? 'GET').toBe('GET');
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('70123456789012345')).resolves.toMatchObject({ known: true });
    await expect(tracker.track({ number: 'ABCDEFGH' })).rejects.toMatchObject({ kind: 'invalid_input' });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '70123456789012345' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const loopia = '<!DOCTYPE html><html><head><title>The website is currently not available</title></head></html>';
    for (const [body, status] of [[loopia, 403], ['<html><title>404 Not Found</title></html>', 404], ['', 302], ['', 410]] as const) {
      const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }));
      await expect(adapter(environment(moved)).track({ number: '70123456789012345' }), `${status}`).rejects.toMatchObject({ kind: 'transport' });
    }
  });
});
