import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { adapter, MesoGlobalTracker } from './adapter.js';
import { MESO_GLOBAL_ORIGIN, parseMesoGlobalPage, parseMesoGlobalTrack } from './parser.js';
import { mesoGlobalEnglish, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = 'ZZZZ0000000001';
const UNKNOWN = 'ZZZZ0000000009';
// A day after the last flight row, on Beijing's clock.
const READ_AT = Date.parse('2026-03-12T08:00:00Z');
const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const html = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Meso-global numbers', () => {
  it('reads the number out of a link to its tracker', () => {
    expect(parseTrackingInput(`http://www.mesoglobal.cc:8082/trackIndex.htm?documentCode=${NUMBER}`))
      .toMatchObject({ trackingNumber: NUMBER, carrier: 'meso-global' });
  });

  it('takes 17TRACK’s name for the forwarder, and its Chinese one', () => {
    for (const name of ['Meso-global', 'Meso Global', '中际跨境']) expect(carrierIdFromName(name), name).toBe('meso-global');
  });
});

describe('Meso-global tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number over plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('track')));
    await expect(new MesoGlobalTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER.toLowerCase())).resolves.toMatchObject({ destination_country: 'DE' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${MESO_GLOBAL_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
    expect(MESO_GLOBAL_ORIGIN).toBe('http://www.mesoglobal.cc:8082');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'meso-global', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads the rows on Beijing time in English with the stages its map gives, and the recipient, without the shipper', () => {
    const result = parseMesoGlobalTrack(fixture('track'), NUMBER, READ_AT)!;
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Connecting flight departed, not yet landed',
      last_update: '2026-03-11T02:32:10+08:00', service_name: 'Synthetic EU Line', destination_country: 'DE',
    });
    expect(result.events!.map(({ time, description, stage }) => ({ time, description, stage }))).toEqual([
      { time: '2026-03-11T02:32:10+08:00', description: 'Connecting flight departed, not yet landed', stage: 'in_transit' },
      { time: '2026-03-07T01:55:40+08:00', description: 'First flight landed, connecting flight booked', stage: 'in_transit' },
      { time: '2026-03-06T01:40:05+08:00', description: 'Flight departed, not yet landed', stage: 'in_transit' },
      { time: '2026-03-04T01:57:30+08:00', description: 'Flight booked', stage: 'in_transit' },
      { time: '2026-03-02T06:35:15+08:00', description: 'Left the warehouse', stage: 'in_transit' },
      { time: '2026-03-01T08:56:20+08:00', description: 'Arrived at the receiving point', stage: 'accepted' },
      { time: '2026-03-01T06:43:00+08:00', description: 'Shipment information received', stage: 'registered' },
    ]);
    expect(result.delivery_carrier).toBeUndefined();
    expect(result).toMatchObject({ receiver_name: 'Synthetic Recipient', receiver_address: '1 Example Street, 00000' });
    const text = JSON.stringify(result);
    for (const value of ['MG-TEST-001', 'MGTEST0000000000001']) expect(text, value).not.toContain(value);
  });

  it('counts DHL’s row written again with another tracking link once, as its first record', () => {
    const payload = fixture('track') as { data: { trackDetails: Record<string, string>[] }[] }[];
    const rows = payload[0]!.data[0]!.trackDetails;
    const row = (content: string, written: string) => ({ ...rows[0], track_date: '2026-03-11 06:07:00', track_createdate: written,
      track_location: 'AT', track_content: content });
    const arrived = (id: string) => 'The shipment has arrived in the destination country/destination area. '
      + `(Homepage / online shipment tracking: https://post.example/tracking/${id})`;
    rows.unshift(row(arrived('EXP_EXAMPLE'), '2026-03-11 09:28:20'), row('The shipment has arrived at the parcel center', '2026-03-11 09:28:20'),
      row(arrived('EXAMPLE'), '2026-03-11 09:30:10'));
    expect(parseMesoGlobalTrack(payload, NUMBER, READ_AT)!.events!.slice(0, 3).map(({ description, location }) => [description, location])).toEqual([
      ['The shipment has arrived at the parcel center', 'AT'], [arrived('EXAMPLE'), 'AT'], ['Connecting flight departed, not yet landed', undefined],
    ]);
  });

  it("counts the destination post's short wording of DHL's delivery run and delivery once, in DHL's words", () => {
    const payload = fixture('track') as { data: { trackDetails: Record<string, string>[] }[] }[];
    const rows = payload[0]!.data[0]!.trackDetails;
    const row = (content: string, date: string) => ({ ...rows[0], track_date: date, track_createdate: '2026-03-12 09:39:53',
      track_location: 'AT', track_content: content });
    rows.unshift(row('Item delivered', '2026-03-11 20:58:22'), row('The shipment has been successfully delivered', '2026-03-11 20:58:00'),
      row('Item is out for delivery', '2026-03-11 14:15:57'), row('The shipment has been loaded onto the delivery vehicle', '2026-03-11 14:15:00'),
      row('Item distributed', '2026-03-11 06:40:53'), row('The shipment has arrived at the parcel center', '2026-03-11 06:40:00'));
    expect(parseMesoGlobalTrack(payload, NUMBER, READ_AT)!.events!.slice(0, 5).map(({ description }) => description)).toEqual([
      'The shipment has been successfully delivered', 'The shipment has been loaded onto the delivery vehicle',
      'Item distributed', 'The shipment has arrived at the parcel center', 'Connecting flight departed, not yet landed',
    ]);
    // A minute apart, the short wording is a scan of its own.
    rows.splice(0, 2, row('Item delivered', '2026-03-11 20:59:22'), row('The shipment has been successfully delivered', '2026-03-11 20:58:00'));
    expect(parseMesoGlobalTrack(payload, NUMBER, READ_AT)!.events!.slice(0, 2).map(({ description }) => description))
      .toEqual(['Item delivered', 'The shipment has been successfully delivered']);
  });

  it("reads the line's rows at a town abroad on that town's clock, and 墨城 as Mexico City", () => {
    const payload = fixture('track') as { data: { trackContent: string; trackDate: string; trackDetails: Record<string, string>[] }[] }[];
    const record = payload[0]!.data[0]!;
    const rows = record.trackDetails;
    const row = (content: string, location: string, date: string, written: string) => ({ ...rows[0], track_date: date, track_createdate: written,
      track_location: location, track_content: content });
    rows.splice(0, rows.length, row('Arrived processing center', 'Example, Example Town, Ciudad de México', '2026-02-10 03:40:00', '2026-02-11 09:00:00'),
      row('The package has been transferred to the service provider', 'Ink City', '2026-02-10 02:20:00', '2026-02-11 09:00:00'),
      row('Arrived at destination airport', 'Los Angeles USA', '2026-02-05 18:10:00', '2026-02-06 12:00:00'),
      row('Next stop destination airport', 'HK international airport', '2026-02-05 13:50:00', '2026-02-06 10:00:00'));
    Object.assign(record, { trackContent: rows[0]!.track_content, trackDate: rows[0]!.track_date });
    const result = dateLocalClocks('meso-global', parseMesoGlobalTrack(payload, NUMBER, READ_AT)!);
    expect(result.events!.map(({ time, location }) => [new Date(time!).toISOString(), location])).toEqual([
      ['2026-02-10T09:40:00.000Z', 'Example, Example Town, Ciudad de México'], ['2026-02-10T08:20:00.000Z', 'Mexico City'],
      ['2026-02-06T02:10:00.000Z', 'Los Angeles USA'], ['2026-02-05T05:50:00.000Z', 'HK international airport'],
    ]);
  });

  it('holds back a row dated after the lookup', () => {
    const result = parseMesoGlobalTrack(fixture('track'), NUMBER, Date.parse('2026-03-08T00:00:00Z'))!;
    expect(result).toMatchObject({ last_status_text: 'First flight landed, connecting flight booked' });
    expect(result.events).toHaveLength(6);
  });

  it('reads the page’s unknown-number answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${MESO_GLOBAL_ORIGIN}/trackIndex.htm`);
    expect(() => parseMesoGlobalPage(page('page-unknown'), UNKNOWN, READ_AT)).toThrow('could not locate');
  });

  it('maps every wording it lists by wording alone, a flight or hand-over row whatever day it names, and the app reads the map', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage ?? undefined);
      if (entry.english) expect(statusMap.stage(null, normalizeStatusWording(entry.english)), entry.english).toBe(entry.stage ?? undefined);
    }
    expect(statusMap.stage(null, '10-31 已交仓 留意官网更新')).toBe('in_transit');
    expect(mesoGlobalEnglish(null, '1-5 已交仓 留意官网更新')).toBe("Handed over to the delivery carrier's depot; watch its website for updates");
    expect(statusMap.stage(null, '11-17 已全部交仓 留意官网更新')).toBe('in_transit');
    expect(mesoGlobalEnglish(null, '1-5 已全部交仓 留意官网更新')).toBe("All handed over to the delivery carrier's depot; watch its website for updates");
    // The day the flight is expected keeps the stage before it, in its own words and in the English the adapter shows.
    for (const wording of ['预计10-22飞', '预计1-5飞', '预计10.22飞', '预计10月22日飞']) {
      expect(statusMap.stage(null, wording), wording).toBeUndefined();
      expect(mesoGlobalEnglish(null, wording), wording).toBe('Flight booked');
      for (const description of [wording, 'Flight booked']) {
        expect(statusMapAnswer({ carrier: 'meso-global', description }), description).toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
      }
    }
    expect(statusMap.stage(null, '一程已落地 二程预计10.27飞')).toBe('in_transit');
    expect(mesoGlobalEnglish(null, '一程已落地 二程预计10-27飞')).toBe('First flight landed, connecting flight booked');
    // Sent out for a flight whose day is still to come: the sending-out moves the parcel.
    for (const wording of ['已出货，预计5号航班', '已出货，预计30号航班']) {
      expect(statusMap.stage(null, wording), wording).toBe('in_transit');
      expect(mesoGlobalEnglish(null, wording), wording).toBe('Sent out, flight booked');
    }
    expect(statusMap.stage(null, '预计飞机')).toBeUndefined();
    expect(statusMap.stage(null, normalizeStatusWording('The shipment has arrived in the destination country/destination area. '
      + '(Homepage / online shipment tracking: https://post.example/tracking?id=EXAMPLE)'))).toBe('in_transit');
    expect(statusMapAnswer({ carrier: 'meso-global', providerCode: null, description: '到达收货点' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'meso-global', providerCode: null, description: '合成的记录' })).toEqual({ kind: 'unknown' });
    // The line's Hong Kong centre before the flight.
    expect(statusMapAnswer({ carrier: 'meso-global', providerCode: null, description: 'Arrived at HK CENTER' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'meso-global', providerCode: null, description: 'Departed From HK CENTER' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
  });
});
