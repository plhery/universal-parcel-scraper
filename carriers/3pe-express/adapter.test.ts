import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseThreePeReply } from './parser.js';
import { statusMap, threePeStage } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const inTransit = fixture('in-transit.json');
const reply = JSON.parse(found);
const row = reply.data[0];
const withRow = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, data: [{ ...row, ...fields }] });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('3PE Express', () => {
  it('takes the firm’s names', () => {
    for (const name of ['3PE Express', '3PE Express Inc', '3peex']) expect(carrierIdFromName(name), name).toBe('3pe-express');
  });

  it('reads the shown scans newest first at their hour offsets, in English where the reply gives it, and the last-mile carrier', () => {
    const result = parseThreePeReply(found, ' 3pe0100000000017 ');
    expect(result.events!.map(({ time, location, description }) => [time, location, description])).toEqual([
      ['2026-03-12T19:21:00.000Z', 'Example City, NY', 'Delivered, in/at mailbox'],
      ['2026-03-12T12:02:00.000Z', 'Example City, NY', 'Out for delivery'],
      ['2026-03-10T14:40:00.000Z', 'New York', 'Customs clearance completed'],
      ['2026-03-09T23:15:00.000Z', 'New York', 'Arrived in destination country'],
      ['2026-03-06T08:05:00.000Z', '深圳', '已揽收'],
      ['2026-03-05T02:00:00.000Z', '深圳', '已收到电子信息'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered, in/at mailbox',
      last_update: '2026-03-12T19:21:00.000Z', expected_delivery: null, delivery_carrier: 'usps', delivery_tracking_number: '9400111201080805483016',
      delivered_at: '2026-03-12T19:21:00.000Z', delivery_note: 'in/at mailbox' });
    expect(viewerText({ ...result, events: [], last_status_text: null })).not.toContain('mailbox');
    expect(result.events![1]).toMatchObject({ stage: 'out_for_delivery' });
  });

  it('reads a public parcel: scans in English at their offsets, and GOFO by the number it carries', () => {
    const result = parseThreePeReply(inTransit, '1ST18901316934');
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'In transit',
      last_update: '2026-12-21T14:08:26.000Z', delivery_carrier: 'gofo', delivery_tracking_number: 'GFUS01089823117568' });
    expect(result.events!.map(({ time, stage }) => [time, stage]).slice(-3)).toEqual([
      ['2026-12-18T11:53:54.000Z', 'in_transit'], ['2026-12-18T11:10:47.000Z', 'accepted'], ['2026-12-16T01:35:10.000Z', 'registered']]);
    expect(result.events).toHaveLength(10);
    const other = JSON.parse(inTransit);
    other.data[0].carrierNo = '9400111201080805483016';
    expect(parseThreePeReply(JSON.stringify(other), '1ST18901316934')).not.toHaveProperty('delivery_carrier');
  });

  it('reads the scans by wording, then by the ERP’s code, and shows UPS’s in English', () => {
    const scan = (localCode: string, description: string) => ({ trackTime: '2026-03-06 16:05:00', timezone: 8, localCode, location: 'SZ', description });
    const stage = (localCode: string, description: string) => {
      const { current_stage, events } = parseThreePeReply(withRow({ trackDetailList: [scan(localCode, description)] }), '3PE0100000000017');
      return [current_stage, events![0]!.provider_code, events![0]!.description, events![0]!.original_description];
    };
    expect(stage('OK', '已递送')).toEqual(['delivered', 'OK', 'Delivered', '已递送']);
    // GOFO's delivery, with where it left the parcel.
    expect(threePeStage('OK', 'Delivered, Door/Yard.')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(stage('OT', '准备今天递送')).toEqual(['out_for_delivery', 'OT', 'Out For Delivery Today', '准备今天递送']);
    // UPS loads the van of the round, GOFO a truck between two facilities, under one code.
    expect(stage('LD', 'Loaded on Delivery Vehicle')).toEqual(['out_for_delivery', 'LD', 'Loaded on Delivery Vehicle', undefined]);
    expect(stage('LD', '已装上递送车辆')).toEqual(['out_for_delivery', 'LD', 'Loaded on Delivery Vehicle', '已装上递送车辆']);
    expect(stage('LD', 'Loaded on Vehicle')).toEqual(['in_transit', 'LD', 'Loaded on Vehicle', undefined]);
    // GOFO's hub, copied under the codes of a facility.
    expect(stage('AL', 'Parcel received by transit facility.').slice(0, 1)).toEqual(['in_transit']);
    expect(stage('AL', 'Arrived at GOFO Regional Hub')).toEqual(['in_transit', 'AL', 'Arrived at GOFO Regional Hub', undefined]);
    expect(statusMap.stage('DF', 'departed gofo regional hub')).toBe('in_transit');
    // An agent's remark, "at the destination, the airline is still sorting the cargo".
    expect(stage('AD', '已抵达目的地，等待航司理好货物')).toEqual(['in_transit', 'AD', '已抵达目的地，等待航司理好货物', undefined]);
    // The last mile's round comes under the code of a movement.
    expect(stage('IT', 'Out for Delivery')[0]).toBe('out_for_delivery');
    expect(stage('XX', '示例')[0]).toBeUndefined();
  });

  it('keeps the stage and the headline under a notice', () => {
    const scans = [{ trackTime: '2026-03-12 19:21:30', localCode: 'TF', description: 'Tariff Feedback' },
      { trackTime: '2026-03-12 19:21:00', localCode: 'OK', description: 'Delivered' },
      { trackTime: '2026-03-04 10:00:00', timezone: 8, localCode: 'FE', location: 'SZ', description: 'Airline Handover Exception' }];
    const read = (trackDetailList: unknown[]) => parseThreePeReply(withRow({ trackDetailList }), '3PE0100000000017');
    expect(read(scans)).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update_local: '2026-03-12T19:21:00' });
    // A delivery on a wall clock alone is no instant, and one without a spot leaves the parcel nowhere.
    for (const field of ['delivered_at', 'delivery_note']) expect(read(scans)).not.toHaveProperty(field);
    expect(read(scans).events!.map(({ stage }) => stage)).toEqual([undefined, 'delivered', undefined]);
  });

  it('reads a failed round on its town’s clock, whatever offset it states, and orders wall clocks beside the scans around them', () => {
    const result = parseThreePeReply(withRow({ detail: { guoJia: 'US' }, trackDetailList: [
      { trackTime: '2026-03-13 01:35:00', timezone: -5, description: 'Processing at Designated Facility', location: 'Example City, NJ 00000' },
      { trackTime: '2026-03-12 14:57:00', timezone: 8, description: 'Delivery Failed', location: 'Example City' },
      { trackTime: '2026-03-12 10:27:00', timezone: -5, description: 'Attempted Delivery: No access', location: 'Example City, NC 00000' },
      { trackTime: '2026-03-12 06:39:00', timezone: -5, description: 'Out for Delivery', location: 'Example City, NC 00000' }] }), '3PE0100000000017');
    expect(result.events!.map(({ time, local_time, stage }) => [time ?? local_time, stage])).toEqual([
      ['2026-03-13T06:35:00.000Z', 'in_transit'], ['2026-03-12T14:57:00', 'failed_attempt'],
      ['2026-03-12T15:27:00.000Z', 'failed_attempt'], ['2026-03-12T11:39:00.000Z', 'out_for_delivery']]);
    expect(result.destination_country).toBe('US');
    expect(parseThreePeReply(withRow({ detail: { guoJia: 'nowhere' } }), '3PE0100000000017')).not.toHaveProperty('destination_country');
  });

  it('dates an agent’s remark in Chinese at the country ahead on China’s clock', () => {
    const remark = (row: object) => {
      const { time, local_time } = parseThreePeReply(withRow({ trackDetailList: [{ trackTime: '2026-03-06 09:30:00', ...row }] }), '3PE0100000000017').events![0]!;
      return time ?? local_time;
    };
    const wording = '已抵达目的地，等待通知提货';
    // Also the remark shown in English: as a wall clock of the US it was a scan yet to come.
    const translated = '已清关放行，已交服务商，后续请关注官网查询运转信息，请知悉。';
    for (const description of [wording, translated]) expect(remark({ description, location: 'US' })).toBe('2026-03-06T01:30:00.000Z');
    expect(remark({ description: wording, location: 'US', timezone: -5 })).toBe('2026-03-06T14:30:00.000Z');
    // At home its wall clock says the same; at a town, in English and in UPS's words in Chinese the clock is the place's.
    for (const row of [{ description: wording, location: 'CN' }, { description: wording, location: 'Example City, NJ 00000' }, { description: 'Import Scan', location: 'US' },
      { description: '离开设施', location: 'US' }]) {
      expect(remark(row)).toBe('2026-03-06T09:30:00');
    }
  });

  it('writes a place’s end once, and an origin airport by its city', () => {
    const place = (location: string) => parseThreePeReply(withRow({ trackDetailList: [{ trackTime: '2026-03-06 16:05:00', description: 'Import Scan', location }] }), '3PE0100000000017').events![0]!.location;
    expect(['BUD BUD', 'Example City, NJ 00000 NJ 00000', 'EXAMPLE CITY,TX,US EXAMPLE CITY,TX,US', 'JAMAICA United States ', 'New York NY 00000'].map(place))
      .toEqual(['BUD', 'Example City, NJ 00000', 'EXAMPLE CITY,TX,US', 'JAMAICA United States', 'New York NY 00000']);
    // An airport named by its city's pinyin initials.
    expect(['NJ international airport', 'EZ international airport', 'GZ international airport', 'Example international airport'].map(place))
      .toEqual(['Nanjing international airport', 'Ezhou international airport', 'Guangzhou international airport', 'Example international airport']);
    // A scan made in the system names no place.
    expect(place('Online ')).toBeUndefined();
  });

  it('names the last mile by its number when the row names 3PE’s group or an agent', () => {
    const partner = (carrier: string, carrierNo: string) => parseThreePeReply(withRow({ carrier, carrierNo }), '3PE0100000000017').delivery_carrier;
    for (const agent of ['壹号专线', '快联运', '万国优联']) {
      expect([partner(agent, 'GFUS01089823117568'), partner(agent, 'SPXNYC000000000012'), partner(agent, 'ZS00000000001')], agent).toEqual(['gofo', 'speedx', undefined]);
    }
    expect(partner('SPEEDX', 'GFUS01089823117568')).toBeUndefined();
  });

  it('keeps a wall clock without an offset, reads the full list when the shown one is missing, and names no carrier it cannot confirm', () => {
    const scans = [{ trackTime: '2026-03-06 16:05:00', location: '深圳', description: 'Arrived at processing facility' }];
    const result = parseThreePeReply(withRow({ trackDetailList: null, trackAllDetailList: scans, carrier: 'Example Post', carrierNo: 'EX123' }), '3PE0100000000017');
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-03-06T16:05:00', last_status_text: 'Arrived at processing facility' });
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(parseThreePeReply(withRow({ carrierNo: '3PE0100000000017' }), '3PE0100000000017')).not.toHaveProperty('delivery_carrier');
  });

  it('reads its not-found row as not found, another failure or row as inconclusive and a row without scans as no history', () => {
    expect(() => parseThreePeReply(missing, '3PE0109316662070')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseThreePeReply(missing, '3PE0109316662088')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseThreePeReply(withRow({ success: false, message: '系统繁忙' }), '3PE0100000000017')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseThreePeReply(JSON.stringify({ statusCode: 500, msg: 'x', data: null }), '3PE0100000000017')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseThreePeReply(withRow({ trackDetailList: [] }), '3PE0100000000017')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', withRow({ trackDetailList: null, trackAllDetailList: {} }), withRow({ trackDetailList: ['x'] }),
      withRow({ trackDetailList: [{ trackTime: '12/03/2026', description: 'Out for delivery' }] })]) {
      expect(() => parseThreePeReply(body, '3PE0100000000017'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '3pe0109316662070' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('3PE0109316662070')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', body: '{"orderNos":["3PE0109316662070"]}' });
    await expect(tracker.track({ number: '3PE0100000000017, 3PE0109316662070' })).rejects.toMatchObject({ kind: 'invalid_input' });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '3PE0100000000017' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 403 }));
    await expect(adapter(environment(moved)).track({ number: '3PE0100000000017' })).rejects.toMatchObject({ kind: 'transport' });
  });
});
