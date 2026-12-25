import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { dateLocalClocks } from '../../places/index.js';
import { adapter, TENANT } from './adapter.js';

// A made-up number, which the tracker answers as unknown.
const UNKNOWN = 'TEST0000000001';
const shared = (name: string) => readFileSync(new URL(`../gzyl/fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const unknownReplies = () => vi.fn<typeof fetch>().mockResolvedValueOnce(reply(shared('no-track.json')))
  .mockResolvedValueOnce(reply(shared('page-unknown.html').replaceAll('NOTFOUND000001', UNKNOWN)));

describe('Wochi International Logistics', () => {
  it('takes the forwarder’s names, suggests its WC waybills and reads the number out of a link to its tracker', () => {
    for (const name of ['Wochi International Logistics', 'WCWL', '沃驰国际物流', '深圳市沃驰国际物流有限公司']) expect(carrierIdFromName(name), name).toBe('wochi-international');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('wochi-international');
    expect(detectCarrierMatch('WC0000000017CN')).toMatchObject({ confidence: 'low', candidates: ['wochi-international'] });
    for (const number of ['WC000000017CN', 'WC00000000017CN', 'WC0000000017US']) {
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('wochi-international');
    }
    expect(parseTrackingInput(`http://175.178.67.204:8082/trackIndex.htm?documentCode=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'wochi-international' });
  });

  it('asks its own Hualei tracker over plain HTTP, and settles the interface’s no-row answer with the page', async () => {
    const fetcher = unknownReplies();
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ['http://175.178.67.204:8082/selectTrack.htm?documentCode=TEST0000000001', 'GET'], ['http://175.178.67.204:8082/trackIndex.htm', 'POST'],
    ]);
    await expect(adapter(environment(unknownReplies())).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads its rows from the warehouse to the local provider, and the flight booked whatever its date as a notice', () => {
    for (const [code, description, stage] of [['ARRIVAL', '到达收货点', 'accepted'], ['SHIPMENT', '货物离开操作中心', 'in_transit'],
      [null, '国内清关完成', 'in_transit'], [null, '航班配载中', 'in_transit'], [null, '航班已起飞/The flight has taken off', 'in_transit'],
      [null, '航班已到达/The flight has arrived', 'in_transit'], [null, '清关中/Customs clearance in progress', 'customs'],
      [null, '清关完成/Customs clearance completed', 'in_transit'], [null, '交本地服务商/Contact local service providers', 'in_transit']] as const) {
      expect(statusMapAnswer({ carrier: 'wochi-international', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage });
      expect(TENANT.stage(code, normalizeStatusWording(description)), description).toBe(stage);
    }
    for (const description of ['预计1.15航班', '预计12.3航班']) {
      expect(statusMapAnswer({ carrier: 'wochi-international', providerCode: null, description }), description)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage/) });
      expect(TENANT.notice?.(null, normalizeStatusWording(description)), description).toBe(true);
    }
    expect(TENANT.notice?.(null, normalizeStatusWording('航班配载中'))).toBe(false);
    for (const [description, stage] of [['Loaded on Vehicle', 'in_transit'], ['Departed GOFO Regional Hub', 'in_transit'],
      ['In Transit to Next Facility', 'in_transit'], ['Arrived at GOFO Delivery Station', 'in_transit'], ['Out for Delivery', 'out_for_delivery'],
      ['Delivered, Door/Yard. For Delivery Issues & Tracking Support, Contact GOFO at +1 000 000-0000 Or support@example.com', 'delivered']] as const) {
      expect(statusMapAnswer({ carrier: 'wochi-international', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
    expect(statusMapAnswer({ carrier: 'wochi-international', providerCode: null, description: '预计航班' })).toEqual({ kind: 'unknown' });
  });

  it('reads its SZ as Shenzhen, where the flight takes off, not as Eswatini', async () => {
    const payload = JSON.parse(shared('track.json'));
    const record = payload[0].data[0];
    record.trackDetails.unshift({ ...record.trackDetails[0], track_content: '航班已起飞/The flight has taken off', track_location: 'SZ',
      track_date: '2026-03-07 14:30:00', track_createdate: '2026-03-07 15:00:00' });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(JSON.stringify(payload)));
    const result = dateLocalClocks('wochi-international', await adapter(environment(fetcher)).track({ number: 'GZYL-TEST000001' }));
    expect(result.events?.find((event) => event.time === '2026-03-07T14:30:00+08:00')).toMatchObject({ location: 'Shenzhen' });
  });

  it('reads the GOFO scans it relays in the United States on the platform’s clock', async () => {
    const payload = JSON.parse(shared('track.json'));
    const record = payload[0].data[0];
    const scan = (track_content: string, track_location: string, track_date: string, track_createdate: string) =>
      ({ ...record.trackDetails[0], track_content, track_location, track_date, track_createdate });
    record.trackDetails.unshift(scan('Delivered, Door/Yard.', 'Sampletown, FL', '2026-03-21 04:10:00', '2026-03-21 18:30:00'),
      scan('Loaded on Vehicle', 'Miami, FL', '2026-03-19 12:40:00', '2026-03-19 16:45:00'));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(JSON.stringify(payload)));
    const result = dateLocalClocks('wochi-international', await adapter(environment(fetcher)).track({ number: 'GZYL-TEST000001' }));
    expect(result.events!.slice(0, 2).map(({ time, location }) => [time, location])).toEqual([
      ['2026-03-21T04:10:00+08:00', 'Sampletown, FL'], ['2026-03-19T12:40:00+08:00', 'Miami, FL'],
    ]);
  });

  it('tells the day alone of a flight booked for the parcel, which comes at midnight', async () => {
    const payload = JSON.parse(shared('track.json'));
    const record = payload[0].data[0];
    record.trackDetails.unshift({ ...record.trackDetails[0], track_content: '预计3.9航班', track_location: 'SZ',
      track_date: '2026-03-08 00:00:00', track_createdate: '2026-03-08 10:00:00' });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(JSON.stringify(payload)));
    const result = dateLocalClocks('wochi-international', await adapter(environment(fetcher)).track({ number: 'GZYL-TEST000001' }));
    const booked = result.events?.find((event) => event.description === '预计3.9航班');
    expect(booked).toMatchObject({ local_time: '2026-03-08', location: 'Shenzhen' });
    expect(booked).not.toHaveProperty('time');
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
