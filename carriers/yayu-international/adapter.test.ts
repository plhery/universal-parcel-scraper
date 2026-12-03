import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeYayuNumber, parseYayuReply, YAYU_LOOKUP, YAYU_SITE, YayuTracker, yayuQuery } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'YY1234567890';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (...Data: unknown[]) => JSON.stringify({ Data, Success: true, Code: 200, Msg: '成功', Total: Data.length });

describe('Yayu International replies', () => {
  it('reads the rows newest first on their wall clocks', () => {
    const result = parseYayuReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description }) => [local_time, description])).toEqual([
      ['2026-03-12T15:20:00', '包裹已签收'],
      ['2026-03-12T09:05:00', '包裹派送中'],
      ['2026-03-09T18:40:00', '包裹已从仓库发出'],
      ['2026-03-07T11:00:00', '已入库'],
    ]);
    expect(result).toMatchObject({ last_status_text: '已签收', last_update: null, last_update_local: '2026-03-12T15:20:00', expected_delivery: null });
  });

  it('stages rows by the shared wording, the state first', () => {
    const rows = [{ StateName: 'Out for delivery', Datatime: '2026-03-12 09:05', Description: 'With the courier' }];
    expect(parseYayuReply(answer(...rows), NUMBER)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery',
      last_status_text: 'Out for delivery' });
  });

  it('keeps an offset the reply states', () => {
    const result = parseYayuReply(answer({ StateName: '', Datatime: '2026-03-12T09:05:00.1234567+08:00', Description: 'Departed' }), NUMBER);
    expect(result.events![0]).toMatchObject({ time: '2026-03-12T09:05:00+08:00', local_time: '2026-03-12T09:05:00' });
    expect(result.last_update).toBe('2026-03-12T09:05:00+08:00');
  });

  it('reads an empty answer as not found, failures and other numbers as inconclusive', () => {
    expect(() => parseYayuReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseYayuReply(JSON.stringify({ Data: null, Success: true, Code: 200 }), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [JSON.stringify({ Data: null, Success: false, Code: 500, Msg: 'error' }),
      answer({ OrderCode: 'YY1234567891', StateName: 'Departed', Datatime: '2026-03-12 09:05:00', Description: '' })]) {
      expect(() => parseYayuReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads rows without wording as without history, and other replies as schema errors', () => {
    expect(() => parseYayuReply(answer({ StateName: '', Datatime: '2026-03-12 09:05:00', Description: '' }), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ Success: true, Code: 200, Data: {} }), answer('x'),
      answer({ StateName: 'Delivered', Datatime: 'soon' }), answer({ StateName: 'Delivered', Datatime: '2026-02-30 10:00' })]) {
      expect(() => parseYayuReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeYayuNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['YY12', 'YAYUINTERNATIONAL', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeYayuNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Yayu International', '亚宇国际', '亞宇國際']) expect(carrierIdFromName(name), name).toBe('yayu-international');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('yayu-international');
  });
});

describe('Yayu International tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), init?.method, String(init?.body), new Headers(init?.headers).get('origin')])
        .toEqual([YAYU_LOOKUP, 'POST', yayuQuery(NUMBER), YAYU_SITE]);
      return reply();
    });
    return { fetcher, tracker: new YayuTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the page does and reads its answers', async () => {
    expect(JSON.parse(yayuQuery(NUMBER))).toEqual({ PageIndex: 1, PageRows: 30, OrderCodes: [NUMBER], TenantId: 1, ShopId: 9 });
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ last_status_text: '已签收' });
    await expect(tracker(json(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
