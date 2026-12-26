import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, YsdPostTracker } from './adapter.js';
import carrier from './carrier.json' with { type: 'json' };
import { sameInstantIdentityPolicy } from './identity.js';
import { parseYsdPostPage, parseYsdPostTrack, YSD_POST, YSD_POST_ORIGIN, ysdPostClock } from './parser.js';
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
    expect(row('Out for Delivery')[0]).toMatchObject({ location: 'MANTENO, IL, 60950' });
    // USPS's signature mark names nobody.
    expect(result).not.toHaveProperty('signed_by');
    const text = JSON.stringify(result);
    for (const value of ['SAMPLE', REFERENCE]) expect(text, value).not.toContain(value);
    // Canada Post's pickup keeps the UTC Canada Post's own reply labels it with.
    const payload = fixture('track') as unknown as [{ data: [{ trackDetails: Record<string, unknown>[] }] }];
    const details = payload[0].data[0].trackDetails;
    details.splice(details.length - 1, 0, { ...details.at(-1), track_id: '1', track_content: 'Sampleton,Shipment picked up by Canada Post',
      track_location: 'Sampleton,ON', track_date: '2026-05-30 19:20:35', track_createdate: '2026-05-31 15:00:00' });
    expect(parseYsdPostTrack(payload, NUMBER, READ_AT)!.events!.find((event) => event.description!.endsWith('picked up by Canada Post')))
      .toMatchObject({ time: '2026-05-30T19:20:35Z' });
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

  it('names SpeedX by its number, and iMile by its number on a record with one of its rows', () => {
    const payload = fixture('track');
    Object.assign(payload[0].data[0], { trackingNumber: 'SPXABC000000000001' });
    expect(parseYsdPostTrack(payload, NUMBER, READ_AT)).toMatchObject({ delivery_carrier: 'speedx', delivery_tracking_number: 'SPXABC000000000001' });
    Object.assign(payload[0].data[0], { trackingNumber: '3000000000001', consigneeCountry: 'DE' });
    expect(parseYsdPostTrack(payload, NUMBER, READ_AT)).not.toHaveProperty('delivery_carrier');
    const rows = payload[0].data[0].trackDetails;
    rows.unshift({ ...rows[0], track_location: '', track_content: 'Dear customer, your order has arrived at 【Example Center】' });
    expect(parseYsdPostTrack(payload, NUMBER, READ_AT)).toMatchObject({ delivery_carrier: 'imile', delivery_tracking_number: '3000000000001' });
  });

  it('shows a partner’s record of the last-mile number in the line’s own words, without its site and telephone', () => {
    const records = [['YWE/ WWW.YANWENEXPRESS.COM , TEL:+1 (000) 000-0000 / LAST MILE TRACKING NUMBER:YWE000000001', 'YWE000000001'],
      ['IMILE/ HTTPS://WWW.IMILE.COM/CN-ZH/EXAMPLE/TRACKING , TEL:+00 000000000 / LAST MILE TRACKING NUMBER:3000000000001', '3000000000001'],
      ['SPEEDX(US)/ HTTPS://SPEEDX.IO , TEL:+0-000-000-0000 / LAST MILE TRACKING NUMBER:SPXABC000000000001', 'SPXABC000000000001'],
      // A partner no row has named yet.
      ['EXAMPLE POST(CA)/ WWW.EXAMPLE.COM/TRACK?LANG=EN , TEL:000 / LAST MILE TRACKING NUMBER:EXA000000001', 'EXA000000001']] as const;
    for (const [content, number] of records) {
      const payload = fixture('track');
      const record = payload[0].data[0];
      const [newest] = record.trackDetails;
      // Written days after its clock, after the round and before the delivery.
      record.trackDetails.splice(1, 0, { ...newest, track_location: '', track_status: '', track_signdate: '', track_signperson: '',
        track_date: '2026-06-17 09:30:00', track_createdate: '2026-06-20 10:16:00', track_content: content });
      const event = parseYsdPostTrack(payload, NUMBER, READ_AT)!.events![1]!;
      expect(event).toMatchObject({ description: `Last mile, tracking number ${number}`, stage: 'out_for_delivery', stage_source: 'none' });
      expect(event).not.toHaveProperty('original_description');
      expect(event).not.toHaveProperty('location');
      expect(event).not.toHaveProperty('provider_code');
      // iMile's record still puts the row on Beijing's clock.
      expect(event, content).toMatchObject(content.startsWith('IMILE') ? { time: '2026-06-17T09:30:00+08:00' } : { local_time: '2026-06-17T09:30:00' });
    }
    // iMile's record names iMile for the number, though it is shown without its name.
    const payload = fixture('track');
    Object.assign(payload[0].data[0], { trackingNumber: '3000000000001', consigneeCountry: 'DE' });
    const rows = payload[0].data[0].trackDetails;
    rows.unshift({ ...rows[0], track_location: '', track_content: records[1][0] });
    expect(parseYsdPostTrack(payload, NUMBER, READ_AT)).toMatchObject({ delivery_carrier: 'imile', delivery_tracking_number: '3000000000001' });
  });

  it('keeps the row stored with the partner’s site and telephone', () => {
    const { matches } = sameInstantIdentityPolicy;
    const incoming = { stage: 'in_transit', description: 'Last mile, tracking number SPXABC000000000001', location: '', providerCode: '' };
    const stored = { ...incoming, description: 'SPEEDX(US)/ HTTPS://SPEEDX.IO , TEL:+0-000-000-/ LAST MILE TRACKING NUMBER:SPXABC000000000001' };
    expect(matches!(incoming, stored)).toBe(true);
    expect(matches!({ ...incoming, description: 'Last mile, tracking number SPXABC000000000002' }, stored)).toBe(false);
    expect(matches!(incoming, { ...stored, location: 'HK' })).toBe(false);
    expect(matches!({ ...incoming, providerCode: 'AB' }, { ...stored, providerCode: 'CD' })).toBe(false);
    // Any other row as without a policy: its words, or its place and code, at the same stage.
    const scan = { stage: 'in_transit', description: 'Arrived at facility', location: 'Sampleton, IL', providerCode: 'AB' };
    expect(matches!(scan, { ...scan, location: 'IL' })).toBe(true);
    expect(matches!(scan, { ...scan, description: 'At facility' })).toBe(true);
    expect(matches!({ ...scan, providerCode: '' }, { ...scan, description: 'At facility', providerCode: '' })).toBe(false);
    expect(matches!(scan, { ...scan, location: 'IL', stage: 'customs' })).toBe(false);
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
    // Canada Post's pickup is on the UTC Canada Post labels it with, not the city's clock.
    expect(ysdPostClock({ clock: '2026-12-08 19:20:35', written: '2026-12-09 15:00:00', content: 'Sampleton,Shipment picked up by Canada Post',
      location: 'Sampleton,ON', code: '' })).toEqual({ offset: '+00:00' });
    // Straightship's rows are on the UTC its page states, once a Straightship station has scanned the parcel; the line's own are not.
    const station = { clock: '2026-06-18 09:35:57', written: '2026-06-20 09:50:21', content: 'Package is received at a Straightship station (Sampleton, ON)',
      location: 'Canada,ON,Sampleton', code: '' };
    const issue = { clock: '2026-06-17 00:31:02', written: '2026-06-18 10:05:58', content: 'Delivery in progress-Address Issue (please e-mail to make arrangement)',
      location: 'Canada,ON,Sampleton', code: '' };
    const registration = { clock: '2026-06-08 19:56:14', written: '2026-06-10 10:56:46', content: 'Package information is created in the system', location: '', code: '' };
    for (const row of [station, issue, registration]) expect(ysdPostClock(row, [registration, station, issue]), row.content).toEqual({ offset: '+00:00' });
    expect(ysdPostClock(issue, [issue])).toBe('wall');
    const cleared = { clock: '2026-06-10 12:15:37', written: '2026-06-11 11:00:07', content: 'Released from customs: customs cleared.', location: '', code: '' };
    expect(ysdPostClock(cleared, [cleared, station])).toBe('wall');
    // iMile's rows in Germany, without a place, are on Beijing's clock; the landing's airport keeps its own.
    const centre = { clock: '2026-06-17 08:00:03', written: '2026-06-18 10:05:58', content: 'Delivery, Your order has arrived at 【DEU Z】', location: '', code: '' };
    const round = { ...centre, clock: '2026-06-17 21:45:05', content: 'Out of delivery' };
    const landing = { ...centre, clock: '2026-06-11 13:55:00', content: 'Customs cleared', location: 'AMS' };
    expect([centre, round, landing].map((row) => ysdPostClock(row, [round, centre, landing]))).toEqual(['platform', 'platform', 'wall']);
    expect(ysdPostClock(round, [round, landing])).toBe('wall');
    // A name in 【】 in another carrier's words is not iMile's.
    expect(ysdPostClock(round, [round, { ...centre, content: '【Shenzhen】Parcel departed' }])).toBe('wall');
  });

  it('maps every wording it lists, and the app reads the map', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    expect(statusMapAnswer({ carrier: 'ysd-post', providerCode: null, description: 'Out of Delivery' })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(statusMapAnswer({ carrier: 'ysd-post', providerCode: 'QGZ', description: 'In clearance processing - Import' })).toEqual({ kind: 'mapped', stage: 'customs' });
    expect(statusMapAnswer({ carrier: 'ysd-post', providerCode: null, description: 'Synthetic wording' })).toEqual({ kind: 'unknown' });
    // The destination's import clearance, then its warehouse and facility before the last mile.
    for (const [description, stage] of [['Customs clearance is in progress', 'customs'], ['Clearance processing completed - Import', 'in_transit'],
      ['Warehouse pickup', 'in_transit'], ['Arrived at facility', 'in_transit']] as const) {
      expect(statusMapAnswer({ carrier: 'ysd-post', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
    // Straightship's rows on the line to Canada, the town and province in brackets: Straightship's map, but for its record of the
    // shipper's data and its first scan, which come after the line's pickup in China.
    for (const [description, stage] of [['Package information is created in the system', 'in_transit'],
      ['Package Received with Origin Scan warehouse (Sampleton, ON)', 'in_transit'], ['Package is received at a Straightship station (Sampleton, ON)', 'in_transit'],
      ['Package will be delivered before 9:00pm (Sampleton, ON)', 'out_for_delivery'],
      ['Delivery in progress-Address Issue (please e-mail to make arrangement)', 'exception'], ['Shipment Address error has been corrected', 'in_transit'],
      ['Delivery Not Completed', 'failed_attempt'], ['Package is being returned to shipper', 'exception']] as const) {
      expect(statusMapAnswer({ carrier: 'ysd-post', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
    // A partner's record of the last-mile number keeps the stage of the scan before it, whatever partner and number it names.
    for (const record of ['YWE/ WWW.YANWENEXPRESS.COM , TEL:+1 (000) 000-/ LAST MILE TRACKING NUMBER:YWE000000000',
      'IMILE/ HTTPS://WWW.IMILE.COM/CN-ZH/EXAMPLE/TRACKING , TEL:+00 000000000/ LAST MILE TRACKING NUMBER:6000000000000',
      'SPEEDX(US)/ HTTPS://SPEEDX.IO , TEL:+0-000-000-/ LAST MILE TRACKING NUMBER:SPXEX000000000',
      'EXAMPLE POST/ HTTP://EXAMPLE.COM , TEL:000/ LAST MILE TRACKING NUMBER:EXA000000001', 'Last mile, tracking number 000000000000']) {
      expect(statusMapAnswer({ carrier: 'ysd-post', providerCode: null, description: record }), record)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage/) });
      expect(YSD_POST.notice?.(null, normalizeStatusWording(record)), record).toBe(true);
    }
    expect(YSD_POST.notice?.(null, normalizeStatusWording('IMILE/ HTTPS://WWW.IMILE.COM/CN-ZH/EXAMPLE , TEL:+00 0/ DELIVERED'))).toBe(false);
    expect(YSD_POST.notice?.(null, normalizeStatusWording('Delivered/ last mile tracking number:EXA000000001'))).toBe(false);
    expect(YSD_POST.notice?.(null, normalizeStatusWording('Shipping Order Created.'))).toBe(false);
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
