import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { rtb56Json } from '../yypost/rtb56.js';
import { adapter, LEZHONG_API, LEZHONG_CALLBACK, LezhongTracker, lezhongLookupUrl } from './adapter.js';
import { normalizeLezhongNumber, parseLezhong } from './parser.js';
import { LEZHONG_MAP, lezhongStage } from './status.js';

// Made-up numbers: the synthetic record's waybill, its delivering network's number, and one the tracker answers as unknown.
const NUMBER = 'LZ9900000017';
const ONWARD = 'LZAUP990000017';
const UNKNOWN = 'LZ9900000025';
type Name = 'delivered' | 'not-found';
const raw = (name: Name) => readFileSync(new URL(`./fixtures/${name}.txt`, import.meta.url), 'utf8');
interface Reply { data: { server_hawbcode: unknown; channel_hawbcode: unknown; destination_country: unknown;
  details: { track_occur_date: unknown; track_description_en: unknown; gmt_offset: unknown }[] }[] }
const fixture = (name: Name) => rtb56Json(raw(name), LEZHONG_CALLBACK, 'test') as Reply;
const changed = (change: (reply: Reply) => void) => { const reply = fixture('delivered'); change(reply); return reply; };
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });

describe('Lezhong numbers', () => {
  it('takes the company’s names', () => {
    for (const name of ['Lezhong Logistics', 'LZFBA', '乐众物流', '浙江乐众物流科技有限公司']) {
      expect(carrierIdFromName(name), name).toBe('lezhong');
    }
  });

  it('claims no shape, and reads the number out of a link to its tracking page', () => {
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('lezhong');
    expect(parseTrackingInput(`https://www.lzfba.cn/track.html?c=${NUMBER}`))
      .toMatchObject({ trackingNumber: NUMBER, carrier: 'lezhong' });
  });
});

describe('Lezhong tracking lookup', () => {
  it('asks the tenant’s lookup for the whole number over HTTPS, without a session or a referring page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new LezhongTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' lz-9900 000017 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(lezhongLookupUrl(NUMBER));
    const asked = new URL(String(url));
    expect(`${asked.origin}${asked.pathname}`).toBe(LEZHONG_API);
    expect(asked.protocol).toBe('https:');
    expect(Object.fromEntries(asked.searchParams)).toMatchObject({ callbackparam: LEZHONG_CALLBACK, method: 'track',
      param: JSON.stringify({ sp: '', nums: [NUMBER] }) });
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    const headers = Object.keys((init as RequestInit).headers as Record<string, string>).map((key) => key.toLowerCase());
    expect(headers).not.toContain('referer');
    expect(headers).not.toContain('cookie');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'lezhong', step: 'direct', outcome: 'ok' }));
  });

  it('reads the platform’s layout on the scans’ wall clocks, staged by the shared wording rules', () => {
    const result = parseLezhong(fixture('delivered'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Delivered, signed for by SYNSIGNER', signed_by: 'SYNSIGNER', last_update: null, last_update_local: '2026-06-19T13:08:00',
      expected_delivery: null, destination_country: 'AU', delivery_tracking_number: ONWARD });
    for (const field of ['delivery_carrier', 'canonical_tracking_number']) expect(result).not.toHaveProperty(field);
    const events = result.events!;
    expect(events.map(({ local_time: local, location, description, stage }) => [local, location, description, stage])).toEqual([
      ['2026-06-19T13:08:00', 'SYDNEY NSW, 2000', 'Delivered, signed for by SYNSIGNER', 'delivered'],
      ['2026-06-19T06:47:00', 'SYDNEY NSW, 2000', 'Onboard for delivery', 'out_for_delivery'],
      ['2026-06-18T18:20:00', 'SYDNEY', 'Arrived at delivery facility', 'in_transit'],
      ['2026-06-16T09:35:00', 'SYDNEY', 'Import customs cleared', 'in_transit'],
      ['2026-06-15T02:10:00', 'SYDNEY', 'Arrived at destination airport', 'in_transit'],
      ['2026-06-13T23:55:00', 'SHENZHEN', 'Flight departed', 'in_transit'],
      ['2026-06-12T20:30:00', 'SHENZHEN', '货物已装箱', undefined],
      ['2026-06-12T14:05:00', 'SHENZHEN', 'Shipment received at warehouse', 'accepted'],
      ['2026-06-11T10:40:00', undefined, 'Shipment information received', 'registered'],
    ]);
    // Rows stating China's offset keep their wall clocks too, and codes are not read.
    expect(events.every((event) => event.local_time && !event.time && !event.provider_code)).toBe(true);
    // The merchant's reference is never read.
    expect(JSON.stringify(result)).not.toMatch(/SYNREF0003/);
  });

  it('names who took a delivered parcel', () => {
    expect(parseLezhong(changed((r) => { Object.assign(r.data[0]!, { signatory_name: 'SAMPLE RECIPIENT' }); }), NUMBER))
      .toMatchObject({ current_stage: 'delivered', signed_by: 'SAMPLE RECIPIENT' });
  });

  it('reads only the entry whose waybill is the whole number asked', () => {
    expect(() => parseLezhong(fixture('delivered'), ONWARD)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseLezhong(changed((r) => { r.data[0]!.server_hawbcode = 'LZ9900000033'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseLezhong(changed((r) => { r.data.push(r.data[0]!); }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseLezhong(changed((r) => { r.data[0]!.server_hawbcode = 'lz 9900 0000 17'; }), NUMBER)).toMatchObject({ current_stage: 'delivered' });
  });

  it('gives the delivering network’s number without naming the network, and no stage without a wording the rules read', () => {
    const onward = (channel: unknown) => parseLezhong(changed((reply) => { reply.data[0]!.channel_hawbcode = channel; }), NUMBER);
    for (const channel of ['', null, NUMBER, 'https://example.invalid/x']) {
      expect(onward(channel), String(channel)).not.toHaveProperty('delivery_tracking_number');
    }
    const unread = parseLezhong(changed((reply) => { reply.data[0]!.details = [reply.data[0]!.details[6]!]; }), NUMBER);
    expect(unread).toMatchObject({ status: 'unknown', last_status_text: '货物已装箱' });
    expect(unread).not.toHaveProperty('current_stage');
    expect(parseLezhong(changed((reply) => { reply.data[0]!.destination_country = ''; }), NUMBER)).not.toHaveProperty('destination_country');
  });

  it('reads the unknown answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseLezhong(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseLezhong(null, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseLezhong({ success: 0, enmessage: 'Parameter error' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseLezhong({ success: 0, enmessage: 'Try again later' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseLezhong(changed((r) => { r.data[0]!.details = []; }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseLezhong(changed((r) => { r.data[0]!.details[0]!.track_occur_date = '2026-06-31 13:08:00'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseLezhong(changed((r) => { r.data[0]!.details[0]!.track_description_en = 42; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new LezhongTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(raw('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(raw('not-found'), { status: 302, headers: { location: '/login.aspx' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(raw('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>验证码</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('retries only a request that fails to reach the tracker', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(response(raw('delivered')));
    await expect(new LezhongTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const missing = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(new LezhongTracker({ fetcher: missing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(missing).toHaveBeenCalledOnce();
  });

  it('refuses what is no tracking number without a request', async () => {
    expect(normalizeLezhongNumber('lz-9900-0000-17')).toBe(NUMBER);
    for (const number of ['LZ99', 'LZFBALZFBA', `${NUMBER},${UNKNOWN}`, 'https://example.invalid/x', '9'.repeat(41)]) {
      expect(() => normalizeLezhongNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new LezhongTracker({ fetcher }).fetch('XW')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'lezhong', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('recognizes by the same lookup', async () => {
    const known = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('holds no wording of its own', () => {
    expect(LEZHONG_MAP.stage(null, 'delivered')).toBeUndefined();
    expect(LEZHONG_MAP.gaps).toEqual([]);
    expect(lezhongStage('Delivered')).toEqual({ stage: 'delivered', source: 'wording:language' });
    expect(lezhongStage('货物已装箱')).toBeNull();
  });
});
