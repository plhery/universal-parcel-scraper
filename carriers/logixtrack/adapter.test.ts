import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOGIXTRACK_PAGE, logixtrackLookup, LogixtrackTracker, normalizeLogixtrackNumber, parseLogixtrackReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'LT9999999999999991';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (data: Record<string, unknown>) => JSON.stringify({ code: 1, info: 'success', data: { number: NUMBER, oriNumber: NUMBER, ...data } });
const row = (time: unknown, content: string, extra: Record<string, unknown> = {}) => ({ time, content, ...extra });

describe('LogixTrack replies', () => {
  it('reads the rows newest first, the service’s own on their wall clock in China, and the destination', () => {
    const result = parseLogixtrackReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ time, local_time, description, location }) => [time ?? local_time, description, location ?? null])).toEqual([
      ['2026-03-07T22:00:00Z', 'Flight departure', null],
      ['2026-03-07T11:00:00Z', 'Release by Customs', null],
      ['2026-03-07T08:00:00Z', 'Export Scan', null],
      ['2026-03-06T18:00:00', 'Transit Center, Item outbound in sorting center.', 'China'],
      ['2026-03-05T15:00:00Z', 'Your parcel has left the depot and is on its way to airport', null],
      ['2026-03-05T13:00:00Z', 'We have your parcel', null],
      // 19:00 in China is 11:00 UTC, before the collection, though its text sorts after it.
      ['2026-03-05T19:00:00', 'Transit Center, Item inbound in sorting center.', 'China'],
      ['2026-03-04T03:00:00Z', 'Shipment information received', null],
      ['2026-03-02T18:30:00', 'Shipment information received', 'China'],
    ]);
    expect(result.events!.filter((event) => event.local_time).every((event) => !event.time)).toBe(true);
    expect(result.events!.map((event) => event.provider_code ?? null)).toEqual([null, null, null, 'transit', null, null, 'transit', 'InfoReceived', 'shipment']);
    expect(result.events![2]).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Flight departure',
      last_update: '2026-03-07T22:00:00Z', expected_delivery: null, destination_country: 'DE' });
  });

  it('reads each row by its wording, from the data and the first scans in China to the notice of arrival', () => {
    const result = parseLogixtrackReply(found, NUMBER);
    expect(result.events!.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit',
      'accepted', 'accepted', 'registered', 'registered']);
    const answer = (code: string | null, description: string) => statusMapAnswer({ carrier: 'logixtrack', providerCode: code, description });
    expect([answer('shipment', 'Shipment information received'), answer('InfoReceived', 'Shipment information received')])
      .toEqual(Array(2).fill({ kind: 'mapped', stage: 'registered' }));
    expect([answer('transit', 'Transit Center, Item inbound in sorting center.'), answer(null, 'We have your parcel')])
      .toEqual(Array(2).fill({ kind: 'mapped', stage: 'accepted' }));
    expect([answer('transit', 'Transit Center, Item outbound in sorting center.'), answer(null, 'The shipment is in transit to DHL'),
      answer(null, 'Release by Customs'), answer(null, 'Your parcel arrive at international airports'), answer(null, 'Flight departure'),
      answer(null, 'Flight arrived'), answer(null, 'NOA received')]).toEqual(Array(7).fill({ kind: 'mapped', stage: 'in_transit' }));
  });

  it('reads DHL’s rows and those from the landing on by the destination’s clock, which the service turned to UTC by China’s', () => {
    // 09:30 and 16:00 in Germany, labelled as 09:30 and 16:00 in China would be; the flight's departure is China's own row.
    const events = [row('2026-03-12T04:30:00Z', 'The shipment has been successfully delivered', { location: 'Germany' }),
      row('2026-03-10T08:00:00Z', 'Released from customs'), row('2026-03-09T01:30:00Z', 'Flight arrived'),
      row('2026-03-08T22:00:00Z', 'Flight departure'), row('2026-03-05T11:00:00Z', 'The shipment is in transit to DHL')];
    const read = (destCountry: string) => parseLogixtrackReply(answer({ destCountry, events }), NUMBER);
    const german = read('德国');
    expect(german.events!.map((event) => [event.time, event.local_time, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-03-12T12:30:00+01:00', '2026-03-12T12:30:00', 'Europe/Berlin', 'destination'],
      ['2026-03-10T16:00:00+01:00', '2026-03-10T16:00:00', 'Europe/Berlin', 'destination'],
      ['2026-03-09T09:30:00+01:00', '2026-03-09T09:30:00', 'Europe/Berlin', 'destination'],
      ['2026-03-08T22:00:00Z', undefined, undefined, undefined],
      ['2026-03-05T19:00:00+01:00', '2026-03-05T19:00:00', 'Europe/Berlin', 'destination'],
    ]);
    expect(german).toMatchObject({ current_stage: 'delivered', last_update: '2026-03-12T12:30:00+01:00' });
    expect(german).not.toHaveProperty('last_update_local');
    // A country with several clocks leaves the wall clock alone.
    const american = read('美国');
    expect(american).toMatchObject({ destination_country: 'US', last_update: null, last_update_local: '2026-03-12T12:30:00' });
    expect(american.events![0]).toMatchObject({ local_time: '2026-03-12T12:30:00' });
    expect(american.events![0]).not.toHaveProperty('time');
  });

  it('reads a parcel asked by the sender’s number, its newest wall clock and its delivery', () => {
    const result = parseLogixtrackReply(JSON.stringify({ code: 1, info: 'success', data: { number: 'LT9999999999999992', oriNumber: NUMBER,
      destCountry: '火星', events: [row('2026-03-09 10:00:00', 'Delivered', { location: 'CN' }), row('2026-03-08T01:00:00Z', 'Out for delivery')] } }), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', last_update: null, last_update_local: '2026-03-09T10:00:00' });
    expect(result).not.toHaveProperty('destination_country');
  });

  it('reads the not-found answer as not found, and failures, empty answers and other numbers as inconclusive', () => {
    expect(() => parseLogixtrackReply(missing, 'LT0000000000000000')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const [body, number] of [[missing, NUMBER], ['', NUMBER], [JSON.stringify({ code: 0, info: 'System busy', data: {} }), NUMBER],
      [JSON.stringify({ code: 1, info: 'success', data: { number: 'LT9999999999999992', oriNumber: 'LT9999999999999993', events: [row('2026-03-08T01:00:00Z', 'Delivered')] } }), NUMBER]]) {
      expect(() => parseLogixtrackReply(body!, number!), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads a parcel without rows as without history, and other replies as schema errors', () => {
    expect(() => parseLogixtrackReply(answer({ events: [] }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ code: 1, data: [] }), answer({ events: {} }), answer({ events: ['x'] }),
      answer({ events: [row('soon', 'Delivered')] }), answer({ events: [row('2026-02-30 10:00:00', 'Delivered')] }),
      answer({ events: [row('2026-03-08T01:00:00Z', 'Delivered', { status: 'a b' })] })]) {
      expect(() => parseLogixtrackReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 6 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeLogixtrackNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['LT123', 'LOGIXTRACK', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeLogixtrackNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes its name and offers it for LT and sixteen digits', () => {
    for (const name of ['LogixTrack', 'LOGIXTRACK']) expect(carrierIdFromName(name), name).toBe('logixtrack');
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['logixtrack'] });
    for (const other of ['LT999999999999999', 'LT99999999999999911', 'LV9999999999999991', 'LT123456785LT']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('logixtrack');
    }
  });
});

describe('LogixTrack tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, headers.get('referer')]).toEqual([logixtrackLookup(NUMBER), 'GET', LOGIXTRACK_PAGE]);
      return reply();
    });
    return { fetcher, tracker: new LogixtrackTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the page’s lookup with its referrer and reads its answers', async () => {
    expect(logixtrackLookup(NUMBER)).toBe(`https://www.logixtrack123.com/tracking?info=${NUMBER}`);
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'in_transit' });
    await expect(tracker(json(missing.replace('LT0000000000000000', NUMBER))).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing.replace('LT0000000000000000', NUMBER)));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('', 301)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});
