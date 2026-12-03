import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseNegeReply } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withFields = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('SST Express', () => {
  it('reads the reached milestones newest first at their wall clocks, worded as the page words them for a parcel abroad', () => {
    const result = parseNegeReply(found, ' sst0000000001 ');
    expect(result.events!.map(({ local_time, description, provider_code, stage }) => [local_time, description, provider_code, stage])).toEqual([
      ['2026-03-11T13:30:18', 'Atvyko į paskirties šalį.', 'delivered_to_country', 'in_transit'],
      ['2026-03-11T06:12:40', 'Išvyko iš Lietuvos.', 'picked_up_from_terminal', 'in_transit'],
      ['2026-03-10T23:47:55', 'Pristatyta į sandėlį.', 'delivered_to_warehouse', 'in_transit'],
      ['2026-03-10T18:05:02', 'Pristatyta į terminalą.', 'delivered_to_terminal', 'in_transit'],
      ['2026-03-10T14:21:37', 'Paimta iš siuntėjo.', 'picked_up_from_sender', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      provider_code: 'delivered_to_country', last_status_text: 'Atvyko į paskirties šalį.', last_update: null,
      last_update_local: '2026-03-11T13:30:18', expected_delivery: null, destination_country: 'LV' });
    expect(result.events!.every((event) => !event.time && !event.location)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('Riga');
  });

  it('words a parcel within Lithuania as the page does, skips the country milestone, and stages a delivery', () => {
    const result = parseNegeReply(withFields({ recipient_country_code: 'LT', delivered_to_recipient: 1,
      delivered_to_recipient_date_time: '2026-03-11T15:02:00+02:00', delivered_to_country: '1' }), 'SST0000000001');
    expect(result.events!.map(({ description }) => description)).toEqual(['Pristatyta gavėjui.', 'Paimta iš terminalo.',
      'Pristatyta į sandėlį.', 'Pristatyta į terminalą.', 'Paimta iš siuntėjo.']);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: 'delivered_to_recipient',
      last_status_text: 'Pristatyta gavėjui.', last_update: '2026-03-11T13:02:00.000Z', destination_country: 'LT' });
    expect(result.events![0]).toMatchObject({ time: '2026-03-11T13:02:00.000Z', stage: 'delivered' });
    expect(result.events![0]).not.toHaveProperty('local_time');
    // A reached milestone without its time still sets the stage, as the progress rail does.
    const undated = parseNegeReply(withFields({ delivered_to_recipient: 'true', delivered_to_recipient_date_time: '' }), 'SST0000000001');
    expect(undated).toMatchObject({ current_stage: 'delivered', last_status_text: 'Pristatyta gavėjui.', last_update_local: '2026-03-11T13:30:18' });
    expect(undated.events).toHaveLength(5);
  });

  it('answers each milestone code by the stage its statuses.json records', () => {
    expect(statusMap.stage('picked_up_from_sender', 'paimta iš siuntėjo.')).toBe('accepted');
    expect(statusMap.stage('delivered_to_recipient', 'pristatyta gavėjui.')).toBe('delivered');
    expect(statusMap.stage(null, 'pristatyta gavėjui.')).toBeUndefined();
  });

  it('reads the error as not found, no milestone as no history, and a refusal, a quota or another number as such', () => {
    expect(() => parseNegeReply(missing, 'ZZ00000001', 404)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const none = Object.fromEntries(Object.entries(reply).map(([key, value]) => [key, typeof value === 'boolean' ? false : value]));
    expect(() => parseNegeReply(JSON.stringify(none), 'SST0000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseNegeReply(JSON.stringify({ ...none, picked_up_from_sender: true, picked_up_from_sender_date_time: null }), 'SST0000000001'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseNegeReply(JSON.stringify({ error: 'Siuntos numeris nerastas', overhead: true }), 'ZZ00000001', 404))
      .toThrow(expect.objectContaining({ kind: 'rate_limited' }));
    expect(() => parseNegeReply(JSON.stringify({ error: 'Klaida', overhead: false }), 'ZZ00000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseNegeReply(found, 'SST0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseNegeReply(JSON.stringify({ overhead: false }), 'SST0000000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseNegeReply('<html>Not found</html>', 'SST0000000001', 404)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseNegeReply(JSON.stringify({ overhead: false }), 'SST0000000001', 404)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseNegeReply('<html><title>Just a moment...</title></html>', 'SST0000000001', 404)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', withFields({ picked_up_from_sender: 'yes' }), withFields({ delivered_to_warehouse_date_time: '10/03/2026 23:47' }),
      withFields({ delivered_to_warehouse_date_time: '2026-02-30 10:32:00' })]) {
      expect(() => parseNegeReply(body, 'SST0000000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the number alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'zz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('ZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?number=ZZ00000001`);
    expect(init?.method ?? 'GET').toBe('GET');
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('SST0000000001')).resolves.toMatchObject({ known: true });
    for (const number of ['SST-0000001', 'ABCDEFGH', 'S1', 'SST000000000000000001']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'SST0000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const refused = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"error":"Tracking number contains invalid characters"}', { status: 400 }));
    await expect(adapter(environment(refused)).track({ number: 'SST0000000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
