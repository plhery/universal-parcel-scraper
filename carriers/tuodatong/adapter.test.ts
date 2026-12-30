import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, TuodatongTracker } from './adapter.js';
import { TUODATONG, TUODATONG_ORIGIN, parseTuodatongPage, parseTuodatongTrack } from './parser.js';

// Made-up numbers in Tuodatong's shape: the corpus's synthetic record, and one the tracker answers as unknown in `page-unknown.html`.
const NUMBER = 'TDT1999999980CN';
const UNKNOWN = 'TDT1999999972CN';
// The same number given without its CN.
const SHORT = 'TDT1999999980';
// After the fixture's newest row, on any clock.
const READ_AT = Date.parse('2026-03-16T00:00:00Z');
const own = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const track = () => JSON.parse(own('track.json')) as [{ data: [Record<string, unknown>] }];

type Row = Record<string, unknown>;
/** The record with these rows alone, the newest first, each written at its own clock. */
const withRows = (rows: readonly (readonly [content: string, clock: string, kind?: string])[]) => {
  const payload = track();
  const record = payload[0].data[0] as Row & { trackDetails: Row[] };
  const [layout] = record.trackDetails;
  record.trackDetails = rows.map(([track_content, clock, track_kind = '']) => ({ ...layout, track_content, track_kind, track_location: 'SAMPLE CITY', track_date: clock, track_createdate: clock }));
  return payload;
};

describe('Tuodatong numbers', () => {
  it('takes the forwarder’s names', () => {
    for (const name of ['Tuodatong', 'Tuodatong Logistics', 'TDTWL', '拓达通物流', '拓達通物流', '深圳市拓达通国际物流服务有限公司']) expect(carrierIdFromName(name), name).toBe('tuodatong');
  });

  it('is offered TDT, ten digits and CN at low confidence beside DHLink, and reads the number out of a link to its tracker', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(detectCarrierMatch(NUMBER).candidates).toEqual(expect.arrayContaining(['dhlink', 'tuodatong']));
    expect(parseTrackingInput(`https://www.tuodatong56.com/tms/trackIndex.htm?documentCode=${NUMBER}`))
      .toMatchObject({ trackingNumber: NUMBER, carrier: 'tuodatong' });
  });

  it('is offered and linked for a number given without its CN, which is asked and named whole', async () => {
    expect(detectCarrierMatch(SHORT)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['tuodatong'] });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(own('track.json')));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: SHORT })).resolves.toMatchObject({ canonical_tracking_number: NUMBER, destination_country: 'US' });
    await expect(tracker.recognize!(SHORT)).resolves.toMatchObject({ known: true });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual(Array(2).fill(`${TUODATONG_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`));
  });
});

describe('Tuodatong tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number under its HTTPS base path', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(own('track.json')));
    vi.useFakeTimers({ now: READ_AT, toFake: ['Date'] });
    try {
      await expect(new TuodatongTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(` ${NUMBER.toLowerCase()} `))
        .resolves.toMatchObject({ current_stage: 'delivered', destination_country: 'US' });
    } finally {
      vi.useRealTimers();
    }
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${TUODATONG_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
    expect(TUODATONG_ORIGIN).toBe('https://www.tuodatong56.com/tms');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'tuodatong', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads the platform’s layout with every row on its wall clock, a row its map does not list staged by the shared wording rules', () => {
    const result = parseTuodatongTrack(JSON.parse(own('track.json')), NUMBER, READ_AT)!;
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

  it('finds the record by the shipper’s reference, and answers another of its own shipments as inconclusive', () => {
    expect(parseTuodatongTrack(JSON.parse(own('track.json')), 'synthetic-ref-0001', READ_AT)).toMatchObject({ canonical_tracking_number: NUMBER });
    const other = track();
    other[0].data[0].trackingNumber = 'TDT1999999964CN';
    expect(() => parseTuodatongTrack(other, NUMBER, READ_AT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads a tracking number of another shape as the delivery carrier’s, without naming the carrier', () => {
    const handed = track();
    handed[0].data[0].trackingNumber = 'ZZ999999999EE';
    handed[0].data[0].referenceNumber = NUMBER;
    const result = parseTuodatongTrack(handed, NUMBER, READ_AT)!;
    expect(result).toMatchObject({ delivery_tracking_number: 'ZZ999999999EE', current_stage: 'delivered' });
    expect(result).not.toHaveProperty('delivery_carrier');
    // The interface finds the order by its own number once that number has left every field.
    handed[0].data[0].referenceNumber = 'SYNTHETIC-REF-0001';
    expect(parseTuodatongTrack(handed, NUMBER, READ_AT)).toMatchObject({ delivery_tracking_number: 'ZZ999999999EE' });
  });

  it('settles the interface’s no-row answer with the page, which reads an unknown number as not found', async () => {
    expect(parseTuodatongTrack(JSON.parse(own('no-track.json')), UNKNOWN, READ_AT)).toBeNull();
    expect(() => parseTuodatongPage(own('page-unknown.html'), UNKNOWN, READ_AT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(own('no-track.json'))).mockResolvedValueOnce(reply(own('page-unknown.html')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${TUODATONG_ORIGIN}/trackIndex.htm`);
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
    for (const number of ['TDT', `${NUMBER},${UNKNOWN}`, 'x'.repeat(41)]) {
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

  it('stages its own rows and Canada Post’s copied ones by its map, past the copy the tracker writes after a wording', () => {
    const result = parseTuodatongTrack(withRows([
      ['ITEM RE-ROUTED DUE TO PROCESSING ERROR; POSSIBLE DELAY(中文:ITEM RE-ROUTED DUE TO PROCESSING ERROR; POSSIBLE DELAY)', '2026-03-13 12:41:27'],
      ['ITEM OUT FOR DELIVERY(中文:ITEM OUT FOR DELIVERY)', '2026-03-13 07:18:43'],
      ['Start shipment(中文:Start shipment)', '2026-03-08 03:26:51'],
      ['UPLIFTED FROM TRANSSHIPMENT HUB(中文:UPLIFTED FROM TRANSSHIPMENT HUB)', '2026-03-08 02:11:09'],
      ['Package departed from the warehouse', '2026-03-06 20:33:14', 'SHIPMENT'],
      ['Package received & scanned at warehouse', '2026-03-05 16:47:38', 'ARRIVAL'],
      ['货物电子信息已经收到', '2026-03-02 09:22:56'],
    ]), NUMBER, READ_AT)!;
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events!.map((event) => [event.stage, event.stage_source])).toEqual([
      ['in_transit', 'carrier_map'], ['out_for_delivery', 'carrier_map'], ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'],
      ['in_transit', 'carrier_map'], ['accepted', 'carrier_map'], ['registered', 'carrier_map'],
    ]);
  });

  it('keeps the stage of the scan before the destination courier’s data and its new delivery date', () => {
    const result = parseTuodatongTrack(withRows([
      ['EXPECTED DELIVERY DATE UPDATED(中文:EXPECTED DELIVERY DATE UPDATED)', '2026-03-11 14:07:32'],
      ['SHIPPING INFORMATION RECEIVED(中文:SHIPPING INFORMATION RECEIVED)', '2026-03-08 06:13:45'],
      ['Package information is created in the system(中文:包裹信息已在系统中创建)', '2026-03-07 23:52:17'],
      ['Shipment information received(中文:快件信息已收到)', '2026-03-06 22:36:08'],
      ['Package departed from the warehouse', '2026-03-06 20:33:14', 'SHIPMENT'],
    ]), NUMBER, READ_AT)!;
    expect(result.current_stage).toBe('in_transit');
    expect(result.events!.map((event) => [event.stage, event.stage_source])).toEqual([...Array(4).fill(['in_transit', 'none']), ['in_transit', 'carrier_map']]);
    for (const [wording, notice] of [['EXPECTED DELIVERY DATE UPDATED', true], ['PHOTO AVAILABLE', true], ['Shipment delivered', false], ['Customs Cleared', false], ['Some other row', false]] as const) {
      expect(TUODATONG.notice!(null, normalizeStatusWording(wording)), wording).toBe(notice);
    }
  });
});
