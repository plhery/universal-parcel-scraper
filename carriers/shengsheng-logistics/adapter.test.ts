import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeShengshengNumber, parseShengshengReply, SHENGSHENG_LOOKUP, SHENGSHENG_SITE, ShengshengTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'SS1234567890';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (...List: unknown[]) => JSON.stringify({ Code: 200, Body: [{ WaybillNumber: NUMBER, Msg: '', List }] });

describe('Shengsheng Logistics replies', () => {
  it('reads the waybill’s rows newest first on their wall clocks', () => {
    const result = parseShengshengReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description }) => [local_time, description])).toEqual([
      ['2026-03-12T15:20:00', '包裹已签收'],
      ['2026-03-12T09:05:00', '包裹派送中'],
      ['2026-03-09T18:40:00', '包裹已从上海发出'],
      ['2026-03-07T11:00:00', '已入库'],
    ]);
    expect(result).toMatchObject({ last_status_text: '已签收', last_update: null, last_update_local: '2026-03-12T15:20:00', expected_delivery: null });
  });

  it('stages rows by the shared wording, the state first', () => {
    const rows = [{ OperationType: 'Out for delivery', Date: '2026-03-12 09:05:00', Msg: 'With the courier' }];
    expect(parseShengshengReply(answer(...rows), NUMBER)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery',
      last_status_text: 'Out for delivery' });
  });

  it('reads the service’s refusal as not found, other answers and other waybills as inconclusive', () => {
    expect(() => parseShengshengReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [JSON.stringify({ Code: 1002, Msg: '请求过于频繁' }), JSON.stringify({ Code: 500, Msg: 'error' }),
      JSON.stringify({ Code: 200, Body: [{ WaybillNumber: 'SS1234567891', List: [] }] }), JSON.stringify({ Code: 200, Body: [] })]) {
      expect(() => parseShengshengReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads a waybill without rows as without history, and other replies as schema errors', () => {
    for (const body of [answer(), answer({ OperationType: '', Date: '2026-03-12 09:05:00', Msg: '' })]) {
      expect(() => parseShengshengReply(body, NUMBER), body).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    for (const body of ['<html></html>', '{}', JSON.stringify({ Code: 200, Body: {} }), JSON.stringify({ Code: 200, Body: ['x'] }),
      answer('x'), answer({ OperationType: '已签收', Date: 'soon' }), answer({ OperationType: '已签收', Date: '2026-02-30 10:00' })]) {
      expect(() => parseShengshengReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeShengshengNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['SS12', 'SHENGSHENG', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeShengshengNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Shengsheng Logistics', '生生物流', '上海生生物流有限公司']) expect(carrierIdFromName(name), name).toBe('shengsheng-logistics');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('shengsheng-logistics');
  });
});

describe('Shengsheng Logistics tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const form = init?.body as URLSearchParams;
      expect([String(url), init?.method, form.get('WaybillNumber'), form.get('Type'), new Headers(init?.headers).get('origin')])
        .toEqual([SHENGSHENG_LOOKUP, 'POST', NUMBER, 'ashsh', SHENGSHENG_SITE]);
      return reply();
    });
    return { fetcher, tracker: new ShengshengTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the page does and reads its answers', async () => {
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
