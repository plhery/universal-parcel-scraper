import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, YatatongTracker } from './adapter.js';
import { YATATONG, YATATONG_ORIGIN, parseYatatongPage, parseYatatongTrack } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// Made-up numbers: the synthetic record's, and one the tracker answers as unknown in `page-unknown.html`.
const NUMBER = 'YATATO99000017';
const UNKNOWN = 'YATATO99000025';
// After the fixture's newest row, on any clock.
const READ_AT = Date.parse('2026-03-16T00:00:00Z');
const own = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const track = () => JSON.parse(own('track.json')) as [{ data: [Record<string, unknown>] }];

describe('Yatatong International Logistics numbers', () => {
  it('takes the forwarder’s names', () => {
    for (const name of ['Yatatong International Logistics', 'YTTGJ', '亚塔通国际', '深圳市亚塔通国际物流有限公司']) expect(carrierIdFromName(name), name).toBe('yatatong');
  });

  it('offers itself for its own layout, and reads the number out of a link to its tracker', () => {
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('yatatong');
    // In the shape of a parcel the app tracked that Yatatong's tracker answered: YTTGJ, ten digits and two letters.
    expect(detectCarrierMatch('YTTGJ9999999998LU')).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['yatatong'] });
    expect(recognitionAskedCarriers('YTTGJ9999999998LU')).toContain('yatatong');
    for (const number of ['YTTGJ999999998LU', 'YTTGJ99999999998LU', 'YTTGJ9999999998L1', 'YTTGK9999999998LU']) {
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('yatatong');
    }
    expect(parseTrackingInput(`http://www.yttgj.com:8082/trackIndex.htm?documentCode=${NUMBER}`))
      .toMatchObject({ trackingNumber: NUMBER, carrier: 'yatatong' });
  });
});

describe('Yatatong International Logistics tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number over plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(own('track.json')));
    vi.useFakeTimers({ now: READ_AT, toFake: ['Date'] });
    try {
      await expect(new YatatongTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(` ${NUMBER.toLowerCase()} `))
        .resolves.toMatchObject({ current_stage: 'delivered', destination_country: 'US' });
    } finally {
      vi.useRealTimers();
    }
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${YATATONG_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
    expect(YATATONG_ORIGIN).toBe('http://www.yttgj.com:8082');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'yatatong', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads the platform’s layout with every row on its wall clock, staged by the shared wording rules', () => {
    const result = parseYatatongTrack(JSON.parse(own('track.json')), NUMBER, READ_AT)!;
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language', last_status_text: 'Delivered',
      last_update: null, last_update_local: '2026-03-14T10:05:00', service_name: 'US Air Freight Line', destination_country: 'US',
    });
    for (const field of ['canonical_tracking_number', 'delivery_carrier', 'delivery_tracking_number']) expect(result).not.toHaveProperty(field);
    const events = result.events!;
    expect(events).toHaveLength(7);
    expect(events.every((event) => !event.time && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(String(event.local_time)))).toBe(true);
    expect(events.map((event) => [event.description, event.stage ?? null])).toEqual([
      ['Delivered', 'delivered'], ['Out for delivery', 'out_for_delivery'], ['Customs clearance in progress', 'customs'],
      ['Flight has taken off', 'in_transit'], ['货物离开操作中心', 'in_transit'], ['到达收货点', 'accepted'], ['货物电子信息已经收到', 'registered'],
    ]);
    expect(events[0]).toMatchObject({ local_time: '2026-03-14T10:05:00', location: 'LOS ANGELES, CA, US', written_at: '2026-03-15T01:12:40+08:00' });
    expect(events.find((event) => event.provider_code === 'ARRIVAL')).toMatchObject({ location: '广州', stage_source: 'wording:language' });
    expect(JSON.stringify(result)).not.toContain('SYNTHETIC-REF-0001');
  });

  it('finds the record by the shipper’s reference, and answers another shipment as inconclusive', () => {
    expect(parseYatatongTrack(JSON.parse(own('track.json')), 'synthetic-ref-0001', READ_AT)).toMatchObject({ canonical_tracking_number: NUMBER });
    const other = track();
    other[0].data[0].trackingNumber = 'YATATO99000033';
    expect(() => parseYatatongTrack(other, NUMBER, READ_AT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('settles the interface’s no-row answer with the page, which reads an unknown number as not found', async () => {
    expect(parseYatatongTrack(JSON.parse(own('no-track.json')), UNKNOWN, READ_AT)).toBeNull();
    expect(() => parseYatatongPage(own('page-unknown.html'), UNKNOWN, READ_AT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(own('no-track.json'))).mockResolvedValueOnce(reply(own('page-unknown.html')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${YATATONG_ORIGIN}/trackIndex.htm`);
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ method: 'POST' });
  });

  it('recognizes by the same lookup', async () => {
    const unknown = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(own('no-track.json'))).mockResolvedValueOnce(reply(own('page-unknown.html')));
    await expect(adapter(environment(unknown)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const known = vi.fn<typeof fetch>().mockResolvedValue(reply(own('track.json')));
    await expect(adapter(environment(known)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['YAT', `${NUMBER},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads a block page as a challenge, a changed reply as malformed, a login redirect as a transport failure and a 429 as a rate limit, never as not found', async () => {
    const blocked = vi.fn<typeof fetch>().mockResolvedValue(reply('<html><head><title>Just a moment...</title></head><body>cf-turnstile</body></html>'));
    await expect(adapter(environment(blocked)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    const changed = vi.fn<typeof fetch>().mockResolvedValue(reply('[{"ack":"true","data":[]}]'));
    await expect(adapter(environment(changed)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
    const login = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(own('no-track.json')))
      .mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login.htm' } }));
    await expect(adapter(environment(login)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'transport' });
    const limited = vi.fn<typeof fetch>().mockResolvedValue(reply('', 429));
    await expect(adapter(environment(limited)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('stages the rows its map lists by their wording, whatever the kind code, and leaves the rest to the shared rules', () => {
    for (const entry of statuses.entries) {
      expect(YATATONG.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
      expect(statusMap.stage(entry.code ?? null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    }
    // As the tracker writes it, the scan told once more in brackets.
    expect(statusMap.stage(null, 'shipment departed from facility(:depart from facility to service provider)')).toBe('in_transit');
    for (const wording of ['Delivered', '到达收货点', '货物电子信息已经收到']) {
      expect(YATATONG.stage(null, normalizeStatusWording(wording)), wording).toBeUndefined();
    }
  });

  it('reads the warehouse’s receipt as the acceptance and its English rows by the map', () => {
    const payload = track();
    Object.assign(payload[0].data[0], { trackContent: 'The goods leave the operation center', trackDate: '2026-03-06 11:24:19', trackLocation: 'YTT' });
    payload[0].data[0].trackDetails = [
      { track_kind: 'SHIPMENT', track_content: 'The goods leave the operation center', track_location: 'YTT',
        track_createdate: '2026-03-06 11:24:19', track_date: '2026-03-06 11:24:19' },
      { track_kind: '', track_content: 'Shipment departed from facility(:Depart from facility to service provider)', track_location: 'Sample Town',
        track_createdate: '2026-03-06 12:40:05', track_date: '2026-03-06 10:52:47' },
      { track_kind: '', track_content: 'Shipment picked up', track_location: 'Sample Town',
        track_createdate: '2026-03-06 12:40:05', track_date: '2026-03-06 03:15:28' },
      { track_kind: 'ARRIVAL', track_content: 'Arrived at the delivery point', track_location: 'YTT',
        track_createdate: '2026-03-05 17:09:31', track_date: '2026-03-05 17:09:31' },
      { track_kind: '', track_content: 'The electronic cargo information has been received', track_location: '',
        track_createdate: '2026-03-05 17:09:31', track_date: '2026-03-03 13:44:16' },
    ];
    const result = parseYatatongTrack(payload, NUMBER, READ_AT)!;
    expect(result.events!.map((event) => [event.description, event.location, event.stage, event.stage_source])).toEqual([
      ['The goods leave the operation center', undefined, 'in_transit', 'carrier_map'],
      ['Shipment departed from facility', 'Sample Town', 'in_transit', 'carrier_map'],
      ['Shipment picked up', 'Sample Town', 'accepted', 'carrier_map'],
      ['Arrived at the delivery point', undefined, 'accepted', 'carrier_map'],
      ['The electronic cargo information has been received', undefined, 'registered', 'carrier_map'],
    ]);
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
  });
});
