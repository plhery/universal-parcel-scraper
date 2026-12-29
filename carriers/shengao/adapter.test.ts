import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { readLateRegistrations } from '../../core/result/registration.js';
import { wordedReturnState } from '../../core/status/returnState.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ShengaoTracker } from './adapter.js';
import { parseShengaoPage, parseShengaoTrack, SHENGAO_ORIGIN } from './parser.js';
import { ENTRIES, statusMap } from './status.js';

const NUMBER = 'SA9999999980GJ';
const REFERENCE = 'XX0000000000001';
const UNKNOWN = 'SA9900000009GJ';
// The lookup's moment, after the record's newest row.
const READ_AT = Date.parse('2026-03-10T00:00:00Z');
type Reply = ReturnType<typeof JSON.parse>;
const fixture = (name: string): Reply => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html;charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('SHENGAO numbers', () => {
  it('claims SA, ten digits and GJ by its shape, reads a number out of a link to its tracker and answers to its names', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'shengao', confidence: 'high' });
    for (const path of ['trackIndex.htm', 'en/trackIndex.htm']) {
      expect(parseTrackingInput(`http://www.shengaoguojiwuliu.com:8082/${path}?documentCode=${NUMBER}`))
        .toMatchObject({ trackingNumber: NUMBER, carrier: 'shengao' });
    }
    for (const name of ['SHENGAO', '盛傲物流', 'Shengao International Logistics', '深圳市盛傲国际物流有限公司']) {
      expect(carrierIdFromName(name), name).toBe('shengao');
    }
  });
});

describe('SHENGAO tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number over plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('track')));
    await expect(new ShengaoTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER.toLowerCase()))
      .resolves.toMatchObject({ current_stage: 'in_transit' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${SHENGAO_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
    expect(SHENGAO_ORIGIN).toBe('http://www.shengaoguojiwuliu.com:8082');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'shengao', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('keeps the rows on Beijing time, a partner’s it copies outside the United States too, and shows the platform’s Chinese rows in English', () => {
    const result = parseShengaoTrack(fixture('track'), NUMBER, READ_AT)!;
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Shipment Data Processed',
      last_update: '2026-03-09T15:20:11+08:00', service_name: 'Europe and US Small Parcel-P', destination_country: 'GB',
    });
    expect(result.events!.map(({ time, description, location, provider_code, stage }) => [time, description, location, provider_code, stage])).toEqual([
      ['2026-03-09T15:20:11+08:00', 'Shipment Data Processed', 'Northgate Parcel Hub', undefined, 'in_transit'],
      ['2026-03-09T15:20:10+08:00', 'Shipment Received in Depot', 'Northgate Parcel Hub', undefined, 'in_transit'],
      ['2026-03-08T18:05:00+08:00', 'Custom clearance completed', undefined, undefined, 'in_transit'],
      ['2026-03-08T16:40:00+08:00', 'Parcel arrives at Transit Airport, Parcel Arrival', undefined, undefined, 'in_transit'],
      ['2026-03-08T16:31:00+08:00', 'Parcel arrives at Airport, Parcel Arrival', undefined, undefined, 'in_transit'],
      ['2026-03-08T11:15:00+08:00', 'Parcel is leaving Transit Airport, Parcel Leaving Port', undefined, undefined, 'in_transit'],
      ['2026-03-07T07:45:00+08:00', 'Parcel is leaving Airport, Parcel Leaving Port', undefined, undefined, 'in_transit'],
      ['2026-03-06T19:30:00+08:00', 'Parcel departure in Transit Facility, Parcel Departure', undefined, undefined, 'in_transit'],
      ['2026-03-06T18:40:00+08:00', 'Customs declaration completed', undefined, undefined, 'in_transit'],
      ['2026-03-05T02:10:33+08:00', 'Goods leave the operation center', '深圳', 'SHIPMENT', 'in_transit'],
      ['2026-03-05T02:04:51+08:00', 'Parcel departure in Shenzhen Sorting Centre.', 'Shenzhen', undefined, 'in_transit'],
      ['2026-03-04T15:12:08+08:00', 'Parcel processed at Shenzhen Sorting Centre.', 'Shenzhen', undefined, 'in_transit'],
      ['2026-03-03T22:05:37+08:00', 'Parcel received at Shenzhen Sorting Centre.', 'Shenzhen', undefined, 'in_transit'],
      ['2026-03-03T10:48:19+08:00', 'Arrived at the receiving point', '深圳', 'ARRIVAL', 'accepted'],
    ]);
    // Royal Mail's record of the parcel's data moves nothing.
    expect(result.events!.slice(0, 2).map(({ stage_source }) => stage_source)).toEqual(['none', 'carrier_map']);
    // Rows written after their clock are scans: nothing is held back as written ahead.
    expect(result.written_ahead ?? []).toEqual([]);
    expect(result.canonical_tracking_number ?? result.delivery_carrier ?? result.delivery_tracking_number).toBeUndefined();
    const text = JSON.stringify(result);
    for (const value of [REFERENCE, 'SA000']) expect(text, value).not.toContain(value);
  });

  it('finds the parcel by the shipper’s reference and names its own number', () => {
    expect(parseShengaoTrack(fixture('track'), REFERENCE, READ_AT)?.canonical_tracking_number).toBe(NUMBER);
  });

  it('reads the page’s unknown-number answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls[1]![0]).toEqual(new URL(`${SHENGAO_ORIGIN}/trackIndex.htm`));
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ method: 'POST' });
    expect(parseShengaoTrack(fixture('no-track'), UNKNOWN, READ_AT)).toBeNull();
    expect(() => parseShengaoPage(page('page-unknown'), UNKNOWN, READ_AT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // The page for one number never settles another.
    expect(() => parseShengaoPage(page('page-unknown'), NUMBER, READ_AT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads the page of a parcel shown under the shipper’s reference alone, which echoes the one number it was asked', () => {
    const $ = load(page('page-unknown'));
    $('input#codes').attr('value', `${UNKNOWN}\n`);
    $('.div_cont .danhao').text(`【${REFERENCE}】运单信息 件数:【1】`);
    const [reference, country, clock] = $('.menu_ ul').eq(1).children('li').toArray();
    $(reference).attr('title', REFERENCE).text(REFERENCE); $(country).text('GB'); $(clock).text('2026-03-01 20:28:00');
    $('.div_cont').append('<div class="difmeam"><table><tr><td>2026-03-01 20:28:00</td><td></td><td>货物电子信息已经收到</td></tr></table></div>');
    const shown = $.html();
    expect(parseShengaoPage(shown, UNKNOWN, READ_AT)).toMatchObject({ current_stage: 'registered', destination_country: 'GB', events: [{ time: '2026-03-01T20:28:00+08:00' }] });
    // The number is SHENGAO's own; another shipment's page, or one that echoes two numbers, names no parcel.
    expect(() => parseShengaoPage(shown, NUMBER, READ_AT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    $('input#codes').attr('value', `${UNKNOWN}\n${NUMBER}`);
    expect(() => parseShengaoPage($.html(), UNKNOWN, READ_AT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses a number the tracker cannot be asked for without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['SA99', 'SA9999999980GJ,SA9900000009GJ']) {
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
    await expect(adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(html('<html><body>维护中</body></html>')))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'schema' });
    await expect(adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(html('', 429)))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'rate_limited' });
    // Another failure than its unknown-number answer leaves the lookup open.
    await expect(adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(json([{ ack: 'false', message: '系统繁忙' }])))).track({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('reads the receiving point’s arrival written again after the parcel left as in transit, and keeps a first acceptance', () => {
    const payload = fixture('track');
    const record = payload[0].data[0];
    const template = record.trackDetails.at(-1);
    const rows: Array<[string, string, string]> = [
      ['2026-03-05 09:00:00', 'Arrived at the receiving point', ''],
      ['2026-03-04 18:00:00', "Package received & scanned at carrier's domestic warehouse.", ''],
      ['2026-03-04 02:00:00', '货物离开操作中心', 'SHIPMENT'],
      ['2026-03-03 10:48:19', '到达收货点', 'ARRIVAL'],
    ];
    record.trackDetails = rows.map(([date, content, kind], index) => ({ ...template, track_id: String(index + 1),
      track_date: date, track_createdate: date, track_content: content, track_kind: kind, track_location: '' }));
    Object.assign(record, { trackContent: rows[0]![1], trackDate: rows[0]![0], trackLocation: '' });
    const stages = () => parseShengaoTrack(payload, NUMBER, READ_AT)!.events!.map((event) => event.stage);
    expect(stages()).toEqual(['in_transit', 'in_transit', 'in_transit', 'accepted']);
    // A line's record of the data, dated in its words, written after the departure: a registration, which is no step back.
    record.trackDetails.splice(1, 0, { ...template, track_id: '9', track_date: '2026-03-04 20:00:00', track_createdate: '2026-03-04 20:00:00',
      track_content: '于 2026-03-04 20:00:00 收到电子信息。', track_kind: '', track_location: '' });
    expect(parseShengaoTrack(payload, NUMBER, READ_AT)!.events![1]).toMatchObject({ stage: 'registered', stage_source: 'carrier_map' });
    expect(readLateRegistrations(parseShengaoTrack(payload, NUMBER, READ_AT)!).events![1]).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'shengao', description: '于 2026-03-04 20:00:00 收到电子信息。' })).toEqual({ kind: 'mapped', stage: 'registered' });
    record.trackDetails.splice(1, 1);
    // With no acceptance before it, the arrival is the parcel's acceptance, even under rows its clock sorts it after.
    record.trackDetails = record.trackDetails.slice(0, 3);
    expect(stages()).toEqual(['accepted', 'in_transit', 'in_transit']);
  });

  it('keeps the stage of the scan before a row shown by its place alone, a country\'s code, and before a booked flight', () => {
    const payload = fixture('track');
    const record = payload[0].data[0];
    const template = record.trackDetails.at(-1);
    const rows: Array<[string, string, string]> = [
      ['2026-03-06 09:00:00', 'Expected flight date is 3-8.', ''],
      ['2026-03-05 20:00:00', 'Package being sent to the airport for flight arrangement.', ''],
      ['2026-03-05 18:30:00', '', 'CN'],
      ['2026-03-05 18:30:00', 'Package has been packed and shipped.', ''],
      ['2026-03-05 12:00:00', 'exit customs clearance complete', ''],
      ['2026-03-04 02:00:00', '货物离开操作中心', ''],
      ['2026-03-03 10:00:00', '到达收货点', ''],
    ];
    record.trackDetails = rows.map(([date, content, location], index) => ({ ...template, track_id: String(index + 1), track_date: date,
      track_createdate: date, track_content: content, track_kind: '', track_location: location }));
    Object.assign(record, { trackContent: rows[0]![1], trackDate: rows[0]![0], trackLocation: '' });
    const result = parseShengaoTrack(payload, NUMBER, READ_AT)!;
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events!.slice(0, 4).map(({ description, location, stage, stage_source }) => [description, location, stage, stage_source])).toEqual([
      ['Expected flight date is 3-8.', undefined, 'in_transit', 'none'],
      ['Package being sent to the airport for flight arrangement.', undefined, 'in_transit', 'carrier_map'],
      ['CN', undefined, 'in_transit', 'none'],
      ['Package has been packed and shipped.', undefined, 'in_transit', 'carrier_map'],
    ]);
    for (const description of ['CN', 'Expected flight date is 11-20.']) {
      expect(statusMapAnswer({ carrier: 'shengao', description }), description).toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage/) });
    }
  });

  it('keeps the stage before the estimated take-off and landing, dated when the line wrote them, not on the day they name', () => {
    const payload = fixture('track');
    const record = payload[0].data[0];
    const template = record.trackDetails.at(-1);
    const rows: Array<[string, string]> = [
      ['2026-03-08 10:15:00', 'Flight ETA Mar? 9.'],
      ['2026-03-08 10:05:00', 'The flight has departed Mar? 8.'],
      ['2026-03-06 06:30:00', 'Flight ETD Mar? 8.'],
      ['2026-03-05 20:10:00', 'Awaiting flight assignment.'],
      ['2026-03-05 17:40:00', 'Handed over to airline.'],
      ['2026-03-03 10:00:00', '到达收货点'],
    ];
    record.trackDetails = rows.map(([date, content], index) => ({ ...template, track_id: String(index + 1), track_date: date,
      track_createdate: date, track_content: content, track_kind: '', track_location: '' }));
    Object.assign(record, { trackContent: rows[0]![1], trackDate: rows[0]![0], trackLocation: '' });
    const result = parseShengaoTrack(payload, NUMBER, READ_AT)!;
    expect(result.events!.slice(0, 5).map(({ time, description, stage, stage_source }) => [time, description, stage, stage_source])).toEqual([
      ['2026-03-08T10:15:00+08:00', 'Flight ETA Mar? 9.', 'in_transit', 'none'],
      ['2026-03-08T10:05:00+08:00', 'The flight has departed Mar? 8.', 'in_transit', 'carrier_map'],
      ['2026-03-06T06:30:00+08:00', 'Flight ETD Mar? 8.', 'in_transit', 'none'],
      ['2026-03-05T20:10:00+08:00', 'Awaiting flight assignment.', 'in_transit', 'carrier_map'],
      ['2026-03-05T17:40:00+08:00', 'Handed over to airline.', 'in_transit', 'carrier_map'],
    ]);
    for (const description of ['Flight ETD Mar? 8.', 'Flight ETA Apr 23.', '预计3.8日起飞', '预计11.23日起飞']) {
      expect(statusMapAnswer({ carrier: 'shengao', description }), description).toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage/) });
    }
  });

  it('reads a parcel sent back within China as on its way back to the sender', () => {
    const payload = fixture('track');
    const record = payload[0].data[0];
    const template = record.trackDetails.at(-1);
    const rows: Array<[string, string, string]> = [['2026-03-08 21:15:00', 'Domestic return', ''], ['2026-03-03 11:00:00', '货物离开操作中心', 'SHIPMENT'],
      ['2026-03-02 22:00:00', '到达收货点', 'ARRIVAL']];
    record.trackDetails = rows.map(([date, content, kind], index) => ({ ...template, track_id: String(index + 1), track_date: date,
      track_createdate: date, track_content: content, track_kind: kind, track_location: kind ? '深圳' : '' }));
    Object.assign(record, { trackContent: rows[0]![1], trackDate: rows[0]![0], trackLocation: '' });
    const result = parseShengaoTrack(payload, NUMBER, READ_AT)!;
    expect(result.current_stage).toBe('exception');
    expect(result.events!.map(({ stage, description }) => [stage, wordedReturnState(description)])).toEqual([
      ['exception', 'under_way'], ['in_transit', undefined], ['accepted', undefined]]);
  });

  it("keeps a parcel delivered when Royal Mail's record of its data comes after the delivery", () => {
    const payload = fixture('track');
    const record = payload[0].data[0];
    const template = record.trackDetails.at(-1);
    const rows: Array<[string, string]> = [
      ['2026-03-10 22:00:00', 'Shipment Data Processed'],
      ['2026-03-10 19:00:00', 'Delivered'],
      ['2026-03-10 16:30:00', 'Shipment Data Processed'],
      ['2026-03-10 12:00:00', 'Out for Delivery'],
    ];
    record.trackDetails = rows.map(([date, content], index) => ({ ...template, track_id: String(index + 1), track_date: date,
      track_createdate: date, track_content: content, track_kind: '', track_location: 'GB' }));
    Object.assign(record, { trackContent: rows[0]![1], trackDate: rows[0]![0], trackLocation: 'GB' });
    const result = parseShengaoTrack(payload, NUMBER, Date.parse('2026-03-11T00:00:00Z'))!;
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(result.events!.map(({ stage }) => stage)).toEqual(['delivered', 'delivered', 'out_for_delivery', 'out_for_delivery']);
    expect(statusMapAnswer({ carrier: 'shengao', description: 'Shipment Data Processed' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/data, which moves nothing/) });
  });

  it('shows a partner\'s words once, without the place it writes after them', () => {
    const payload = fixture('track');
    const record = payload[0].data[0];
    const template = record.trackDetails.at(-1);
    const rows: Array<[string, string, string]> = [
      ['2026-03-07 05:47:45', 'Leave Airport of Departure ,SZX,Leave Airport of Departure', 'SZX'],
      ['2026-03-06 19:36:19', 'Handover to airline,CN,Handover to airline', 'CN'],
      ['2026-03-06 17:47:45', 'Export customs clearance completed,CN,Export customs clearance completed', 'CN'],
      ['2026-03-05 17:40:30', 'Pick Up,SZX', 'SZX'],
    ];
    record.trackDetails = rows.map(([date, content, location], index) => ({ ...template, track_id: String(index + 1), track_date: date,
      track_createdate: date, track_content: content, track_kind: '', track_location: location }));
    Object.assign(record, { trackContent: rows[0]![1], trackDate: rows[0]![0], trackLocation: 'SZX' });
    const result = parseShengaoTrack(payload, NUMBER, READ_AT)!;
    expect(result.last_status_text).toBe('Leave Airport of Departure');
    expect(result.events!.map(({ description, location, stage, stage_source }) => [description, location, stage, stage_source])).toEqual([
      ['Leave Airport of Departure', 'SZX', 'in_transit', 'carrier_map'],
      ['Handover to airline', 'CN', 'in_transit', 'carrier_map'],
      ['Export customs clearance completed', 'CN', 'in_transit', 'carrier_map'],
      ['Pick Up', 'SZX', 'in_transit', 'carrier_map'],
    ]);
    // The row stored with the place is taken over, at its place alone.
    const policy = sameInstantIdentityPolicy('shengao', { supportsScanMatching: true });
    const shown = { stage: 'in_transit', description: 'Handover to airline', location: 'CN', providerCode: '' };
    expect(policy?.matches?.(shown, { ...shown, description: rows[1]![1] })).toBe(true);
    expect(policy?.matches?.({ ...shown, location: 'HK' }, { ...shown, description: rows[1]![1] })).toBe(false);
    const takeOff = { ...shown, description: 'Leave Airport of Departure', location: 'SZX' };
    expect(policy?.matches?.(takeOff, { ...takeOff, description: rows[0]![1] })).toBe(true);
    expect(statusMap.stage(null, 'arrive airport of destination ,us,arrive airport of destination')).toBe('in_transit');
  });

  it('shows once each row of a history the line wrote a second time, to the minute and with its places in the words alone', () => {
    const payload = fixture('track');
    const record = payload[0].data[0];
    const template = record.trackDetails.at(-1);
    const landed = 'Shipment has arrived in the destination region and is awaiting customs clearance.';
    const rows: Array<[string, string, string]> = [
      ['2026-03-08 09:20:41', landed, 'US'],
      ['2026-03-08 09:20:00', `US,${landed}`, ''],
      ['2026-03-06 08:10:25', 'Handover to airline,CN,Handover to airline', 'CN'],
      ['2026-03-06 08:10:00', 'Handover to airline,CN,Handover to airline', ''],
      ['2026-03-05 13:30:12', 'Pick Up,SZX', 'SZX'],
      ['2026-03-05 13:30:00', 'Pick Up,SZX', ''],
      ['2026-03-05 11:15:00', 'Operation center out of warehouse', ''],
      // Its only copy, in another minute than the airline's: it stays.
      ['2026-03-04 16:45:00', 'Handover to airline,CN,Handover to airline', ''],
    ];
    record.trackDetails = rows.map(([date, content, location], index) => ({ ...template, track_id: String(index + 1), track_date: date,
      track_createdate: date, track_content: content, track_kind: '', track_location: location }));
    Object.assign(record, { trackContent: rows[0]![1], trackDate: rows[0]![0], trackLocation: 'US' });
    const result = parseShengaoTrack(payload, NUMBER, READ_AT)!;
    expect(result).toMatchObject({ current_stage: 'customs', last_status_text: landed });
    expect(result.events!.map(({ time, description, location, stage }) => [time, description, location, stage])).toEqual([
      ['2026-03-08T09:20:41+08:00', landed, 'US', 'customs'],
      ['2026-03-06T08:10:25+08:00', 'Handover to airline', 'CN', 'in_transit'],
      ['2026-03-05T13:30:12+08:00', 'Pick Up', 'SZX', 'in_transit'],
      ['2026-03-05T11:15:00+08:00', 'Operation center out of warehouse', undefined, 'in_transit'],
      ['2026-03-04T16:45:00+08:00', 'Handover to airline,CN,Handover to airline', undefined, 'in_transit'],
    ]);
    // The row as an earlier release stored it, by the map.
    expect(statusMapAnswer({ carrier: 'shengao', description: `US,${landed}` })).toEqual({ kind: 'mapped', stage: 'customs' });
    expect(statusMap.stage(null, 'us,synthetic step')).toBeUndefined();
  });

  it('gives JFK its city back, which the line writes without its first word', () => {
    const payload = fixture('track');
    const record = payload[0].data[0];
    const template = record.trackDetails.at(-1);
    const rows: Array<[string, string, string]> = [
      ['2026-03-08 11:15:00', 'Your item customs clearance completed', 'York'],
      ['2026-03-08 10:15:00', 'Arrived at US NY York John F. Kennedy International Airport', 'York'],
      ['2026-03-06 06:30:00', 'Shipment Data Processed', 'York'],
    ];
    record.trackDetails = rows.map(([date, content, location], index) => ({ ...template, track_id: String(index + 1), track_date: date,
      track_createdate: date, track_content: content, track_kind: '', track_location: location }));
    Object.assign(record, { trackContent: rows[0]![1], trackDate: rows[0]![0], trackLocation: 'York' });
    expect(parseShengaoTrack(payload, NUMBER, READ_AT)!.events!.map(({ location }) => location)).toEqual(['New York, NY', 'New York, NY', 'York']);
    const policy = sameInstantIdentityPolicy('shengao', { supportsScanMatching: true });
    const cleared = { stage: 'in_transit', description: 'Your item customs clearance completed', location: 'New York, NY', providerCode: '' };
    expect(policy?.matches?.(cleared, { ...cleared, location: 'York' })).toBe(true);
    expect(policy?.matches?.(cleared, { ...cleared, location: 'Yorktown' })).toBe(false);
  });

  it('keeps GOFO’s wall clock on its rows in the United States, which the platform writes days later, and its station’s zone', () => {
    const payload = fixture('track');
    const record = payload[0].data[0];
    const template = record.trackDetails.at(-1);
    // [clock, written, wording, place]
    const rows: Array<[string, string, string, string]> = [
      ['2026-03-12 15:59:19', '2026-03-14 17:30:03', 'Delivered, Door/Yard.', 'Exampleville, TX'],
      ['2026-03-12 06:14:49', '2026-03-14 17:30:03', 'Out for Delivery(中文:Out for Delivery)', 'Exampleville, TX'],
      ['2026-03-11 23:59:47', '2026-03-14 17:30:03', 'Departed GOFO Regional Hub(中文:Departed GOFO Regional Hub)', 'Lewisville, TX'],
      // Written less than twelve hours after its clock: on a US clock the scan would come after its writing.
      ['2026-03-10 09:00:00', '2026-03-10 17:00:00', 'Arrived at GOFO Regional Hub(中文:Arrived at GOFO Regional Hub)', 'Carteret, NJ'],
      ['2026-03-09 13:36:36', '2026-03-09 16:11:13', '包裹清关中', 'US'],
      ['2026-03-03 10:00:00', '2026-03-03 10:00:00', '到达收货点', '深圳'],
    ];
    record.trackDetails = rows.map(([date, written, content, location], index) => ({ ...template, track_id: String(index + 1),
      track_date: date, track_createdate: written, track_content: content, track_kind: '', track_location: location }));
    Object.assign(record, { trackContent: rows[0]![2], trackDate: rows[0]![0], trackLocation: rows[0]![3], consigneeCountry: 'US' });
    const result = parseShengaoTrack(payload, NUMBER, Date.parse('2026-03-15T00:00:00Z'))!;
    expect(result.events!.slice(0, 5).map(({ local_time, time, time_zone, time_zone_basis, location }) =>
      [local_time, time, time_zone, time_zone_basis, location])).toEqual([
      // A town GOFO lists no station for keeps its wall clock, which the place dates.
      ['2026-03-12T15:59:19', undefined, undefined, undefined, 'Exampleville, TX'],
      ['2026-03-12T06:14:49', undefined, undefined, undefined, 'Exampleville, TX'],
      ['2026-03-11T23:59:47', '2026-03-11T23:59:47-05:00', 'America/Chicago', 'place', 'Lewisville, TX'],
      [undefined, '2026-03-10T09:00:00+08:00', undefined, undefined, 'Carteret, NJ'],
      [undefined, '2026-03-09T13:36:36+08:00', undefined, undefined, 'US'],
    ]);
  });

  it('keeps SwiftX’s scans in the United States on their towns’ wall clocks, once its first hub took the parcel', () => {
    const payload = fixture('track');
    const record = payload[0].data[0];
    const template = record.trackDetails.at(-1);
    const read = (...rows: Array<[string, string, string, string]>) => {
      record.trackDetails = rows.map(([date, written, content, location], index) => ({ ...template, track_id: String(index + 1), track_date: date,
        track_createdate: written, track_content: content, track_kind: '', track_location: location }));
      Object.assign(record, { trackContent: rows[0]![2], trackDate: rows[0]![0], trackLocation: rows[0]![3], consigneeCountry: 'US' });
      return parseShengaoTrack(payload, NUMBER, Date.parse('2026-03-15T00:00:00Z'))!.events!.map(({ time, local_time, stage }) => [time ?? local_time, stage]);
    };
    const warehouse: [string, string, string, string] = ['2026-03-12 07:05:07', '2026-03-13 10:00:00', 'Arrived At Warehouse', 'BENSENVILLE'];
    expect(read(['2026-03-12 08:16:29', '2026-03-13 10:00:00', 'Out for Delivery', 'BENSENVILLE'], warehouse,
      // Written too soon after its digits for a US clock.
      ['2026-03-11 14:05:46', '2026-03-11 20:00:00', 'Arrived at Destination Hub', 'BENSENVILLE'],
      ['2026-03-10 11:27:32', '2026-03-13 10:00:00', 'Arrived at Origin Hub', 'LINDEN'],
      ['2026-03-09 16:45:23', '2026-03-09 16:45:30', 'In Transit to Service Provider', 'Brooklyn'])).toEqual([
      ['2026-03-12T08:16:29', 'out_for_delivery'], ['2026-03-12T07:05:07', 'in_transit'], ['2026-03-11T14:05:46+08:00', 'in_transit'],
      ['2026-03-10T11:27:32', 'in_transit'], ['2026-03-09T16:45:23+08:00', 'in_transit']]);
    expect(read(warehouse)).toEqual([['2026-03-12T07:05:07+08:00', 'in_transit']]);
  });

  it('keeps Royal Mail’s, La Poste’s and the final deliverer’s clocks, and leaves an office’s rows without GB on Beijing’s', () => {
    const read = (country: string, ...rows: Array<[string, string, string]>) => {
      const payload = fixture('track');
      const record = payload[0].data[0];
      const template = record.trackDetails.at(-1);
      record.trackDetails = rows.map(([date, content, location], index) => ({ ...template, track_id: String(index + 1), track_date: date,
        track_createdate: '2026-03-14 18:00:00', track_content: content, track_kind: '', track_location: location }));
      Object.assign(record, { trackContent: rows[0]![1], trackDate: rows[0]![0], trackLocation: rows[0]![2], consigneeCountry: country });
      return parseShengaoTrack(payload, NUMBER, Date.parse('2026-03-15T00:00:00Z'))!.events!.map(({ time, local_time }) => time ?? local_time);
    };
    expect(read('GB', ['2026-03-13 12:15:00', 'DELIVERED', 'GB'], ['2026-03-13 08:40:00', 'OUT FOR DELIVERY', 'GB SAMPLE DO'],
      ['2026-03-12 22:10:00', 'Shipment Received in Depot', 'Sample MC'], ['2026-03-11 20:00:00', 'ARRIVED AT DESTINATION AIRPORT', 'GB'])).toEqual([
      '2026-03-13T12:15:00+00:00', '2026-03-13T08:40:00+00:00', '2026-03-12T22:10:00+08:00', '2026-03-11T20:00:00+08:00']);
    expect(read('FR', ['2026-03-13 12:15:00', 'your parcel has been delivered in your letter box.', 'sample town,fr'])).toEqual(['2026-03-13T12:15:00+01:00']);
    expect(read('GB', ['2026-03-13 12:15:00', 'Delivered', ''], ['2026-03-13 08:40:00', 'Out for Delivery', ''],
      ['2026-03-11 20:00:00', 'Delivery to final service provider', ''])).toEqual(['2026-03-13T12:15:00', '2026-03-13T08:40:00', '2026-03-11T20:00:00+08:00']);
    // Without that hand-over, a round without a place is not known to be on the destination's clock.
    expect(read('GB', ['2026-03-13 12:15:00', 'Delivered', ''])).toEqual(['2026-03-13T12:15:00+08:00']);
  });

  it('reads China Post’s scans on the EMS line by China Post’s map, whatever office they name', () => {
    const payload = fixture('track');
    const record = payload[0].data[0];
    const template = record.trackDetails.at(-1);
    const rows: Array<[string, string]> = [
      ['2026-03-09 10:00:00', '到达境外自提点'],
      ['2026-03-08 10:00:00', '离开【示例国】处理中心'],
      ['2026-03-07 10:00:00', '境外进口海关放行'],
      ['2026-03-06 10:00:00', '境外进口海关留存待验(等待补充文件)'],
      ['2026-03-05 10:00:00', '送交境外进口海关'],
      ['2026-03-04 10:00:00', '飞机进港'],
      ['2026-03-03 10:00:00', '【示例市国际互换局】已出口直封'],
      ['2026-03-02 10:00:00', '送交出口海关'],
      ['2026-03-01 10:00:00', '邮件离开【示例揽投部】，正在发往【示例市】'],
      ['2026-02-28 10:00:00', '到达收货点'],
    ];
    record.trackDetails = rows.map(([date, content], index) => ({ ...template, track_id: String(index + 1), track_date: date,
      track_createdate: date, track_content: content, track_kind: '', track_location: '' }));
    Object.assign(record, { trackContent: rows[0]![1], trackDate: rows[0]![0], trackLocation: '' });
    const result = parseShengaoTrack(payload, NUMBER, READ_AT)!;
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map' });
    expect(result.events!.map(({ stage, stage_source }) => [stage, stage_source])).toEqual([
      ['ready_for_pickup', 'carrier_map'], ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'], ['customs', 'carrier_map'],
      ['customs', 'carrier_map'], ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'], ['customs', 'carrier_map'],
      ['in_transit', 'carrier_map'], ['accepted', 'carrier_map'],
    ]);
    for (const description of ['邮件到达【示例市邮件处理中心】', '邮件已在【示例揽投部】完成分拣，准备发出', '邮件离开【示例市国际互换局】',
      '邮件离开【示例市邮件处理中心】，正在发往下一站', '已交承运商运输', '航空公司接收', '航空公司启运', '到达寄达地', '到达寄达地处理中心',
      '到达境外经转局', '出口海关/放行', 'Customs clearance completed.']) {
      expect(statusMapAnswer({ carrier: 'shengao', description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    for (const description of ['境外进口海关留存待验(因不明原因被边境机构/安全部门扣留)', 'The package is urrently undergoing customs clearance.']) {
      expect(statusMapAnswer({ carrier: 'shengao', description }), description).toEqual({ kind: 'mapped', stage: 'customs' });
    }
  });

  it('maps every wording it lists, in Chinese and in the English it shows, and the app reads the map', () => {
    for (const entry of ENTRIES) {
      expect(statusMap.stage(entry.code ?? null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage ?? undefined);
      if (entry.english) expect(statusMap.stage(null, normalizeStatusWording(entry.english)), entry.english).toBe(entry.stage ?? undefined);
    }
    expect(statusMapAnswer({ carrier: 'shengao', providerCode: 'ARRIVAL', description: '到达收货点' })).toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'shengao', providerCode: 'ARRIVAL', description: 'Arrived at the receiving point' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'shengao', description: 'Shipment Received in Depot' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The bilingual line's warehouse in China takes the parcel on after SHENGAO's own receipt: no second acceptance.
    expect(statusMapAnswer({ carrier: 'shengao', description: "Package received & scanned at carrier's domestic warehouse." }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'shengao', description: '货物在目的地港清关中: The cargo is currently under customs clearance at the destination port' }))
      .toEqual({ kind: 'mapped', stage: 'customs' });
    expect(statusMapAnswer({ carrier: 'shengao', description: '货物在清关【customs clearance in progress】' })).toEqual({ kind: 'mapped', stage: 'customs' });
    expect(statusMapAnswer({ carrier: 'shengao', description: '货物已完成清关【the goods have completed customs clearance】' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'shengao', description: 'Out for Delivery' })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(statusMapAnswer({ carrier: 'shengao', description: 'Delivered' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    // The UK courier's rows on the delivery day, as the line copies them.
    expect(statusMapAnswer({ carrier: 'shengao', description: 'Due to be delivered today' })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(statusMapAnswer({ carrier: 'shengao', description: 'Delivered to Safeplace' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    // A partner's pickup days after the receiving point's arrival takes the parcel on: no second acceptance.
    expect(statusMapAnswer({ carrier: 'shengao', description: 'The package has been picked up' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The take-off its short rows date by month and day, whichever day they name.
    for (const description of ['The flight has departed Mar? 8.', 'The flight has departed Apr 23.']) {
      expect(statusMapAnswer({ carrier: 'shengao', description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'shengao', description: 'The flight has departed and is on its way' })).toEqual({ kind: 'unknown' });
    // The landing, its pallets still to be broken down before customs has the parcel.
    expect(statusMapAnswer({ carrier: 'shengao', description: 'The flight has landed and is awaiting panel removal.' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The hand-over to the last mile in Chinese with its English after it, and a facility of the last mile's after its origin one.
    for (const description of ['货物已交运输商 （The goods have been handed over to the carrier.）', 'Processing at Designated Facility']) {
      expect(statusMapAnswer({ carrier: 'shengao', description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // The export clearance under way in China is a routine step; the clearance agent abroad, after the airport's code, is customs.
    expect(statusMapAnswer({ carrier: 'shengao', description: 'Domestic customs clearance in progress.' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'shengao', description: 'XXX, Customs clearance agent received the shipment in destnation country.' }))
      .toEqual({ kind: 'mapped', stage: 'customs' });
    expect(statusMapAnswer({ carrier: 'shengao', description: 'Released from customs: customs cleared.' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The wait for the import clearance, the release before the hand-over, and the deliverer's pickup, cut or whole.
    expect(statusMapAnswer({ carrier: 'shengao', description: '包裹已抵达目的国家等待清关' })).toEqual({ kind: 'mapped', stage: 'customs' });
    for (const description of ['包裹已清关完成等待交付邮局', 'Package picked up by last-mile carrie', 'Package picked up by last-mile carrier']) {
      expect(statusMapAnswer({ carrier: 'shengao', description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });
});
