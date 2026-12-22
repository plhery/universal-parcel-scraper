import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { itdidaLookupUrl } from '../whwdt/itdida.js';
import { adapter, HualihangTracker } from './adapter.js';
import { normalizeHualihangNumber, parseHualihang, HUALIHANG_HOST } from './parser.js';
import { statusMap, hualihangStage } from './status.js';

// Made-up numbers: no Hualihang number is public.
const NUMBER = 'HL0000000001';
const UNKNOWN = 'HL0000000009';
const ONWARD = '9200000000000000000001';
const fixture = (name: 'delivered' | 'not-found') => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const changed = (change: (reply: ReturnType<typeof fixture>) => void) => { const reply = fixture('delivered'); change(reply); return reply; };
const response = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { status: 200, headers: { 'content-type': 'application/json;charset=UTF-8' }, ...init });

describe('HUALIHANG ITDIDA tenant', () => {
  it('asks the hualihang tenant for the whole number through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(fixture('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new HualihangTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' hl00-0000-0001 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://hlh.itdida.com/itdida-api/queryTracks?no=${NUMBER}`);
    expect(String(url)).toBe(itdidaLookupUrl(HUALIHANG_HOST, NUMBER));
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'hualihang', step: 'direct', outcome: 'ok' }));
  });

  it('reads the platform\'s layout on wall clocks, with the destination and the onward number', () => {
    const result = parseHualihang(fixture('delivered'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Delivered, In/At Mailbox', last_update: null, last_update_local: '2026-03-12T14:05:00', expected_delivery: null,
      destination_country: 'US', delivery_tracking_number: ONWARD });
    expect(result.events!.every((event) => event.local_time && !event.time)).toBe(true);
    // The repeated departure is read once; a place loses its postcode, and a placeholder names none.
    expect(result.events!.map((event) => [event.description, event.location ?? null, event.stage ?? null])).toEqual([
      ['Delivered, In/At Mailbox', 'IRVINE CA', 'delivered'],
      ['Out for Delivery', 'IRVINE CA', 'out_for_delivery'],
      ['Arrived at Post Office', 'IRVINE CA', 'in_transit'],
      ['Departed Shipping Partner Facility, USPS Awaiting Item', 'ONTARIO CA', 'in_transit'],
      ['清关完成', 'Los Angeles USA', 'in_transit'],
      ['航班已抵达', 'Los Angeles USA', 'in_transit'],
      ['航班已起飞', '深圳', 'in_transit'],
      ['离开扫描', '深圳', null],
      ['收货扫描', '深圳', null],
      ['Shipment information received', null, 'registered'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/REF-0000|92618|91761/);
  });

  it('stages a parcel by the newest row the shared rules read', () => {
    const result = parseHualihang(changed((r) => { r.data[0].trackList.splice(0, 4); }), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: '清关完成' });
    const onward = parseHualihang(changed((r) => { r.data[0].detail.zhuanDanHao = NUMBER; }), NUMBER);
    expect(onward.delivery_tracking_number).toBeUndefined();
  });

  it('reads the unknown answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseHualihang(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseHualihang(fixture('not-found'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseHualihang(changed((r) => { r.data[0].no = UNKNOWN; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseHualihang(changed((r) => { r.data[0].errorMsg = '查询过于频繁'; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseHualihang(changed((r) => { r.success = false; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseHualihang(changed((r) => { r.data[0].trackList = []; }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseHualihang(changed((r) => { r.data[0].trackList[0].time = '2026-03-12 24:00:00'; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: unknown, init?: ResponseInit) => new HualihangTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(NUMBER, { budgetMs: 5000 });
    await expect(lookup(fixture('delivered'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'https://hlh.itdida.com/zhanghao/landing.xhtml' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup({ data: 'too busy', statusCode: 503, success: false }, { status: 503 })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(lookup('<html>503 Service Temporarily Unavailable</html>', { status: 503 })).rejects.toMatchObject({ kind: 'maintenance' });
  });

  it('accepts the numbers the lookup takes, without a request for anything else', async () => {
    expect(normalizeHualihangNumber('hl 0000 0000 01')).toBe(NUMBER);
    for (const number of ['HL001', 'ABCDEFGHIJ', `HL${'1'.repeat(40)}`, 'HL0000/000001']) {
      expect(() => normalizeHualihangNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new HualihangTracker({ fetcher }).fetch('HL001')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'hualihang', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('maps no wording of its own and leaves a row the shared rules do not read without a stage', () => {
    expect(hualihangStage('Out for Delivery')).toEqual({ stage: 'out_for_delivery', source: 'wording:language' });
    expect(hualihangStage('收货扫描')).toBeNull();
    expect(statusMap.stage(null, 'delivered')).toBeUndefined();
  });
});
