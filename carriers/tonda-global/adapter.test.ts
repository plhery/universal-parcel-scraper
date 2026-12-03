import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, TONDA_LOOKUP, TONDA_TOKEN } from './adapter.js';
import { normalizeTondaNumber, parseTonda } from './parser.js';

// The synthetic waybill follows the tracking page's layout; no Tonda Global number is public.
const NUMBER = 'TG0000000001';

type Reply = { data: Record<string, unknown>[] } & Record<string, unknown>;
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const order = () => fixture('waybill').data[0]!;
const replyOf = (...orders: Record<string, unknown>[]) => ({ status: 200, success: true, msg: '成功', data: orders });
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { ...init, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Tonda Global numbers', () => {
  it('keeps the letters and digits of a waybill, as the page does', () => {
    expect(normalizeTondaNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['', 'TG01', 'ABCDEFGH', 'X'.repeat(41) + '1']) {
      expect(() => normalizeTondaNumber(other), other).toThrow('5 to 40 letters and digits');
    }
  });
});

describe('Tonda Global tracking adapter', () => {
  it('posts the number with the page’s token, as its script does', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('waybill')));
    await expect(carrier(fetcher).track({ number: NUMBER.toLowerCase() })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(TONDA_LOOKUP);
    expect(JSON.parse(String(init!.body))).toEqual({ hawbCodeList: [NUMBER], token: TONDA_TOKEN });
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(carrier(fetcher)).toMatchObject({ id: 'tonda-global', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads an empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('not-found')));
    await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('keeps refusals, checks, error pages and redirects apart from a missing waybill', async () => {
    const answer = async (response: () => Response) => carrier(vi.fn<typeof fetch>().mockImplementation(async () => response()))
      .track({ number: NUMBER }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => json({}, { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => new Response('<html><script>var acw_sc__v2="x"</script></html>', { headers: { 'Content-Type': 'text/html' } })))
      .toMatchObject({ kind: 'challenge' });
    expect(await answer(() => new Response('<html>502</html>', { status: 502 }))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: '/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => new Response('{', { headers: { 'Content-Type': 'application/json' } }))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => json({ status: 200, success: false, msg: '无效Token', data: null }))).toMatchObject({ kind: 'indeterminate' });
  });
});

describe('Tonda Global replies', () => {
  it('reads the page’s layout: rows on their wall clock, staged by their wording, and the destination', () => {
    expect(parseTonda(fixture('waybill'), NUMBER)).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: expect.any(String),
      last_status_text: '已签收 Delivered', last_update: null, last_update_local: '2026-11-28T15:42:10',
      expected_delivery: null, destination_country: 'KR',
      events: expect.arrayContaining([
        expect.objectContaining({ local_time: '2026-11-28T15:42:10', description: '已签收 Delivered', stage: 'delivered' }),
        expect.objectContaining({ local_time: '2026-11-23T18:00:00', description: '已收货 Shipment received' }),
      ]),
    });
    expect(parseTonda(fixture('waybill'), NUMBER).events).toHaveLength(5);
  });

  it('reads the other layout the page draws, and turns an oldest-first list around', () => {
    const rows = [{ trackTime: '2026-11-23 18:00', trackDesc: 'Shipment received' }, { trackTime: '2026-11-24 10:12', trackDesc: 'Departed Qingdao' }];
    const result = parseTonda(replyOf({ shipperHawbCode: NUMBER, trackList: rows }), NUMBER);
    expect(result.events!.map((event) => event.local_time)).toEqual(['2026-11-24T10:12:00', '2026-11-23T18:00:00']);
    expect(result).not.toHaveProperty('destination_country');
  });

  it('answers only for the waybill asked', () => {
    expect(() => parseTonda(replyOf({ ...order(), shipperHawbCode: 'TG0000000002' }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseTonda(replyOf({ ...order(), shipperHawbCode: 'TG0000000002' }, order()), NUMBER)).toMatchObject({ current_stage: 'delivered' });
  });

  it('lists a waybill without rows as having no history', () => {
    expect(() => parseTonda(replyOf({ ...order(), items: [] }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
  });

  it('refuses a changed reply', () => {
    for (const reply of [null, {}, { success: true, status: 200, data: {} }, replyOf({ ...order(), items: {} }), replyOf({ ...order(), items: [1] }),
      replyOf({ ...order(), items: [{ trackTime: '28/11/2026 15:42', trackContent: 'Delivered' }] }),
      replyOf({ ...order(), items: [{ trackTime: '2026-02-30 15:42', trackContent: 'Delivered' }] })]) {
      expect(() => parseTonda(reply, NUMBER), JSON.stringify(reply)?.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});
