import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, lookupUrl } from './adapter.js';
import { parseGlobexPostReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withReply = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Globex Post', () => {
  it('reads the events newest first at their wall clocks, once each, staged by the shared wording rules', () => {
    const result = parseGlobexPostReply(found, ' gp2026030200001 ');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-14T10:32:00', 'Прибула до сортувального центру', 'in_transit'],
      ['2026-03-11T16:20:00', 'Посилка проходить митне оформлення', 'customs'],
      ['2026-03-05T09:40:00', 'Відправлено з США до України', 'in_transit'],
      ['2026-03-02T14:05:00', 'Посилка прийнята на складі в США', undefined],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Прибула до сортувального центру',
      last_update: null, last_update_local: '2026-03-14T10:32:00', expected_delivery: null });
    expect(result.events!.every((event) => !event.time && !('location' in event))).toBe(true);
  });

  it('holds the parcel at customs when duties are due, without keeping the payment link, and reads ISO times', () => {
    const due = parseGlobexPostReply(withReply({ customs_payment_url: 'https://pay.example.com/invoice/1' }), 'GP2026030200001');
    expect(due).toMatchObject({ status: 'in_transit', current_stage: 'customs', current_stage_source: 'carrier_map' });
    expect(JSON.stringify(due)).not.toContain('example.com');
    const iso = parseGlobexPostReply(withReply({ data: [{ timestamp: '2026-03-14T10:32:05.120+02:00', action: 'Прибула до сортувального центру' },
      { timestamp: '2026-03-13 08:00', action: 'Відправлено з США до України' }] }), 'GP2026030200001');
    expect(iso.events!.map(({ time, local_time }) => time ?? local_time)).toEqual(['2026-03-14T08:32:05.000Z', '2026-03-13T08:00:00']);
    expect(iso).toMatchObject({ last_update: '2026-03-14T08:32:05.000Z' });
  });

  it('reads an empty list as not found, a payment link without events as no history', () => {
    expect(() => parseGlobexPostReply(missing, 'GPZZ0000000000017')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseGlobexPostReply(withReply({ data: [], customs_payment_url: 'https://pay.example.com/1' }), 'GP2026030200001'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseGlobexPostReply(withReply({ data: [{ timestamp: '14.03.2026 10:32', action: ' ' }] }), 'GP2026030200001'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ data: {} }), withReply({ data: ['x'] }), withReply({ customs_payment_url: 5 }),
      withReply({ data: [{ timestamp: 'yesterday', action: 'Прибула' }] }), withReply({ data: [{ timestamp: '30.02.2026 10:32', action: 'Прибула' }] })]) {
      expect(() => parseGlobexPostReply(body, 'GP2026030200001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the number as the home page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'gpzz 0000 0000 00017' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('GPZZ0000000000017')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(lookupUrl('GPZZ0000000000017'));
    expect(String(url)).toBe('https://globexpost.com/tracking/GPZZ0000000000017/');
    expect(init).toMatchObject({ method: 'GET' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('GP2026030200001')).resolves.toMatchObject({ known: true });
    for (const number of ['GP2026/0302', 'ABCDEFGH', 'GP1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'GP2026030200001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: 'GP2026030200001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
