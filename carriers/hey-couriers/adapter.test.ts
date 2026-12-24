import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, HEY_COURIERS_PAGE, heyCouriersLookup, heyCouriersStage, HeyCouriersTracker, normalizeHeyCouriersNumber,
  parseHeyCouriersReply } from './adapter.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const NUMBER = '2025080400001';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const reply = (statusesList: unknown, more: Record<string, unknown> = {}) => JSON.stringify({ success: true, data: {
  hawb: 'HYC000000000', origin: '', customer_address: '1 Example Street, Exampleton NSW 2000', count: 1, current_status: 'Delivered',
  delivery_date: '01-02-2026 10:00', statuses: statusesList, ...more } });
const row = (status: unknown, updatedAt: unknown, place: unknown = { latitude: '-33.0000001', longitude: '151.0000001', address: '2 Example Road' }) =>
  ({ status, updated_at: updatedAt, place, additional_info: 'Left at the example door' });

describe('Hey Couriers replies', () => {
  it("reads the public sample's statuses newest first on their wall clocks, without the scans' places", () => {
    const result = parseHeyCouriersReply(found, NUMBER);
    expect(result.events).toEqual([
      { local_time: '2025-08-04T21:16:00', description: 'Delivered', stage: 'delivered', stage_source: 'carrier_map' },
      { local_time: '2025-08-04T21:15:00', description: 'Loaded by Driver', stage: 'out_for_delivery', stage_source: 'carrier_map' },
      { local_time: '2025-08-04T20:56:00', description: 'Received in Depo', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
    expect(result).toEqual({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivered',
      last_update: null, last_update_local: '2025-08-04T21:16:00', expected_delivery: null, events: result.events });
    expect(JSON.stringify(result)).not.toMatch(/-33\.77|150\.89|20:46/);
  });

  it('sorts statuses the reply gives out of order', () => {
    const result = parseHeyCouriersReply(fixture('unordered.json'), 'ARP1000052447');
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-01-23T10:14:00', 'Delivered', 'delivered'],
      ['2025-07-28T14:46:00', 'Failed Delivery', 'failed_attempt'],
      ['2025-07-22T14:49:00', 'Loaded by Driver', 'out_for_delivery'],
      ['2021-07-28T14:44:00', 'Received in Depo', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', last_update_local: '2026-01-23T10:14:00' });
  });

  it("reads the recipient's address and the delivery's note, and never a scan's place", () => {
    const delivered = parseHeyCouriersReply(reply([row('Delivered', '01-02-2026 11:30'), row('In Transit', '01-02-2026 09:30')]), 'HYC000000000');
    expect(delivered).toMatchObject({ current_stage: 'delivered', receiver_address: '1 Example Street, Exampleton NSW 2000', delivery_note: 'Left at the example door' });
    expect(viewerText(delivered)).not.toMatch(/Example Street|example door/);
    expect(JSON.stringify(delivered)).not.toMatch(/Example Road|-33\.0|151\.0/);
    const bare = parseHeyCouriersReply(reply([{ ...row('Delivered', '01-02-2026 11:30'), additional_info: null }], { customer_address: '' }), 'HYC000000000');
    expect(bare).not.toHaveProperty('receiver_address');
    expect(bare).not.toHaveProperty('delivery_note');
  });

  it("never keeps a scan's place or a note before the delivery, and reads In Transit as the delivery round", () => {
    const result = parseHeyCouriersReply(reply([
      row('In Transit', '01-02-2026 09:30'),
      row('Received in Depo', '01-02-2026 07:05', null),
      row('', '01-02-2026 07:00'),
    ], { current_status: 'In Transit' }), 'hyc000000000');
    expect(result.events!.map(({ local_time, stage, stage_source }) => [local_time, stage, stage_source])).toEqual([
      ['2026-02-01T09:30:00', 'out_for_delivery', 'carrier_map'],
      ['2026-02-01T07:05:00', 'accepted', 'carrier_map'],
    ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'In Transit' });
    expect(JSON.stringify(result)).not.toMatch(/example door|Example Road|-33\.0|151\.0/);
  });

  it('stages a status the map does not know by the shared rules, and a current status it does not know by the newest staged status', () => {
    const result = parseHeyCouriersReply(reply([row('Returned to sender', '02-02-2026 08:00'), row('Received in Depo', '01-02-2026 07:05')],
      { current_status: 'Example status' }), 'HYC000000000');
    expect(result.events![0]).toMatchObject({ stage: 'returned', stage_source: expect.stringMatching(/^wording:/) });
    expect(result).toMatchObject({ current_stage: 'returned', last_status_text: 'Example status' });
    expect(heyCouriersStage('')).toBeNull();
  });

  it('reads a current status alone as the parcel’s summary, and nothing at all as listed without history', () => {
    expect(parseHeyCouriersReply(reply([], { current_status: 'Not Scanned' }), 'HYC000000000'))
      .toMatchObject({ status: 'pending', current_stage: 'registered', summary_only: true, events: [] });
    expect(() => parseHeyCouriersReply(reply([], { current_status: 'Example status' }), 'HYC000000000'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError', reason: 'listed' }));
  });

  it('reads an unknown number as not found, a known one without statuses as listed, and other replies as inconclusive or schema errors', () => {
    expect(() => parseHeyCouriersReply(fixture('not-found.json'), 'HYC000000000')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseHeyCouriersReply(fixture('no-statuses.json'), 'HAWB59624YT09'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError', reason: 'listed' }));
    expect(() => parseHeyCouriersReply(JSON.stringify({ success: false, message: 'Example error' }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'IndeterminateError' }));
    expect(() => parseHeyCouriersReply(found, '2025080400002')).toThrow(expect.objectContaining({ kind: 'indeterminate', message: expect.stringMatching(/another number/) }));
    expect(() => parseHeyCouriersReply('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '{}', '[]', JSON.stringify({ success: 'true' }), JSON.stringify({ success: true }), reply(null), reply({}),
      reply(['x']), reply(Array.from({ length: 201 }, () => row('Delivered', '01-02-2026 10:00'))),
      reply([row('Delivered', 'soon')]), reply([row('Delivered', '30-02-2026 10:00')]), reply([row('Delivered', '2026-02-01 10:00')]),
      reply([row('Delivered', 20260201)])]) {
      expect(() => parseHeyCouriersReply(body, 'HYC000000000'), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters and digits, upper-cased, as the service matches them exactly', () => {
    expect(normalizeHeyCouriersNumber(' hyc34gy3434j ')).toBe('HYC34GY3434J');
    expect(normalizeHeyCouriersNumber('ARP 1000 052447')).toBe('ARP1000052447');
    for (const other of ['', 'AB12', 'A'.repeat(41), 'HYC-34GY', `${NUMBER},${NUMBER}`]) {
      expect(() => normalizeHeyCouriersNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    expect(carrierIdFromName('Hey Couriers')).toBe('hey-couriers');
    expect(detectCarrierMatch('HYC34GY3434J').candidates ?? []).not.toContain('hey-couriers');
  });
});

describe('Hey Couriers tracker', () => {
  const tracker = (answer: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, headers.get('referer')])
        .toEqual([`https://app.services.heycouriers.com.au/tracking/package-tracking-details/?hawb=${NUMBER}`, 'GET', HEY_COURIERS_PAGE]);
      return answer();
    });
    return { fetcher, tracker: new HeyCouriersTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks for the number as the tracking page does and reads its answers', async () => {
    expect(heyCouriersLookup(NUMBER)).toBe(`https://app.services.heycouriers.com.au/tracking/package-tracking-details/?hawb=${NUMBER}`);
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(fixture('not-found.json'))).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(found));
    await expect(adapter(environment(fetcher)).track({ number: NUMBER })).resolves.toMatchObject({ status: 'delivered' });
  });

  it('reads moved routes, refusals, limits, bot checks and outages as such', async () => {
    const cases: [() => Response, string][] = [
      [() => new Response('', { status: 301, headers: { Location: 'https://heycouriers.com.au/' } }), 'transport'],
      [json('', 404), 'transport'],
      [json('', 403), 'challenge'],
      [() => new Response('', { status: 429, headers: { 'Retry-After': '30' } }), 'rate_limited'],
      [json('', 500), 'indeterminate'],
      [json('', 503), 'maintenance'],
      [json('<html><head><title>Just a moment...</title></head></html>'), 'challenge'],
    ];
    for (const [answer, kind] of cases) {
      await expect(tracker(answer).tracker.fetch(NUMBER, { budgetMs: 2_000 }), kind).rejects.toMatchObject({ kind });
    }
  });

  it('asks nothing for a number the service would not match', async () => {
    const { fetcher, tracker: hey } = tracker(json(found));
    await expect(hey.fetch('HYC-34GY')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('Hey Couriers status map', () => {
  it('stages every status it lists, and the app reads it', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    expect(statusMapAnswer({ carrier: 'hey-couriers', providerCode: null, description: 'In Transit' })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
  });
});
