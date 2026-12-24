import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, CHANGWOO_TRACKING, ChangwooTracker } from './adapter.js';
import { changwooText, normalizeChangwooNumber, parseChangwoo } from './parser.js';
import { changwooStage, statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = numbers.records[0]!.number;
const UNKNOWN = 'CW999999917';
const TOKEN = 'CfDJ8Synthetic_Token-0123456789abcdefghijklmnop';
const COOKIE = '.AspNetCore.Antiforgery.jpYtWzLO7BU=CfDJ8SyntheticCookie';
type Name = 'delivered' | 'not-found';
type Row = { reg_dt: string; ARRIVE_TYPE: number | string; detail: string };
type Reply = { checkresult: string; message: string | null; maxat?: number; para1?: Row[] };
const text = (name: Name) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (name: Name) => JSON.parse(text(name)) as Reply;
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, ...init });
const pageHtml = `<html><head><title>快件追踪 - CWA</title></head><body><script>var RequestVerificationToken = "${TOKEN}";</script>
  <form id="myform"><input name="__RequestVerificationToken" type="hidden" value="${TOKEN}" /></form></body></html>`;
const page = (body = pageHtml, init: ResponseInit = {}) => {
  const headers = new Headers({ 'content-type': 'text/html; charset=utf-8' });
  headers.append('set-cookie', '.ASPXANONYMOUS=synthetic; path=/');
  headers.append('set-cookie', `${COOKIE}; path=/; samesite=strict; httponly`);
  return new Response(body, { status: 200, headers, ...init });
};
const withRows = (change: (rows: Row[]) => Row[]): Reply => {
  const payload = json('delivered');
  return { ...payload, para1: change(payload.para1!) };
};
/** A tracker whose page answers with a session and whose form answers `body`. */
const lookup = (body: string, init?: ResponseInit, opening: () => Response = () => page()) => new ChangwooTracker({
  fetcher: vi.fn<typeof fetch>(async (_url, request) => (request?.method === 'POST' ? response(body, init) : opening())),
}).fetch(UNKNOWN, { budgetMs: 5000 });

describe('Changwoo Air tracking lookup', () => {
  it('opens the page\'s session, then posts the whole waybill with its token through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>(async (_url, request) => (request?.method === 'POST' ? response(text('delivered')) : page()));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new ChangwooTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(` ${NUMBER.slice(0, 4)}-${NUMBER.slice(4)} `.toLowerCase(), { budgetMs: 5000 });
    expect(result.events).toHaveLength(7);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [pageUrl, pageInit] = fetcher.mock.calls[0]!;
    expect(String(pageUrl)).toBe(CHANGWOO_TRACKING);
    expect(pageInit).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    const [url, init] = fetcher.mock.calls[1]!;
    expect(String(url)).toBe(CHANGWOO_TRACKING);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      Cookie: COOKIE, RequestVerificationToken: TOKEN, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Referer: `${CHANGWOO_TRACKING}?BL_NO=${NUMBER}` } });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ BL_NO: NUMBER, __RequestVerificationToken: TOKEN });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'changwooair', step: 'direct', outcome: 'ok' }));
  });

  it('reads the sample newest first on its wall clock, staged by its codes', () => {
    const result = parseChangwoo(json('delivered'), NUMBER);
    expect(result).toEqual({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '韩国 首尔市 派送完毕', last_update: null, last_update_local: '2019-02-22T17:30:04', expected_delivery: null,
      courier_phone: '010-0000-0000', events: expect.any(Array) });
    expect(result.events!.map((event) => [event.local_time, event.provider_code, event.description, event.stage])).toEqual([
      ['2019-02-22T17:30:04', '60', '韩国 首尔市 派送完毕', 'delivered'],
      ['2019-02-22T17:29:27', '50', '韩国 首尔市 已到达 准备派送中', 'in_transit'],
      ['2019-02-22T09:00:33', '30', '已清关完毕', 'in_transit'],
      ['2019-02-22T07:50:30', '27', '货物已到达韩国仁川机场', 'in_transit'],
      ['2019-02-21T20:50:35', '23', '货物往目的地机场运输中', 'in_transit'],
      ['2019-02-21T20:50:14', '20', '深圳已入仓', 'in_transit'],
      ['2019-02-21T20:48:27', '10', '深圳已取件', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
    expect(viewerText(result)).not.toMatch(/派送员|예시배송|010-/);
    expect(JSON.stringify(result)).not.toMatch(/派送员|예시배송/);
  });

  it('reads the mobile of the courier alone, never another number', () => {
    const phone = (detail: string) => parseChangwoo({ checkresult: 'ok', message: null, para1: [{ reg_dt: '2019-02-22 10:00:00', ARRIVE_TYPE: 60, detail }] }, NUMBER).courier_phone;
    expect(phone('韩国 首尔市 派送完毕\n派送员: 예시배송 010-0000-0001')).toBe('010-0000-0001');
    for (const line of ['收件人: 예시 010-0000-0001', '电话 02-000-0001', '派送员: 예시배송', '派送员: 예시배송 010-0000-000123']) {
      expect(phone(`韩国 首尔市 派送完毕\n${line}`), line).toBeUndefined();
    }
  });

  it('takes the courier\'s line and mobile out of a row and keeps the place', () => {
    expect(changwooText('韩国 首尔市 派送完毕\n派送员: 예시배송 010-0000-0000')).toBe('韩国 首尔市 派送完毕');
    expect(changwooText('韩国 首尔市 已到达<br>准备派送中')).toBe('韩国 首尔市 已到达 准备派送中');
    expect(changwooText('배송기사 010-0000-0000')).toBe('');
  });

  it('reads a code the map does not know by the shared wording rules, and an empty row not at all', () => {
    const result = parseChangwoo(withRows((rows) => [{ reg_dt: '2019-02-23 10:00:00', ARRIVE_TYPE: 99, detail: '已签收' },
      { reg_dt: '2019-02-23 09:00:00', ARRIVE_TYPE: '98', detail: '派送员: 예시배송 010-0000-0000' }, ...rows]), NUMBER);
    expect(result.events![0]).toMatchObject({ provider_code: '99', description: '已签收', stage: 'delivered' });
    expect(result.events).toHaveLength(8);
    // A new row no rule knows leaves the status open, so its wording shows as a gap.
    const open = parseChangwoo(withRows((rows) => [{ reg_dt: '2019-02-23 10:00:00', ARRIVE_TYPE: 99, detail: '新的状态' }, ...rows]), NUMBER);
    expect(open).toMatchObject({ status: 'unknown', last_status_text: '新的状态' });
    expect(open).not.toHaveProperty('current_stage');
  });

  it('reads the tracker\'s unknown-waybill answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseChangwoo(json('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseChangwoo({ checkresult: 'no', message: '系统繁忙' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseChangwoo({ checkresult: 'error', message: 'no data' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseChangwoo({ message: 'no data' }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseChangwoo({ checkresult: 'ok', message: null }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseChangwoo({ checkresult: 'ok', message: null, para1: [] }, UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseChangwoo(withRows((rows) => [{ ...rows[0]!, reg_dt: '2019-02-22 17:30' }]), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseChangwoo(withRows((rows) => [{ ...rows[0]!, ARRIVE_TYPE: 'x' }]), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    await expect(lookup(text('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup('', { status: 400 })).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(text('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(text('not-found'), { status: 500 })).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup('', { status: 302, headers: { Location: 'http://www.changwooair.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>', { headers: { 'content-type': 'text/html' } })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<!DOCTYPE html><html><title>快件追踪 - CWA</title></html>', { headers: { 'content-type': 'text/html' } })).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(lookup(text('not-found'), {}, () => page('<html><title>快件追踪 - CWA</title></html>'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(text('not-found'), {}, () => new Response(pageHtml, { status: 200 }))).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(text('not-found'), {}, () => page('<html><title>Just a moment...</title></html>', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('accepts 10 to 15 letters and digits, one waybill, without a request', async () => {
    expect(normalizeChangwooNumber(NUMBER.toLowerCase())).toBe(NUMBER);
    for (const number of ['CW2102486', 'CHANGWOOAIR', `CW${'2'.repeat(14)}`, `${NUMBER},${UNKNOWN}`, '']) {
      expect(() => normalizeChangwooNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new ChangwooTracker({ fetcher }).fetch('CW21024&x=1')).rejects.toMatchObject({ kind: 'invalid_input' });
    const controller = new AbortController();
    controller.abort();
    await expect(new ChangwooTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'changwooair', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('offers Changwoo Air for no number shape', () => {
    for (const record of numbers.records) expect(detectCarrierMatch(record.number).candidates).not.toContain('changwooair');
  });

  it('maps each code in statuses.json, else the row\'s text by the shared wording rules', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(entry.code, entry.wording), entry.code).toBe(entry.stage);
    expect(statusMap.stage('99', '新的状态')).toBeUndefined();
    expect(statusMap.stage(null, '韩国 首尔市 派送完毕')).toBeUndefined();
    expect(changwooStage('99', '已签收')).toMatchObject({ stage: 'delivered' });
    expect(changwooStage('99', '新的状态')).toBeNull();
  });
});
