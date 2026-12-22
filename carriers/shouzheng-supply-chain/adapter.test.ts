import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { rtb56Json } from '../yypost/rtb56.js';
import { adapter, SHOUZHENG_SUPPLY_CHAIN_API, SHOUZHENG_SUPPLY_CHAIN_CALLBACK, ShouzhengSupplyChainTracker, shouzhengSupplyChainLookupUrl } from './adapter.js';
import { normalizeShouzhengSupplyChainNumber, parseShouzhengSupplyChain } from './parser.js';
import { SHOUZHENG_SUPPLY_CHAIN_MAP, shouzhengSupplyChainStage } from './status.js';

// Made-up numbers: the synthetic record's waybill, its delivering network's number, and one the tracker answers as unknown.
const NUMBER = 'SZSZ9900000017';
const ONWARD = 'SZUSPS99000017';
const UNKNOWN = 'SZSZ9900000025';
type Name = 'delivered' | 'not-found';
const raw = (name: Name) => readFileSync(new URL(`./fixtures/${name}.txt`, import.meta.url), 'utf8');
interface Reply { data: { server_hawbcode: unknown; channel_hawbcode: unknown; destination_country: unknown;
  details: { track_occur_date: unknown; track_description_en: unknown; gmt_offset: unknown }[] }[] }
const fixture = (name: Name) => rtb56Json(raw(name), SHOUZHENG_SUPPLY_CHAIN_CALLBACK, 'test') as Reply;
const changed = (change: (reply: Reply) => void) => { const reply = fixture('delivered'); change(reply); return reply; };
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });

describe('Shouzheng Supply Chain numbers', () => {
  it('takes the forwarder’s names', () => {
    for (const name of ['Shouzheng Supply Chain', 'SZWL', '守正物流', '守正供应链', '深圳守正供应链']) {
      expect(carrierIdFromName(name), name).toBe('shouzheng-supply-chain');
    }
  });

  it('claims no shape, and reads the number out of a link to its tracking page', () => {
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('shouzheng-supply-chain');
    expect(parseTrackingInput(`http://szsz.rtb56.com/track_query.aspx?track_number=${NUMBER}`))
      .toMatchObject({ trackingNumber: NUMBER, carrier: 'shouzheng-supply-chain' });
  });
});

describe('Shouzheng Supply Chain tracking lookup', () => {
  it('asks the tenant’s lookup for the whole number over plain HTTP, without a session or a referring page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new ShouzhengSupplyChainTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' szsz-9900 000017 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(shouzhengSupplyChainLookupUrl(NUMBER));
    const asked = new URL(String(url));
    expect(`${asked.origin}${asked.pathname}`).toBe(SHOUZHENG_SUPPLY_CHAIN_API);
    expect(asked.protocol).toBe('http:');
    expect(Object.fromEntries(asked.searchParams)).toMatchObject({ callbackparam: SHOUZHENG_SUPPLY_CHAIN_CALLBACK, method: 'track',
      param: JSON.stringify({ sp: '', nums: [NUMBER] }) });
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    const headers = Object.keys((init as RequestInit).headers as Record<string, string>).map((key) => key.toLowerCase());
    expect(headers).not.toContain('referer');
    expect(headers).not.toContain('cookie');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'shouzheng-supply-chain', step: 'direct', outcome: 'ok' }));
  });

  it('reads the platform’s layout on the scans’ wall clocks, staged by the shared wording rules', () => {
    const result = parseShouzhengSupplyChain(fixture('delivered'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Delivered, In/At Mailbox', last_update: null, last_update_local: '2026-04-11T17:27:00',
      expected_delivery: null, destination_country: 'US', delivery_tracking_number: ONWARD });
    for (const field of ['delivery_carrier', 'canonical_tracking_number']) expect(result).not.toHaveProperty(field);
    const events = result.events!;
    expect(events.map(({ local_time: local, location, description, stage }) => [local, location, description, stage])).toEqual([
      ['2026-04-11T17:27:00', 'LOS ANGELES, CA, 90001', 'Delivered, In/At Mailbox', 'delivered'],
      ['2026-04-11T08:02:00', 'LOS ANGELES, CA, 90001', 'Out for Delivery', 'out_for_delivery'],
      ['2026-04-09T21:40:00', 'LOS ANGELES, CA', 'Arrived at USPS Regional Facility', 'in_transit'],
      ['2026-04-07T03:15:00', 'LOS ANGELES', 'Customs clearance completed', 'in_transit'],
      ['2026-04-05T23:50:00', 'SHENZHEN', 'Flight departed', 'in_transit'],
      ['2026-04-04T18:30:00', 'SHENZHEN', '货物离开操作中心', 'in_transit'],
      ['2026-04-03T15:20:00', 'SHENZHEN', 'Shipment received at warehouse', 'accepted'],
      ['2026-04-02T10:05:00', undefined, 'Shipment information received', 'registered'],
    ]);
    // Rows stating China's offset keep their wall clocks too, and codes are not read.
    expect(events.every((event) => event.local_time && !event.time && !event.provider_code)).toBe(true);
    // The merchant's reference is never read.
    expect(JSON.stringify(result)).not.toMatch(/SYNREF0001/);
  });

  it('names who took a delivered parcel', () => {
    expect(parseShouzhengSupplyChain(changed((r) => { Object.assign(r.data[0]!, { signatory_name: 'SAMPLE RECIPIENT' }); }), NUMBER))
      .toMatchObject({ current_stage: 'delivered', signed_by: 'SAMPLE RECIPIENT' });
  });

  it('reads only the entry whose waybill is the whole number asked', () => {
    expect(() => parseShouzhengSupplyChain(fixture('delivered'), ONWARD)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseShouzhengSupplyChain(changed((r) => { r.data[0]!.server_hawbcode = 'SZSZ9900000033'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseShouzhengSupplyChain(changed((r) => { r.data.push(r.data[0]!); }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseShouzhengSupplyChain(changed((r) => { r.data[0]!.server_hawbcode = 'szsz 9900 0000 17'; }), NUMBER)).toMatchObject({ current_stage: 'delivered' });
  });

  it('gives the delivering network’s number without naming the network, and no stage without a wording the rules read', () => {
    const onward = (channel: unknown) => parseShouzhengSupplyChain(changed((reply) => { reply.data[0]!.channel_hawbcode = channel; }), NUMBER);
    for (const channel of ['', null, NUMBER, 'https://example.invalid/x']) {
      expect(onward(channel), String(channel)).not.toHaveProperty('delivery_tracking_number');
    }
    const unread = parseShouzhengSupplyChain(changed((reply) => { reply.data[0]!.details = [{ ...reply.data[0]!.details[5]!, track_description_en: '示例记录' }]; }), NUMBER);
    expect(unread).toMatchObject({ status: 'unknown', last_status_text: '示例记录' });
    expect(unread).not.toHaveProperty('current_stage');
    expect(parseShouzhengSupplyChain(changed((reply) => { reply.data[0]!.destination_country = ''; }), NUMBER)).not.toHaveProperty('destination_country');
  });

  it('reads the unknown answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseShouzhengSupplyChain(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseShouzhengSupplyChain(null, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseShouzhengSupplyChain({ success: 0, enmessage: 'Parameter error' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseShouzhengSupplyChain({ success: 0, enmessage: 'Try again later' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseShouzhengSupplyChain(changed((r) => { r.data[0]!.details = []; }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseShouzhengSupplyChain(changed((r) => { r.data[0]!.details[0]!.track_occur_date = '2026-04-32 17:27:00'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseShouzhengSupplyChain(changed((r) => { r.data[0]!.details[0]!.track_description_en = 42; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new ShouzhengSupplyChainTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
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
    await expect(new ShouzhengSupplyChainTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const missing = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(new ShouzhengSupplyChainTracker({ fetcher: missing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(missing).toHaveBeenCalledOnce();
  });

  it('refuses what is no tracking number without a request', async () => {
    expect(normalizeShouzhengSupplyChainNumber('szsz-9900-0000-17')).toBe(NUMBER);
    for (const number of ['ZHC9', 'SZSZPRESS', `${NUMBER},${UNKNOWN}`, 'https://example.invalid/x', '9'.repeat(41)]) {
      expect(() => normalizeShouzhengSupplyChainNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new ShouzhengSupplyChainTracker({ fetcher }).fetch('HY')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'shouzheng-supply-chain', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('recognizes by the same lookup', async () => {
    const known = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('holds no wording of its own', () => {
    expect(SHOUZHENG_SUPPLY_CHAIN_MAP.stage(null, 'delivered')).toBeUndefined();
    expect(SHOUZHENG_SUPPLY_CHAIN_MAP.gaps).toEqual([]);
    expect(shouzhengSupplyChainStage('Delivered')).toEqual({ stage: 'delivered', source: 'wording:language' });
    expect(shouzhengSupplyChainStage('示例记录')).toBeNull();
  });
});
