import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, qiantongLookupUrl } from './adapter.js';
import { normalizeQiantongNumber, parseQiantong } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The synthetic waybill follows the tracking page's layout; no Qiantong number is public.
const NUMBER = 'QT0000000001';

type Waybill = Record<string, unknown> & { hkunitedflyExpressDetailTableList: Record<string, unknown>[] };
type Reply = { body: Waybill[] } & Record<string, unknown>;
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const waybill = () => fixture('waybill').body[0]!;
const replyOf = (...body: Record<string, unknown>[]) => ({ body, code: 200, message: '成功', enMsg: 'success' });
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { ...init, headers: { 'Content-Type': 'application/json' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Qiantong Logistics numbers', () => {
  it('takes letters, digits and hyphens', () => {
    expect(normalizeQiantongNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['', 'QT01', 'ABCDEFGH', 'QT00000!1', 'X'.repeat(41) + '1']) {
      expect(() => normalizeQiantongNumber(other), other).toThrow('5 to 40 letters, digits and hyphens');
    }
  });
});

describe('Qiantong Logistics tracking adapter', () => {
  it('asks the page’s lookup with the number in trackingNumber', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('waybill')));
    await expect(carrier(fetcher).track({ number: NUMBER.toLowerCase() })).resolves.toMatchObject({ current_stage: 'out_for_delivery' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(qiantongLookupUrl(NUMBER));
    expect(String(url)).toBe(`https://chintongex.com/api/mer/goodsInfo/trackingNumber?trackingNumber=${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(carrier(fetcher)).toMatchObject({ id: 'qiantong-hk', recordsSteps: true, steps: ['direct', 'retry'] });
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
    expect(await answer(() => new Response('<html>502 Bad Gateway</html>', { status: 502 }))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: '/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => new Response('<!doctype html><div id="app"></div>', { headers: { 'Content-Type': 'text/html' } }))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => json({ body: null, code: 500, message: '系统繁忙' }))).toMatchObject({ kind: 'indeterminate' });
  });
});

describe('Qiantong Logistics replies', () => {
  it('reads the page’s layout: the legend’s status, rows on their wall clock with their place', () => {
    const result = parseQiantong(fixture('waybill'), NUMBER);
    expect(result).toMatchObject({
      status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map', provider_code: '5',
      last_status_text: '派件', last_update: null, last_update_local: '2026-11-28T09:15:00', expected_delivery: null, destination_country: 'CN',
    });
    expect(result.events).toEqual([
      expect.objectContaining({ local_time: '2026-11-28T09:15:00', description: '快件派送中', location: '深圳' }),
      expect.objectContaining({ local_time: '2026-11-27T18:40:00', description: '海关已放行', location: '深圳' }),
      expect.objectContaining({ local_time: '2026-11-26T11:05:00', description: '已收件', location: '香港' }),
    ]);
  });

  it('turns an oldest-first list around, and stages by the rows when the code is unknown', () => {
    const rows = [...waybill().hkunitedflyExpressDetailTableList].reverse();
    expect(parseQiantong(replyOf({ ...waybill(), hkunitedflyExpressDetailTableList: rows }), NUMBER).events![0]).toMatchObject({ local_time: '2026-11-28T09:15:00' });
    const unknown = parseQiantong(replyOf({ ...waybill(), status: 9 }), NUMBER);
    expect(unknown).toMatchObject({ provider_code: '9', last_status_text: '快件派送中' });
    expect(unknown.current_stage).toBe(unknown.events!.find((event) => event.stage)?.stage);
  });

  it('answers a booked waybill without rows by its code alone', () => {
    expect(parseQiantong(replyOf({ ...waybill(), status: 8, hkunitedflyExpressDetailTableList: [] }), NUMBER))
      .toMatchObject({ current_stage: 'registered', summary_only: true, events: [] });
    expect(() => parseQiantong(replyOf({ ...waybill(), status: null, hkunitedflyExpressDetailTableList: [] }), NUMBER)).toThrow('without a status or rows');
  });

  it('answers only for the waybill asked', () => {
    expect(() => parseQiantong(replyOf({ ...waybill(), orderNumber: 'QT0000000002' }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseQiantong(replyOf({ ...waybill(), orderNumber: 'QT0000000002' }, waybill()), NUMBER)).toMatchObject({ provider_code: '5' });
  });

  it('refuses a changed reply', () => {
    for (const reply of [null, {}, { code: 200, body: {} }, replyOf({ ...waybill(), hkunitedflyExpressDetailTableList: {} }),
      replyOf({ ...waybill(), status: 'signed' }), replyOf({ ...waybill(), hkunitedflyExpressDetailTableList: [{ statusTime: '28/11/2026 09:15', statusInfo: 'x' }] })]) {
      expect(() => parseQiantong(reply, NUMBER), JSON.stringify(reply)?.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});

describe('Qiantong Logistics statuses', () => {
  it('maps each code of the page’s legend', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(entry.code, entry.wording), entry.code).toBe(entry.stage);
      expect(statusMapAnswer({ carrier: 'qiantong-hk', providerCode: entry.code, description: entry.wording })).toMatchObject({ stage: entry.stage });
    }
    expect(statusMap.stage('9', 'anything')).toBeUndefined();
  });
});
