import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseMagnumReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const bill = reply.OrderRetrievalResponse[0];
const withBill = (fields: Record<string, unknown>, header: Record<string, unknown> = {}) =>
  JSON.stringify({ OrderRetrievalResponse: [{ ...bill, HeaderInfo: { ...bill.HeaderInfo, ...header }, ...fields }] });
const row = (code: string, description: string, changed: string) => ({ STATUS_CODE: code, SHORT_DESCRIPTION: description, CHANGED: changed,
  ZONE_ID: 'SXF', CITY: 'SIOUX FALLS', PROVINCE: 'SD' });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Magnum Transportation', () => {
  it('reads the history newest first at its offsets, once each, without the hidden and back-office rows, staged by the codes', () => {
    const result = parseMagnumReply(found, ' 10000001 ');
    expect(result.events!.map(({ time, provider_code, location, stage }) => [time, provider_code, location ?? null, stage ?? null])).toEqual([
      ['2026-03-13T10:42:32.512-05:00', 'COMPLETE', 'SIOUX FALLS, SD', 'delivered'],
      ['2026-03-13T10:42:31.512-05:00', 'DELVD', 'SIOUX FALLS, SD', 'delivered'],
      ['2026-03-13T10:31:16.860-05:00', 'ARRCONS', 'SIOUX FALLS, SD', 'out_for_delivery'],
      ['2026-03-13T08:12:44.748-05:00', 'DISP', 'SIOUX FALLS, SD', null],
      ['2026-03-13T06:04:17.765-05:00', 'ASSGN', 'SIOUX FALLS, SD', null],
      ['2026-03-12T09:37:52.153-05:00', 'EDLAPPT', null, null],
      ['2026-03-11T12:27:41-05:00', 'PENDAPPT2', 'SIOUX FALLS, SD', 'in_transit'],
      ['2026-03-11T04:19:34-05:00', 'DOCKED', 'SIOUX FALLS, SD', 'in_transit'],
      ['2026-03-10T22:40:05-05:00', 'LHDISP', 'FARGO, ND', 'in_transit'],
      ['2026-03-10T20:13:51-05:00', 'LOADEDTOGO', 'FARGO, ND', 'in_transit'],
      ['2026-03-10T15:31:40-05:00', 'DOCKED', 'FARGO, ND', 'in_transit'],
      ['2026-03-10T14:05:12.345-05:00', 'ENTRY', 'FARGO, ND', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'THE TRIP IS DONE', last_update: '2026-03-13T10:42:32.512-05:00', expected_delivery: null,
      delivered_at: '2026-03-13T10:42:32.512-05:00', weight_kg: 566.99, receiver_address: '57104' });
    expect(viewerText(result)).not.toContain('57104');
    expect(parseMagnumReply(withBill({}, { Destination: {} }), '10000001')).not.toHaveProperty('receiver_address');
    expect(JSON.stringify(result)).not.toMatch(/58102|FGO|SXF|Audited|BILLED|NOTES/);
  });

  it('gives the delivery window until the delivery, passes over notices, and stages a code it does not know by its wording', () => {
    const moving = parseMagnumReply(withBill({ StatusHistory: [row('DOCKED', 'DOCKED FOR MANIFESTING', '2026-03-11T04:19:34.000-05:00'),
      row('LDLAPPT', 'Latest Delivery Appointment', '2026-03-12T09:37:52.153-05:00')] }, { Actual_Delivery: null, Total_Weight_LBS: null }), '10000001');
    expect(moving).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Latest Delivery Appointment',
      expected_delivery: '2026-03-13', expected_delivery_from: '2026-03-12', delivered_at: null, weight_kg: null });
    const cancelled = parseMagnumReply(withBill({ StatusHistory: [row('ENTRY', 'FREIGHT BILL ENTERED', '2026-03-10T14:05:12.345-05:00'),
      row('CANCL', 'CANCELLED', '2026-03-10T18:33:12.875-05:00')] }), '10000001');
    expect(cancelled).toMatchObject({ current_stage: 'exception', expected_delivery: null, delivered_at: null });
    const unknownCode = parseMagnumReply(withBill({ StatusHistory: [row('PICKUP', 'PICKED UP', '2026-03-10T15:20:00.000-05:00')] }), '10000001');
    expect(unknownCode).toMatchObject({ last_update: '2026-03-10T15:20:00-05:00', current_stage: 'accepted', current_stage_source: 'wording:language' });
  });

  it('reads an empty bill as not found, a bill without rows as no history, and another bill or a refusal as inconclusive', () => {
    expect(() => parseMagnumReply(missing, 'ZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseMagnumReply(withBill({ StatusHistory: [] }), '10000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseMagnumReply(withBill({ StatusHistory: [row('BILLD', 'BILLED', '2026-03-25T08:12:57.526-05:00')] }), '10000001'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseMagnumReply(found, '10000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseMagnumReply(JSON.stringify({ OrderRetrievalResponse: [bill, bill] }), '10000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'several_parcels' }));
    expect(() => parseMagnumReply(JSON.stringify({ OrderRetrievalResponse: [] }), '10000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const error = (Code: string, Message = '') => JSON.stringify({ ErrorResponse: { Code, Message } });
    expect(() => parseMagnumReply(error('NOT_FOUND'), '10000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseMagnumReply(error('', 'Freight bill not found'), '10000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseMagnumReply(error('RATE_LIMITED'), '10000001')).toThrow(expect.objectContaining({ kind: 'rate_limited' }));
    expect(() => parseMagnumReply(error('INVALID_REFERENCE'), '10000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // The page's envelopes, with the reply as JSON in a string.
    const wrapped = JSON.stringify({ status: 'success', data: { response: found } });
    expect(parseMagnumReply(wrapped, '10000001')).toMatchObject({ current_stage: 'delivered' });
  });

  it('refuses replies it cannot read, and a page in place of the reply is an unavailable service', () => {
    for (const body of ['{', '[]', JSON.stringify({ OrderRetrievalResponse: 'x' }), JSON.stringify({ OrderRetrievalResponse: [{}] }),
      withBill({ StatusHistory: 'x' }), withBill({ StatusHistory: ['x'] }), withBill({ StatusHistory: [row('DELVD', 'DELIVERED', '13/03/2026 10:42')] }),
      withBill({ StatusHistory: [row('DELVD', 'DELIVERED', '2026-03-13T10:42:00')] }),
      withBill({ StatusHistory: [row('DELVD', 'DELIVERED', '2026-02-30T10:42:00-05:00')] }), withBill({}, { Bill_Number: null })]) {
      expect(() => parseMagnumReply(body, '10000001'), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseMagnumReply('<html><title>Access denied</title></html>', '10000001')).toThrow(expect.objectContaining({ kind: 'transport' }));
  });

  it('posts the number and the freight bill trace type as the quick track does, and treats another HTTP answer as an unavailable service', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'zz00 000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('ZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ refnumber: 'ZZ00000001', type: 'BILL_NUMBER' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('10000001')).resolves.toMatchObject({ known: true });
    for (const number of ['1000-0001', '1234', 'ABCDEFGH', '1'.repeat(21)]) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '10000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    for (const status of [302, 403, 404]) {
      const refused = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status }));
      await expect(adapter(environment(refused)).track({ number: '10000001' }), String(status)).rejects.toMatchObject({ kind: 'transport' });
    }
  });
});
