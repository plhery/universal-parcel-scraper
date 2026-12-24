import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, TENANT } from './adapter.js';
import { intelinkBody, IntelinkTracker, normalizeIntelinkNumber, parseIntelink } from './intelink.js';
import { INTELINK_RELEASE_UNDONE, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// Made-up numbers: the synthetic order's tracking, waybill and reference numbers, and one the platform answers as unknown.
const NUMBER = 'CHA2612000017';
const WAYBILL = '9400100000000000000017';
const REFERENCE = 'REF2612000017';
const UNKNOWN = 'TEST0000000001';
type Name = 'found' | 'not-found';
const raw = (name: Name) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
type Row = Record<string, unknown>;
interface Reply { code: unknown; msg?: unknown; data: (Row & { podList?: Row[] })[] }
const fixture = (name: Name) => JSON.parse(raw(name)) as Reply;
const changed = (change: (reply: Reply) => void) => { const reply = fixture('found'); change(reply); return reply; };
const parse = (payload: unknown, number: string) => parseIntelink(payload, number, TENANT);
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json;charset=UTF-8' }, ...init });

describe('CHIAO’s couriers', () => {
  it('names the courier and the signer a row names', () => {
    const row = (podDatetime: number, podStatusCode: string, podStatusRemark: string) => ({ podDatetime, podStatusCode, podStatusRemark, podStatName: '' });
    const result = parse(changed((reply) => { reply.data[0]!.podList = [row(1791017100000, 'OK', '快件已签收，签收人：张三'),
      row(1791003400000, 'OD', '快件正在派送中，派送员：李四，电话：13800000000')]; }), NUMBER);
    expect(result).toMatchObject({ signed_by: '张三', courier_name: '李四', courier_phone: '13800000000' });
    expect(viewerText(result)).not.toMatch(/张三|李四|13800000000/);
  });
});

describe('CHIAO numbers', () => {
  it('takes the company’s names and claims no shape', () => {
    for (const name of ['CHIAO', '驰澳国际供应链', '驰澳国际', 'CHIAO International Supply Chain']) expect(carrierIdFromName(name), name).toBe('chiao-international');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('chiao-international');
  });
});

describe('CHIAO tracking lookup', () => {
  it('posts the whole number to the platform under CHIAO’s company, as its box does, without a session', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('found')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new IntelinkTracker(TENANT, { fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' cha 2612000017 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://chiao.intelink.net.cn/ord/order/guest/pod');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), body: intelinkBody(TENANT, NUMBER),
      headers: { 'User-Agent': 'SyntheticHost/1.0', 'Content-Type': 'application/json' } });
    expect(JSON.parse(intelinkBody(TENANT, NUMBER))).toEqual({ company: 10487, language: 'zh-CN', trackNoList: [NUMBER] });
    const headers = Object.keys((init as RequestInit).headers as Record<string, string>).map((key) => key.toLowerCase());
    expect(headers).not.toContain('cookie');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'chiao-international', step: 'direct', outcome: 'ok' }));
  });

  it('reads the order’s rows as instants, newest first, staged by the company’s status codes', () => {
    const result = parse(fixture('found'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered, front door', last_update: '2026-10-03T08:45:00Z', expected_delivery: null, destination_country: 'US' });
    expect(result.events!.map(({ time, provider_code: code, stage, location }) => [time, code, stage, location])).toEqual([
      ['2026-10-03T08:45:00Z', 'OK', 'delivered', 'Los Angeles'],
      ['2026-10-02T01:10:00Z', 'OD', 'out_for_delivery', 'Los Angeles'],
      ['2026-09-20T06:30:00Z', 'OF', 'in_transit', 'Los Angeles'],
      ['2026-09-15T14:00:00Z', 'OC', 'in_transit', '香港'],
      ['2026-09-12T00:00:00Z', 'PU', 'accepted', '深圳'],
    ]);
    expect(result.events!.every((event) => event.stage_source === 'carrier_map' && !event.local_time)).toBe(true);
    const worded = parse(changed((reply) => { for (const row of reply.data[0]!.podList!) delete row.podStatusCode; }), NUMBER);
    expect(worded).toMatchObject({ current_stage: 'delivered', current_stage_source: 'wording:language' });
    const recordOnly = parse(changed((reply) => { reply.data[0]!.podList = [{ podDatetime: 1791017100000, podStatusRemark: '已处理' }]; }), NUMBER);
    expect(recordOnly).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: '已处理' });
    const undone = parse(changed((reply) => { reply.data[0]!.lastPodStatusCode = 'JSC'; reply.data[0]!.podList = [{ podDatetime: 1791017100000, podStatusCode: 'JSC', podStatusRemark: '取消出货放行' }]; }), NUMBER);
    expect(undone).toMatchObject({ status: 'unknown' });
    expect(undone).not.toHaveProperty('current_stage');
  });

  it('reads a parcel sent back as on its way back until RT says the shipper has it', () => {
    const back = parse(changed((reply) => {
      reply.data[0]!.podList!.find((row) => row.podStatusCode === 'OD')!.podStatusCode = 'EOT';
      Object.assign(reply.data[0]!.podList!.find((row) => row.podStatusCode === 'OK')!, { podStatusCode: 'RT', podStatusRemark: '退返客户' });
    }), NUMBER);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(back.events!.slice(0, 3).map((event) => [event.provider_code, event.stage, event.return_state])).toEqual([
      ['RT', 'returned', undefined], ['EOT', 'exception', 'under_way'], ['OF', 'in_transit', undefined]]);
  });

  it('reads only the one record whose tracking, waybill or reference number is the whole number asked', () => {
    for (const number of [WAYBILL, REFERENCE]) expect(parse(fixture('found'), number), number).toMatchObject({ current_stage: 'delivered' });
    expect(() => parse(fixture('found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse(fixture('found'), 'CHA261200001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse(changed((reply) => { reply.data.push(reply.data[0]!); }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const other = changed((reply) => { reply.data.push({ ...reply.data[0]!, trackNo: 'CHA2612000025', jobno: 'CHA2612000025', refno: '', referenceno: '' }); });
    expect(parse(other, NUMBER)).toMatchObject({ current_stage: 'delivered' });
  });

  it('reads only the platform’s bare no-order answer as not found, anything else as a failure', async () => {
    expect(() => parse(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parse({ code: '0', data: [{ trackNo: NUMBER, msg: '系统繁忙' }] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse({ code: '500', msg: '系统异常' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse(null, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse({ code: '0', data: null }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(changed((reply) => { reply.data[0]!.podList = []; }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parse(changed((reply) => { reply.data[0]!.podList![0]!.podDatetime = 'soon'; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parse(changed((reply) => { reply.data[0]!.podList = {} as never; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new IntelinkTracker(TENANT, { fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(raw('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(raw('not-found'), { status: 302, headers: { location: '/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>404</title></html>', { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>安全验证</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('retries only a request that fails to reach the platform', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(response(raw('found')));
    await expect(new IntelinkTracker(TENANT, { fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const missing = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(new IntelinkTracker(TENANT, { fetcher: missing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(missing).toHaveBeenCalledOnce();
  });

  it('refuses what is no tracking number without a request', async () => {
    expect(normalizeIntelinkNumber('cha 2612 000017', 'CHIAO')).toBe(NUMBER);
    for (const number of ['1', 'CHA', 'ABCDEF', `${NUMBER},${UNKNOWN}`, 'https://example.invalid/x', '9'.repeat(41)]) {
      expect(() => normalizeIntelinkNumber(number, 'CHIAO'), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new IntelinkTracker(TENANT, { fetcher }).fetch('1')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'chiao-international', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('recognizes by the same lookup, and stages each code of the company’s list but the withdrawn release', async () => {
    const known = vi.fn<typeof fetch>().mockResolvedValue(response(raw('found')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    for (const entry of statuses.entries) expect(statusMap.stage(entry.code, ''), entry.code).toBe(entry.stage);
    expect(statusMap.stage('ok', '')).toBe('delivered');
    expect(statusMap.stage(INTELINK_RELEASE_UNDONE.code, '')).toBeUndefined();
    expect(statusMap.stage(null, 'delivered')).toBeUndefined();
    expect(statusMap.gaps).toEqual([INTELINK_RELEASE_UNDONE]);
  });
});
