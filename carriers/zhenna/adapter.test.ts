import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { rtb56Json } from '../yypost/rtb56.js';
import { adapter, ZHENNA_API, ZHENNA_CALLBACK, ZhennaTracker, zhennaLookupUrl } from './adapter.js';
import { normalizeZhennaNumber, parseZhenna } from './parser.js';
import { statusMap, zhennaStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The public sample in numbers.json, which the fixture answers, and a number in Zhenna's layout whose serial sits far
// below the range in use.
const NUMBER = 'ZN006682030310';
const UNKNOWN = 'ZN000000000000';
const raw = (name: 'delivered' | 'not-found') => readFileSync(new URL(`./fixtures/${name}.txt`, import.meta.url), 'utf8');
type Item = Record<string, unknown> & { details: Record<string, unknown>[] };
const fixture = (name: 'delivered' | 'not-found') => rtb56Json(raw(name), ZHENNA_CALLBACK, 'test') as { data: Item[] };
const changed = (change: (item: Item, reply: { data: Item[] }) => void) => {
  const reply = fixture('delivered');
  change(reply.data[0]!, reply);
  return reply;
};
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });

describe('Zhenna Supply Chain numbers', () => {
  it('takes the forwarder’s names', () => {
    for (const name of ['Zhenna Supply Chain', 'Zhenna', 'ZNGYL', '臻纳', 'ZN AXD']) expect(carrierIdFromName(name), name).toBe('zhenna');
  });

  it('offers its layout with low confidence and reads the number out of a link to its tracking page', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['zhenna'] });
    expect(detectCarrierMatch('ZN00668203031').candidates ?? []).not.toContain('zhenna');
    expect(parseTrackingInput(`http://ywjfgj.rtb56.com/track_query.aspx?track_number=${NUMBER}&btnSearch=`))
      .toMatchObject({ trackingNumber: NUMBER, carrier: 'zhenna' });
  });
});

describe('Zhenna Supply Chain tracking lookup', () => {
  it('asks the tenant for the whole waybill through the supplied transport, naming no referring page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new ZhennaTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' zn 0066-8203-0310 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(zhennaLookupUrl(NUMBER));
    const asked = new URL(String(url));
    expect(`${asked.origin}${asked.pathname}`).toBe(ZHENNA_API);
    expect(ZHENNA_API).toBe('https://ywjfgj.rtb56.com/webservice/Service.ashx');
    expect(Object.fromEntries(asked.searchParams)).toMatchObject({ callbackparam: ZHENNA_CALLBACK, method: 'track',
      param: JSON.stringify({ sp: '', nums: [NUMBER] }) });
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      'User-Agent': 'SyntheticHost/1.0',
    } });
    expect(init?.headers).not.toHaveProperty('Referer');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'zhenna', step: 'direct', outcome: 'ok' }));
  });

  it('reads the sample: the line’s rows at their instants, GOFO’s on their wall clocks without its support line', () => {
    const result = parseZhenna(fixture('delivered'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered, Door/Yard.', last_update: null, last_update_local: '2026-06-24T16:00:00', expected_delivery: null,
      origin_country: 'CN', destination_country: 'US' });
    // GOFO's scans are copied without its number: no hand-off.
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(result).not.toHaveProperty('delivery_tracking_number');
    const events = result.events!;
    expect(events).toHaveLength(22);
    expect(JSON.stringify(events)).not.toMatch(/GOFO at|cs@mail|949/);
    expect(events[0]).toEqual({ local_time: '2026-06-24T16:00:00', location: 'Austin, TX', description: 'Delivered, Door/Yard.',
      stage: 'delivered', stage_source: 'carrier_map' });
    expect(events[1]).toMatchObject({ local_time: '2026-06-24T06:39:00', description: 'Out for Delivery', stage: 'out_for_delivery' });
    expect(events.slice(0, 11).every((event) => event.local_time && !event.time)).toBe(true);
    expect(events[11]).toEqual({ time: '2026-06-16T10:41:28+08:00', description: 'Submitted to destination customs, awaiting clearance.',
      provider_code: 'BC11', stage: 'customs', stage_source: 'carrier_map' });
    // GOFO's label, on its own clock between the line's warehouse scans, moves nothing.
    expect(events[18]).toEqual({ local_time: '2026-06-11T20:48:00', description: 'Shipping Label Created' });
    expect(events[20]).toMatchObject({ time: '2026-06-11T10:34:04+08:00', location: 'CN', provider_code: 'AF', stage: 'accepted' });
    expect(events.at(-1)).toEqual({ time: '2026-06-10T08:31:42+08:00', description: 'Shipment information received',
      provider_code: 'IR', stage: 'registered', stage_source: 'carrier_map' });
  });

  it('gives where a delivered parcel was left as a note only the owner reads', () => {
    const result = parseZhenna(fixture('delivered'), NUMBER);
    expect(result.delivery_note).toBe('Door/Yard');
    expect(viewerText(result)).not.toContain('Door/Yard');
    for (const [wording, left] of [['Delivered, Mail Room.', 'Mail Room'], ['Delivered, signed by Synthetic Signer.', undefined], ['Delivered.', undefined],
      ['Delivered, Individual Picked Up at Post Office.', undefined], ['Delivered, To Agent for Final Delivery.', undefined]] as const) {
      expect(parseZhenna(changed((item) => { item.details[0]!.track_description_en = wording; }), NUMBER).delivery_note, wording).toBe(left);
    }
    const returned = parseZhenna(changed((item) => { item.details[0]!.track_description_en = 'Out for Delivery'; }), NUMBER);
    expect(returned).toMatchObject({ current_stage: 'out_for_delivery' });
    expect(returned).not.toHaveProperty('delivery_note');
  });

  it("names who took a delivered parcel, and never lets the merchant's reference or the proof of delivery reach the result", () => {
    const result = parseZhenna(changed((item) => {
      item.shipper_hawbcode = 'ORDERREF0000000000001';
      item.signatory_name = 'Synthetic Signer';
      item.pod_url = 'https://example.invalid/pod/synthetic.jpg';
      item.details[0]!.track_description_en = 'Delivered, signed by Synthetic Signer';
    }), NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', signed_by: 'Synthetic Signer' });
    expect(result.events![0]).toMatchObject({ description: 'Delivered, signed by Synthetic Signer', stage: 'delivered' });
    expect(JSON.stringify(result)).not.toMatch(/ORDERREF|example\.invalid/i);
  });

  it('gives a channel number as the delivering network’s, naming no network', () => {
    const result = parseZhenna(changed((item) => { item.channel_hawbcode = 'GFUS01000000000000'; }), NUMBER);
    expect(result).toMatchObject({ delivery_tracking_number: 'GFUS01000000000000' });
    expect(result).not.toHaveProperty('delivery_carrier');
    for (const channel of ['', NUMBER, null, 'https://example.invalid/x']) {
      expect(parseZhenna(changed((item) => { item.channel_hawbcode = channel; }), NUMBER)).not.toHaveProperty('delivery_tracking_number');
    }
  });

  it('reads the unknown answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseZhenna(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseZhenna(changed((item) => { item.server_hawbcode = UNKNOWN; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseZhenna(changed((item, reply) => { reply.data.push(item); }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseZhenna({ success: 0, enmessage: 'Try again later' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseZhenna(changed((item) => { item.details = []; }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseZhenna(changed((item) => { item.details[0]!.track_occur_date = '2026-06-31 16:00:00'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new ZhennaTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(NUMBER, { budgetMs: 5000 });
    await expect(lookup(raw('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    // A bare null, the platform's refusal, is never a missing parcel.
    await expect(lookup('null')).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(raw('delivered'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'http://ywjfgj.rtb56.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('retries only a request that fails to reach the site', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(response(raw('delivered')));
    await expect(new ZhennaTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ destination_country: 'US' });
    expect(flaky).toHaveBeenCalledTimes(2);
  });

  it('accepts the waybill shape only, without a request', async () => {
    expect(normalizeZhennaNumber('zn006682030310')).toBe(NUMBER);
    for (const number of ['ZN00668203031', 'ZN0066820303100', 'ZX006682030310', 'ZN00668203031A', 'LA123456789CN']) {
      expect(() => normalizeZhennaNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new ZhennaTracker({ fetcher }).fetch('LA123456789CN')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    const controller = new AbortController();
    controller.abort();
    await expect(new ZhennaTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'zhenna', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('recognizes by the same lookup', async () => {
    const known = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('records every wording of the sample', () => {
    const recorded = new Set(statuses.entries.map((entry) => entry.wording));
    const sample = parseZhenna(fixture('delivered'), NUMBER).events!.map((event) => event.description!);
    expect(sample.filter((wording) => !recorded.has(wording))).toEqual([]);
    expect(zhennaStage('Shipment arrived at facility')).toEqual({ stage: 'accepted', source: 'carrier_map' });
    expect(zhennaStage('Submitted to destination customs, awaiting clearance.')).toEqual({ stage: 'customs', source: 'carrier_map' });
    expect(zhennaStage('Shipping Label Created')).toBeNull();
    expect(zhennaStage('仓库作业')).toBeNull();
    expect(statusMap.stage('BC07', 'departed origin country via international flight.')).toBe('in_transit');
    expect(statusMap.stage('', 'shipping label created')).toBeUndefined();
    expect(statusMap.gaps.map((gap) => gap.wording)).toEqual(['shipping label created']);
  });
});
