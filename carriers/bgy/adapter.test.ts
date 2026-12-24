import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, BGY_TRACKING, BgyTracker } from './adapter.js';
import { bgyText, normalizeBgyNumber, parseBgy } from './parser.js';
import { bgyStage, statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = numbers.records[0]!.number;
const UNKNOWN = 'KJT9999999999917';
type Name = 'info-received' | 'not-found';
const page = (name: Name) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });
const cells = (values: readonly string[], cls: string) => `<ul>${values.map((value) => `<li class='${cls} abc'>${value}</li>`).join('')}</ul>`;
const summary = (values: readonly string[], product = '美国专线') =>
  `<div class='menu_track'> ${cells([`运单号【${product}】`, '转单号', '目的地', '当地时间', '最新状态', '收件人'], 'div_li1')}${cells(values, 'div_li1')}</div>`;
const history = (rows: readonly (readonly string[])[]) =>
  `<div style=''><div class='men_li'> ${cells(['日期', '位置', '追踪记录'], 'tabli1')}${rows.map((row) => cells(row, 'tabli1')).join('')}</div></div>`;
const tracks = (inner: string) => `<html><body><div id="tracks"><div class='div_canta'><div class='div_con'>${inner}</div></div></div>
  <script type="text/javascript" src="js/jq.js"></script></body></html>`;
const SUMMARY = ['SYNTHETIC-REF-1', 'LZ000000017CN', 'US', '2024-02-09 14:05:00', 'Delivered, In/At Mailbox', 'J*** D**'];

describe('BGY tracking lookup', () => {
  it('posts the whole number as the page\'s form does, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(page('info-received')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new BgyTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(` ${NUMBER.slice(0, 3)}-${NUMBER.slice(3)} `.toLowerCase(), { budgetMs: 5000 });
    expect(result.events).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(BGY_TRACKING);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ documentCode: NUMBER, btnSubmit: '查询/TRACK' });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'bgy', step: 'direct', outcome: 'ok' }));
  });

  it('reads the sample on its wall clock, with its line, destination and onward number, without the reference', () => {
    const result = parseBgy(page('info-received'), NUMBER);
    expect(result).toEqual({ status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map',
      last_status_text: 'Shipmentinformation received', last_update: null, last_update_local: '2024-01-29T11:43:56',
      expected_delivery: null, service_name: '美国专线1120P', destination_country: 'US', delivery_tracking_number: 'AS838847577CN',
      events: [{ local_time: '2024-01-29T11:43:56', description: 'Shipmentinformation received', stage: 'registered', stage_source: 'carrier_map' }] });
    expect(JSON.stringify(result)).not.toContain('XRF');
  });

  it('reads a longer history newest first with its places, and the recipient', () => {
    const result = parseBgy(tracks(summary(SUMMARY) + history([
      ['2024-02-09 14:05:00', 'SPRINGFIELD, IL 62701', 'Delivered, In/At Mailbox'],
      ['2024-02-09 08:10:00', 'SPRINGFIELD, IL 62701', 'Out for Delivery'],
      ['2024-02-05 22:41:00', 'CHICAGO IL NETWORK DISTRIBUTION CENTER', 'Arrived at USPS Regional Facility'],
      ['2024-01-29 11:43:56', '', 'Shipmentinformation received'],
    ])), NUMBER);
    expect(result.events!.map((event) => [event.local_time, event.location, event.stage])).toEqual([
      ['2024-02-09T14:05:00', 'SPRINGFIELD, IL 62701', 'delivered'],
      ['2024-02-09T08:10:00', 'SPRINGFIELD, IL 62701', 'out_for_delivery'],
      ['2024-02-05T22:41:00', 'CHICAGO IL NETWORK DISTRIBUTION CENTER', 'in_transit'],
      ['2024-01-29T11:43:56', undefined, 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', service_name: '美国专线', delivery_tracking_number: 'LZ000000017CN', receiver_name: 'J*** D**' });
    expect(viewerText(result)).not.toContain('J***');
  });

  it('puts the summary\'s latest status first on equal clocks, else follows the page\'s order', () => {
    const rows = [['2024-02-09 14:05:00', '', 'Out for Delivery'], ['2024-02-09 14:05:00', '', 'Delivered, In/At Mailbox']];
    expect(parseBgy(tracks(summary(SUMMARY) + history(rows)), NUMBER).events!.map((event) => event.description))
      .toEqual(['Delivered, In/At Mailbox', 'Out for Delivery']);
    const ascending = [['2024-02-08 10:00:00', '', 'Accepted at USPS Origin Facility'], ...rows.map((row) => [...row.slice(0, 2), `${row[2]} today`])];
    expect(parseBgy(tracks(summary(SUMMARY) + history(ascending)), NUMBER).events!.map((event) => event.description))
      .toEqual(['Delivered, In/At Mailbox today', 'Out for Delivery today', 'Accepted at USPS Origin Facility']);
  });

  it('drops a text from its first personal label on, and a text that still names a phone', () => {
    expect(bgyText('快件已签收 签收人：示例')).toBe('快件已签收');
    expect(bgyText('派送中 13800000000')).toBe('');
    expect(bgyText('Arrived at USPS Regional Facility')).toBe('Arrived at USPS Regional Facility');
  });

  it('reads the page\'s unknown-waybill answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseBgy(page('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseBgy(page('not-found'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseBgy(tracks(summary(SUMMARY) + history([])), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseBgy(tracks(summary(SUMMARY) + summary(SUMMARY) + history([])), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseBgy('<html><title>泉州跨进通</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBgy(tracks("<div class='div_con'>请输入运单号。</div>"), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBgy(tracks(summary(SUMMARY)), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBgy(tracks(summary(SUMMARY.slice(1)) + history([])), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBgy(tracks(summary(SUMMARY) + history([['2024-02-09 14:05', '', 'Delivered']])), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBgy(tracks(summary(SUMMARY) + history([['2024-02-30 14:05:00', '', 'Delivered']])), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBgy(tracks(summary(SUMMARY) + history([['2024-02-09 14:05:00', 'Delivered']])), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new BgyTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(page('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(page('not-found'), { status: 500 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'http://www.bgygyl.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>Just a moment...</title><script>_cf_chl_opt={}</script></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts letters and digits only, one number, without a request', async () => {
    expect(normalizeBgyNumber(NUMBER.toLowerCase())).toBe(NUMBER);
    for (const number of ['KJT00', 'BGYBGY', `KJT${'0'.repeat(30)}`, `${NUMBER},${UNKNOWN}`, '']) {
      expect(() => normalizeBgyNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new BgyTracker({ fetcher }).fetch(`${NUMBER}&btnSubmit=1`)).rejects.toMatchObject({ kind: 'invalid_input' });
    const controller = new AbortController();
    controller.abort();
    await expect(new BgyTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'bgy', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('offers BGY for no number shape', () => {
    for (const record of numbers.records) expect(detectCarrierMatch(record.number).candidates).not.toContain('bgy');
  });

  it('maps each status in statuses.json, else by the shared wording rules', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    expect(statusMap.stage(null, 'a new status')).toBeUndefined();
    expect(bgyStage('Delivered, In/At Mailbox')).toMatchObject({ stage: 'delivered' });
    expect(bgyStage('新的状态')).toBeNull();
  });
});
