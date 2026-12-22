import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { rtb56Json } from '../yypost/rtb56.js';
import { adapter, YBD_API, YBD_CALLBACK, YbdTracker, ybdLookupUrl } from './adapter.js';
import { normalizeYbdNumber, parseYbd } from './parser.js';
import { statusMap, ybdStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The public sample in numbers.json, a JCEX waybill the fixture answers, Canada Post's number for it, and an unused number.
const NUMBER = 'JCZ0716018213DH';
const CANADA_POST = '7321315915123522';
const UNKNOWN = 'JCZ0000000000DH';
const raw = (name: 'delivered' | 'not-found') => readFileSync(new URL(`./fixtures/${name}.txt`, import.meta.url), 'utf8');
type Item = Record<string, unknown> & { details: Record<string, unknown>[] };
const fixture = (name: 'delivered' | 'not-found') => rtb56Json(raw(name), YBD_CALLBACK, 'test') as { data: Item[] };
const changed = (change: (item: Item, reply: { data: Item[] }) => void) => {
  const reply = fixture('delivered');
  change(reply.data[0]!, reply);
  return reply;
};
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });

describe('Ybd Express numbers', () => {
  it('takes the forwarder’s names', () => {
    for (const name of ['Ybd Express', 'YBD', '邮必达', '宁波邮必达供应链有限公司']) expect(carrierIdFromName(name), name).toBe('ybdexpress');
  });

  it('leaves the JCEX waybill it answers to JCEX', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'jcex', confidence: 'high' });
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('ybdexpress');
  });
});

describe('Ybd Express tracking lookup', () => {
  it('asks the tenant for the whole number through the supplied transport, naming no referring page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new YbdTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' jcz 0716-0182-13dh ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(ybdLookupUrl(NUMBER));
    const asked = new URL(String(url));
    expect(`${asked.origin}${asked.pathname}`).toBe(YBD_API);
    expect(YBD_API).toBe('http://ybd.rtb56.com/webservice/Service.ashx');
    expect(Object.fromEntries(asked.searchParams)).toMatchObject({ callbackparam: YBD_CALLBACK, method: 'track',
      param: JSON.stringify({ sp: '', nums: [NUMBER] }) });
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      'User-Agent': 'SyntheticHost/1.0',
    } });
    expect(init?.headers).not.toHaveProperty('Referer');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'ybdexpress', step: 'direct', outcome: 'ok' }));
  });

  it('reads the sample on the offsets its rows state, with Canada Post as the delivering network', () => {
    const result = parseYbd(fixture('delivered'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered to your community mailbox, parcel locker or apt./condo mailbox', last_update: '2026-08-06T10:46:43-04:00',
      expected_delivery: null, destination_country: 'CA', delivery_carrier: 'canada-post', delivery_tracking_number: CANADA_POST });
    expect(result).not.toHaveProperty('last_update_local');
    const events = result.events!;
    expect(events).toHaveLength(20);
    expect(events.every((event) => event.time && !event.local_time)).toBe(true);
    expect(events[0]).toEqual({ time: '2026-08-06T10:46:43-04:00', location: 'NEW DUNDEE, CA',
      description: 'Delivered to your community mailbox, parcel locker or apt./condo mailbox', provider_code: 'CC',
      stage: 'delivered', stage_source: 'carrier_map' });
    expect(events[1]).toMatchObject({ description: 'Item out for delivery', stage: 'out_for_delivery' });
    expect(events[12]).toMatchObject({ time: '2026-07-27T17:58:00-07:00', location: 'VANCOUVER, CA',
      description: 'Item was released by Customs and is now with Canada Post for processing', stage: 'in_transit' });
    expect(events[13]).toMatchObject({ time: '2026-07-26T10:44:46+08:00', location: 'Canada', provider_code: 'AA' });
    // The platform's "." is no place.
    expect(events[15]).toEqual({ time: '2026-07-18T02:58:00+08:00', description: 'Arrive at the airport transfer center', provider_code: 'ZY3',
      stage: 'in_transit', stage_source: 'carrier_map' });
    expect(events[18]).toMatchObject({ location: 'YIWU', provider_code: 'AF', stage: 'accepted' });
    expect(events.at(-1)).toEqual({ time: '2026-07-16T10:16:40+08:00', description: 'Shipment information received',
      provider_code: 'IR', stage: 'registered', stage_source: 'carrier_map' });
    const instants = events.map((event) => Date.parse(event.time!));
    expect(instants).toEqual([...instants].sort((left, right) => right - left));
  });

  it("names who took a delivered parcel, and never lets the merchant's reference or the proof of delivery reach the result", () => {
    const result = parseYbd(changed((item) => {
      item.shipper_hawbcode = 'ORDERREF0000000000001';
      item.signatory_name = 'Synthetic Signer';
      item.pod_url = 'https://example.invalid/pod/synthetic.jpg';
      item.details[0]!.track_description_en = 'Delivered, signed by Synthetic Signer';
    }), NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', signed_by: 'Synthetic Signer' });
    expect(result.events![0]).toMatchObject({ description: 'Delivered, signed by Synthetic Signer', stage: 'delivered' });
    expect(JSON.stringify(result)).not.toMatch(/ORDERREF|example\.invalid/i);
  });

  it('names Canada Post only for a sixteen-digit number with its check digit on a parcel for Canada', () => {
    const partner = (change: (item: Item) => void) => {
      const result = parseYbd(changed(change), NUMBER);
      return [result.delivery_carrier, result.delivery_tracking_number];
    };
    expect(partner((item) => { item.destination_country = 'US'; })).toEqual([undefined, CANADA_POST]);
    expect(partner((item) => { item.channel_hawbcode = '7321315915123521'; })).toEqual([undefined, '7321315915123521']);
    for (const channel of ['', NUMBER, null, 'https://example.invalid/x']) {
      expect(partner((item) => { item.channel_hawbcode = channel; })).toEqual([undefined, undefined]);
    }
  });

  it('reads the unknown answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseYbd(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseYbd(changed((item) => { item.server_hawbcode = UNKNOWN; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYbd(changed((item, reply) => { reply.data.push(item); }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYbd({ success: 0, enmessage: 'Try again later' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseYbd(changed((item) => { item.details = []; }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseYbd(changed((item) => { item.details[0]!.track_occur_date = '2026-08-32 10:46:43'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new YbdTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(NUMBER, { budgetMs: 5000 });
    await expect(lookup(raw('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    // A bare null, the platform's refusal, is never a missing parcel.
    await expect(lookup('null')).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(raw('delivered'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'http://ybd.rtb56.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('retries only a request that fails to reach the site', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(response(raw('delivered')));
    await expect(new YbdTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ destination_country: 'CA' });
    expect(flaky).toHaveBeenCalledTimes(2);
  });

  it('refuses what is not a number, without a request', async () => {
    expect(normalizeYbdNumber('jcz0716018213dh')).toBe(NUMBER);
    for (const number of ['JCZ', 'ABCDEFGH', `${NUMBER},${UNKNOWN}`, 'X'.repeat(65)]) {
      expect(() => normalizeYbdNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new YbdTracker({ fetcher }).fetch('ABCDEFGH')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    const controller = new AbortController();
    controller.abort();
    await expect(new YbdTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'ybdexpress', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('recognizes by the same lookup', async () => {
    const known = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered')));
    await expect(adapter({ fetcher: known, recorder: NOOP_RECORDER } as never).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(response(raw('not-found')));
    await expect(adapter({ fetcher: unknown, recorder: NOOP_RECORDER } as never).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('records every wording of the sample', () => {
    const recorded = new Set(statuses.entries.map((entry) => entry.wording));
    expect(fixture('delivered').data[0]!.details.map((row) => row.track_description_en).filter((wording) => !recorded.has(wording as string)))
      .toEqual([]);
    expect(ybdStage('Shipment arrived at facility')).toEqual({ stage: 'accepted', source: 'carrier_map' });
    expect(ybdStage('Item out for delivery')).toEqual({ stage: 'out_for_delivery', source: 'carrier_map' });
    expect(ybdStage('仓库作业')).toBeNull();
    expect(statusMap.stage('CC', 'delivered to your community mailbox, parcel locker or apt./condo mailbox')).toBe('delivered');
  });
});
