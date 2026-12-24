import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseWpxReply, searchWindow } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const row = reply.summaries[0];
const withRow = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, summaries: [{ ...row, ...fields }] });
const withRows = (rows: Record<string, unknown>[], totalResults = rows.length) => JSON.stringify({ summaries: rows.map((fields) => ({ ...row, ...fields })), totalResults });
const at = (timeStamp: number) => ({ timeStamp, formattedTime: '', formattedDate: '2026-12-01', standardizedTime: '', standardizedDate: '2026-12-01', timeZone: 'PST' });
const stop = (typeDescription: string) => ({ type: 'ROUTESTOP', typeDescription, ordered: null, pickedUp: null, delivered: null,
  arrivalTime: at(1_796_150_000_000), completedTime: at(1_796_150_600_000) });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('WPX', () => {
  it('reads an order\'s milestones newest first at their instants, staged by their wording, with city and state alone', () => {
    const result = parseWpxReply(found, ' 41000123 ');
    expect(result.events!.map(({ time, location, description, stage }) => [time, location, description, stage])).toEqual([
      ['2026-12-01T21:47:09.000Z', 'EXAMPLE TOWN, AK', 'Delivered', 'delivered'],
      ['2026-11-30T18:05:31.000Z', 'EXAMPLE CITY, WA', 'Picked up', 'accepted'],
      ['2026-11-30T16:12:00.000Z', undefined, 'Ordered', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Delivered', last_update: '2026-12-01T21:47:09.000Z', expected_delivery: null });
    expect(result.events!.every((event) => !event.local_time)).toBe(true);
    // Before delivery the estimate stands.
    expect(parseWpxReply(withRow({ delivered: null }), '41000123')).toMatchObject({ current_stage: 'accepted',
      last_status_text: 'Picked up', expected_delivery: '2026-12-02T01:00:00.000Z' });
  });

  it('reads a route stop by its kind, and a canceled order as an exception', () => {
    const pickup = parseWpxReply(withRow(stop('Pickup')), '41000123');
    expect(pickup.events!.map(({ description, location, stage }) => [description, location, stage])).toEqual([
      ['Picked up', 'EXAMPLE TOWN, AK', 'accepted'], ['Driver at the pickup stop', 'EXAMPLE TOWN, AK', undefined]]);
    const delivery = parseWpxReply(withRow(stop('Delivery')), '41000123');
    expect(delivery.events!.map(({ description, stage }) => [description, stage])).toEqual([
      ['Delivered', 'delivered'], ['Driver arrived at the delivery stop', 'in_transit']]);
    expect(delivery).toMatchObject({ current_stage: 'delivered', expected_delivery: null });
    expect(parseWpxReply(withRow({ ...stop('Transfer'), completedTime: null }), '41000123')).toMatchObject({ status: 'unknown', last_status_text: 'Driver at the stop' });
    const canceled = parseWpxReply(withRow({ delivered: null, statusDescription: 'CANCELED', statusTimestamp: at(1_796_070_000_000) }), '41000123');
    expect(canceled).toMatchObject({ current_stage: 'exception', last_status_text: 'Canceled', expected_delivery: null });
    expect(parseWpxReply(withRow({ delivered: null, statusDescription: 'CANCELED' }), '41000123'))
      .toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Picked up' });
  });

  it('names who a delivery is for and who signed, never the sender’s at a pickup', () => {
    const fields = { pod: 'J. EXAMPLE', destination: { ...row.destination, name: 'EXAMPLE CLINIC', zip: '99501' } };
    for (const kind of [{}, stop('Delivery')]) {
      const result = parseWpxReply(withRow({ ...kind, ...fields }), '41000123');
      expect(result).toMatchObject({ signed_by: 'J. EXAMPLE', receiver_name: 'EXAMPLE CLINIC', receiver_address: 'EXAMPLE TOWN, AK 99501' });
      expect(viewerText(result)).not.toMatch(/J\. EXAMPLE|CLINIC|99501/);
    }
    expect(parseWpxReply(withRow({ delivered: null, ...fields }), '41000123')).not.toHaveProperty('signed_by');
    const left = parseWpxReply(withRow({ ...fields, pod: 'LEFT AT DOCK' }), '41000123');
    expect(left).toMatchObject({ delivery_note: 'LEFT AT DOCK' });
    expect(left).not.toHaveProperty('signed_by');
    expect(viewerText(left)).not.toContain('DOCK');
    for (const body of [withRow({ ...fields, pod: 'NONE' }), withRow({ ...fields, statusDescription: 'CANCELED' })]) expect(parseWpxReply(body, '41000123')).not.toHaveProperty('signed_by');
    for (const field of ['signed_by', 'receiver_name', 'receiver_address']) expect(parseWpxReply(withRow({ ...stop('Pickup'), ...fields }), '41000123')).not.toHaveProperty(field);
  });

  it('takes the order of the number, else the order of that reference, else the only row', () => {
    const other = { id: 41000999, reference1: null, delivered: null };
    expect(parseWpxReply(withRows([other, {}], 2), '41000123')).toMatchObject({ current_stage: 'delivered' });
    expect(parseWpxReply(withRows([other, { id: 41000777, reference1: 'po-77-a' }], 2), 'PO-77-A')).toMatchObject({ current_stage: 'delivered' });
    expect(parseWpxReply(withRow({ id: 41000777 }), 'BC-0001')).toMatchObject({ current_stage: 'delivered' });
    for (const body of [withRows([other, { id: 41000777 }], 2), withRows([{ id: 41000777 }], 2), withRows([{}, {}], 2),
      withRows([{ id: 41000777, reference1: 'XR-01' }, { id: 41000778, reference1: 'XR-01' }], 2)]) {
      expect(() => parseWpxReply(body, body.includes('XR-01') ? 'XR-01' : '41000555'), body.slice(0, 40)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads no rows as not found, an order without times as no history, and a refused search as inconclusive', () => {
    expect(() => parseWpxReply(missing, '58316247')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseWpxReply(withRow({ ordered: null, pickedUp: null, delivered: null }), '41000123')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    const refused = JSON.stringify({ detailedMsg: 'The date range cannot exceed 62 days', errorCode: '40', generalMsg: 'The data failed validation' });
    expect(() => parseWpxReply(refused, '41000123')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ summaries: {} }), JSON.stringify({ summaries: ['x'], totalResults: 1 }),
      withRow({ type: 'PARCEL' }), withRow({ ordered: '2026-11-30 08:12' }), withRow({ ordered: { timeStamp: null, formattedDate: '2026-11-30' } }),
      withRow({ origin: 'EXAMPLE CITY' })]) {
      expect(() => parseWpxReply(body, '41000123'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('searches 62 days of orders ending tomorrow on WPX\'s clock', () => {
    expect(searchWindow(new Date('2026-12-04T05:00:00Z'))).toEqual({ beginDate: '2026-10-04', endDate: '2026-12-04' });
    expect(searchWindow(new Date('2026-03-01T12:00:00Z'))).toEqual({ beginDate: '2025-12-31', endDate: '2026-03-02' });
  });

  it('posts the number alone as the Quick Track page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: ' 5831 6247 ' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('58316247')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    const sent = new URL(String(url));
    expect(`${sent.origin}${sent.pathname}`).toBe(LOOKUP);
    const query = Object.fromEntries(sent.searchParams);
    expect(query).toMatchObject({ trackingType: 'TRACKING', pageNum: '1', pageSize: '12' });
    expect((Date.parse(query.endDate!) - Date.parse(query.beginDate!)) / 86_400_000).toBe(61);
    expect(init).toMatchObject({ method: 'POST', body: '"58316247"' });
    expect(init!.headers).toMatchObject({ CallingApplication: 'Rapidship', 'Content-Type': 'application/json' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('41000123')).resolves.toMatchObject({ known: true });
    for (const number of ['123', 'ABCDEFG', '4100,0123', '-4100123', `A${'1'.repeat(30)}`]) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const refused = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ errorCode: '40', generalMsg: 'The data failed validation' }), { status: 400 }));
    await expect(adapter(environment(refused)).track({ number: '41000123' })).rejects.toMatchObject({ kind: 'indeterminate' });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '41000123' })).rejects.toMatchObject({ kind: 'rate_limited' });
    for (const status of [302, 401, 403, 404]) {
      const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status }));
      await expect(adapter(environment(moved)).track({ number: '41000123' }), String(status)).rejects.toMatchObject({ kind: 'transport' });
    }
  });
});
