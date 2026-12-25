import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { createTracker } from '../../facade/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, GfsExpressTracker, gfsQuery } from './adapter.js';
import { parseGfs } from './parser.js';
import { statusMap } from './status.js';

const NUMBER = 'CGD58302719464';
const reply = (name = 'delivered') => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json;charset=UTF-8' } });
const salt = readFileSync(new URL('./adapter.ts', import.meta.url), 'utf8').match(/PAGE_SALT = '([0-9a-z]+)'/i)![1]!;

describe('GFS Express tracking', () => {
  it('signs the call as the tracking page does', () => {
    const query = gfsQuery(NUMBER, 1795619339130);
    const data = `{"sn":"${NUMBER}","lan":"en"}`;
    expect(Object.fromEntries(query)).toEqual({ data, gw_ver: '1', ct: '1795619339130', plat: 'h5', appname: 'gfs',
      sign: createHash('md5').update(`1dwp.silk.outerPackageTracking2${data}1795619339130${salt}`).digest('hex') });
  });

  it("reads GFS's scans newest first, its clearance steps as transit once customs let the parcel go", () => {
    const result = normalizeCarrierResult(parseGfs(reply(), NUMBER.toLowerCase()));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: '2026-11-19T13:42:10Z', delivered_at: '2026-11-19T13:42:10Z', destination_country: 'SA' });
    expect(result.events?.map(event => [event.description, event.stage])).toEqual([
      ['Delivered', 'delivered'],
      ['Out for delivery', 'out_for_delivery'],
      ['Arrived at distribution center', 'in_transit'],
      ['Departed from distribution center', 'in_transit'],
      ['Arrived at distribution center', 'in_transit'],
      ['Parcel picked up from customs', 'in_transit'],
      ['Parcel sent', 'in_transit'],
      ['Parcel received and inbound', 'in_transit'],
      ['Customs Clearance Delivery', 'in_transit'],
      ['Customs Clearance Finished', 'in_transit'],
      ['Customs Clearance Completed', 'in_transit'],
      ['Under Customs Clearance', 'customs'],
      ['Parcel picked up from destination airport', 'in_transit'],
      ['Data Registered', 'registered'],
    ]);
  });

  it('orders scans by their clock and keeps the newest read scan when the last is unread', () => {
    const payload = reply();
    const tracks = payload.data[0].tracks as { description: string; timestamp: number }[];
    tracks.reverse();
    tracks.push({ description: 'Shipment held for an unknown reason', timestamp: tracks.at(-1)!.timestamp + 60 });
    const result = parseGfs(payload, NUMBER);
    expect(result.events?.[0]).toEqual({ time: '2026-11-19T13:43:10Z', description: 'Shipment held for an unknown reason' });
    expect(result.events?.[1]?.description).toBe('Delivered');
    expect(result).toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered', last_update: '2026-11-19T13:43:10Z' });
  });

  it("keeps a number GFS echoes without scans inconclusive, and another number's record unread", () => {
    expect(() => parseGfs(reply('unknown'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
    expect(() => parseGfs(reply(), 'CGD58302719465')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('rejects a refused call and a changed reply, and keeps a passing refusal inconclusive', () => {
    expect(() => parseGfs(reply('refused'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema', message: expect.stringContaining('code 3012') }));
    expect(() => parseGfs('<html></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseGfs({ api: 'dwp.silk.outerPackageTracking', code: 3008, v: '2' }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: expect.stringContaining('code 3008') }));
    for (const change of [{ timestamp: '1763560930' }, { timestamp: 1.5 }, { description: '' }, { description: 7 }]) {
      const payload = reply();
      Object.assign(payload.data[0].tracks[0], change);
      expect(() => parseGfs(payload, NUMBER), JSON.stringify(change)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads whole wordings as providers relay them', () => {
    expect(statusMap.wholeWording).toBe(true);
    expect(statusMap.stage(null, 'customs clearance delivery')).toBe('in_transit');
    expect(statusMap.stage(null, 'under customs clearance')).toBe('customs');
  });

  it("reads the local centre's rows as transit and a round nobody answered as a failed attempt", () => {
    expect(statusMapAnswer({ carrier: 'gfs-express', description: 'Arrived at local operation center' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'gfs-express', description: 'Departed from local operation center' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'gfs-express', description: 'Delivery Failed-No answer from customer' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
  });

  it("reads a refused round as a failed attempt, and the call centre's calls after it as notices that keep its stage", () => {
    expect(statusMapAnswer({ carrier: 'gfs-express', description: 'Delivery Failed-Parcel refused by customer' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(statusMapAnswer({ carrier: 'gfs-express', description: 'Callcenter call - Start' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage it had/) });
    const payload = reply();
    const tracks = payload.data[0].tracks as { description: string; timestamp: number }[];
    const at = tracks[0]!.timestamp;
    tracks.splice(0, 1, { description: 'Callcenter call - Start', timestamp: at + 86_400 },
      { description: 'Delivery Failed-Parcel refused by customer', timestamp: at });
    expect(parseGfs(payload, NUMBER)).toMatchObject({ current_stage: 'failed_attempt',
      last_status_text: 'Delivery Failed-Parcel refused by customer', last_update: '2026-11-20T13:42:10Z' });
  });

  it('keeps a failed round through the notice that GFS is trying to deliver, and reads the notice as transit otherwise', () => {
    const trying = 'We are trying to deliver your order, if you have any question, please contact us';
    const payload = reply();
    const at = Date.UTC(2026, 9, 29) / 1000;
    const stages = (...descriptions: string[]) => {
      payload.data[0].tracks = descriptions.map((description, day) => ({ description, timestamp: at + day * 86_400 })).reverse();
      const { current_stage, events } = parseGfs(payload, NUMBER);
      return [current_stage, ...events!.map(event => event.stage)];
    };
    expect(stages(trying, 'Out for delivery', trying)).toEqual(['in_transit', 'in_transit', 'out_for_delivery', 'in_transit']);
    expect(stages('Out for delivery', 'Delivery Failed-Postponed delivery', trying, trying))
      .toEqual(['failed_attempt', 'failed_attempt', 'failed_attempt', 'failed_attempt', 'out_for_delivery']);
  });

  it('reads a collection the courier could not make as the order GFS still waits on, not a delivery attempt', () => {
    for (const wording of ['Pickup failed - Customer not ready', 'Pickup failed - No answer']) {
      expect(statusMapAnswer({ carrier: 'gfs-express', description: wording }), wording).toEqual({ kind: 'mapped', stage: 'registered' });
    }
  });

  it("reads the courier's trip to the sender as the order GFS still waits on, and the collection as its first hold of the parcel", () => {
    const payload = reply();
    const at = Date.UTC(2026, 9, 29) / 1000;
    payload.data[0].tracks = [{ description: 'Parcel picked up', timestamp: at + 7_200 }, { description: 'Out for collect', timestamp: at + 3_600 },
      { description: 'Data Registed', timestamp: at }];
    const result = parseGfs(payload, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_status_text: 'Parcel picked up' });
    expect(result.events!.map(event => event.stage)).toEqual(['accepted', 'registered', 'registered']);
  });

  it("reads the flight's rows before GFS's first scan abroad as transit, the airline's acceptance too", () => {
    for (const wording of ["Shipment Accepted at Airline's Center", 'Departed from parcel origin port', 'Arrive at the port of destination']) {
      expect(statusMap.stage(null, wording.toLowerCase()), wording).toBe('in_transit');
    }
  });

  it("leaves out GFS's estimates of the flight, which it dates when it writes them", () => {
    const payload = reply();
    const tracks = payload.data[0].tracks as { description: string; timestamp: number }[];
    const at = tracks.find(track => track.description === 'Parcel picked up from destination airport')!.timestamp - 86_400;
    // The shape GFS lists once the flight is booked: both estimates at the second it wrote them, then the flight.
    tracks.splice(-1, 0, { description: 'Arrive at the port of destination', timestamp: at + 3_600 },
      { description: 'Estimated time of arrival at destination port', timestamp: at },
      { description: 'Estimated time of depart from original port', timestamp: at },
      { description: "Shipment Accepted at Airline's Center", timestamp: at - 3_600 });
    const descriptions = parseGfs(payload, NUMBER).events?.map(event => event.description);
    expect(descriptions?.slice(-4)).toEqual(['Parcel picked up from destination airport', 'Arrive at the port of destination',
      "Shipment Accepted at Airline's Center", 'Data Registed']);
    for (const wording of ['Estimated time of depart from original port', 'Estimated time of arrival at destination port']) {
      expect(descriptions).not.toContain(wording);
      expect(statusMapAnswer({ carrier: 'gfs-express', description: wording })).toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/not a scan/) });
    }
  });

  it('asks the gateway with the signed query, and nothing for a number GFS does not take', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(reply()));
    const now = () => 1795619339130;
    await expect(new GfsExpressTracker({ fetcher, now }).fetch(`${NUMBER.slice(0, 6)} ${NUMBER.slice(6)}`)).resolves.toMatchObject({ status: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://gw.gfsxpress.com/gw/dwp.silk.outerPackageTracking/2?${gfsQuery(NUMBER, now())}`);
    expect(init).toMatchObject({ headers: expect.objectContaining({ Origin: 'https://track.gfsxpress.com' }) });

    fetcher.mockClear();
    await expect(new GfsExpressTracker({ fetcher }).fetch('CGD,1')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValue(new Response('<html></html>', { status: 200 }));
    await expect(new GfsExpressTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });

    const instance = adapter({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(json(reply('unknown'))), trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
    const metadata = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'));
    expect(metadata.tracking.steps).toEqual(instance.steps);
    await expect(instance.track({ number: NUMBER }, {})).rejects.toMatchObject({ reason: 'portal_not_found' });
  });

  it('names GFS Express for its CGD waybills, which then need no recognition, and keeps Cainiao as an origin', () => {
    expect(detectCarrierMatch(NUMBER)).toEqual({
      carrier: 'gfs-express', confidence: 'high', candidates: ['gfs-express'], preferred: [], origins: ['aliexpress'],
    });
    for (const near of ['CGD5830271946', 'CGD583027194641', 'CGE58302719464', 'XCGD58302719464']) {
      expect(detectCarrierMatch(near)?.candidates ?? [], near).not.toContain('gfs-express');
    }
    expect(recognitionAskedCarriers(NUMBER)).toEqual([]);
  });

  it('names GFS Express for its CGG waybills too, without an origin no parcel has shown', () => {
    expect(detectCarrierMatch('CGG90000000017')).toEqual({
      carrier: 'gfs-express', confidence: 'high', candidates: ['gfs-express'], preferred: [],
    });
    for (const near of ['CGG9000000001', 'CGG900000000171', 'CGF90000000017', 'XCGG90000000017', 'CG90000000017']) {
      expect(detectCarrierMatch(near)?.candidates ?? [], near).not.toContain('gfs-express');
    }
    expect(recognitionAskedCarriers('CGG90000000017')).toEqual([]);
  });

  it('names GFS Express for CGX and eight digits, and only that layout', () => {
    expect(detectCarrierMatch('CGX99999999')).toEqual({
      carrier: 'gfs-express', confidence: 'high', candidates: ['gfs-express'], preferred: [],
    });
    for (const near of ['CGX9999999', 'CGX999999999', 'CGY99999999', 'XCGX99999999', 'CX99999999']) {
      expect(detectCarrierMatch(near)?.candidates ?? [], near).not.toContain('gfs-express');
    }
    expect(recognitionAskedCarriers('CGX99999999')).toEqual([]);
  });

  it('suggests GFS Express for GE and thirteen digits, which recognition then asks it about', () => {
    expect(detectCarrierMatch('GE9999999999999')).toEqual({
      carrier: 'unknown', confidence: 'low', candidates: ['gfs-express'], preferred: [],
    });
    for (const near of ['GE999999999999', 'GE99999999999999', 'GF9999999999999', 'XGE9999999999999', 'GE999999999999A']) {
      expect(detectCarrierMatch(near)?.candidates ?? [], near).not.toContain('gfs-express');
    }
    expect(recognitionAskedCarriers('GE9999999999999')[0]).toBe('gfs-express');
    expect(recognitionAskedCarriers('GE9999999999999', { countryHint: 'ZA' })[0]).toBe('gfs-express');
  });

  describe('AliExpress orders, which Cainiao follows from China under the GFS waybill', () => {
    const labelled = () => {
      const payload = reply();
      payload.data[0].tracks = payload.data[0].tracks.slice(-1);
      return payload;
    };
    const cainiao = JSON.parse(readFileSync(new URL('../aliexpress/fixtures/in-transit.json', import.meta.url), 'utf8'));
    const cainiaoMoving = { ...cainiao, module: [{ ...cainiao.module[0], mailNo: NUMBER, destCountry: 'Saudi Arabia' }] };
    const fetcher = (gfs: unknown) => vi.fn<typeof fetch>((input) => Promise.resolve(
      json(String(input).startsWith('https://global.cainiao.com/') ? cainiaoMoving : gfs)));
    const asked = (calls: ReturnType<typeof fetcher>) => calls.mock.calls
      .map(([input]) => String(input).startsWith('https://global.cainiao.com/') ? 'aliexpress' : 'gfs-express');

    it('files one under AliExpress while GFS holds only the label, proposing GFS', async () => {
      const calls = fetcher(labelled());
      await expect(createTracker({ fetcher: calls, providers: [] }).track({ number: NUMBER })).resolves.toMatchObject({
        carrier: 'aliexpress', source: 'aliexpress', handoff: { carrier: 'gfs-express', number: NUMBER },
      });
      expect(asked(calls).slice(0, 2)).toEqual(['gfs-express', 'aliexpress']);
    });

    it('asks only GFS once it has scanned the parcel', async () => {
      const calls = fetcher(reply());
      await expect(createTracker({ fetcher: calls, providers: [] }).track({ number: NUMBER }))
        .resolves.toMatchObject({ carrier: 'gfs-express', source: 'gfs-express', result: { status: 'delivered' } });
      expect(asked(calls)).toEqual(['gfs-express']);
    });
  });
});
