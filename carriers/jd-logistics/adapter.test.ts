import { describe, expect, it, vi } from 'vitest';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { scanTemplate } from '../../core/status/templates.js';
import { JdLogisticsTracker } from './adapter.js';
import { normalizeJdNumber, parseJdLogistics } from './parser.js';
import { viewerText } from '../../testing/viewerText.js';

const NUMBER = 'JD0000000000001';
const history = () => ({ code: 1, data: [{ waybillNo: NUMBER, waybillNum: 1,
  receiverName: 'Jane Example', wayBillTrackItemDtoList: [{ waybillNo: NUMBER,
    podUrl: 'PRIVATE_SIGNATURE', trackNodeList: [
      { operatorTime: '2026-09-03 10:00:00', operatorDesc: 'Delivered', routeCityName: 'Example City', routeCountry: 'Example Country', timeZone: 'CST', hasPodUrl: 1 },
      { operatorTime: '2026-09-02 12:00:00', operatorDesc: 'Arrived at sorting facility', routeCityName: 'Example Hub', timeZone: 'CST' },
    ] }] }] });

describe('JD Logistics international projection', () => {
  it('binds one waybill with its recipient and preserves carrier order and unresolved clocks', () => {
    const result = parseJdLogistics(history(), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: null,
      last_update_local: '2026-09-03T10:00:00' });
    expect(result.events).toHaveLength(2);
    expect(result.events?.[0]).toMatchObject({ local_time: '2026-09-03T10:00:00', location: 'Example City, Example Country', stage_source: 'wording:language' });
    expect(result.events?.every(event => !event.time)).toBe(true);
    expect(result.receiver_name).toBe('Jane Example');
    // The signature's picture stays out.
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });

  it('rejects a different parent and ambiguous pieces', () => {
    const wrong = history(); wrong.data[0]!.waybillNo = 'JD0000000000002';
    expect(() => parseJdLogistics(wrong, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const multi = history(); multi.data[0]!.wayBillTrackItemDtoList.push(multi.data[0]!.wayBillTrackItemDtoList[0]!);
    expect(() => parseJdLogistics(multi, NUMBER)).toThrow('multiple waybills');
    const partial = history(); partial.data[0]!.waybillNum = 2;
    expect(() => parseJdLogistics(partial, NUMBER)).toThrow('multiple waybills');
  });

  it('binds a single child waybill through its requested parent reference', () => {
    const reply = history(); reply.data[0]!.wayBillTrackItemDtoList[0]!.waybillNo = 'JD0000000000002';
    expect(parseJdLogistics(reply, NUMBER).events).toHaveLength(2);
  });

  it('selects JD Logistics for its order numbers and for the name 17TRACK gives its feed, which answers them with the waybill', () => {
    const order = 'FS2099ZZ999999999980';
    expect(detectCarrierMatch(order)).toMatchObject({ carrier: 'jd-logistics', confidence: 'high' });
    for (const other of ['FS2099ZZ99999999998', 'FS1999ZZ999999999980', 'FS2099ZZ99999999998A']) {
      expect(detectCarrierMatch(other).carrier, other).not.toBe('jd-logistics');
    }
    for (const name of ['JD Worldwide', '京东国际', '京東國際', '京东国际物流', '京東物流']) expect(carrierIdFromName(name), name).toBe('jd-logistics');
    const reply = history(); reply.data[0]!.waybillNo = order; reply.data[0]!.wayBillTrackItemDtoList[0]!.waybillNo = 'JDW000000000001';
    expect(parseJdLogistics(reply, order).events).toHaveLength(2);
  });

  it('tells a mainland parcel\'s steps in the reader\'s language, whichever sites they name', () => {
    for (const [description, id] of [
      ['您的快件已离开【示例分拣中心】，正在发往下一站【示例营业部】的路上', 'departed_facility'],
      ['您的快件已到达【示例分拣中心】，准备装车', 'arrived_facility'],
      ['正在长途运输中，当前位于【示例市】，距离下一站【示例分拣中心】55KM。', 'on_the_way'],
      ['您的快件正在派送中，请您准备签收（快递员：示例）', 'out_for_delivery'],
      ['您的快件已送达至【示例驿站】，感谢您使用京东物流', 'delivered'],
    ] as const) expect(scanTemplate('jd-logistics', { description }), description).toEqual({ id, language: 'zh' });
    expect(scanTemplate('jd-logistics', { providerCode: '200001', description: '京东快递员已上门取件' })).toEqual({ id: 'picked_up', language: 'zh' });
  });

  it('merges the pieces of one parcel whose newest scan is the same step and refuses pieces at different steps', () => {
    const twoPieces = () => {
      const reply = history();
      const [piece] = reply.data[0]!.wayBillTrackItemDtoList;
      reply.data[0]!.waybillNum = 2;
      // The second piece reaches the last step a little later, and holds a scan the first one lacks.
      reply.data[0]!.wayBillTrackItemDtoList.push({ ...piece!, waybillNo: `${NUMBER}-2`, trackNodeList: [
        { ...piece!.trackNodeList[0]!, operatorTime: '2026-09-03 10:01:30' },
        { operatorTime: '2026-09-02 15:00:00', operatorDesc: 'Departed from sorting facility', routeCityName: 'Example Hub', timeZone: 'CST' },
        { ...piece!.trackNodeList[1]! },
      ] });
      return reply;
    };
    const merged = parseJdLogistics(twoPieces(), NUMBER);
    expect(merged).toMatchObject({ status: 'delivered', last_update_local: '2026-09-03T10:01:30' });
    expect(merged.events?.map(event => [event.description, event.local_time])).toEqual([
      ['Delivered', '2026-09-03T10:01:30'], ['Delivered', '2026-09-03T10:00:00'],
      ['Departed from sorting facility', '2026-09-02T15:00:00'], ['Arrived at sorting facility', '2026-09-02T12:00:00'],
    ]);
    const diverging = expect.objectContaining({ kind: 'indeterminate', message: 'JD Logistics returned pieces at different steps' });
    const behind = twoPieces(); behind.data[0]!.wayBillTrackItemDtoList[1]!.trackNodeList.shift();
    expect(() => parseJdLogistics(behind, NUMBER)).toThrow(diverging);
    const unscanned = twoPieces(); unscanned.data[0]!.wayBillTrackItemDtoList[1]!.trackNodeList = [];
    expect(() => parseJdLogistics(unscanned, NUMBER)).toThrow(diverging);
    const repeated = twoPieces(); repeated.data[0]!.wayBillTrackItemDtoList[1]!.waybillNo = NUMBER;
    expect(() => parseJdLogistics(repeated, NUMBER)).toThrow('multiple waybills');
  });

  it('keeps missing international history inconclusive, as JD\'s own answer rather than an outage', () => {
    const answer = expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' });
    expect(() => parseJdLogistics({ code: 1, data: [] }, NUMBER)).toThrow(answer);
    const unlisted = history(); unlisted.data[0]!.waybillNum = 0;
    expect(() => parseJdLogistics(unlisted, NUMBER)).toThrow(answer);
    const empty = history(); empty.data[0]!.wayBillTrackItemDtoList[0]!.trackNodeList = [];
    expect(() => parseJdLogistics(empty, NUMBER)).toThrow(answer);
    expect(() => parseJdLogistics({ code: 0, data: [] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('rejects malformed dates and scan text instead of silently dropping rows', () => {
    const malformed = history(); malformed.data[0]!.wayBillTrackItemDtoList[0]!.trackNodeList[0]!.operatorTime = '2026-02-30 10:00:00';
    expect(() => parseJdLogistics(malformed, NUMBER)).toThrow('invalid scan clock');
    const unworded = history(); unworded.data[0]!.wayBillTrackItemDtoList[0]!.trackNodeList[0]!.operatorDesc = '';
    expect(() => parseJdLogistics(unworded, NUMBER)).toThrow('incomplete scan');
    const dateOnly = history(); dateOnly.data[0]!.wayBillTrackItemDtoList[0]!.trackNodeList[0]!.operatorTime = '2026-09-03';
    expect(() => parseJdLogistics(dateOnly, NUMBER)).toThrow('invalid scan clock');
  });

  it('uses explicit scan offsets and leaves unknown wording unclassified', () => {
    const reply = history(); reply.data[0]!.wayBillTrackItemDtoList[0]!.trackNodeList[0]!.operatorTime = '2026-09-03T10:00:00+08:00';
    reply.data[0]!.wayBillTrackItemDtoList[0]!.trackNodeList[0]!.operatorDesc = 'Unrecognized operation';
    const result = parseJdLogistics(reply, NUMBER);
    expect(result.last_update).toBe('2026-09-03T10:00:00+08:00');
    expect(result.status).toBe('unknown'); expect(result.current_stage).toBeUndefined();
  });

  describe('scan instants from the epoch and declared zone', () => {
    type Node = Record<string, unknown>;
    const scan = (wall: string, timeZone: string, epochAt: string, extra: Node = {}): Node => ({
      operatorTime: wall, operatorDesc: 'Arrived at sorting facility', timeZone, operationTimestamp: Date.parse(epochAt), ...extra });
    const parse = (...nodes: Node[]) => {
      const reply = history(); reply.data[0]!.wayBillTrackItemDtoList[0]!.trackNodeList = nodes as never;
      return parseJdLogistics(reply, NUMBER);
    };

    it('dates a scan whose epoch reads as its wall clock at the declared offset, in that offset', () => {
      const result = parse(
        scan('2026-09-03 10:00:00', 'UTC+2', '2026-09-03T10:00:00+02:00', { routeCityName: 'Example City', routeProvinceName: 'Germany' }),
        scan('2026-09-01 08:00:00', 'UTC+8', '2026-09-01T08:00:00+08:00'),
        scan('2026-08-31 10:30:00', 'GMT-03:30', '2026-08-31T10:30:00-03:30'),
      );
      expect(result.events?.map(event => event.time)).toEqual(['2026-09-03T10:00:00+02:00', '2026-09-01T08:00:00+08:00', '2026-08-31T10:30:00-03:30']);
      expect(result.last_update).toBe('2026-09-03T10:00:00+02:00');
      expect(result.last_update_local).toBeUndefined();
    });

    it('dates a scan declared in UTC as that instant in a country that keeps another clock, when its country is read', () => {
      const centre = { operationCode: 'DMSCR', routeCityName: 'Example City', routeProvinceName: 'Germany' };
      const result = parse(
        scan('2026-11-03 09:20:00', 'UTC+0', '2026-11-03T09:20:00Z', { ...centre, operatorDesc: 'Your package has been unloaded at【Example Distribution Centre】' }),
        scan('2026-11-03 10:15:00', 'UTC+1', '2026-11-03T10:15:00+01:00', { ...centre, operationCode: '3052', operatorDesc: 'Departed from Warehouse.' }),
      );
      expect(result.events?.map(event => [event.time, event.provider_code])).toEqual([['2026-11-03T09:20:00Z', 'DMSCR'], ['2026-11-03T10:15:00+01:00', '3052']]);
      // An epoch that reads the digits on the local clock is no UTC scan, and an unread place keeps its clock local.
      expect(parse(scan('2026-11-03 09:20:00', 'UTC+0', '2026-11-03T09:20:00+01:00', centre)).events?.[0]).toMatchObject({ local_time: '2026-11-03T09:20:00' });
      expect(parse(scan('2026-11-03 09:20:00', 'UTC+0', '2026-11-03T09:20:00Z', { routeCityName: 'Shanghai' })).events?.[0]).toMatchObject({ local_time: '2026-11-03T09:20:00' });
    });

    it('dates a Saudi scan only at the offset Saudi Arabia keeps', () => {
      const saudi = { routeCityName: 'Example Province', routeProvinceName: 'Saudi Arabia' };
      expect(parse(scan('2026-09-03 10:00:00', 'UTC+3', '2026-09-03T10:00:00+03:00', saudi)).events?.[0]?.time).toBe('2026-09-03T10:00:00+03:00');
      expect(parse(scan('2026-09-03 10:00:00', 'UTC+3', '2026-09-03T10:00:00+03:00', { routeCountry: '沙特' })).events?.[0]?.time).toBe('2026-09-03T10:00:00+03:00');
      expect(parse(scan('2026-09-03 10:00:00', 'UTC+8', '2026-09-03T10:00:00+08:00', saudi)).events?.[0]).toMatchObject({ local_time: '2026-09-03T10:00:00' });
    });

    it('dates a scan of JD\'s warehouse abroad whose country field is an ISO code, which its location keeps', () => {
      const warehouse = { routeCityName: 'Example City', routeProvinceName: 'Example State', routeCountry: 'DE' };
      expect(parse(scan('2026-11-03 15:06:42', 'UTC+1', '2026-11-03T15:06:42+01:00', warehouse)).events?.[0])
        .toMatchObject({ time: '2026-11-03T15:06:42+01:00', location: 'Example City, DE' });
    });

    it('dates an Egyptian summer scan at +3, not at its winter +2', () => {
      const egypt = { routeCityName: 'Example Governorate', routeProvinceName: 'Egypt' };
      expect(parse(scan('2026-07-15 10:00:00', 'UTC+3', '2026-07-15T10:00:00+03:00', egypt)).events?.[0]?.time).toBe('2026-07-15T10:00:00+03:00');
      expect(parse(scan('2026-07-15 10:00:00', 'UTC+2', '2026-07-15T10:00:00+02:00', egypt)).events?.[0]).toMatchObject({ local_time: '2026-07-15T10:00:00' });
    });

    it('dates a scan in the United States at the offset its site declares, and names the state', () => {
      const read = (...args: Parameters<typeof scan>) => parse(scan(...args)).events?.[0];
      expect(read('2026-12-15 21:58:12', 'UTC-6', '2026-12-15T21:58:12-06:00', { routeCityName: 'EXAMPLE CITY', routeProvinceName: 'IL' }))
        .toMatchObject({ time: '2026-12-15T21:58:12-06:00', location: 'EXAMPLE CITY, IL' });
      expect(read('2026-12-16 04:34:59', 'UTC-5', '2026-12-16T04:34:59-05:00', { routeCityName: 'EXAMPLE CITY', routeProvinceName: 'MI', routeCountry: 'US' }))
        .toMatchObject({ time: '2026-12-16T04:34:59-05:00', location: 'EXAMPLE CITY, MI, US' });
      expect(read('2026-12-16 04:34:59', 'UTC+1', '2026-12-16T04:34:59+01:00', { routeCityName: 'EXAMPLE CITY', routeProvinceName: 'MI' }))
        .toMatchObject({ local_time: '2026-12-16T04:34:59', location: 'EXAMPLE CITY' });
      // The order JD's own system files, at no city.
      expect(read('2026-12-17 02:50:20', 'UTC-7', '2026-12-17T02:50:20-07:00', { routeCityName: 'SYSTEM', routeCountry: 'US' }))
        .toMatchObject({ time: '2026-12-17T02:50:20-07:00', location: 'US' });
    });

    it('reads a collection on China\'s clock that JD places abroad, a day or less before a warehouse in China, without that place', () => {
      const france = { operationCode: 'FMPU', operatorDesc: 'Shipment Picked up', routeCityName: 'Example Region', routeProvinceName: 'France' };
      const warehouse = (epochAt: string, extra: Node = {}) => scan(epochAt.slice(0, 19).replace('T', ' '), 'UTC+8', epochAt,
        { operationCode: 'ECWHRC', operatorDesc: 'Arrived at Warehouse', routeCityName: 'SHENZHEN', routeProvinceName: 'GUANGDONG', ...extra });
      const collected = (next: Node, extra: Node = {}) =>
        parse(next, scan('2026-12-16 18:16:11', 'UTC+8', '2026-12-16T18:16:11+08:00', { ...france, ...extra })).events?.[1];
      const event = collected(warehouse('2026-12-17T16:20:52+08:00'));
      expect(event).toMatchObject({ time: '2026-12-16T18:16:11+08:00', stage: 'accepted' });
      expect(event).not.toHaveProperty('location');
      const abroad = { local_time: '2026-12-16T18:16:11', location: 'Example Region, France' };
      expect(collected(warehouse('2026-12-19T16:20:52+08:00'))).toMatchObject(abroad);
      expect(collected(warehouse('2026-12-17T16:20:52+08:00', { routeCountry: 'DE' }))).toMatchObject(abroad);
      expect(collected(warehouse('2026-12-17T16:20:52+08:00'), { operationCode: 'DMSCR' })).toMatchObject(abroad);
    });

    it('dates a scan whose city is a city-state or region at that place\'s offset', () => {
      expect(parse(scan('2026-09-03 10:00:00', 'UTC+8', '2026-09-03T10:00:00+08:00', { routeCityName: 'Macau' })).events?.[0]?.time).toBe('2026-09-03T10:00:00+08:00');
      expect(parse(scan('2026-09-03 10:00:00', 'UTC+8', '2026-09-03T10:00:00+08:00', { routeCityName: '新加坡' })).events?.[0]?.time).toBe('2026-09-03T10:00:00+08:00');
    });

    it('orders a fully dated history by instant and keeps ties in JD\'s order', () => {
      const result = parse(
        scan('2026-09-02 12:00:00', 'UTC+8', '2026-09-02T12:00:00+08:00', { operatorDesc: 'Older' }),
        scan('2026-09-02 09:00:00', 'UTC+3', '2026-09-02T09:00:00+03:00', { operatorDesc: 'Newest' }),
        scan('2026-09-01 10:00:00', 'UTC', '2026-09-01T10:00:00Z', { operatorDesc: 'Tie, listed first' }),
        scan('2026-09-01 10:00:00', 'UTC', '2026-09-01T10:00:00Z', { operatorDesc: 'Tie, listed second' }),
      );
      expect(result.events?.map(event => event.description)).toEqual(['Newest', 'Older', 'Tie, listed first', 'Tie, listed second']);
      expect(result.last_status_text).toBe('Newest');
    });

    it.each([
      ['an epoch that reads the wall clock in another zone', scan('2026-09-03 10:00:00', 'UTC+2', '2026-09-03T10:00:00+08:00')],
      ['no epoch', scan('2026-09-03 10:00:00', 'UTC+2', 'invalid')],
      ['an epoch as text', { ...scan('2026-09-03 10:00:00', 'UTC+2', '2026-09-03T10:00:00+02:00'), operationTimestamp: String(Date.parse('2026-09-03T08:00:00Z')) }],
      ['a zone name instead of an offset', scan('2026-09-03 10:00:00', 'CST', '2026-09-03T10:00:00+08:00')],
      ['an impossible declared offset', scan('2026-09-03 10:00:00', 'UTC+15', '2026-09-03T10:00:00+15:00')],
      ['a declared offset the scan\'s country does not keep', scan('2026-09-03 10:00:00', 'UTC+8', '2026-09-03T10:00:00+08:00', { routeProvinceName: 'Germany' })],
      ['a wall clock its country skips', scan('2026-03-29 02:30:00', 'UTC+1', '2026-03-29T02:30:00+01:00', { routeCountry: 'Germany' })],
      ['a wall clock its country repeats', scan('2026-10-25 02:30:00', 'UTC+1', '2026-10-25T02:30:00+01:00', { routeCityName: 'Example City', routeProvinceName: 'Germany' })],
      ['a declared offset the country named in Chinese does not keep', scan('2026-09-03 10:00:00', 'UTC+8', '2026-09-03T10:00:00+08:00', { routeCountry: '德国' })],
      ['a declared offset Saudi Arabia does not keep', scan('2026-09-03 10:00:00', 'UTC+8', '2026-09-03T10:00:00+08:00', { routeCountry: '沙特阿拉伯' })],
      ['a country spanning several zones', scan('2026-09-03 10:00:00', 'UTC+7', '2026-09-03T10:00:00+07:00', { routeCountry: '印度尼西亚' })],
      ['an offset no US zone keeps then', scan('2026-12-03 10:00:00', 'UTC-3', '2026-12-03T10:00:00-03:00', { routeCityName: 'Example City', routeCountry: 'US' })],
      ['China\'s offset on a scan in the United States', scan('2026-09-03 10:00:00', 'UTC+8', '2026-09-03T10:00:00+08:00', { routeProvinceName: 'United States' })],
      ['a country with several clocks', scan('2026-09-03 10:00:00', 'UTC+3', '2026-09-03T10:00:00+03:00', { routeProvinceName: 'Russia' })],
      ['a country field read neither way', scan('2026-09-03 10:00:00', 'UTC+8', '2026-09-03T10:00:00+08:00', { routeCountry: '示例国' })],
      ['a declared offset the country its ISO code names does not keep', scan('2026-11-03 15:06:42', 'UTC+8', '2026-11-03T15:06:42+08:00', { routeCountry: 'DE' })],
      ['an ISO code of a country spanning several zones', scan('2026-09-03 10:00:00', 'UTC+10', '2026-09-03T10:00:00+10:00', { routeCountry: 'AU' })],
      ['a code that names no country', scan('2026-09-03 10:00:00', 'UTC+1', '2026-09-03T10:00:00+01:00', { routeCountry: 'ZZ' })],
      ['a country written in a form not read here', scan('2026-09-03 10:00:00', 'UTC+8', '2026-09-03T10:00:00+08:00', { routeCityName: 'Riyadh', routeProvinceName: 'KSA' })],
      ['a country abbreviation beside a city', scan('2026-09-03 10:00:00', 'UTC+8', '2026-09-03T10:00:00+08:00', { routeCityName: 'Los Angeles', routeProvinceName: 'USA' })],
      ['a city-state its declared offset does not suit', scan('2026-09-03 10:00:00', 'UTC+3', '2026-09-03T10:00:00+03:00', { routeCityName: '新加坡' })],
      ['a province and city but no country', scan('2026-09-03 10:00:00', 'UTC+8', '2026-09-03T10:00:00+08:00', { routeCityName: '示例市', routeProvinceName: '示例省' })],
    ])('keeps the wall clock local with %s', (_, node) => {
      const result = parse(node);
      expect(result.events?.[0]).toMatchObject({ local_time: (node.operatorTime as string).replace(' ', 'T') });
      expect(result.events?.[0]?.time).toBeUndefined();
      expect(result.last_update).toBeNull();
    });

    it('keeps JD\'s order when any scan stays local', () => {
      const result = parse(
        scan('2026-09-02 12:00:00', 'UTC+8', '2026-09-02T12:00:00+08:00', { operatorDesc: 'Listed first' }),
        scan('2026-09-02 09:00:00', 'CST', '2026-09-02T09:00:00+08:00', { operatorDesc: 'Local' }),
        scan('2026-09-02 10:00:00', 'UTC+3', '2026-09-02T10:00:00+03:00', { operatorDesc: 'Dated, newer' }),
      );
      expect(result.events?.map(event => event.description)).toEqual(['Listed first', 'Local', 'Dated, newer']);
      expect(result.last_update).toBe('2026-09-02T12:00:00+08:00');
    });
  });

  it.each(['+99:00', '+02:99', '+14:01', '-1500'])('rejects an impossible offset: %s', offset => {
    const reply = history(); reply.data[0]!.wayBillTrackItemDtoList[0]!.trackNodeList[0]!.operatorTime = `2026-09-03T10:00:00${offset}`;
    expect(() => parseJdLogistics(reply, NUMBER)).toThrow('invalid scan offset');
  });

  it('stages scans by their operation code and keeps it', () => {
    const reply = history();
    const nodes = reply.data[0]!.wayBillTrackItemDtoList[0]!.trackNodeList as Record<string, unknown>[];
    nodes[0] = { ...nodes[0], operatorDesc: 'Your package has been signed for, thank you for choosing JD Logistics!', operationCode: 'DLV' };
    nodes[1] = { ...nodes[1], operatorDesc: 'Your package has begun clearance', operationCode: 'CCL' };
    nodes.push({ operatorTime: '2026-09-01 08:00:00', operatorDesc: 'Something new', operationCode: 'ZZZ', timeZone: 'UTC+8' });
    const result = parseJdLogistics(reply, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map' });
    expect(result.events?.map(event => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['DLV', 'delivered', 'carrier_map'], ['CCL', 'customs', 'carrier_map'], ['ZZZ', undefined, undefined],
    ]);
  });

  it('stages the steps of JD\'s warehouse abroad and the partner steps it relays', () => {
    const reply = history();
    const nodes = reply.data[0]!.wayBillTrackItemDtoList[0]!.trackNodeList as Record<string, unknown>[];
    nodes.splice(0, nodes.length, ...[
      ['DMPU', 'Arrived at GOFO Regional Hub'], ['A02', 'Awaiting Pickup'], ['1060', 'Handed over to Carrier'], ['3052', 'Departed from Warehouse.'],
      ['3043', 'Weighed at Warehouse.'], ['3041', 'Picking Completed.'], ['SRRF3P', 'Shipping Label Created'], ['COSH', 'Order Created.'],
    ].map(([operationCode, operatorDesc], index) => ({ operatorTime: `2026-09-0${9 - index} 08:00:00`, operatorDesc, operationCode })));
    const result = parseJdLogistics(reply, NUMBER);
    expect(result.events?.map(event => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['DMPU', 'in_transit', 'carrier_map'], ['A02', 'in_transit', 'carrier_map'], ['1060', 'in_transit', 'carrier_map'],
      ['3052', 'in_transit', 'carrier_map'], ['3043', 'accepted', 'carrier_map'], ['3041', 'accepted', 'carrier_map'], ['SRRF3P', 'registered', 'carrier_map'],
      ['COSH', 'registered', 'carrier_map'],
    ]);
    // The partner's other steps under SRRF3P are read by their wording.
    nodes[0] = { ...nodes[0], operationCode: 'SRRF3P', operatorDesc: 'Delivered' };
    expect(parseJdLogistics(reply, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language' });
    // GOFO loads the parcel at a hub under JD's courier code, before its delivery station.
    nodes[0] = { ...nodes[0], operationCode: 'DMLMLS', operatorDesc: 'Loaded on Vehicle' };
    expect(parseJdLogistics(reply, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
  });

  it('reads a parcel left in a locker, and the reminder to collect it, as waiting for its recipient', () => {
    for (const [operationCode, operatorDesc] of [['DMCCR', 'Parcel scanned into Locker'], ['DMAFSP', 'Locker - First Reminder Sent']]) {
      const reply = history();
      const nodes = reply.data[0]!.wayBillTrackItemDtoList[0]!.trackNodeList as Record<string, unknown>[];
      nodes[0] = { ...nodes[0], operationCode, operatorDesc };
      expect(parseJdLogistics(reply, NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map' });
    }
  });

  it('stages a line from China to GOFO\'s last mile by its codes', () => {
    const reply = history();
    const nodes = reply.data[0]!.wayBillTrackItemDtoList[0]!.trackNodeList as Record<string, unknown>[];
    const steps = [
      ['DMLMOP', 'Out for Delivery'], ['DMAPR', 'Arrived at GOFO Delivery Station'], ['DMLMIT', 'In Transit to Next Facility'],
      ['DMAPS', 'Departed Destination Hub'], ['DMSCD', 'Loaded on Vehicle'], ['DMLMLW', 'Arrived at GOFO Regional Hub'], ['CXLMHL', 'Handover to local carrier'],
      ['CXLHCP', 'Cleanrance agency picked'], ['CXCCRS', 'Customs clearance completed'], ['CXLHAP', 'Arrive at destination port'],
      ['1045', 'Your package is in transit. Please wait patiently.'], ['CXLHDP', 'Departure from origin port'], ['CXCCOE', 'Customs released from origin port'], ['CXCCAP', 'Arrive at airport'],
      ['CXWHSO', 'Departed from Warehouse.'], ['CXWHSP', 'Consolidation Completed'], ['CXWHRC', 'Weighed at Warehouse'],
      ['ECWHRC', 'Arrived at Warehouse'], ['FMPU', 'Shipment Picked up'], ['COSH', 'Order Created.'],
    ];
    nodes.splice(0, nodes.length, ...steps.map(([operationCode, operatorDesc], index) => ({
      operatorTime: `2026-09-${String(30 - index).padStart(2, '0')} 08:00:00`, operatorDesc, operationCode })));
    const result = parseJdLogistics(reply, NUMBER);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map' });
    expect(result.events?.map(event => event.stage)).toEqual([
      'out_for_delivery', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit',
      'in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit',
      'in_transit', 'in_transit', 'in_transit', 'accepted', 'accepted', 'accepted', 'accepted', 'registered',
    ]);
    expect(result.events?.filter(event => event.provider_code !== 'DMSCD').every(event => event.stage_source === 'carrier_map')).toBe(true);
  });

  it('holds a parcel at customs once its import declaration is in, and tells the line\'s Chinese steps in the reader\'s language', () => {
    const reply = history();
    const nodes = reply.data[0]!.wayBillTrackItemDtoList[0]!.trackNodeList as Record<string, unknown>[];
    const steps = [['CXCCRS', '目的国清关完成'], ['CXCCDS', 'Customs Declaration Submitted'], ['CXLHAP', '到达目的地机场'], ['CXLHDP', '离港'], ['COSH', 'Order Created.']];
    nodes.splice(0, nodes.length, ...steps.map(([operationCode, operatorDesc], index) => ({
      operatorTime: `2026-09-0${9 - index} 08:00:00`, operatorDesc, operationCode })));
    expect(parseJdLogistics(reply, NUMBER).events?.map(event => [event.stage, event.stage_source,
      scanTemplate('jd-logistics', { providerCode: event.provider_code ?? null, description: event.description ?? '' })])).toEqual([
      ['in_transit', 'carrier_map', { id: 'import_customs_cleared', language: 'zh' }],
      ['customs', 'carrier_map', { id: 'in_customs', language: 'en' }],
      ['in_transit', 'carrier_map', { id: 'arrived_destination_airport', language: 'zh' }],
      ['in_transit', 'carrier_map', { id: 'departed_origin_country', language: 'zh' }],
      ['registered', 'carrier_map', expect.anything()],
    ]);
    // The English steps under the same codes keep their own texts.
    expect(scanTemplate('jd-logistics', { providerCode: 'CXCCRS', description: 'Customs clearance completed' })).toEqual({ id: 'customs_cleared', language: 'en' });
    expect(scanTemplate('jd-logistics', { providerCode: 'CXLHAP', description: 'Arrive at destination port' })).toEqual({ id: 'arrived_destination_country', language: 'en' });
  });

  it('reads a sorting center abroad sending a parcel on and receiving it by its codes', () => {
    const reply = history();
    const nodes = reply.data[0]!.wayBillTrackItemDtoList[0]!.trackNodeList as Record<string, unknown>[];
    nodes.splice(0, nodes.length,
      { operatorTime: '2026-09-30 08:45:04', operationCode: 'TVA', operatorDesc: 'Your package has arrived at 【Sample Sorting Center】' },
      { operatorTime: '2026-09-30 06:33:16', operationCode: 'TVD', operatorDesc: 'Your package has been sent to 【Sample Sorting Center】' },
      { operatorTime: '2026-09-29 08:00:00', operationCode: 'COSH', operatorDesc: 'Order Created.' });
    const result = parseJdLogistics(reply, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events?.map(event => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['TVA', 'in_transit', 'carrier_map'], ['TVD', 'in_transit', 'carrier_map'], ['COSH', 'registered', 'carrier_map'],
    ]);
  });

  it('keeps the partner\'s number out of the departure\'s wording and gives it as the delivery number', () => {
    const reply = history();
    const nodes = reply.data[0]!.wayBillTrackItemDtoList[0]!.trackNodeList as Record<string, unknown>[];
    nodes[1] = { ...nodes[1], operationCode: 'CXWHSO', operatorDesc: 'Departed from Warehouse.Tracking no GFUS01000000000001' };
    const result = parseJdLogistics(reply, NUMBER);
    expect(result.events?.[1]).toMatchObject({ description: 'Departed from Warehouse.', provider_code: 'CXWHSO', stage: 'in_transit' });
    expect(result.delivery_tracking_number).toBe('GFUS01000000000001');
    expect(JSON.stringify({ ...result, delivery_tracking_number: undefined })).not.toContain('GFUS');
    // A row holding nothing but the number is left out.
    nodes.push({ operatorTime: '2026-09-01 08:00:00', operatorDesc: 'Tracking no GFUS01000000000001', timeZone: 'CST' });
    expect(parseJdLogistics(reply, NUMBER).events).toHaveLength(2);
    // Two numbers, or JD's own, give no delivery number.
    nodes[2] = { ...nodes[2], operatorDesc: 'Departed from Warehouse.Tracking no GFUS01000000000002' };
    expect(parseJdLogistics(reply, NUMBER).delivery_tracking_number).toBeUndefined();
    nodes.splice(2, 1);
    nodes[1] = { ...nodes[1], operatorDesc: `Departed from Warehouse.Tracking no ${NUMBER}` };
    expect(parseJdLogistics(reply, NUMBER)).not.toHaveProperty('delivery_tracking_number');
    // Other wording ending in "Tracking no…" is not a number.
    nodes[1] = { ...nodes[1], operatorDesc: 'Tracking not available' };
    expect(parseJdLogistics(reply, NUMBER).events?.[1]?.description).toBe('Tracking not available');
  });

  it('names the partner written beside its number, and the recipient\'s country', () => {
    const reply = history();
    const item = reply.data[0]! as Record<string, unknown>, piece = reply.data[0]!.wayBillTrackItemDtoList[0]! as Record<string, unknown>;
    const nodes = piece.trackNodeList as Record<string, unknown>[];
    nodes[1] = { ...nodes[1], operationCode: 'CXWHSO', operatorDesc: 'Departed from Warehouse.Tracking no GFUS01000000000001' };
    item.consigneeNationNo = 'US';
    Object.assign(piece, { supplierTraceName: 'GOFO', companyWebsite: 'https://www.gofo.com/us/', supplierTraceContact: '1 (000) 000-0000' });
    const result = parseJdLogistics(reply, NUMBER);
    expect(result).toMatchObject({ destination_country: 'US', delivery_carrier: 'gofo', delivery_tracking_number: 'GFUS01000000000001' });
    expect(JSON.stringify(result)).not.toContain('000-0000');
    // GOFO works under other networks elsewhere, and a country JD does not code names none.
    item.consigneeNationNo = 'FR';
    expect(parseJdLogistics(reply, NUMBER)).not.toHaveProperty('delivery_carrier');
    item.consigneeNationNo = 'Example';
    expect(parseJdLogistics(reply, NUMBER)).not.toHaveProperty('destination_country');
  });

  it('lets a stored departure that still holds the partner\'s number take the scan without it', () => {
    const policy = sameInstantIdentityPolicy('jd-logistics', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', location: 'Example City', description: 'Departed from Warehouse.Tracking no GFUS01000000000001',
      providerCode: 'CXWHSO' };
    const incoming = { ...stored, description: 'Departed from Warehouse.' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(incoming, { ...stored, providerCode: 'CXWHSP' })).toBe(false);
  });

  it('keeps the courier\'s name and phone in the out-for-delivery wording', () => {
    const reply = history();
    const nodes = reply.data[0]!.wayBillTrackItemDtoList[0]!.trackNodeList as Record<string, unknown>[];
    nodes[0] = { ...nodes[0], operationCode: 'DMLMLS',
      operatorDesc: 'Your package is on the way; the courier is 【EXP-Jane Example Courier，500000000】, please be   patient.' };
    const result = parseJdLogistics(reply, NUMBER);
    const shown = 'Your package is on the way; the courier is 【EXP-Jane Example Courier，500000000】, please be patient.';
    expect(result.events?.[0]).toMatchObject({ description: shown, stage: 'out_for_delivery' });
    expect(result.last_status_text).toBe(shown);
    expect(result).toMatchObject({ courier_name: 'EXP-Jane Example Courier', courier_phone: '500000000' });
    expect(viewerText(result)).not.toMatch(/Jane|500000000/);
    // Bracketed places stay.
    nodes[0] = { ...nodes[0], operationCode: 'VUVU', operatorDesc: 'Your package has been unloaded at【Example Hub】' };
    expect(parseJdLogistics(reply, NUMBER).events?.[0]?.description).toBe('Your package has been unloaded at【Example Hub】');
  });

  it('names each scan\'s country in English, whichever field gives it', () => {
    const reply = history();
    const nodes = reply.data[0]!.wayBillTrackItemDtoList[0]!.trackNodeList as Record<string, unknown>[];
    const at = (place: Record<string, unknown>) => {
      nodes[0] = { operatorTime: '2026-09-03 10:00:00', operatorDesc: 'Delivered', ...place };
      return parseJdLogistics(reply, NUMBER).events?.[0]?.location;
    };
    expect(at({ routeCityName: 'Example Province', routeProvinceName: 'Saudi Arabia', routeCountry: '沙特阿拉伯' })).toBe('Example Province, Saudi Arabia');
    expect(at({ routeCityName: 'Example Province', routeProvinceName: 'Saudi Arabia' })).toBe('Example Province, Saudi Arabia');
    expect(at({ routeCityName: 'Example Province', routeCountry: '沙特阿拉伯' })).toBe('Example Province, Saudi Arabia');
    expect(at({ routeCityName: 'Example District', routeCountry: '中国香港' })).toBe('Example District, Hong Kong SAR China');
    expect(at({ routeCityName: 'Singapore', routeCountry: '新加坡' })).toBe('Singapore');
    // A city that is the region itself stands alone.
    expect(at({ routeCityName: 'Hong Kong', routeCountry: '中国香港' })).toBe('Hong Kong');
    expect(at({ routeCityName: '香港', routeCountry: '香港' })).toBe('香港');
    expect(at({ routeCityName: 'Macao', routeCountry: '澳门' })).toBe('Macao');
    expect(at({ routeCityName: 'Macau', routeCountry: '中国澳门' })).toBe('Macau');
    expect(at({ routeCityName: 'Example Parish', routeCountry: '澳门' })).toBe('Example Parish, Macao SAR China');
    // The usual Chinese short forms.
    expect(['沙特', '阿联酋', '印尼', '澳洲', '中国大陆'].map(country => at({ routeCityName: 'Example City', routeCountry: country }))).toEqual([
      'Example City, Saudi Arabia', 'Example City, United Arab Emirates', 'Example City, Indonesia', 'Example City, Australia', 'Example City, China']);
    // A country read neither way stays as written; a province or a province code adds nothing.
    expect(at({ routeCityName: 'Example City', routeProvinceName: 'Example Province', routeCountry: '示例国' })).toBe('Example City, 示例国');
    expect(at({ routeCityName: 'Example City', routeProvinceName: 'IN' })).toBe('Example City');
    expect(at({ routeProvinceName: 'Germany' })).toBe('Germany');
    expect(at({})).toBeUndefined();
  });

  it('lets a stored row take the scan whether or not either names the courier', () => {
    const policy = sameInstantIdentityPolicy('jd-logistics', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', location: 'Example Province',
      description: 'Your package is on the way; the courier is 【EXP-Jane Example Courier，500000000】, please be   patient.', providerCode: '' };
    const incoming = { stage: 'out_for_delivery', location: 'Example Province',
      description: 'Your package is on the way; please be patient.', providerCode: 'DMLMLS' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.({ ...incoming, description: stored.description }, { ...stored, description: incoming.description })).toBe(true);
    expect(policy?.matches?.(incoming, { ...stored, location: 'Another Province' })).toBe(false);
    expect(policy?.matches?.(incoming, { ...stored, description: 'Your package has been unloaded at【Example Hub】' })).toBe(false);
  });

  it('lets a stored row holding the courier\'s contact take a parsed scan at its English location', () => {
    const policy = sameInstantIdentityPolicy('jd-logistics', { supportsScanMatching: true });
    const contact = 'Your package is on the way; the courier is 【EXP-Jane Example Courier，500000000】, please be patient.';
    const reply = history();
    reply.data[0]!.wayBillTrackItemDtoList[0]!.trackNodeList = [{ operatorTime: '2026-09-03 10:00:00', operatorDesc: contact,
      operationCode: 'DMLMLS', routeCityName: 'Example Province', routeCountry: '沙特阿拉伯', timeZone: 'UTC+3',
      operationTimestamp: Date.parse('2026-09-03T10:00:00+03:00') }] as never;
    const event = parseJdLogistics(reply, NUMBER).events![0]!;
    expect(event).toMatchObject({ time: '2026-09-03T10:00:00+03:00', location: 'Example Province, Saudi Arabia' });
    const incoming = { stage: event.stage!, description: event.description!, location: event.location!, providerCode: event.provider_code! };
    const stored = { stage: 'in_transit', description: contact, location: 'Example Province, Saudi Arabia', providerCode: '' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.(incoming, { ...stored, location: 'Example Province, 沙特阿拉伯' })).toBe(false);
  });

  it('lets a scan stored before its code was kept take the code and its stage', () => {
    const policy = sameInstantIdentityPolicy('jd-logistics', { supportsScanMatching: true });
    expect(sameInstantIdentityPolicy('jd-logistics')).toBeUndefined();
    const stored = { stage: '', description: 'Your package has been signed for', location: 'Example City', providerCode: '' };
    const incoming = { ...stored, stage: 'delivered', providerCode: 'DLV' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    for (const different of [{ ...stored, providerCode: 'CCL' }, { ...stored, description: 'Order Created.' }, { ...stored, location: 'Another City' }]) {
      expect(policy?.matches?.(incoming, different)).toBe(false);
    }
    expect(policy?.matches?.({ ...incoming, providerCode: '' }, stored)).toBe(false);
  });

  it('lets a domestic scan stored with its step, or cut short at a contact, take its whole sentence', () => {
    const policy = sameInstantIdentityPolicy('jd-logistics', { supportsScanMatching: true });
    const pairs: Array<[string, string, string]> = [
      ['200003', '已与', '已与收件人约定新的派送时间（2026-04-02 18:00），待再次派送'],
      ['200034', '您的快件将由', '您的快件将由快递员上门取件'],
      ['11000', '您的快件正在派送中，请您准备签收（', '您的快件正在派送中，请您准备签收'],
      ['10034', '您的快件已送达至【示例】', '您的快件已送达'],
      ['10034', '您的快件已送达', '您的快件已送达至【示例】，快递员：示例，联系电话：10000000000'],
      ['200034', '您的快件将由快递员上门取件', '您的快件将由快递员示例上门取件，联系电话：10000000000'],
      ['11000', '您的快件正在派送中，请您准备签收', '您的快件正在派送中，请您准备签收（快递员：示例，联系电话：10000000000）'],
    ];
    for (const [providerCode, before, now] of pairs) {
      const stored = { stage: 'in_transit', location: '', description: before, providerCode };
      const incoming = { ...stored, description: now };
      expect(policy?.matches?.(incoming, stored)).toBe(true);
      // Another code, another place or a stored row without a code needs the whole wording.
      expect(policy?.matches?.(incoming, { ...stored, providerCode: '200075' })).toBe(false);
      expect(policy?.matches?.(incoming, { ...stored, location: 'Example City' })).toBe(false);
    }
    expect(policy?.matches?.({ stage: '', location: '', description: '已与收件人约定新的派送时间', providerCode: '200003' },
      { stage: '', location: '', description: '已与', providerCode: '' })).toBe(false);
    expect(policy?.matches?.({ stage: '', location: '', description: '您的快件已送达', providerCode: '10034' },
      { stage: '', location: '', description: '您的快件已送达', providerCode: '' })).toBe(true);
  });

  it('lets a domestic scan stored without a place take the site its sentence names', () => {
    const policy = sameInstantIdentityPolicy('jd-logistics', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', location: '', description: '您的快件已到达【样本南站】', providerCode: '200000' };
    const incoming = { ...stored, location: '样本南站' };
    expect(policy?.matches?.(incoming, stored)).toBe(true);
    expect(policy?.matches?.({ ...incoming, location: '示例站' }, stored)).toBe(false);
    expect(policy?.matches?.(incoming, { ...stored, location: '示例站' })).toBe(false);
    expect(policy?.matches?.(incoming, { ...stored, description: '您的快件已到达【示例站】' })).toBe(false);
  });

  it('lets a scan in the United States stored without its state take the state', () => {
    const policy = sameInstantIdentityPolicy('jd-logistics', { supportsScanMatching: true });
    const stored = { stage: 'in_transit', location: 'EXAMPLE CITY', description: 'Arrived at Origin Hub', providerCode: 'DMLMLW' };
    expect(policy?.matches?.({ ...stored, location: 'EXAMPLE CITY, IL' }, stored)).toBe(true);
    expect(policy?.matches?.({ ...stored, location: 'EXAMPLE CITY, IL, US' }, { ...stored, location: 'EXAMPLE CITY, US' })).toBe(true);
    expect(policy?.matches?.({ ...stored, location: 'OTHER CITY, IL' }, stored)).toBe(false);
    expect(policy?.matches?.({ ...stored, location: 'EXAMPLE CITY, US' }, stored)).toBe(false);
  });

  it('sends the official anonymous request with the caller signal', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(history())));
    await new JdLogisticsTracker({ fetcher }).fetch({ number: NUMBER }, { budgetMs: 500 });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://lop-proxy.ochama.com/WayBillApi/queryOrderTraceBatchV1');
    expect(JSON.parse(String(init?.body))).toEqual([{ magicNoList: [NUMBER], clientIp: '$cooMrdGatewayIp$', lang: 'en', timeZone: 'UTC' }]);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("asks for the waybill of a box's number", async () => {
    const waybill = 'JDW000000000001';
    const answer = JSON.stringify(history()).replaceAll(NUMBER, waybill);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(answer));
    for (const number of [`${waybill}-1-1-`, `${waybill}-3-12-`, `${waybill}11`]) {
      await expect(new JdLogisticsTracker({ fetcher }).fetch({ number }, { budgetMs: 500 }), number).resolves.toMatchObject({ status: 'delivered' });
      expect(JSON.parse(String(fetcher.mock.calls.at(-1)![1]?.body)), number).toMatchObject([{ magicNoList: [waybill] }]);
    }
    // No box is the second of one, and a waybill of digits alone is not cut.
    expect(normalizeJdNumber(`${waybill}21`)).toBe(`${waybill}21`);
    expect(normalizeJdNumber('JD000000000000011')).toBe('JD000000000000011');
  });

  it('treats endpoint disappearance as transport failure', async () => {
    await expect(new JdLogisticsTracker({ fetcher: async () => new Response('', { status: 404 }) }).fetch({ number: NUMBER }))
      .rejects.toMatchObject({ kind: 'transport' });
  });
});
