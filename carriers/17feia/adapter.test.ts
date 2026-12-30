import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { adapter, SEVENTEENFEIA_API, SeventeenFeiaTracker } from './adapter.js';
import { seventeenFeiaCopyZone } from './clock.js';
import { sameInstantIdentityPolicy } from './identity.js';
import { normalizeSeventeenFeiaNumber, parseSeventeenFeia, SEVENTEENFEIA_PARTNERS } from './parser.js';
import { seventeenFeiaStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const WAREHOUSE = 'FEISH9900000001YQ';
const RELAYED = 'FEISZ9900000002YQ';
const FEDEX = 'FEISZ9900000003YQ';
const UNKNOWN = 'FEISH9999999999ZZ';
const LATER = Date.parse('2026-04-01T00:00:00Z');
const READ = Date.parse('2026-05-01T00:00:00Z');

type Row = Record<string, unknown>;
type Envelope = { flag: boolean; msg: unknown; code: unknown; obj: Row & { currentOrderTrackInfos: Row[] } };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Envelope;
const changed = (name: string, change: (order: Envelope['obj'], envelope: Envelope) => void) => {
  const envelope = fixture(name);
  change(envelope.obj, envelope);
  return envelope;
};
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json;charset=UTF-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('17FEIA numbers', () => {
  it('claims FEI, two letters, ten digits and YQ, and only suggests 17FEIA for other final letters, which recognition asks it about', () => {
    expect(detectCarrierMatch(WAREHOUSE)).toMatchObject({ carrier: '17feia', confidence: 'high' });
    expect(detectCarrierMatch(UNKNOWN)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['17feia'] });
    expect(recognitionAskedCarriers(UNKNOWN)).toContain('17feia');
    expect(normalizeSeventeenFeiaNumber(UNKNOWN)).toBe(UNKNOWN);
    for (const number of ['FEISH999999999ZZ', 'FEISH99999999999ZZ', 'FEISH9999999999Z', 'FESH9999999999ZZ']) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('17feia');
    }
  });
});

describe('17FEIA HTTP adapter', () => {
  it('asks the tracking page’s lookup for the whole number once, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('dpd-at-warehouse')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new SeventeenFeiaTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' feish-9900-0000-01yq ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'accepted' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${SEVENTEENFEIA_API}${WAREHOUSE}`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: '17feia', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('dates the warehouse’s rows and steps in China on Beijing time', () => {
    const result = parseSeventeenFeia(fixture('dpd-at-warehouse'), WAREHOUSE, LATER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map',
      last_status_text: 'Order Confirmed.', last_update: '2026-02-05T10:41:07+08:00', expected_delivery: null,
      delivery_carrier: 'dpd-de', delivery_tracking_number: '09990000000017', destination_country: 'DE' });
    expect(result.last_update_local).toBeUndefined();
    expect(result.events!.map((event) => [event.time ?? event.local_time, event.provider_code ?? null, event.stage, event.location ?? null])).toEqual([
      ['2026-02-05T10:41:07+08:00', '订单已确认', 'accepted', 'Haiport'],
      ['2026-02-04T21:58:30+08:00', '订单待客户确认', 'accepted', 'Haiport'],
      ['2026-02-04T16:12:44+08:00', '仓库收货', 'accepted', 'Haiport, CN'],
      // On its way to the warehouse, which does not have it yet: the order data's clock twelve hours on.
      ['2026-02-03T08:27:19+08:00', '包裹在去设施路上', 'registered', null],
      ['2026-02-02T20:27:18+08:00', null, 'registered', 'Haiport, CN'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/0000000000000000000000000000000|1\.2|上海/);
  });

  it('reads the road to Europe by truck in transit, and the estimate in a row’s wording never as its time', () => {
    const row = (createTime: string, status: string, description: string) => ({ id: null, createTime, status, description, location: '',
      timeZone: '', country: '', state: '', city: '', postalCode: '', code: '' });
    const result = parseSeventeenFeia(changed('dpd-at-warehouse', (order) => {
      order.currentOrderTrackInfos.unshift(
        row('2026-02-16 23:23:00', '卡车抵达清关地', 'Arrived at customs clearance. 2026-02-16 23:23:00'),
        row('2026-02-16 08:11:00', '进入英国境内', 'Entry into the United Kingdom.'),
        row('2026-02-15 01:02:00', '卡车到达波兰', 'Arrived in Poland'),
        row('2026-02-14 17:59:00', '卡车进入欧盟境内', 'Entered the EU.'),
        row('2026-02-13 23:35:00', '卡车到达白俄', 'Arrived in Belarus'),
        row('2026-02-11 09:48:00', '卡车到达俄罗斯', 'Arrived in Russia'),
        row('2026-02-08 20:00:00', '卡车到达哈萨克斯坦', 'Arrived in Kazakhstan'),
        row('2026-02-08 17:18:00', '卡车已出境', 'Truck has departed the country.'),
        row('2026-02-08 14:34:00', '出口报关放行', 'Export cleared & released. 2026-02-08 14:34:00'),
        // An estimated sailing, written with an export declaration: no scan.
        row('2026-02-08 10:12:00', '预计开船时间', 'Estimated sail date: 2026-02-12 00:00:00'),
        row('2026-02-07 14:30:00', '到达出境口岸', 'Arrived at exit port.'),
        row('2026-02-05 19:05:33', '国内运输中，预计到达出境口岸时间', 'Domestic transit in progress; estimated arrival at exit port on: 2026-02-07 18:00:00'));
    }), WAREHOUSE, LATER);
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map', last_status_text: 'Arrived at customs clearance. 2026-02-16 23:23:00' });
    expect(result.events!.slice(0, 11).map((event) => [event.time ?? event.local_time, event.stage, event.stage_source])).toEqual([
      ['2026-02-16T23:23:00', 'in_transit', 'carrier_map'], ['2026-02-16T08:11:00', 'in_transit', 'carrier_map'],
      ['2026-02-15T01:02:00+08:00', 'in_transit', 'carrier_map'],
      ['2026-02-14T17:59:00+08:00', 'in_transit', 'carrier_map'], ['2026-02-13T23:35:00', 'in_transit', 'carrier_map'],
      ['2026-02-11T09:48:00', 'in_transit', 'carrier_map'], ['2026-02-08T20:00:00', 'in_transit', 'carrier_map'],
      ['2026-02-08T17:18:00', 'in_transit', 'carrier_map'], ['2026-02-08T14:34:00', 'in_transit', 'carrier_map'],
      ['2026-02-07T14:30:00', 'in_transit', 'carrier_map'], ['2026-02-05T19:05:33+08:00', 'in_transit', 'carrier_map'],
    ]);
    // The border rows name the country the truck reached, which is their place; their clocks stay wall clocks. The
    // entry into the EU and the arrival in Poland are on Beijing time: on Belarus's or Poland's clock they came after
    // the read that returned them.
    expect(result.events!.slice(0, 8).map((event) => [event.description, event.location ?? null, event.local_time !== undefined])).toEqual([
      ['Arrived at customs clearance. 2026-02-16 23:23:00', null, true], ['Entry into the United Kingdom.', 'United Kingdom', true],
      ['Arrived in Poland', 'Poland', false], ['Entered the EU.', null, false], ['Arrived in Belarus', 'Belarus', true],
      ['Arrived in Russia', 'Russia', true], ['Arrived in Kazakhstan', 'Kazakhstan', true], ['Truck has departed the country.', null, true],
    ]);
  });

  it('reads the sea line’s port and a released shipment its forwarder has yet to fetch as transit, never as waiting for the recipient', () => {
    const row = (createTime: string, status: string, description: string) => ({ id: null, createTime, status, description, location: '',
      timeZone: '', country: '', state: '', city: '', postalCode: '', code: '' });
    const result = parseSeventeenFeia(changed('dpd-at-warehouse', (order) => {
      order.currentOrderTrackInfos.unshift(
        row('2026-02-28 13:43:51', '清关完成，预约提柜中', 'Customs cleared – Container pickup scheduled.'),
        row('2026-02-28 12:50:00', '清关放行，等待提取', 'Customs cleared. Awaiting pick up.'),
        row('2026-02-28 09:26:41', '资料已提交，开始清关', 'Documents submitted, customs clearance initiated.'),
        row('2026-02-27 08:52:00', '抵达目的港，待卸船中', 'Arrived at destination port, pending unloading.'),
        row('2026-02-10 10:30:36', '预计起飞时间', 'Estimated departure on:  2026-02-12 11:00:00'));
    }), WAREHOUSE, LATER);
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events!.slice(0, 4).map((event) => [event.stage, event.stage_source])).toEqual([
      ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'], ['customs', 'carrier_map'], ['in_transit', 'carrier_map']]);
    expect(result.events!.some((event) => /estimated/i.test(event.description ?? ''))).toBe(false);
  });

  it('dates the truck’s queue at the EU’s border and its arrivals in Latvia and Lithuania on Beijing time, and a milestone its backend stamped to the second', () => {
    const row = (createTime: string, status: string, description: string) => ({ id: null, createTime, status, description, location: '',
      timeZone: '-05:00', country: '', state: '', city: '', postalCode: '', code: '' });
    const clocks = (...rows: ReturnType<typeof row>[]) => parseSeventeenFeia(changed('dpd-at-warehouse', (order) => { order.currentOrderTrackInfos.unshift(...rows); }), WAREHOUSE, LATER)
      .events!.slice(0, rows.length).map((event) => [event.time ?? null, event.local_time ?? null, event.location ?? null]);
    expect(clocks(row('2026-02-20 13:20:00', '卡车到达立陶宛', 'Arrived in Lithuania.'), row('2026-02-18 10:05:00', '卡车到达拉脱维亚', 'Arrived in Latvia.'),
      row('2026-02-14 09:12:30', '卡车到达欧盟边境，排队入欧中，预计入欧时间', 'Arrived at EU border, queuing for entry; estimated entry on:  2026-02-14 17:00:00'))).toEqual([
      ['2026-02-20T13:20:00+08:00', null, 'Lithuania'], ['2026-02-18T10:05:00+08:00', null, 'Latvia'], ['2026-02-14T09:12:30+08:00', null, null]]);
    // The sea line's steps: its backend's stamps, and one its staff dated on a whole minute.
    expect(clocks(row('2026-02-22 10:20:02', '已交仓，等待上网', 'Arrived at delivery hub，Awaiting carrie scan.'),
      row('2026-02-20 10:20:02', '清关完成，预约提柜中', 'Customs cleared – Container pickup scheduled.'),
      row('2026-02-18 16:32:00', '抵达目的港，待卸船中', 'Arrived at destination port, pending unloading.'))).toEqual([
      ['2026-02-22T10:20:02+08:00', null, null], ['2026-02-20T10:20:02+08:00', null, null], [null, '2026-02-18T16:32:00', null]]);
    for (const wording of ['Arrived in Lithuania.', 'Arrived in Latvia.', 'Customs cleared – Container pickup scheduled.']) expect(seventeenFeiaCopyZone(wording, '')).toBe('Asia/Shanghai');
    // A row stored on Belarus's or the destination's clock shows the same wall clock.
    expect(sameInstantIdentityPolicy).toMatchObject({ storedSources: ['17feia'], matchWallClock: true });
  });

  it("gives a copy's truck rows, which keep only their words, the clocks the adapter's rows take", () => {
    const row = (createTime: string, status: string, description: string) => ({ id: null, createTime, status, description, location: '',
      timeZone: '', country: '', state: '', city: '', postalCode: '', code: '' });
    const result = dateLocalClocks('17feia', parseSeventeenFeia(changed('dpd-at-warehouse', (order) => {
      order.currentOrderTrackInfos.unshift(
        row('2026-02-16 08:11:00', '进入英国境内', 'Entry into the United Kingdom.'),
        row('2026-02-15 01:02:00', '卡车到达波兰', 'Arrived in Poland'),
        row('2026-02-14 17:59:00', '卡车进入欧盟境内', 'Entered the EU.'),
        row('2026-02-14 09:12:30', '卡车到达欧盟边境，排队入欧中，预计入欧时间', 'Arrived at EU border, queuing for entry; estimated entry on:  2026-02-14 17:00:00'),
        row('2026-02-13 23:35:00', '卡车到达白俄', 'Arrived in Belarus'),
        row('2026-02-11 09:48:00', '卡车到达俄罗斯', 'Arrived in Russia'),
        row('2026-02-08 20:00:00', '卡车到达哈萨克斯坦', 'Arrived in Kazakhstan'),
        row('2026-02-08 17:18:00', '卡车已出境', 'Truck has departed the country.'));
    }), WAREHOUSE, LATER));
    // Ship24's copy drops the label and the place the parser gives the arrivals; the queue at the EU's border is on Beijing time.
    expect(result.events!.slice(0, 8).map((event) => [event.description, event.time_zone, seventeenFeiaCopyZone(event.description!, '')])).toEqual([
      ['Entry into the United Kingdom.', 'Europe/London', 'Europe/London'], ['Arrived in Poland', undefined, 'Asia/Shanghai'],
      ['Entered the EU.', undefined, 'Asia/Shanghai'],
      ['Arrived at EU border, queuing for entry; estimated entry on: 2026-02-14 17:00:00', undefined, 'Asia/Shanghai'],
      ['Arrived in Belarus', 'Europe/Minsk', 'Europe/Minsk'], ['Arrived in Russia', 'Europe/Moscow', 'Europe/Moscow'],
      ['Arrived in Kazakhstan', 'Asia/Almaty', 'Asia/Almaty'], ['Truck has departed the country.', 'Asia/Shanghai', null],
    ]);
    expect(seventeenFeiaCopyZone('Arrived at EU border, queuing for entry; estimated entry on:  2026-02-14 17:00:00', '')).toBe('Asia/Shanghai');
  });

  it('dates the warehouse’s receipt on Beijing time without its country or offset', () => {
    const result = parseSeventeenFeia(changed('dpd-at-warehouse', (order) => {
      const receipt = order.currentOrderTrackInfos.find((row) => row.status === '仓库收货')!;
      Object.assign(receipt, { country: '', timeZone: '' });
    }), WAREHOUSE, LATER);
    expect(result.events!.find((event) => event.provider_code === '仓库收货')).toMatchObject({ time: '2026-02-04T16:12:44+08:00' });
  });

  it('reads the domestic return as a return on Beijing time, without the line’s system name as its place', () => {
    const result = parseSeventeenFeia(changed('dpd-at-warehouse', (order) => {
      order.currentOrderTrackInfos.unshift({ id: null, createTime: '2026-02-06 11:35:07', status: '国内退回', description: '包裹已做国内退回处理',
        location: 'DE-DHL-server', timeZone: '', country: '', state: '', city: '', postalCode: '', code: '' });
    }), WAREHOUSE, LATER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map' });
    expect(result.events![0]).toEqual({ time: '2026-02-06T11:35:07+08:00', description: '包裹已做国内退回处理', provider_code: '国内退回',
      stage: 'returned', stage_source: 'carrier_map' });
  });

  it('drops the estimated landing at the clearance port, so customs never comes before the landing', () => {
    const result = parseSeventeenFeia(changed('dhl-relayed', (order) => {
      const rows = order.currentOrderTrackInfos;
      const landing = rows.findIndex((row) => row.status === '航班抵达清关港');
      rows.splice(landing + 1, 0, { ...rows[landing], id: null, createTime: '2026-03-14 06:00:00', status: '预计到达清关港时间',
        description: 'Estimated Arrival at Clearance Port on: 2026-03-16 14:00:00' });
    }), RELAYED, LATER);
    expect(result.events!.some((event) => event.provider_code === '预计到达清关港时间' || /estimated/i.test(event.description ?? ''))).toBe(false);
    expect(result.events!.filter((event) => event.stage === 'customs').map((event) => event.provider_code)).toEqual(['清关中', '清关行提货到仓']);
  });

  it('dates DHL’s relayed scans on Germany’s clock, keeps the flight’s and customs’ milestones local and drops the estimate', () => {
    const result = parseSeventeenFeia(fixture('dhl-relayed'), RELAYED, LATER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_update: '2026-03-19T21:37:00+01:00', delivery_carrier: 'dhl', delivery_tracking_number: 'CE000000014DE', destination_country: 'FR' });
    expect(result.last_update_local).toBeUndefined();
    expect(result.events!.map((event) => [event.time ?? event.local_time, event.provider_code ?? null, event.stage, event.location ?? null])).toEqual([
      ['2026-03-19T21:37:00+01:00', '运输途中', 'in_transit', 'Sampleburg, DE'],
      ['2026-03-19T06:14:00+01:00', '运输途中', 'in_transit', 'Exampledorf, DE'],
      // The flight's and customs' milestones carry a destination's offset without a country: their clocks stay as written.
      ['2026-03-17T13:03:00', '清关完成', 'in_transit', null],
      ['2026-03-17T08:49:00', '清关中', 'customs', null],
      ['2026-03-16T22:31:00', '清关行提货到仓', 'customs', null],
      ['2026-03-16T14:05:00', '航班抵达清关港', 'in_transit', null],
      ['2026-03-15T04:45:00', '航班在中转地起飞', 'in_transit', null],
      ['2026-03-14T11:20:00', '航班到达中转地', 'in_transit', null],
      ['2026-03-14T03:35:00', '航班已起飞', 'in_transit', null],
      // The steps at the warehouse in China are on Beijing time, whatever offset they carry.
      ['2026-03-12T10:01:33+08:00', '出口报关中', 'in_transit', null],
      ['2026-03-11T19:00:00+08:00', '订单已出库', 'in_transit', null],
      ['2026-03-09T15:22:08+08:00', '订单已确认', 'accepted', 'Bayside'],
      ['2026-03-08T11:47:52+08:00', '仓库收货', 'accepted', 'Bayside, CN'],
      ['2026-03-07T07:30:41+08:00', '包裹在去设施路上', 'registered', null],
      ['2026-03-06T19:30:40+08:00', null, 'registered', 'Bayside, CN'],
    ]);
    expect(result.events!.some((event) => /estimated/i.test(event.description ?? ''))).toBe(false);
  });

  it('places a scan that names only its country at its town, and keeps the row stored without it', () => {
    const delivery = { status: '成功签收', createTime: '2026-03-20 14:39:00', timeZone: '+01:00', location: 'FR', city: 'Sampleville', country: 'FR', state: '', postalCode: '', description: 'Votre colis est livré.' };
    const place = (row: Row) => parseSeventeenFeia(changed('dhl-relayed', (order) => { order.currentOrderTrackInfos.unshift({ ...delivery, ...row }); }), RELAYED, LATER).events![0]!.location;
    expect(place({})).toBe('Sampleville, FR');
    expect(place({ city: '' })).toBe('FR');
    expect(place({ location: 'Exampletown (NL)' })).toBe('Exampletown (NL), FR');
    expect(place({ location: 'Exampletown (FR)' })).toBe('Exampletown (FR)');
    expect(place({ location: 'DPD', city: '', country: '' })).toBeUndefined();
    const scan = (location: string) => ({ stage: 'delivered', description: 'Votre colis est livré.', location, providerCode: '成功签收' });
    expect(sameInstantIdentityPolicy.matches!(scan('Sampleville, FR'), scan('FR'))).toBe(true);
    expect(sameInstantIdentityPolicy.matches!(scan('Sampleville, FR'), scan('DE'))).toBe(false);
    expect(sameInstantIdentityPolicy.matches!(scan('Sampleville, FR'), scan('Otherville, FR'))).toBe(false);
    expect(sameInstantIdentityPolicy.matches!(scan('Exampletown (FR)'), scan('Exampletown (FR), FR'))).toBe(true);
    expect(sameInstantIdentityPolicy.matches!(scan(''), scan('DPD'))).toBe(true);
    expect(sameInstantIdentityPolicy.matches!(scan(''), scan('Sampleville, FR'))).toBe(false);
  });

  it('reads the hand-in at the partner’s depot as transit, on its wall clock', () => {
    const result = parseSeventeenFeia(changed('dhl-relayed', (order) => {
      const milestones = order.currentOrderTrackInfos.filter((row) => row.status !== '运输途中');
      order.currentOrderTrackInfos = [{ ...milestones[0]!, createTime: '2026-03-19 13:03:00', status: '已交仓，等待上网',
        statusI18n: '已交仓，等待上网', description: 'Arrived at delivery hub，Awaiting carrie scan.', timeZone: '' }, ...milestones];
    }), RELAYED, LATER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_update: null, last_update_local: '2026-03-19T13:03:00' });
    expect(result.events![0]).toMatchObject({ local_time: '2026-03-19T13:03:00', provider_code: '已交仓，等待上网', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: '17feia', providerCode: '已交仓，等待上网', description: 'Arrived at delivery hub，Awaiting carrie scan.' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it('reads the broker taking a released shipment to its warehouse as transit, and one before the release as customs', () => {
    const result = parseSeventeenFeia(changed('dhl-relayed', (order) => {
      const milestones = order.currentOrderTrackInfos.filter((row) => row.status !== '运输途中');
      const broker = milestones.find((row) => row.status === '清关行提货到仓')!;
      order.currentOrderTrackInfos = [{ ...broker, id: 'broker-after-release', createTime: '2026-03-17 13:25:00' }, ...milestones];
    }), RELAYED, LATER);
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events!.filter((event) => event.provider_code === '清关行提货到仓').map((event) => event.stage)).toEqual(['in_transit', 'customs']);
  });

  it('dates DPD UK’s sentences, relayed without a country, on London’s clock when DPD UK delivers the order', () => {
    const read = (deliveryCompany: string) => parseSeventeenFeia(changed('dhl-relayed', (order) => {
      const row = order.currentOrderTrackInfos[0]!;
      const relayed = { ...row, country: '', state: '', postalCode: '', timeZone: '+01:00' };
      const milestones = order.currentOrderTrackInfos.filter((other) => other.status !== '运输途中');
      Object.assign(order, { deliveryCompany, deliveryNumber: '15501234567890', currentOrderTrackInfos: [
        { ...relayed, id: 'dpd-uk-2', createTime: '2026-03-19 20:10:00', location: 'DPD', status: '运输途中', description: "We have your parcel and it's on its way to our depot" },
        { ...relayed, id: 'dpd-uk-1', createTime: '2026-03-18 03:01:00', location: 'Apex', status: '未上网',
          description: "We've received your order details, and we're expecting your parcel shortly" },
        { ...relayed, id: 'other', createTime: '2026-03-17 14:00:00', location: 'Apex', status: '运输途中', description: 'Synthetic partner note' },
        ...milestones] });
    }), RELAYED, LATER);
    const clocks = (deliveryCompany: string) => read(deliveryCompany).events!.slice(0, 3).map((event) => [event.time ?? null, event.local_time ?? null, event.stage]);
    expect(clocks('DPD-UK')).toEqual([['2026-03-19T20:10:00+00:00', null, 'in_transit'], ['2026-03-18T03:01:00+00:00', null, 'registered'],
      [null, '2026-03-17T14:00:00', 'in_transit']]);
    expect(clocks('DPD-DE').map(([time]) => time)).toEqual([null, null, null]);
  });

  it('reads DPD UK’s sentences with DPD UK’s map, its receipt and its order record as the journey going on', () => {
    for (const [wording, stage] of [
      ['Your parcel has arrived at our depot', 'in_transit'],
      ['Your parcel will be with you today', 'out_for_delivery'],
      ['We were unable to deliver your parcel to your DPD Pickup Shop', 'failed_attempt'],
      ['Your parcel is ready for you to collect at your DPD Pickup Shop', 'ready_for_pickup'],
      ['Your parcel has been dropped off at a DPD Pickup Shop', 'in_transit'],
      ["We've received your order details, but have not yet received your parcel", 'in_transit'],
      ['Your parcel has been delivered', 'delivered'],
      ['Arrived at FedEx location', 'in_transit'], ['Departed FedEx location', 'in_transit'],
      ['At local FedEx facility', 'in_transit'], ['On FedEx vehicle for delivery', 'out_for_delivery'],
    ] as const) {
      expect(seventeenFeiaStage('运输途中', wording), wording).toEqual({ stage, source: 'carrier_map' });
    }
  });

  it('keeps a wall clock whose offset its country does not have then', () => {
    const result = parseSeventeenFeia(changed('dhl-relayed', (order) => {
      order.currentOrderTrackInfos[0]!.timeZone = '+02:00';
      order.currentOrderTrackInfos[1]!.country = 'ZZ';
    }), RELAYED, LATER);
    expect(result.events!.slice(0, 2)).toMatchObject([
      { local_time: '2026-03-19T21:37:00', location: 'Sampleburg, DE' },
      { local_time: '2026-03-19T06:14:00' },
    ]);
    expect(result.events![0]!.time).toBeUndefined();
    expect(result.last_update_local).toBe('2026-03-19T21:37:00');
  });

  it('dates FedEx’s relayed scans on their state’s clock, and the delivery with them', () => {
    const result = parseSeventeenFeia(fixture('fedex-relayed'), FEDEX, READ);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered, Left at front door. Signature Service not requested.',
      last_update: '2026-04-17T10:12:36-04:00', delivered_at: '2026-04-17T10:12:36-04:00',
      delivery_carrier: 'fedex', delivery_tracking_number: '999900000005', destination_country: 'US' });
    expect(result.last_update_local).toBeUndefined();
    expect(result.events!.map((event) => [event.time ?? event.local_time, event.stage])).toEqual([
      ['2026-04-17T10:12:36-04:00', 'delivered'],
      ['2026-04-17T04:36:00-04:00', 'out_for_delivery'],
      ['2026-04-17T04:24:00-04:00', 'in_transit'],
      // Tennessee keeps two clocks.
      ['2026-04-16T22:43:37', 'in_transit'],
      ['2026-04-16T13:39:00', 'in_transit'],
      ['2026-04-15T09:28:48-05:00', 'in_transit'],
      ['2026-04-14T18:35:00-05:00', 'in_transit'],
      // FedEx's pickup is a day, under another offset than Illinois'.
      ['2026-04-14T00:00:00', 'in_transit'],
      // 17FEIA's milestones carry US Central's standard offset in summer and name no place.
      ['2026-04-13T15:44:00', 'in_transit'],
      ['2026-04-12T21:39:00', 'customs'],
      ['2026-04-12T06:00:00', 'in_transit'],
      ['2026-04-10T09:51:00', 'in_transit'],
      ['2026-04-08T09:26:27+08:00', 'in_transit'],
      ['2026-04-07T18:00:00+08:00', 'in_transit'],
      ['2026-04-03T17:29:42+08:00', 'accepted'],
      ['2026-04-03T10:56:54+08:00', 'registered'],
    ]);
    // A relayed place that ends with its country keeps it once, after its row's postcode.
    expect(result.events![0]!.location).toBe('Sampleton, MA, 99999, US');
    // A US row's state settles its clock; the ids are never read.
    expect(JSON.stringify(result)).not.toMatch(/0{20}/);
  });

  it.each(['TN', 'IN', 'FL', 'KY', 'ND', 'SD', 'NE', 'KS', 'TX', 'OR', 'ID'])('keeps the wall clock of a scan in %s, whose places keep two clocks', (state) => {
    const result = parseSeventeenFeia(changed('fedex-relayed', (order) => { order.currentOrderTrackInfos[0]!.state = state; }), FEDEX, READ);
    expect(result).toMatchObject({ current_stage: 'delivered', last_update: null, last_update_local: '2026-04-17T10:12:36' });
    expect(result.delivered_at).toBeUndefined();
    expect(result.events![0]!.time).toBeUndefined();
  });

  it('keeps a US scan whose offset its state lacks then, one at midnight, one without a state and a milestone on China’s offset', () => {
    const result = parseSeventeenFeia(changed('fedex-relayed', (order) => {
      const rows = order.currentOrderTrackInfos;
      // Massachusetts keeps -04:00 in April.
      rows[0]!.timeZone = '-05:00';
      rows[1]!.state = '';
      rows[2]!.state = 'Massachusetts';
      rows[5]!.timeZone = 'CDT';
      // Midnight even under Massachusetts' own offset.
      rows[7]!.state = 'MA';
      // A milestone names no place, whatever its offset.
      rows[8]!.timeZone = '+08:00';
    }), FEDEX, READ);
    expect(result.events!.slice(0, 9).map((event) => event.time ?? null))
      .toEqual([null, null, null, null, null, null, '2026-04-14T18:35:00-05:00', null, null]);
    expect(result).toMatchObject({ last_update: null, last_update_local: '2026-04-17T10:12:36' });
    expect(result.delivered_at).toBeUndefined();
  });

  it('reads a scan without an offset on its place’s clock, and the repeated hour by the row’s own', () => {
    const clock = (createTime: string, timeZone: string, country = 'US', state = 'MA') => parseSeventeenFeia(changed('fedex-relayed',
      (order) => Object.assign(order.currentOrderTrackInfos[0]!, { createTime, timeZone, country, state })), FEDEX, Date.parse('2027-01-01T00:00:00Z'))
      .events![0]!.time ?? null;
    expect(clock('2026-04-17 10:12:36', '')).toBe('2026-04-17T10:12:36-04:00');
    expect(clock('2026-04-17 10:12:36', '', 'DE', '')).toBe('2026-04-17T10:12:36+02:00');
    // A state's code beside another country is not read.
    expect(clock('2026-04-17 10:12:36', '+02:00', 'DE', 'MA')).toBe('2026-04-17T10:12:36+02:00');
    expect(clock('2026-04-17 10:12:36', '-04:00', '', 'MA')).toBeNull();
    // The clocks go back: the row's offset says which of the two hours it means.
    expect(clock('2026-11-01 01:30:00', '-04:00')).toBe('2026-11-01T01:30:00-04:00');
    expect(clock('2026-11-01 01:30:00', '-05:00')).toBe('2026-11-01T01:30:00-05:00');
    expect(clock('2026-11-01 01:30:00', '')).toBe('2026-11-01T01:30:00-04:00');
    // The clocks go forward: that hour never struck there.
    expect(clock('2026-03-08 02:30:00', '-04:00')).toBeNull();
    expect(clock('2026-03-08 02:30:00', '-05:00')).toBeNull();
    expect(clock('2026-03-08 02:30:00', '')).toBeNull();
  });

  it('holds back rows written ahead of their time', () => {
    // Read before the transit hub's arrival, on Beijing time.
    const result = parseSeventeenFeia(fixture('dhl-relayed'), RELAYED, Date.parse('2026-03-14T11:00:00+08:00'));
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Flight has departed.', last_update_local: '2026-03-14T03:35:00' });
    expect(result.events).toHaveLength(7);
  });

  it('keeps the stage a parcel had through a delayed flight', () => {
    // Read before the take-off: the delay follows the export declaration.
    const result = parseSeventeenFeia(changed('dhl-relayed', (order) => {
      order.currentOrderTrackInfos.splice(9, 0, { status: '航班延误', description: 'Flight delayed.', createTime: '2026-03-13 09:00:00', timeZone: '+01:00', country: '' });
    }), RELAYED, Date.parse('2026-03-13T20:00:00+08:00'));
    expect(result.events![0]).toMatchObject({ description: 'Flight delayed.', provider_code: '航班延误', stage: 'in_transit', stage_source: 'none' });
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map', last_status_text: 'Flight delayed.' });
    // So does a truck held up at China's border.
    const truck = parseSeventeenFeia(changed('dhl-relayed', (order) => {
      order.currentOrderTrackInfos.splice(9, 0, { status: '出境口岸卡车出境延误，预计出境时间',
        description: 'Truck cross-border departure delay, estimated delay until: 2026-03-14 16:30:00', createTime: '2026-03-13 09:00:00', timeZone: '+01:00', country: '' });
    }), RELAYED, Date.parse('2026-03-13T20:00:00+08:00'));
    expect(truck.events![0]).toMatchObject({ stage: 'in_transit', stage_source: 'none' });
    expect(truck).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    // And a scan put off over Christmas.
    const christmas = parseSeventeenFeia(changed('dhl-relayed', (order) => {
      order.currentOrderTrackInfos.splice(9, 0, { status: '因圣诞假期导致上网延迟',
        description: 'Scan delayed due to Christmas holiday; estimated scan on: 2026-03-14 16:30:00', createTime: '2026-03-13 09:00:00', timeZone: '+01:00', country: '' });
    }), RELAYED, Date.parse('2026-03-13T20:00:00+08:00'));
    expect(christmas.events![0]).toMatchObject({ stage: 'in_transit', stage_source: 'none' });
    expect(christmas).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    // A clearance held up by the freight terminal's count is customs, by the map.
    const counted = parseSeventeenFeia(changed('dhl-relayed', (order) => {
      order.currentOrderTrackInfos.splice(9, 0, { status: '因货站理货缓慢，导致清关延缓',
        description: 'Customs clearance is delayed due to slow cargo tallying at the freight terminal.', createTime: '2026-03-13 09:00:00', timeZone: '+01:00', country: '' });
    }), RELAYED, Date.parse('2026-03-13T20:00:00+08:00'));
    expect(counted.events![0]).toMatchObject({ stage: 'customs', stage_source: 'carrier_map' });
    expect(counted).toMatchObject({ current_stage: 'customs', current_stage_source: 'carrier_map' });
  });

  it('hands over to a partner only through the table, with a number of the partner’s own', () => {
    expect(SEVENTEENFEIA_PARTNERS).toEqual({ 'DPD-DE': 'dpd-de', 'DPD-UK': 'dpd-uk', 'DE-DHL': 'dhl', 'FEDEX-GROUND': 'fedex',
      'NL-FEDEX': 'fedex-international-connect', ROYALMAIL: 'royal-mail', UPS: 'ups' });
    const handoff = (company: unknown, number: unknown) => {
      const result = parseSeventeenFeia(changed('dpd-at-warehouse', (order) => Object.assign(order, { deliveryCompany: company, deliveryNumber: number })), WAREHOUSE, LATER);
      return [result.delivery_carrier ?? null, result.delivery_tracking_number ?? null];
    };
    // DPD's label adds a check character its tracking does not take.
    expect(handoff('DPD-DE', '0999 0000 0000 17R')).toEqual(['dpd-de', '09990000000017']);
    expect(handoff('DPD-DE', '09990000000017X')).toEqual([null, null]);
    expect(handoff('DE-DHL', 'CE000000014DE')).toEqual(['dhl', 'CE000000014DE']);
    expect(handoff('FEDEX-GROUND', '999900000005')).toEqual(['fedex', '999900000005']);
    expect(handoff('UPS', '1Z 999 AA1 01 2345 6784')).toEqual(['ups', '1Z999AA10123456784']);
    expect(handoff('RoyalMail', 'TT000000014GB')).toEqual(['royal-mail', 'TT000000014GB']);
    expect(handoff('DPD-UK', '15501234567890')).toEqual(['dpd-uk', '15501234567890']);
    expect(handoff('NL-FEDEX', 'ZZZ0000GB99999999980')).toEqual(['fedex-international-connect', 'ZZZ0000GB99999999980']);
    expect(handoff('UPS', 'CE000000014DE')).toEqual([null, null]);
    // Plain "DPD" does not say which national network delivers.
    expect(handoff('DPD', '09990000000017')).toEqual([null, null]);
    expect(handoff('DE-DHL', '09990000000017')).toEqual([null, null]);
    expect(handoff('GLS-DE', '09990000000017')).toEqual([null, null]);
    expect(handoff('toString', '09990000000017')).toEqual([null, null]);
    expect(handoff('DPD-DE', '')).toEqual([null, null]);
    expect(handoff(null, null)).toEqual([null, null]);
  });

  it('reads the country the order names in Chinese, and keeps a name that is no country', () => {
    const destination = (name: string) => {
      const result = parseSeventeenFeia(changed('dpd-at-warehouse', (order) => { order.destination = name; }), WAREHOUSE, LATER);
      return [result.destination_country, result.destination_country_name];
    };
    for (const [name, code] of [['英国', 'GB'], ['罗马尼亚', 'RO'], ['意大利', 'IT'], ['奥地利', 'AT']]) expect(destination(name!)).toEqual([code, undefined]);
    expect(destination('欧洲')).toEqual([undefined, '欧洲']);
  });

  it('counts an order only when its own number is the one asked', () => {
    // The search also finds an order by its partner's or another forwarder's number.
    expect(() => parseSeventeenFeia(fixture('dpd-at-warehouse'), RELAYED, LATER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSeventeenFeia(changed('dpd-at-warehouse', (order) => { order.insideNumber = null; }), WAREHOUSE, LATER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const own of ['01234567890123', 'FEISH9900000001ZZ']) {
      expect(() => parseSeventeenFeia(changed('dpd-at-warehouse', (order) => { order.insideNumber = own; }), WAREHOUSE, LATER), own)
        .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads an order 17FEIA also files under a second number of its branch, and names its own number', () => {
    const second = 'FEISH2900000009YQ';
    const result = parseSeventeenFeia(fixture('dpd-at-warehouse'), second, LATER);
    expect(result).toMatchObject({ canonical_tracking_number: WAREHOUSE, current_stage: parseSeventeenFeia(fixture('dpd-at-warehouse'), WAREHOUSE, LATER).current_stage });
    expect(parseSeventeenFeia(fixture('dpd-at-warehouse'), WAREHOUSE, LATER)).not.toHaveProperty('canonical_tracking_number');
  });

  it('rejects a changed reply', () => {
    for (const change of [
      (order: Envelope['obj']) => { order.currentOrderTrackInfos[0]!.createTime = '2026-02-05 10:41'; },
      (order: Envelope['obj']) => { order.currentOrderTrackInfos[0]!.createTime = '2026-02-30 10:41:07'; },
      (order: Envelope['obj']) => { order.currentOrderTrackInfos[0]!.createTime = '2026-02-05 24:00:00'; },
      (order: Envelope['obj']) => { order.currentOrderTrackInfos[0]!.description = { en: 'Order Confirmed.' }; },
      (order: Envelope['obj']) => { order.currentOrderTrackInfos[0] = 'Order Confirmed.' as never; },
      (order: Envelope['obj']) => { order.currentOrderTrackInfos = {} as never; },
      (order: Envelope['obj']) => { order.currentOrderTrackInfos = Array.from({ length: 501 }, () => order.currentOrderTrackInfos[0]!); },
      (order: Envelope['obj']) => { order.insideNumber = [WAREHOUSE] as never; },
      (_order: Envelope['obj'], envelope: Envelope) => { envelope.obj = WAREHOUSE as never; },
      (_order: Envelope['obj'], envelope: Envelope) => { envelope.flag = 'true' as never; },
    ]) {
      expect(() => parseSeventeenFeia(changed('dpd-at-warehouse', change), WAREHOUSE, LATER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('keeps an unknown order, a refused lookup, an order without scans and a browser check apart', async () => {
    const lookup = (body: unknown, number = UNKNOWN, init?: ResponseInit) => carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init))).track({ number });
    await expect(lookup(fixture('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup({ ...fixture('not-found'), msg: '系统繁忙' })).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup({ ...fixture('not-found'), code: 500 })).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(changed('dpd-at-warehouse', (order) => { order.currentOrderTrackInfos = []; }), WAREHOUSE)).rejects.toMatchObject({ kind: 'indeterminate' });
    // Only the estimate so far.
    await expect(lookup(changed('dhl-relayed', (order) => { order.currentOrderTrackInfos.splice(0, 9); order.currentOrderTrackInfos.splice(1); }), RELAYED))
      .rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup('<html><script>document.cookie="acw_sc__v2=0"</script></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>17FEIA</title></html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', UNKNOWN, { status: 302, headers: { Location: 'https://www.17feia.com/cc.html?u=/public' } })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', UNKNOWN, { status: 302, headers: { Location: 'https://www.17feia.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    // The route answers every number: without it, the service moved.
    await expect(lookup('', UNKNOWN, { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s during retrieval and recognition', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
      await expect(carrier(fetcher).track({ number: WAREHOUSE })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(WAREHOUSE)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

  it('recognizes a known order and the unknown-order answer, and asks nothing for a number 17FEIA does not issue', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(fixture('dhl-relayed'))).mockResolvedValueOnce(reply(fixture('not-found')));
    await expect(carrier(fetcher).recognize!(RELAYED)).resolves.toMatchObject({ known: true });
    await expect(carrier(fetcher).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(carrier(fetcher).recognize!('09990000000017')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('rejects numbers 17FEIA does not issue and pre-aborted lookups without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['FEISH990000001YQ', 'FEISH99000000011YQ', 'FEISH9900000001Y1', 'FEISH9900000001YQ-1', 'FEXSH9900000001YQ', 'CE000000014DE']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: WAREHOUSE }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeSeventeenFeiaNumber('feisz 9900.0000.02 yq')).toBe(RELAYED);
  });

  it('sends a read that failed to reach the site once more', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply(fixture('dhl-relayed')));
    await expect(carrier(fetcher).track({ number: RELAYED }, { budgetMs: 5000 })).resolves.toMatchObject({ delivery_carrier: 'dhl' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('ends a hanging read inside the caller’s budget', async () => {
    const fetcher = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    await expect(carrier(fetcher).track({ number: WAREHOUSE }, { budgetMs: 20.5 })).rejects.toThrow();
    // A busy runner can spend the budget before the request starts; a request that did start was aborted.
    expect(fetcher.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
  });

  it('routes an order filed under 17FEIA to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('dpd-at-warehouse')));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: WAREHOUSE, carrier: '17feia' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: '17feia', source: '17feia', result: { current_stage: 'accepted', delivery_carrier: 'dpd-de' } });
    expect(fetcher.mock.calls.some(([url]) => String(url) === `${SEVENTEENFEIA_API}${WAREHOUSE}`)).toBe(true);
  });
});

describe('17FEIA status vocabulary', () => {
  it('records every label the map knows with the stage it gives', () => {
    for (const entry of statuses.entries) {
      const code = entry.code ?? '';
      const wording = entry.wording ?? '';
      if (entry.stage === undefined) {
        expect(statusMapAnswer({ carrier: '17feia', providerCode: code, description: wording })).toMatchObject({ kind: 'intentional_gap' });
        continue;
      }
      expect(statusMap.stage(code || null, wording.toLowerCase())).toBe(entry.stage);
      expect(seventeenFeiaStage(code, wording)?.stage).toBe(entry.stage);
    }
    // UPS's relayed scans, its milestone before some of them, are the map's own.
    for (const wording of ['We have your Package, Arrived at Facility', 'Departed from Facility', 'On the Way, Delivery will be delayed by one business day.']) {
      expect(seventeenFeiaStage('运输途中', wording)).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    }
    // The wait for the connecting flight at the transit hub is the flight's journey going on.
    expect(statusMapAnswer({ carrier: '17feia', providerCode: '航班等待中转', description: 'Flight awaiting transfer.' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // So is the UK partner's depot receipt, which the shared rules read only by its words.
    expect(seventeenFeiaStage('运输途中', 'Shipment received in depot')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // And DPD's bare transit, which the language rule would otherwise read.
    expect(seventeenFeiaStage('运输途中', 'In transit.')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // FedEx International Connect's rows start with its event code and read as its own map reads them, but for its
    // receipt, which follows 17FEIA's flight.
    for (const [wording, stage] of [['[222] DEPARTED SITE', 'in_transit'], ['[200] SHIPMENT MANIFESTED FOR DEPARTURE', 'in_transit'],
      ['[340] OUT FOR DELIVERY', 'out_for_delivery'], ['[432] RECEIVED INTO CUSTOMS', 'customs'],
      ['[198] ACCEPTED AT FEDEX PROCESSING CENTRE', 'in_transit']] as const) {
      expect(seventeenFeiaStage('运输途中', wording), wording).toEqual({ stage, source: 'carrier_map' });
    }
    // A relayed row whose wording no rule reads is the partner carrying the parcel on.
    expect(statusMapAnswer({ carrier: '17feia', providerCode: '运输途中', description: 'Synthetic partner note' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The broker's warehouse is not a delivery.
    expect(statusMapAnswer({ carrier: '17feia', providerCode: '清关行提货到仓', description: 'Broker picked up Shipment and delivered to warehouse.' }))
      .toEqual({ kind: 'mapped', stage: 'customs' });
    expect(statusMapAnswer({ carrier: '17feia', providerCode: 'SYNTHETIC', description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
  });
});
