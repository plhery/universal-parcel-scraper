import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeSolitairWaybill, parseSolitairReply, SOLITAIR_LOOKUP, SOLITAIR_PAGE, solitairLookupBody, SolitairTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const WAYBILL = '123-20000002';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (...data_list: unknown[]) => JSON.stringify({ error: 0, message: 'Tracking', data_list });
const row = (action_date: string, message: string, extra: Record<string, unknown> = {}) => ({ action_date, message, ...extra });

describe('SolitAir replies', () => {
  it('reads the entry’s rows newest first, at their instants and airport clocks, delivered when the page says so', () => {
    const result = parseSolitairReply(found, '12320000002');
    expect(result.events!.map(({ time, local_time, description, location }) => [time, local_time, description, location])).toEqual([
      ['2026-03-03T07:15:00Z', '2026-03-03T10:15:00', 'DLV: Delivered to consignee', 'BAH'],
      ['2026-03-02T18:40:00Z', '2026-03-02T21:40:00', 'ARR', 'BAH'],
      ['2026-03-02T17:20:00Z', '2026-03-02T21:20:00', 'DEP: Departed on flight XX101', 'DWC'],
      ['2026-03-02T12:05:00Z', '2026-03-02T16:05:00', 'RCS: Received from shipper', 'DWC'],
      ['2026-03-01T06:00:00Z', '2026-03-01T10:00:00', 'BKD: Booked on flight XX101', 'DWC'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'DLV: Delivered to consignee', last_update: '2026-03-03T07:15:00Z', expected_delivery: null });
  });

  it('reads clocks without an offset as the page labels them, and stages an undelivered entry by its rows', () => {
    const rows = [row('2026-03-02 17:20:00', 'Departed on flight XX101', { action_date_local: '2026-03-02 21:20', airport: 'DWC' }),
      row('2026-03-02T19:00:00+03:00', 'Arrived at destination airport', { airport: 'BAH', status: 'ARR' })];
    const result = parseSolitairReply(answer({ awb_no: WAYBILL, delivery_confirmed: false, messages: rows }), WAYBILL);
    expect(result.events!.map(({ time, local_time }) => [time, local_time ?? null])).toEqual([
      ['2026-03-02T17:20:00Z', '2026-03-02T21:20:00'], ['2026-03-02T19:00:00+03:00', null]]);
    expect(result).toMatchObject({ status: 'in_transit', last_status_text: 'Departed on flight XX101' });
  });

  it('reads the page’s no-results answer as not found, other failures and other waybills as inconclusive', () => {
    expect(() => parseSolitairReply(missing, WAYBILL, 400)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const [body, status] of [[JSON.stringify({ error: 400, message: 'Received incorrect AWB', status: false }), 400],
      [missing, 200], [JSON.stringify({ error: 0, data_list: [] }), 200],
      [answer({ awb_no: '123-10000001', messages: [row('2026-03-02T17:20:00Z', 'Departed')] }), 200]] as const) {
      expect(() => parseSolitairReply(body, WAYBILL, status), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads an entry without rows as without history, and other replies as schema errors', () => {
    expect(() => parseSolitairReply(answer({ awb_no: WAYBILL, messages: [] }), WAYBILL)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ error: 0, data_list: {} }), answer('x'), answer({ awb_no: WAYBILL, messages: {} }),
      answer({ awb_no: WAYBILL, messages: [row('soon', 'Delivered')] }), answer({ awb_no: WAYBILL, messages: [row('', 'Delivered')] }),
      answer({ awb_no: WAYBILL, messages: [row('2026-03-02T17:20:00Z', 'Departed', { action_date_local: '21:20' })] })]) {
      expect(() => parseSolitairReply(body, WAYBILL), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes an air waybill with its check digit', () => {
    for (const raw of [WAYBILL, ' 12320000002 ', '123 2000 0002']) expect(normalizeSolitairWaybill(raw), raw).toBe(WAYBILL);
    for (const other of ['123-20000003', '1232000000', '123200000020', 'ABC-20000002', `${WAYBILL},${WAYBILL}`]) {
      expect(() => normalizeSolitairWaybill(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the airline’s names and claims no shape', () => {
    for (const name of ['SolitAir', 'SolitAir Express Air Cargo', 'SolitAir Express']) expect(carrierIdFromName(name), name).toBe('solitair');
    expect(detectCarrierMatch('12320000002').candidates ?? []).not.toContain('solitair');
  });
});

describe('SolitAir tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), init?.method, init?.body, new Headers(init?.headers).get('referer')])
        .toEqual([SOLITAIR_LOOKUP, 'POST', solitairLookupBody(WAYBILL), SOLITAIR_PAGE]);
      return reply();
    });
    return { fetcher, tracker: new SolitairTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the waybill as the page does and reads its answers', async () => {
    expect(solitairLookupBody(WAYBILL)).toBe('{"code":"123-20000002"}');
    await expect(tracker(json(found)).tracker.fetch('12320000002')).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing, 400)).tracker.fetch(WAYBILL)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing, 400));
    await expect(adapter(environment(fetcher)).recognize!(WAYBILL)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(WAYBILL)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(WAYBILL)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(WAYBILL)).rejects.toMatchObject({ kind: 'transport' });
  });
});
