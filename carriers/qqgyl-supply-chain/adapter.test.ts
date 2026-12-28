import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { scanTemplate } from '../../core/status/templates.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { rtb56Json } from '../yypost/rtb56.js';
import { adapter, QQGYL_SUPPLY_CHAIN_API, QQGYL_SUPPLY_CHAIN_CALLBACK, QqgylSupplyChainTracker, qqgylSupplyChainLookupUrl } from './adapter.js';
import { normalizeQqgylSupplyChainNumber, parseQqgylSupplyChain } from './parser.js';
import { qqgylSupplyChainStage, statusMap } from './status.js';

// Made-up numbers: the synthetic record's waybill, its delivering network's number, and one the tracker answers as unknown.
const NUMBER = 'QQGYL9900000017';
const ONWARD = 'ZHUSPS99000017';
const UNKNOWN = 'QQGYL9900000025';
type Name = 'delivered' | 'not-found';
const raw = (name: Name) => readFileSync(new URL(`./fixtures/${name}.txt`, import.meta.url), 'utf8');
interface Reply { data: { server_hawbcode: unknown; channel_hawbcode: unknown; destination_country: unknown;
  details: { track_occur_date: unknown; track_description_en: unknown; gmt_offset: unknown }[] }[] }
const fixture = (name: Name) => rtb56Json(raw(name), QQGYL_SUPPLY_CHAIN_CALLBACK, 'test') as Reply;
const changed = (change: (reply: Reply) => void) => { const reply = fixture('delivered'); change(reply); return reply; };
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });

describe('QQGYL Supply Chain numbers', () => {
  it('takes the forwarder’s names', () => {
    for (const name of ['QQGYL Supply Chain', 'QQGYL', '启启供应链', '义乌市启启供应链管理有限公司']) {
      expect(carrierIdFromName(name), name).toBe('qqgyl-supply-chain');
    }
  });

  it('takes its name and ten digits as its own, and reads the number out of a link to its tracking page', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'qqgyl-supply-chain', confidence: 'high' });
    for (const other of [NUMBER.slice(0, -1), `${NUMBER}0`, NUMBER.slice(1), `${NUMBER.slice(0, -1)}A`]) {
      expect(detectCarrierMatch(other).carrier, other).not.toBe('qqgyl-supply-chain');
    }
    expect(parseTrackingInput(`http://hzyt.rtb56.com/track_query.aspx?track_number=${NUMBER}`))
      .toMatchObject({ trackingNumber: NUMBER, carrier: 'qqgyl-supply-chain' });
  });
});

describe('QQGYL Supply Chain tracking lookup', () => {
  it('asks the tenant’s lookup for the whole number over plain HTTP, without a session or a referring page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new QqgylSupplyChainTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' qqgyl-9900 000017 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(qqgylSupplyChainLookupUrl(NUMBER));
    const asked = new URL(String(url));
    expect(`${asked.origin}${asked.pathname}`).toBe(QQGYL_SUPPLY_CHAIN_API);
    expect(asked.protocol).toBe('http:');
    expect(Object.fromEntries(asked.searchParams)).toMatchObject({ callbackparam: QQGYL_SUPPLY_CHAIN_CALLBACK, method: 'track',
      param: JSON.stringify({ sp: '', nums: [NUMBER] }) });
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    const headers = Object.keys((init as RequestInit).headers as Record<string, string>).map((key) => key.toLowerCase());
    expect(headers).not.toContain('referer');
    expect(headers).not.toContain('cookie');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'qqgyl-supply-chain', step: 'direct', outcome: 'ok' }));
  });

  it('reads the platform’s layout on the scans’ wall clocks, staged by the shared wording rules', () => {
    const result = parseQqgylSupplyChain(fixture('delivered'), NUMBER);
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
      ['2026-04-05T23:50:00', 'YIWU', 'Flight departed', 'in_transit'],
      ['2026-04-04T18:30:00', 'YIWU', '货物离开操作中心', 'in_transit'],
      ['2026-04-03T15:20:00', 'YIWU', 'Shipment received at warehouse', 'accepted'],
      ['2026-04-02T10:05:00', undefined, 'Shipment information received', 'registered'],
    ]);
    // Rows stating China's offset keep their wall clocks too, and codes are not read.
    expect(events.every((event) => event.local_time && !event.time && !event.provider_code)).toBe(true);
    // The merchant's reference is never read.
    expect(JSON.stringify(result)).not.toMatch(/SYNREF0001/);
  });

  it('names who took a delivered parcel', () => {
    expect(parseQqgylSupplyChain(changed((r) => { Object.assign(r.data[0]!, { signatory_name: 'SAMPLE RECIPIENT' }); }), NUMBER))
      .toMatchObject({ current_stage: 'delivered', signed_by: 'SAMPLE RECIPIENT' });
  });

  it('reads only the entry whose waybill is the whole number asked', () => {
    expect(() => parseQqgylSupplyChain(fixture('delivered'), ONWARD)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseQqgylSupplyChain(changed((r) => { r.data[0]!.server_hawbcode = 'QQGYL9900000033'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseQqgylSupplyChain(changed((r) => { r.data.push(r.data[0]!); }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseQqgylSupplyChain(changed((r) => { r.data[0]!.server_hawbcode = 'qqgyl 9900 0000 17'; }), NUMBER)).toMatchObject({ current_stage: 'delivered' });
  });

  it('gives the delivering network’s number without naming the network, and no stage without a wording the rules read', () => {
    const onward = (channel: unknown) => parseQqgylSupplyChain(changed((reply) => { reply.data[0]!.channel_hawbcode = channel; }), NUMBER);
    for (const channel of ['', null, NUMBER, 'https://example.invalid/x']) {
      expect(onward(channel), String(channel)).not.toHaveProperty('delivery_tracking_number');
    }
    const unread = parseQqgylSupplyChain(changed((reply) => { reply.data[0]!.details = [{ ...reply.data[0]!.details[5]!, track_description_en: '示例记录' }]; }), NUMBER);
    expect(unread).toMatchObject({ status: 'unknown', last_status_text: '示例记录' });
    expect(unread).not.toHaveProperty('current_stage');
    expect(parseQqgylSupplyChain(changed((reply) => { reply.data[0]!.destination_country = ''; }), NUMBER)).not.toHaveProperty('destination_country');
  });

  it('reads the unknown answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseQqgylSupplyChain(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseQqgylSupplyChain(null, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseQqgylSupplyChain({ success: 0, enmessage: 'Parameter error' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseQqgylSupplyChain({ success: 0, enmessage: 'Try again later' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseQqgylSupplyChain(changed((r) => { r.data[0]!.details = []; }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseQqgylSupplyChain(changed((r) => { r.data[0]!.details[0]!.track_occur_date = '2026-04-32 17:27:00'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseQqgylSupplyChain(changed((r) => { r.data[0]!.details[0]!.track_description_en = 42; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new QqgylSupplyChainTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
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
    await expect(new QqgylSupplyChainTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const missing = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(new QqgylSupplyChainTracker({ fetcher: missing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(missing).toHaveBeenCalledOnce();
  });

  it('refuses what is no tracking number without a request', async () => {
    expect(normalizeQqgylSupplyChainNumber('qqgyl-9900-0000-17')).toBe(NUMBER);
    for (const number of ['ZHC9', 'QQGYLPRESS', `${NUMBER},${UNKNOWN}`, 'https://example.invalid/x', '9'.repeat(41)]) {
      expect(() => normalizeQqgylSupplyChainNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new QqgylSupplyChainTracker({ fetcher }).fetch('HY')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'qqgyl-supply-chain', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('recognizes by the same lookup', async () => {
    const known = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('stages its warehouse rows from its own map and leaves the others to the shared wording rules', () => {
    for (const wording of ['Factory shipment operation', 'QQGYL The goods have been sent to the next station.', 'Cargo outbound scanning']) {
      expect(qqgylSupplyChainStage(wording), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    }
    // A partner line's English rows, in any capitals.
    for (const [wording, stage] of [['Shipment information received', 'registered'], ['Arrived At Import Airport', 'in_transit'], ['Released from import customs', 'in_transit'],
      ['Out for delivery with the courier', 'out_for_delivery'], ['Delivered', 'delivered']]) {
      expect(qqgylSupplyChainStage(wording!), wording).toEqual({ stage, source: 'carrier_map' });
    }
    expect(statusMap.stage(null, 'delivered to a neighbour')).toBeUndefined();
    expect(statusMap.gaps).toEqual([]);
    // The export line's rows and the delivering carrier's, each with its common text.
    for (const [wording, stage, id] of [['Shipment not yet received or processed', 'registered', 'awaiting_delivery_company'],
      ['Parcel departure in Example City Sorting Centre.', 'in_transit', 'departed_sorting_center'], ['Customs declaration completed', 'in_transit', 'export_customs_cleared'],
      ['Parcel departed from the transit facility', 'in_transit', 'departed_facility'], ['Parcel is leaving the airport', 'in_transit', 'flight_departed'],
      ['Parcel has arrived at the airport', 'in_transit', 'arrived_destination_airport'], ['Custom clearance completed', 'in_transit', 'import_customs_cleared'],
      ['Arrived at the sorting center', 'in_transit', 'arrived_sorting_center'], ['Departed from the sorting center', 'in_transit', 'departed_sorting_center'],
      ['Arrived at the local depot', 'in_transit', 'arrived_facility'], ['Departed from the local depot', 'in_transit', 'departed_facility'],
      ['Preparing for delivery', 'in_transit', 'delivery_in_preparation'], ['Delivered at the delivery address.', 'delivered', 'delivered'],
      ['Factory shipment operation', 'in_transit', 'processing_at_facility'], ['QQGYL The goods have been sent to the next station.', 'in_transit', 'to_next_facility']] as const) {
      expect(qqgylSupplyChainStage(wording), wording).toEqual({ stage, source: 'carrier_map' });
      expect(scanTemplate('qqgyl-supply-chain', { providerCode: null, description: wording, stage }), wording).toMatchObject({ id });
    }
    expect(qqgylSupplyChainStage('Delivered, front door')).toEqual({ stage: 'delivered', source: 'wording:language' });
    expect(qqgylSupplyChainStage('示例记录')).toBeNull();
  });
});
