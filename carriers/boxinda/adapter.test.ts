import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, BOXINDA_TRACKING, BoxindaTracker } from './adapter.js';
import { boxindaText, normalizeBoxindaNumber, parseBoxinda } from './parser.js';
import { boxindaStage, statusMap } from './status.js';
import numbers from './numbers.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = numbers.records[0]!.number;
const UNKNOWN = NUMBER.slice(0, -1);
const READ_AT = Date.parse('2026-11-29T12:00:00Z');
type Name = 'delivered' | 'not-found';
const page = (name: Name) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });
const list = (rows: string, number = NUMBER) => `<input name="ano" type="text" class="input-xlarge search-query" value="${number}">
  <ul class="tms_progress" style="">${rows}</ul>`;
const beijing = (local: string, label: string) => ({ time: `${local}+08:00`, time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier',
  local_time: local, provider_code: label });

describe('Boxinda Logistics tracking lookup', () => {
  it('posts the whole number as the page\'s form does, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(page('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new BoxindaTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(` ${NUMBER.slice(0, 5)}-${NUMBER.slice(5)} `.toLowerCase(), { budgetMs: 5000 });
    expect(result.events).toHaveLength(6);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(BOXINDA_TRACKING);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(String(init!.body)).toBe(`ano=${NUMBER}&img=`);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'boxinda', step: 'direct', outcome: 'ok' }));
  });

  it('reads the sample newest first on Beijing\'s clock, the address, driver, mobile and signing code out of its words', () => {
    const result = parseBoxinda(page('delivered'), NUMBER, READ_AT);
    expect(result).toEqual({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '【用户签收】', last_update: '2025-02-19T08:42:09+08:00', last_update_local: '2025-02-19T08:42:09', expected_delivery: null,
      receiver_address: '示例区 示例小区', courier_name: '张三', courier_phone: '15200000000', events: [
        { ...beijing('2025-02-19T08:42:09', '用户签收'), description: '【用户签收】', stage: 'delivered', stage_source: 'carrier_map' },
        { ...beijing('2025-02-18T19:37:39', '上车扫描'), description: '【上车扫描】', stage: 'out_for_delivery', stage_source: 'carrier_map' },
        { ...beijing('2025-02-18T19:36:52', '拣货完成'), description: '【拣货完成】拣货完成，等待装车', stage: 'accepted', stage_source: 'carrier_map' },
        { ...beijing('2025-02-18T18:21:41', '准备出库'), description: '【准备出库】进入博达信诚正品货位仓库，准备出库', stage: 'accepted', stage_source: 'carrier_map' },
        { ...beijing('2025-02-18T11:34:06', '订单确认'), description: '【订单确认】订单确认，进入调度系统', stage: 'registered', stage_source: 'carrier_map' },
        { ...beijing('2024-10-29T18:17:48', '订单意向'), description: '【订单意向】', stage: 'registered', stage_source: 'carrier_map' },
      ] });
    const text = viewerText(result);
    for (const personal of ['示例', '张三', '15200000000', '****', '配送地址', '送货人', '确认码']) expect(text).not.toContain(personal);
  });

  it('names the driver of the round the order is on, not of one before it', () => {
    const load = (day: string, driver: string) => `<li>【上车扫描】2025-02-${day} 09:00:00 送货人：示例--示例 ${driver} 15200000000</li>`;
    const back = '<li>【拣货完成】2025-02-18 19:00:00 拣货完成，等待装车</li>';
    const read = (rows: string) => parseBoxinda(list(rows), NUMBER, READ_AT);
    expect(read(load('18', '张三'))).toMatchObject({ courier_name: '张三', courier_phone: '15200000000' });
    expect(read(load('18', '张三') + back)).not.toHaveProperty('courier_name');
    expect(read(load('18', '张三') + back)).not.toHaveProperty('courier_phone');
    expect(read(load('18', '张三') + back + load('19', '李四'))).toMatchObject({ courier_name: '李四' });
  });

  it('drops a text from its first personal label on, and a text that still names a phone', () => {
    expect(boxindaText('已到站 收货人：示例 电话：15200000000')).toBe('已到站');
    expect(boxindaText('请联系 15200000000')).toBe('');
    expect(boxindaText('拣货完成，等待装车')).toBe('拣货完成，等待装车');
  });

  it('keeps a clock ahead of the reading as a wall clock alone, and the later row first on a tie', () => {
    const result = parseBoxinda(list(`<li>【订单确认】2026-11-29 10:00:00 订单确认</li><li>【准备出库】2026-11-29 10:00:00 准备出库</li>
      <li>【新状态】2026-11-30 09:00:00 已签收</li>`), NUMBER, READ_AT);
    expect(result.events!.map((event) => event.provider_code)).toEqual(['新状态', '准备出库', '订单确认']);
    expect(result.events![0]).not.toHaveProperty('time');
    expect(result.events![0]).toMatchObject({ stage: 'delivered', stage_source: 'wording:language' });
    expect(result.last_update).toBeNull();
  });

  it('reads the page\'s unknown-order answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseBoxinda(page('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseBoxinda(page('not-found'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseBoxinda(page('delivered'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseBoxinda('<html><title>博信达物流跟踪</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBoxinda(list(''), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseBoxinda(list('<li>【订单确认】2025-02-18 11:34 订单确认</li>'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBoxinda(list('<li>【订单确认】2025-02-30 11:34:06 订单确认</li>'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseBoxinda(list('<li>订单确认 2025-02-18 11:34:06</li>'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new BoxindaTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(page('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(page('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'https://b.lqserver.com:8089/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>Just a moment...</title><script>_cf_chl_opt={}</script></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts letters and digits only, one number, without a request', async () => {
    expect(normalizeBoxindaNumber(NUMBER.toLowerCase())).toBe(NUMBER);
    for (const number of ['A2024', 'BOXINDA', `A${'2'.repeat(30)}`, `${NUMBER},${UNKNOWN}`, '']) {
      expect(() => normalizeBoxindaNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new BoxindaTracker({ fetcher }).fetch(`${NUMBER}&img=1`)).rejects.toMatchObject({ kind: 'invalid_input' });
    const controller = new AbortController();
    controller.abort();
    await expect(new BoxindaTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'boxinda', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('offers Boxinda for no number shape', () => {
    for (const record of numbers.records) expect(detectCarrierMatch(record.number).candidates).not.toContain('boxinda');
  });

  it('maps each label in statuses.json, else the row\'s text by the shared wording rules', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(entry.code, entry.wording), entry.code).toBe(entry.stage);
    expect(statusMap.stage('新状态', '新状态')).toBeUndefined();
    expect(statusMap.stage(null, '用户签收')).toBeUndefined();
    expect(boxindaStage('新状态', '【新状态】已签收')).toMatchObject({ stage: 'delivered' });
    expect(boxindaStage('新状态', '【新状态】')).toBeNull();
  });
});
