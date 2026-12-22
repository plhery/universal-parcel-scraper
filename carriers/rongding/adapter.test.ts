import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { rtb56Json } from '../yypost/rtb56.js';
import { adapter, RONGDING_API, RONGDING_CALLBACK, RongdingTracker, rongdingLookupUrl } from './adapter.js';
import { normalizeRongdingNumber, parseRongding } from './parser.js';
import { rongdingStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = 'RD1025243519HM';
const UNKNOWN = 'RD0000000000HM';
const SWIFTX = 'SWX332910000110143275';
const raw = (name: 'delivered' | 'not-found') => readFileSync(new URL(`./fixtures/${name}.txt`, import.meta.url), 'utf8');
type Item = Record<string, unknown> & { details: Record<string, unknown>[] };
const fixture = (name: 'delivered' | 'not-found') => rtb56Json(raw(name), RONGDING_CALLBACK, 'test') as { data: Item[] };
const changed = (change: (item: Item, reply: { data: Item[] }) => void) => {
  const reply = fixture('delivered');
  change(reply.data[0]!, reply);
  return reply;
};
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });

describe('Rongding Supply Chain tracking lookup', () => {
  it('asks the tenant for the whole waybill through the supplied transport, naming no referring page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(raw('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new RongdingTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' rd 1025-2435-19hm ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(rongdingLookupUrl(NUMBER));
    const asked = new URL(String(url));
    expect(`${asked.origin}${asked.pathname}`).toBe(RONGDING_API);
    expect(Object.fromEntries(asked.searchParams)).toMatchObject({ callbackparam: RONGDING_CALLBACK, method: 'track',
      param: JSON.stringify({ sp: '', nums: [NUMBER] }) });
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      'User-Agent': 'SyntheticHost/1.0',
    } });
    // The tenant answers a bare null to a request that names a Referer.
    expect(init?.headers).not.toHaveProperty('Referer');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'rongding', step: 'direct', outcome: 'ok' }));
  });

  it('reads the sample on the offsets its rows state, with SwiftX as the delivering network', () => {
    const result = parseRongding(fixture('delivered'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: '2026-07-18T16:36:54-05:00', expected_delivery: null,
      destination_country: 'US', delivery_carrier: 'swiftx', delivery_tracking_number: SWIFTX });
    expect(result).not.toHaveProperty('last_update_local');
    const events = result.events!;
    expect(events).toHaveLength(19);
    expect(events.every((event) => event.time && !event.local_time)).toBe(true);
    expect(events[0]).toEqual({ time: '2026-07-18T16:36:54-05:00', location: 'Delivery Location', description: 'Delivered',
      stage: 'delivered', stage_source: 'carrier_map' });
    expect(events[5]).toMatchObject({ time: '2026-07-16T01:36:03-07:00', location: 'LAX HUB', description: 'Departed Origin Hub' });
    expect(events[8]).toMatchObject({ time: '2026-07-13T07:56:00+08:00', location: 'US', description: 'Under Clearance',
      provider_code: 'F2', stage: 'customs' });
    // SwiftX's label, on Los Angeles's clock, follows the Shenzhen facility's intake by seconds; it moves nothing.
    expect(events[16]).toEqual({ time: '2026-07-08T15:34:09-07:00', location: 'SYSTEM', description: 'Shipping Label Created' });
    expect(events[17]).toMatchObject({ time: '2026-07-09T06:33:52+08:00', location: 'SHENZHEN', provider_code: 'AF', stage: 'accepted' });
    expect(events.at(-1)).toEqual({ time: '2026-07-04T10:18:45+08:00', description: 'Shipment information received',
      provider_code: 'IR', stage: 'registered', stage_source: 'carrier_map' });
    const instants = events.map((event) => Date.parse(event.time!));
    expect(instants).toEqual([...instants].sort((left, right) => right - left));
  });

  it("names who took a delivered parcel, and never lets the merchant's reference or the proof of delivery reach the result", () => {
    const result = parseRongding(changed((item) => {
      item.shipper_hawbcode = 'ORDERREF0000000000001';
      item.signatory_name = 'Synthetic Signer';
      item.pod_url = 'https://example.invalid/pod/synthetic.jpg';
      item.details[0]!.track_description_en = 'Delivered, signed by Synthetic Signer';
    }), NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', signed_by: 'Synthetic Signer' });
    expect(result.events![0]).toMatchObject({ description: 'Delivered, signed by Synthetic Signer', stage: 'delivered' });
    expect(JSON.stringify(result)).not.toMatch(/ORDERREF|example\.invalid/i);
  });

  it('names SwiftX only for a number of its own that the record does not give another network', () => {
    const partner = (change: (item: Item) => void) => {
      const result = parseRongding(changed(change), NUMBER);
      return [result.delivery_carrier, result.delivery_tracking_number];
    };
    expect(partner((item) => { item.last_delivery_name = ''; })).toEqual(['swiftx', SWIFTX]);
    expect(partner((item) => { item.last_delivery_name = 'USPS'; })).toEqual([undefined, SWIFTX]);
    expect(partner((item) => { item.channel_hawbcode = '9200190000000000000000'; })).toEqual([undefined, '9200190000000000000000']);
    for (const channel of ['', NUMBER, null, 'https://example.invalid/x']) {
      expect(partner((item) => { item.channel_hawbcode = channel; })).toEqual([undefined, undefined]);
    }
  });

  it('reads the unknown answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseRongding(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseRongding(changed((item) => { item.server_hawbcode = UNKNOWN; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseRongding(changed((item, reply) => { reply.data.push(item); }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseRongding({ success: 0, enmessage: 'Try again later' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseRongding(changed((item) => { item.details = []; }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseRongding(changed((item) => { item.details[0]!.track_occur_date = '2026-07-32 16:36:54'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new RongdingTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(NUMBER, { budgetMs: 5000 });
    await expect(lookup(raw('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    // The tenant's refusal is a bare null, never a missing parcel.
    await expect(lookup('null')).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(raw('delivered'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'http://xygyl.rtb56.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('retries only a request that fails to reach the site', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('synthetic network'))
      .mockResolvedValueOnce(response(raw('delivered')));
    await expect(new RongdingTracker({ fetcher: flaky }).fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ destination_country: 'US' });
    expect(flaky).toHaveBeenCalledTimes(2);
  });

  it('takes the name universal trackers give it, after its site', () => {
    for (const name of ['RUNDING', 'Rongding', '容鼎供应链']) expect(carrierIdFromPartner(name), name).toBe('rongding');
  });

  it('accepts the waybill shape only, without a request', async () => {
    expect(normalizeRongdingNumber('rd1025243519hm')).toBe(NUMBER);
    for (const number of ['RD102524351HM', 'RD10252435190HM', 'RD1025243519', 'RD1025243519YQ', 'RX1025243519HM', 'LA123456789CN']) {
      expect(() => normalizeRongdingNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new RongdingTracker({ fetcher }).fetch('LA123456789CN')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    const controller = new AbortController();
    controller.abort();
    await expect(new RongdingTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'rongding', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('records every wording of the sample', () => {
    const recorded = new Set(statuses.entries.map((entry) => entry.wording));
    expect(fixture('delivered').data[0]!.details.map((row) => row.track_description_en).filter((wording) => !recorded.has(wording as string)))
      .toEqual([]);
    expect(rongdingStage('Shipment arrived at facility')).toEqual({ stage: 'accepted', source: 'carrier_map' });
    expect(rongdingStage('Under Clearance')).toEqual({ stage: 'customs', source: 'carrier_map' });
    expect(rongdingStage('Shipping Label Created')).toBeNull();
    expect(rongdingStage('仓库作业')).toBeNull();
    expect(statusMap.stage('DDC', 'Destination country customs clearance completed')).toBe('in_transit');
    expect(statusMap.stage('', 'Shipping Label Created')).toBeUndefined();
    expect(statusMap.gaps.map((gap) => gap.wording)).toEqual(['shipping label created']);
  });

  it("reads USPS's scans copied on a line USPS delivers as transit, its acceptance from the line included", () => {
    for (const wording of ['Accepted at USPS Facility', 'Arrived at USPS Facility', 'Departed USPS Facility']) {
      expect(rongdingStage(wording), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'rongding', providerCode: null, description: wording }), wording).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });

  it("reads another US network's copied facility rows as transit, its receipt whatever facility code it names", () => {
    for (const wording of ['Parcel received by ABC01.', 'Parcel received by XYZ12', 'Parcel departed from Facility.', 'In Processing at Transit Facility.',
      'In Transit to Next Facility.', 'In transit - departure']) {
      expect(rongdingStage(wording), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'rongding', providerCode: null, description: wording }), wording).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'rongding', providerCode: null, description: 'Parcel received by the recipient.' })).toEqual({ kind: 'unknown' });
  });
});
