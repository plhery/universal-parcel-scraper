import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { adapter, XsExpressTracker } from './adapter.js';
import { parseXsExpressTrack, splitXsExpressRow, XS_EXPRESS_ORIGIN } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The public sample from a tracking directory's page, USPS's number its record holds, and a string
// in no shape the tracker issues.
const NUMBER = 'XSECN2201403703YQ';
const USPS = '92144902816707870008330317';
const UNKNOWN = 'ZZ0000000000ZZ';
// The lookup's moment, after the fixture's newest row.
const READ_AT = Date.parse('2026-11-25T00:00:00Z');
type Reply = ReturnType<typeof JSON.parse>;
const fixture = (name: string): Reply => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html;charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Xinshu Logistics numbers', () => {
  it('claims its own layout and reads the number out of a link to its tracker', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'xs-express', confidence: 'high' });
    expect(parseTrackingInput(`http://tms.xs-exp.com:8082/trackIndex.htm?documentCode=${NUMBER}`))
      .toMatchObject({ trackingNumber: NUMBER, carrier: 'xs-express' });
  });
});

describe('Xinshu Logistics tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number over plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('delivered')));
    await expect(new XsExpressTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER.toLowerCase()))
      .resolves.toMatchObject({ current_stage: 'delivered', delivery_carrier: 'usps' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${XS_EXPRESS_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
    expect(XS_EXPRESS_ORIGIN).toBe('http://tms.xs-exp.com:8082');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'xs-express', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('hands the parcel to USPS and reads USPS’s copies on their wall clocks, the line’s rows on Beijing’s', () => {
    const result = parseXsExpressTrack(fixture('delivered'), NUMBER, READ_AT)!;
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered, In/At Mailbox', last_update: null, last_update_local: '2022-09-07T11:12:00',
      service_name: 'US Line Registered(Economy Battery)', destination_country: 'US', delivery_carrier: 'usps', delivery_tracking_number: USPS,
    });
    const events = result.events!;
    expect(events).toHaveLength(17);
    // USPS's scans keep the minute USPS gave them, without a zone, and the place the wording ends with, its ZIP code a part of its own.
    expect(events[0]).toMatchObject({ local_time: '2022-09-07T11:12:00', description: 'Delivered, In/At Mailbox', location: 'CHARLOTTESVILLE VA, 22901', stage: 'delivered' });
    expect(events[0]).not.toHaveProperty('time');
    expect(events.find(({ stage }) => stage === 'out_for_delivery'))
      .toMatchObject({ local_time: '2022-09-07T10:47:00', description: 'Out for Delivery', location: 'CHARLOTTESVILLE VA, 22901' });
    expect(events.find(({ stage }) => stage === 'registered'))
      .toMatchObject({ local_time: '2022-08-30T16:28:00', description: 'Shipping Label Created, USPS Awaiting Item', location: 'JAMAICA NY, 11430' });
    // The line's own rows come to the second on Beijing's clock, without the country ahead of the wording.
    expect(events.find(({ provider_code: code }) => code === 'SHIPMENT'))
      .toMatchObject({ time: '2022-08-30T19:37:10+08:00', description: 'Departed from sorting center', stage: 'in_transit' });
    expect(events.find(({ provider_code: code }) => code === 'ARRIVAL'))
      .toMatchObject({ time: '2022-08-30T14:24:12+08:00', description: 'Shipment inbound in sorting center', stage: 'accepted' });
    expect(result).not.toHaveProperty('planned_events');
    expect(JSON.stringify(result)).not.toMatch(/China,/);
  });

  it('cuts the country ahead of the line’s rows and the place after USPS’s', () => {
    expect(splitXsExpressRow('China,Departed from sorting center', 'shenzhen'))
      .toEqual({ content: 'Departed from sorting center', location: 'shenzhen' });
    expect(splitXsExpressRow('Departed USPS Facility HYATTSVILLE MD 20785', 'HYATTSVILLE'))
      .toEqual({ content: 'Departed USPS Facility', location: 'HYATTSVILLE MD 20785' });
    expect(splitXsExpressRow('Departed USPS Regional Destination Facility RICHMOND VA DISTRIBUTION CENTER', 'RICHMOND VA DISTRIBUTION CENTER  '))
      .toEqual({ content: 'Departed USPS Regional Destination Facility', location: 'RICHMOND VA DISTRIBUTION CENTER' });
    // A wording whose place is not at its end keeps both as written.
    expect(splitXsExpressRow('Delivered, In/At Mailbox', 'CHARLOTTESVILLE')).toEqual({ content: 'Delivered, In/At Mailbox', location: 'CHARLOTTESVILLE' });
  });

  it('reads the no-row answer for an unknown number as not found, with no tracking page to ask', async () => {
    expect(parseXsExpressTrack(fixture('no-track'), UNKNOWN, READ_AT)).toBeNull();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('recognizes by the same lookup', async () => {
    const unknown = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track')));
    await expect(adapter(environment(unknown)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const known = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('delivered')));
    await expect(adapter(environment(known)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
  });

  it('refuses a number the tracker cannot be asked for without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['XS00', `${NUMBER},${UNKNOWN}`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads a block page as a challenge, a changed reply as a schema error and a 429 as a rate limit, never as not found', async () => {
    const block = '<html><head><title>验证码</title></head><body>aliyun_waf</body></html>';
    await expect(adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(html(block)))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(json([{ ack: 'true', data: {} }])))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'schema' });
    await expect(adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(html('', 429)))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(json([{ ack: 'false', message: '系统繁忙' }])))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('maps every wording it lists, whatever the kind code', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    }
    expect(statusMapAnswer({ carrier: 'xs-express', providerCode: 'ARRIVAL', description: 'Shipment inbound in sorting center' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'xs-express', description: 'Delivered, In/At Mailbox' })).toEqual({ kind: 'mapped', stage: 'delivered' });
  });

  it('reads the line to Europe: the transit point’s first scan as the acceptance, the partner’s centre, export declaration and flights as transit', () => {
    expect(statusMapAnswer({ carrier: 'xs-express', providerCode: 'ARRIVAL', description: 'Consignment Received At Transit Point' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    // The partner's centre named after its town is the place, and stays in the sentence that needs it.
    expect(splitXsExpressRow('Parcel received at Sample Sorting Centre.', 'Sample'))
      .toEqual({ content: 'Parcel received at Sample Sorting Centre.', location: 'Sample Sorting Centre.' });
    for (const [wording, stage] of [['DataReceived, Parcel Data Received', 'registered'], ['Parcel received at', 'in_transit'],
      ['Parcel received at Sample Town Sorting Centre.', 'in_transit'], ['Parcel departure in Sample Sorting Centre.', 'in_transit'],
      ['Customs declaration completed', 'in_transit'], ['InTransit, Parcel is leaving Airport, Parcel Leaving Port', 'in_transit'],
      ['Parcel arrives at Airport, Parcel Arrival', 'in_transit'], ['InTransit, Parcel arrives at Airport, Parcel Arrival', 'in_transit']] as const) {
      expect(statusMapAnswer({ carrier: 'xs-express', description: wording }), wording).toEqual({ kind: 'mapped', stage });
    }
  });

  it('keeps SwiftX’s scans on its hubs’ clocks and reads its label on -07:00', () => {
    // Synthetic rows: the order's data and the label, the line's own first scan, and SwiftX's first hub.
    const row = (track_id: string, track_date: string, track_createdate: string, track_content: string, track_location = '') =>
      ({ business_id: '1', system_id: '1', track_id, track_date, track_createdate, track_content, track_location });
    const reply = [{ ack: 'true', data: [{ trackingNumber: NUMBER, business_seqinvoicecode: NUMBER, consigneeCountry: 'US', trackDetails: [
      row('7', '2026-10-23 05:20:30', '2026-10-23 18:40:05', 'Arrived At Warehouse', 'US, MACON'),
      row('6', '2026-10-22 21:15:40', '2026-10-23 09:30:10', 'Departed Destination Hub', 'US, NORCROSS, ATL HUB'),
      row('5', '2026-10-21 04:40:00', '2026-10-21 18:05:20', 'Departed Origin Hub', 'US, LINDEN, EWR HUB'),
      row('4', '2026-10-20 14:25:36', '2026-10-21 02:44:10', 'Arrived at Origin Hub', 'US, LINDEN, EWR HUB'),
      row('3', '2026-10-06 16:10:25', '2026-10-06 16:10:25', 'Consignment Received At Transit Point', 'Shenzhen'),
      row('2', '2026-10-02 09:30:12', '2026-10-06 16:10:25', 'Shipment information received.'),
      row('1', '2026-10-01 18:30:17', '2026-10-08 11:20:30', 'Shipping Label Created'),
    ] }] }];
    const { events } = dateLocalClocks('xs-express', parseXsExpressTrack(reply, NUMBER, READ_AT)!);
    expect(events!.map(({ time, stage, description }) => [time, stage, description])).toEqual([
      ['2026-10-23T05:20:30-04:00', 'in_transit', 'Arrived At Warehouse'], ['2026-10-22T21:15:40-04:00', 'in_transit', 'Departed Destination Hub'],
      ['2026-10-21T04:40:00-04:00', 'in_transit', 'Departed Origin Hub'], ['2026-10-20T14:25:36-04:00', 'in_transit', 'Arrived at Origin Hub'],
      ['2026-10-06T16:10:25+08:00', 'accepted', 'Consignment Received At Transit Point'],
      ['2026-10-01T18:30:17-07:00', 'registered', 'Shipping Label Created'], ['2026-10-02T09:30:12+08:00', 'registered', 'Shipment information received.'],
    ]);
  });

  it('reads the partner’s row written once more after its kind of event as the same row', () => {
    expect(splitXsExpressRow('InTransit, Parcel processed at Sample Sorting Centre.', 'Sample'))
      .toEqual({ content: 'Parcel processed at Sample Sorting Centre.', location: 'Sample Sorting Centre.' });
    // A USPS wording that starts with its stage keeps it.
    expect(splitXsExpressRow('Delivered, In/At Mailbox CHARLOTTESVILLE VA 22901', 'CHARLOTTESVILLE').content).toBe('Delivered, In/At Mailbox');
    // Synthetic rows in the line to Europe's layout: the partner's flight and its record of the order, each twice.
    const row = (id: string, date: string, content: string) => ({ business_id: '1', system_id: '1', track_id: id, track_date: date,
      track_createdate: '2026-11-20 12:00:00', track_content: content });
    const reply = [{ ack: 'true', data: [{ trackingNumber: NUMBER, business_seqinvoicecode: NUMBER, consigneeCountry: 'AT', trackDetails: [
      row('4', '2026-11-12 09:30:00', 'Parcel is leaving Airport, Parcel Leaving Port'),
      row('3', '2026-11-12 09:30:00', 'InTransit, Parcel is leaving Airport, Parcel Leaving Port'),
      row('2', '2026-11-10 14:15:30', 'DataReceived, Parcel Data Received'),
      row('1', '2026-11-10 14:15:30', 'Parcel Data Received'),
    ] }] }];
    const events = parseXsExpressTrack(reply, NUMBER, READ_AT)!.events!;
    expect(events.map(({ description }) => description)).toEqual(['Parcel is leaving Airport, Parcel Leaving Port', 'Parcel Data Received']);
    expect(events[1]).toMatchObject({ time: '2026-11-10T14:15:30+08:00', stage: 'registered' });
  });

  it('shows no scan of a record written in one second with its delivery, and keeps rows written together without one', () => {
    // Synthetic rows in the layout of the two public records written so.
    const reply = (delivery: string, written = '2026-11-20 12:00:00') => [{ ack: 'true', data: [{ trackingNumber: NUMBER, business_seqinvoicecode: NUMBER, consigneeCountry: 'US',
      trackDetails: ([['2026-11-18 15:20:10', delivery, written], ['2026-11-16 08:05:40', 'Out for delivery'],
        ['2026-11-09 10:12:25', 'Shipment arrived in the destination country'], ['2026-11-05 09:30:15', 'Consignment Received At Transit Point']] as const)
        .map(([track_date, track_content, track_createdate = '2026-11-20 12:00:00'], index) => ({ business_id: '1', system_id: '1', track_id: `${9 - index}`,
          track_date, track_createdate, track_content })) }] }];
    expect(() => parseXsExpressTrack(reply('Delivered, Left with Individual.'), NUMBER, READ_AT)).toThrow(expect.objectContaining({
      name: 'NoHistoryError', reason: 'written_ahead', writtenAhead: expect.arrayContaining(['2026-11-18T15:20:10+08:00', '2026-11-05T09:30:15+08:00']),
      plannedEvents: expect.arrayContaining([expect.objectContaining({ stage: 'delivered' })]) }));
    expect(parseXsExpressTrack(reply('Arrival at the Facility'), NUMBER, READ_AT)).toMatchObject({ current_stage: 'in_transit', events: { length: 4 } });
    // A delivery written on its own day is a scan, and so are the rows before it.
    expect(parseXsExpressTrack(reply('Delivered, Left with Individual.', '2026-11-18 15:20:30'), NUMBER, READ_AT)).toMatchObject({ current_stage: 'delivered', events: { length: 4 } });
  });
});
