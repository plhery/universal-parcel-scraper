import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseBlueBullReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const withRows = (rows: unknown) => JSON.stringify({ ...JSON.parse(found), data: rows });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('BlueBull', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['BlueBull', 'BLUE-BULL', '蓝牛国际物流']) expect(carrierIdFromName(name), name).toBe('bluebull');
    expect(detectCarrierMatch('BB0000000017').candidates).not.toContain('bluebull');
  });

  it('reads the rows newest first, in English when given, on their wall clocks', () => {
    const result = parseBlueBullReply(found, ' bb0000000017 ');
    expect(result.events?.map(({ local_time, description }) => [local_time, description])).toEqual([
      ['2026-11-25T16:30:00', 'Arrived at destination airport'],
      ['2026-11-21T16:00:00', '航班已起飞'],
      ['2026-11-20T10:00:00', 'Received at warehouse'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', last_status_text: 'Arrived at destination airport',
      last_update: null, last_update_local: '2026-11-25T16:30:00' });
    const instant = parseBlueBullReply(withRows([{ logisticsTime: 1795140000000, logisticsEng: 'Delivered' }]), 'BB0000000017');
    expect(instant).toMatchObject({ status: 'delivered', last_update: '2026-11-20T02:00:00Z', delivered_at: '2026-11-20T02:00:00Z' });
  });

  it('reads no rows as not found, a refusal as inconclusive and rows without words as no history', () => {
    expect(() => parseBlueBullReply(missing, 'TEST0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseBlueBullReply(JSON.stringify({ code: 500, msg: '系统繁忙', data: null, succ: false }), 'TEST0000000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseBlueBullReply(withRows([{ logisticsTime: '2026-11-20 10:00:00', logisticsEng: '' }]), 'BB0000000017'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseBlueBullReply('<html><title>Just a moment...</title></html>', 'BB0000000017')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ code: 200, succ: true, data: {} }),
      withRows([{ logisticsTime: '25/11/2026', logisticsEng: 'x' }]), withRows([{ logisticsTime: -1, logisticsEng: 'x' }]), withRows(['x'])]) {
      expect(() => parseBlueBullReply(body, 'BB0000000017'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number as the query page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { headers: { 'Content-Type': 'application/json' } }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('TEST0000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    expect((init!.body as FormData).get('deliverySearch')).toBe('TEST0000000001');
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(moved)).track({ number: 'BB0000000017' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
