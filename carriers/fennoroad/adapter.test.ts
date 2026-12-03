import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';
import { KULJETUSVELHO_PAGE, kuljetusvelhoLookupUrl } from './kuljetusvelho.js';
import { parseFennoroadReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
// The tracker answers in Windows-1252.
const windows1252 = (html: string) => Buffer.from(html, 'latin1');
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('FennoRoad', () => {
  it('reads the events newest first at their wall clocks, once each, and drops the references', () => {
    const result = parseFennoroadReply(found, ' test 0000000001 ');
    expect(result.events!.map(({ local_time, location, description, stage }) => [local_time, location, description, stage])).toEqual([
      ['2026-10-12T13:05:00', undefined, 'Delivered', 'delivered'],
      ['2026-10-12T07:42:00', 'Turku, FI', 'Loaded for delivery', 'out_for_delivery'],
      ['2026-10-12T05:18:00', 'Turku, FI', 'Saapunut terminaaliin', 'in_transit'],
      ['2026-10-09T14:30:00', 'Helsinki, FI', 'Collected from sender', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-10-12T13:05:00', expected_delivery: null });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/EXAMPLE|Kuljetus Oy/);
  });

  it('reads the message for an unknown number, in English or Finnish, as not found, and another shipment or message as inconclusive', () => {
    expect(() => parseFennoroadReply(missing, 'FRZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseFennoroadReply("<p style='color: red;'><i>Hakemaasi lähetystä ei löytynyt.</i></p>", 'FRZZ00000001'))
      .toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseFennoroadReply(found, 'TEST0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseFennoroadReply("<p style='color: red;'><i>Service unavailable.</i></p>", 'FRZZ00000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseFennoroadReply(found.replace(/<tr><td>\d{2}\.10\.2026[^\n]*\n/g, ''), 'TEST0000000001'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseFennoroadReply(`${found}${found}`, 'TEST0000000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['', '<!doctype html><html><head><title>KuljetusVelho Track &amp; Trace</title></head></html>',
      found.replace('09.10.2026', '2026-10-09'), found.replace('09.10.2026', '31.02.2026'), found.replace('14:30', '25:30'),
      found.replace('<td>14:30</td>', '<td></td>')]) {
      expect(() => parseFennoroadReply(body, 'TEST0000000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the tenant for the waybill number as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(windows1252(missing), { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'frzz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('FRZZ00000001')).resolves.toEqual({ known: false });
    const url = new URL(String(fetcher.mock.calls[0]![0]));
    expect(url.href).toBe(kuljetusvelhoLookupUrl('froad', 'FRZZ00000001'));
    expect(`${url.origin}${url.pathname}`).toBe(KULJETUSVELHO_PAGE);
    expect(Object.fromEntries(url.searchParams)).toEqual({ env: 'froad', lang: 'en', ajax: '1', action: 'TrackWaybill', searchType: 'waybill', query: 'FRZZ00000001' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(windows1252(found), { status: 200 }));
    await expect(adapter(environment(answered)).track({ number: 'TEST0000000001' })).resolves.toMatchObject({
      events: expect.arrayContaining([expect.objectContaining({ description: 'Saapunut terminaaliin' })]) });
    await expect(adapter(environment(answered)).recognize!('TEST0000000001')).resolves.toMatchObject({ known: true });
    for (const number of ['TEST;0001', 'ABCDEFGH', 'T1', 'A'.repeat(41) + '1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login.php' } }));
    await expect(adapter(environment(moved)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
