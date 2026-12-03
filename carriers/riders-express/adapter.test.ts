import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseRidersReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
/** The found reply with one field's value replaced. */
const withField = (label: string, value: string) => found.replace(new RegExp(`(${label}<br>[^]*?value=")[^"]*`), `$1${value}`);
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Riders Express', () => {
  it('reads the milestones newest first on their days, staged by the parcel status, without the recipient', () => {
    const result = parseRidersReply(found, ' test 0000000001 ');
    expect(result.events).toEqual([
      { local_time: '2026-03-05', description: 'Dostarczenie', stage: 'delivered', stage_source: 'carrier_map' },
      { local_time: '2026-03-05', description: 'Odbiór', stage: 'accepted', stage_source: 'carrier_map' },
      { local_time: '2026-03-04', description: 'Wysłanie', stage: 'registered', stage_source: 'carrier_map' },
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Doręczona', last_update: null, last_update_local: '2026-03-05', expected_delivery: null });
    expect(JSON.stringify(result)).not.toMatch(/ODBIORCA|ZL0000000001/);
  });

  it('takes the stage from the newest milestone when the status words none, and keeps a status without dates', () => {
    const picked = withField('data dostarczenia', '01-01-0001 12:00').replace('value="Doręczona"', 'value="W realizacji"');
    expect(parseRidersReply(picked, 'TEST0000000001')).toMatchObject({ status: 'in_transit', current_stage: 'accepted',
      current_stage_source: 'carrier_map', last_status_text: 'W realizacji', last_update_local: '2026-03-05' });
    const undated = ['data odbioru', 'data dostarczenia', 'data wysłania'].reduce((body, label) => body.replace(
      new RegExp(`(${label}<br>[^]*?value=")[^"]*`), '$101-01-0001 12:00'), found);
    expect(parseRidersReply(undated, 'TEST0000000001')).toMatchObject({ status: 'delivered', last_status_text: 'Doręczona', summary_only: true, events: [] });
    // The order number finds the same reply.
    expect(parseRidersReply(found, 'ZL0000000001').events).toHaveLength(3);
  });

  it('reads the empty fields as not found, a reply for another number as inconclusive and a listed parcel without anything as no history', () => {
    expect(() => parseRidersReply(missing, 'RX0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseRidersReply(found, 'TEST0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseRidersReply('ERROR', 'TEST0000000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const listed = withField('numer przesyłki', 'TEST0000000001').replace(/value="(?!TEST)[^"]*"/g, 'value=""');
    expect(() => parseRidersReply(listed, 'TEST0000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseRidersReply('<html><title>Just a moment...</title></html>', 'TEST0000000001')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '', found.replace('numer przesyłki', 'numer paczki'), withField('data odbioru', '2026-03-05 09:41'),
      withField('data odbioru', '31-02-2026 09:41'), found + found]) {
      expect(() => parseRidersReply(body, 'TEST0000000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the number as the tracking page does, and reads a throttle and another HTTP answer apart', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { headers: { 'Content-Type': 'text/html; charset=UTF-8' } }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'rx 0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('RX0000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?id=RX0000000001`);
    expect(init).toMatchObject({ headers: expect.objectContaining({ 'X-Requested-With': 'XMLHttpRequest' }) });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('TEST0000000001')).resolves.toMatchObject({ known: true });
    for (const number of ['TEST/0001', 'ABCDEFGH', '12', '1'.repeat(41)]) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 301, headers: { Location: '/' } }));
    await expect(adapter(environment(moved)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
