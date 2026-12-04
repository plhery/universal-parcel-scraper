import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, lookupUrl } from './adapter.js';
import { parseSamusReply } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withDetails = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, details: { ...reply.details, ...fields } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('SAMUS', () => {
  it('reads the listed steps newest first at their wall clocks, once each, worded and staged by the page\'s status table', () => {
    const result = parseSamusReply(found, ' lt 000000014 lt ');
    expect(result.events!.map(({ local_time, description, provider_code, stage }) => [local_time, provider_code, description, stage])).toEqual([
      ['2026-03-13T11:26:58', '6.1', 'Siunta sėkmingai įteikta', 'delivered'],
      ['2026-03-13T08:01:37', '6', 'Siunta pas kurjerį', 'out_for_delivery'],
      ['2026-03-12T13:47:02', '6.2', 'Gavėjui paliktas pranešimas', 'failed_attempt'],
      ['2026-03-12T08:05:19', '6', 'Siunta pas kurjerį', 'out_for_delivery'],
      ['2026-03-12T06:31:44', '4', 'Siunta rūšiavimo centre', 'in_transit'],
      ['2026-03-11T15:40:51', '2', 'Siunta surinkta iš siuntėjo', 'accepted'],
      ['2026-03-10T09:15:03', '1.1', 'Siunta paruošta išsiuntimui', 'registered'],
      ['2026-03-10T09:14:22', '1', 'Siunta įvesta savitarnoje', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', provider_code: '6.1',
      last_status_text: 'Siunta sėkmingai įteikta', last_update: null, last_update_local: '2026-03-13T11:26:58', expected_delivery: null });
    expect(result.events!.every((event) => !event.time && event.stage_source === 'carrier_map')).toBe(true);
    expect(result).not.toHaveProperty('delivery_tracking_number');
    expect(parseSamusReply(found, 'RD000000014LT').events).toHaveLength(8);
  });

  it('takes the current stage from the parcel\'s code, else from its newest step, and gives the post\'s code', () => {
    const handed = parseSamusReply(withDetails({ state: '17', foreign_barcode: 'rr 000000014 lt',
      states: [...reply.details.states, { state: '17', time: '2026-03-14 07:02:00' }] }), 'LT000000014LT');
    expect(handed).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Siunta perduota Lietuvos paštui', provider_code: '17',
      delivery_tracking_number: 'RR000000014LT', last_update_local: '2026-03-14T07:02:00' });
    expect(parseSamusReply(withDetails({ foreign_barcode: 'RR000000014LT' }), 'RR000000014LT')).not.toHaveProperty('delivery_tracking_number');
    const uncoded = parseSamusReply(withDetails({ state: '99' }), 'LT000000014LT');
    expect(uncoded).toMatchObject({ current_stage: 'delivered', last_status_text: 'Siunta sėkmingai įteikta' });
    expect(uncoded).not.toHaveProperty('provider_code');
    expect(statusMap.stage('11.1', '')).toBe('returned');
    expect(statusMap.stage('3', '')).toBeUndefined();
  });

  it('reads status 1 as not found, a parcel without listed steps as no history, and another number or no parcel as inconclusive', () => {
    expect(() => parseSamusReply(missing, 'LT000000000LT')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseSamusReply(withDetails({ states: [] }), 'LT000000014LT')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseSamusReply(withDetails({ states: [{ state: '3', time: '2026-03-11 18:02:10' }] }), 'LT000000014LT'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseSamusReply(found, 'LT000000022LT')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSamusReply(JSON.stringify({ status: 0 }), 'LT000000014LT')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ status: 0, details: [] }), withDetails({ states: {} }), withDetails({ states: ['x'] }),
      withDetails({ states: [{ state: '4', time: '12.03.2026 06:31' }] }), withDetails({ states: [{ state: '4', time: '2026-02-30 06:31:44' }] })]) {
      expect(() => parseSamusReply(body, 'LT000000014LT'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the number in the address as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'lt 000000000 lt' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('LT000000000LT')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://pinky.samus.lt/webservice/websiteDetails/LT000000000LT/');
    expect(lookupUrl('LT000000000LT')).toBe(String(url));
    expect(init).toMatchObject({ method: 'GET' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('LT000000014LT')).resolves.toMatchObject({ known: true });
    for (const number of ['LT000000014LT/..', 'ABCDEFGH', 'LT1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'LT000000014LT' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: 'LT000000014LT' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
