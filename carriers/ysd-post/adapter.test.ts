import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, YsdPostTracker } from './adapter.js';
import carrier from './carrier.json' with { type: 'json' };
import { parseYsdPostPage, parseYsdPostTrack, YSD_POST_ORIGIN, ysdPostClock } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The public sample in numbers.json, which the fixture answers.
const NUMBER = 'YSD403933969YQ';
const REFERENCE = '20260519141833198512640';
const UNKNOWN = 'YSD000000000YQ';
// The lookup's moment, after the record's newest row.
const READ_AT = Date.parse('2026-06-21T00:00:00Z');
type Reply = ReturnType<typeof JSON.parse>;
const fixture = (name: string): Reply => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const html = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
/** The fixture's record without YSD's number, as the tracker answers once the delivery network's number has taken its place. */
const unnamed = (): Reply => {
  const payload = fixture('track');
  Object.assign(payload[0].data[0], { business_seqinvoicecode: '', referenceNumber: '10000000000001' });
  return payload;
};

describe('YSD Post numbers', () => {
  it('takes the universal providers’ names for the forwarder', () => {
    for (const name of ['YSD Post', 'YSDPOST', '优时达', '深圳市优时达供应链有限公司']) expect(carrierIdFromName(name), name).toBe('ysd-post');
  });

  it('claims YSD, nine digits and YQ, and no neighbouring shape', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'ysd-post', confidence: 'high' });
    expect(detectCarrierMatch('ysd 403933969 yq')).toMatchObject({ carrier: 'ysd-post', confidence: 'high' });
    for (const number of ['YSD40393396YQ', 'YSD4039339690YQ', 'YSD403933969YR', 'YSD403933969', 'YSE403933969YQ', 'XYSD403933969YQ', 'YSDA03933969YQ']) {
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('ysd-post');
    }
  });
});

describe('YSD Post tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number over plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('track')));
    await expect(new YsdPostTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER.toLowerCase())).resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${YSD_POST_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
    expect(YSD_POST_ORIGIN).toBe('http://106.55.233.167:8082');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'ysd-post', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads the line’s rows on Beijing’s clock and the destination’s on their wall clocks, and names USPS for the last leg', () => {
    const result = parseYsdPostTrack(fixture('track'), NUMBER, READ_AT)!;
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered, Left with Individual', last_update_local: '2026-06-17T12:45:45',
      service_name: 'T01美国食品专线-标准', destination_country: 'US', delivery_carrier: 'usps', delivery_tracking_number: '9214490374019734696361',
    });
    expect(result.events).toHaveLength(33);
    expect(result.events!.every((event) => event.stage)).toBe(true);
    const row = (description: string) => result.events!.filter((event) => event.description === description);
    expect(row('Mainland China, CN, Arrived at origin facility')).toEqual([expect.objectContaining({
      time: '2026-05-29T11:03:33+08:00', location: 'CN', provider_code: 'ARRIVAL', stage: 'accepted', stage_source: 'carrier_map',
    })]);
    expect(row('International flight has departed')[0]).toMatchObject({ time: '2026-06-02T13:25:08+08:00' });
    // Rows written as they happened, without a place, are on the platform's clock; the destination's imported rows are not.
    expect(row('Customs check').map((event) => event.time)).toEqual(['2026-06-11T19:01:02+08:00', '2026-06-08T19:00:44+08:00']);
    expect(row('International flight has arrived')[0]).toMatchObject({ local_time: '2026-06-03T01:42:08', location: 'Los Angeles USA' });
    expect(row('International flight has arrived')[0]).not.toHaveProperty('time');
    expect(row('In Transit to Next Facility').every((event) => event.local_time && !event.time)).toBe(true);
    const text = JSON.stringify(result);
    for (const value of ['SAMPLE', REFERENCE, '60950']) expect(text, value).not.toContain(value);
  });

  it('takes a lone record that no longer names YSD’s number, unless its tracking number is another of YSD’s', () => {
    expect(parseYsdPostTrack(unnamed(), NUMBER, READ_AT)).toMatchObject({ current_stage: 'delivered', delivery_carrier: 'usps' });
    const other = unnamed();
    other[0].data[0].trackingNumber = 'YSD400000001YQ';
    expect(() => parseYsdPostTrack(other, NUMBER, READ_AT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('leaves the hand-off open for a number USPS does not claim', () => {
    const payload = fixture('track');
    Object.assign(payload[0].data[0], { trackingNumber: 'EM000000000000CA', consigneeCountry: 'CA' });
    const result = parseYsdPostTrack(payload, NUMBER, READ_AT)!;
    expect(result.delivery_carrier).toBeUndefined();
    expect(result.delivery_tracking_number).toBe('EM000000000000CA');
  });

  it('finds the parcel by the shipper’s reference too', () => {
    expect(parseYsdPostTrack(fixture('track'), REFERENCE, READ_AT)).toMatchObject({ current_stage: 'delivered', delivery_tracking_number: '9214490374019734696361' });
  });

  it('reads the page’s unknown-number answer as not found', async () => {
    expect(parseYsdPostTrack(fixture('no-track'), UNKNOWN, READ_AT)).toBeNull();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${YSD_POST_ORIGIN}/trackIndex.htm`);
    expect(() => parseYsdPostPage(page('page-unknown'), UNKNOWN, READ_AT)).toThrow('could not locate');
  });

  it('dates a row by where and when the platform wrote it', () => {
    expect(ysdPostClock({ clock: '2026-06-02 13:25:08', written: '2026-06-03 01:09:43', content: 'x', location: 'HK international airport', code: '' })).toBe('platform');
    expect(ysdPostClock({ clock: '2026-06-15 10:52:44', written: '2026-06-15 10:53:00', content: 'x', location: '', code: '' })).toBe('platform');
    expect(ysdPostClock({ clock: '2026-06-17 00:40:33', written: '2026-06-18 02:14:14', content: 'x', location: '', code: '' })).toBe('wall');
    expect(ysdPostClock({ clock: '2026-06-17 00:40:33', content: 'x', location: '', code: '' })).toBe('wall');
  });

  it('maps every wording it lists, and the app reads the map', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    expect(statusMapAnswer({ carrier: 'ysd-post', providerCode: null, description: 'Out of Delivery' })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(statusMapAnswer({ carrier: 'ysd-post', providerCode: 'QGZ', description: 'In clearance processing - Import' })).toEqual({ kind: 'mapped', stage: 'customs' });
    expect(statusMapAnswer({ carrier: 'ysd-post', providerCode: null, description: 'Synthetic wording' })).toEqual({ kind: 'unknown' });
  });

  it('reads Canada Post’s pickup whatever city the line writes before it', () => {
    expect(statusMapAnswer({ carrier: 'ysd-post', providerCode: null, description: 'Sampleton,Shipment picked up by Canada Post' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'ysd-post', providerCode: null, description: 'Port Example,Shipment picked up by Canada Post' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'ysd-post', providerCode: null, description: 'Sampleton, Shipment picked up by Canada Post' })).toEqual({ kind: 'unknown' });
  });

  it('links its plain-HTTP tracker', () => {
    expect(carrier.portal.url).toBe('http://106.55.233.167:8082/trackIndex.htm?documentCode={trackingNumber}');
    expect(carrier.portal).not.toHaveProperty('canaryUrl');
    expect(carrier.links).toEqual([{ domains: ['106.55.233.167'], pathPattern: '^/trackIndex\\.htm$', params: ['documentCode'] }]);
  });
});
