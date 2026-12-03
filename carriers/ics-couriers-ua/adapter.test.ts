import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, lookupUrl } from './adapter.js';
import { parseIcsCouriersReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withReply = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('ICS Couriers', () => {
  it('reads the statuses newest first, once each, with their country and subdivision, staged by the shared wording rules', () => {
    const result = parseIcsCouriersReply(found, ' ics2026030200001 ');
    expect(result.events!.map(({ time, location, description, stage }) => [time, location, description, stage])).toEqual([
      ['2026-03-14T08:32:05.000Z', 'Україна, Київ', 'Прибуло до сортувального центру', 'in_transit'],
      ['2026-03-11T14:20:00.000Z', 'Митний термінал', 'Митне оформлення', 'customs'],
      ['2026-03-09T06:40:00.000Z', 'Німеччина, Франкфурт', 'Відправлено з Німеччини', 'in_transit'],
      ['2026-03-02T12:05:00.000Z', 'Німеччина', 'Відправлення прийнято', undefined],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Прибуло до сортувального центру',
      last_update: '2026-03-14T08:32:05.000Z', expected_delivery: null });
    expect(result).not.toHaveProperty('last_update_local');
  });

  it('keeps a time without an offset as a wall clock', () => {
    const wall = parseIcsCouriersReply(withReply({ statuses: [{ created_at: '2026-03-14 10:32:05', description: 'Митне оформлення' }] }), 'ICS2026030200001');
    expect(wall).toMatchObject({ last_update: null, last_update_local: '2026-03-14T10:32:05', current_stage: 'customs' });
    expect(wall.events![0]).not.toHaveProperty('location');
  });

  it('reads the not-found message as not found, no statuses as no history, and another refusal as inconclusive', () => {
    expect(() => parseIcsCouriersReply(missing, 'ICSZZ00000000017', 404)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseIcsCouriersReply(withReply({ statuses: [] }), 'ICS2026030200001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseIcsCouriersReply(JSON.stringify({ status: false, message: 'Помилка сервера' }), 'ICS2026030200001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseIcsCouriersReply(found, 'ICS2026030200001', 404)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', withReply({ statuses: {} }), withReply({ statuses: ['x'] }),
      withReply({ statuses: [{ created_at: '14/03/2026 10:32', description: 'Митне оформлення' }] }),
      withReply({ statuses: [{ created_at: '2026-02-30T10:32:00Z', description: 'Митне оформлення' }] })]) {
      expect(() => parseIcsCouriersReply(body, 'ICS2026030200001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks PSP-Express for the number as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'icszz 0000 0000 017' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('ICSZZ00000000017')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(lookupUrl('ICSZZ00000000017'));
    expect(String(url)).toBe('https://my.psp-express.com/api/ics-couriers/shipment/ICSZZ00000000017');
    expect(init).toMatchObject({ method: 'GET' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('ICS2026030200001')).resolves.toMatchObject({ known: true });
    for (const number of ['ICS2026/0302', 'ABCDEFGH', 'IC1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'ICS2026030200001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    for (const [body, status] of [['<html>Not Found</html>', 404], ['', 403], ['', 302]] as const) {
      const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }));
      await expect(adapter(environment(moved)).track({ number: 'ICS2026030200001' }), String(status)).rejects.toMatchObject({ kind: 'transport' });
    }
  });
});
