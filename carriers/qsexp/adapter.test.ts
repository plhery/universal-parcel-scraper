import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeQsexpNumber, parseQsexpReply, QsexpTracker } from './adapter.js';

// A made-up number, and the page's lookup answer for a number the OMS holds nothing under, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"code":0,"msg":"请求成功","company":10349,"waybills":[{"trackNo":"TEST0000000001","jobno":"","refno":"","referenceno":"",'
  + '"destName":"","productCode":"","orderState":"","lastPodStatusCode":"","lastPodDatetime":"","timeline":[]}]}';
const row = (datetime: string, status: string, location = '') => ({ datetime, location, status });
const answer = (waybill: Record<string, unknown>) => JSON.stringify({ code: 0, msg: '请求成功', company: 10349,
  waybills: [{ trackNo: UNKNOWN, jobno: 'QS0000001', refno: '', referenceno: '', ...waybill }] });
// A synthetic found reply in the shape the tracking page reads: a waybill with its channel, destination, state and
// rows newest first.
const FOUND = answer({ destName: 'US', productCode: 'DDP-AIR', orderState: 'OKED', lastPodStatusCode: 'OK', timeline: [
  row('2026-11-20 08:15:00', 'DELIVERED', 'LOS ANGELES, CA'),
  row('2026/11/18 9:05', 'Departed from Facility', 'SHANGHAI'),
  row('2026-11-17 17:30', '', '上海仓已收货'),
] });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Qishen International Freight', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['齐申国际', 'QSEXP', 'Qishen International Freight']) expect(carrierIdFromName(name), name).toBe('qsexp');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('qsexp');
  });

  it('asks the page’s lookup as the page does, and reads a waybill with only the number asked as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://www.qsexp.com/api_trace.php');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: `{"noList":"${UNKNOWN}"}`, redirect: 'manual',
      signal: expect.any(AbortSignal), headers: { 'Content-Type': 'application/json', Referer: 'https://www.qsexp.com/TrackQuery/' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first with their places, and the channel and destination', () => {
    const result = parseQsexpReply(FOUND, UNKNOWN);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'DELIVERED',
      last_update: null, last_update_local: '2026-11-20T08:15:00', expected_delivery: null, service_name: 'DDP-AIR', destination_country: 'US' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location])).toEqual([
      ['2026-11-20T08:15:00', 'DELIVERED', 'LOS ANGELES, CA'],
      ['2026-11-18T09:05:00', 'Departed from Facility', 'SHANGHAI'],
      ['2026-11-17T17:30:00', '上海仓已收货', undefined],
    ]);
    for (const event of result.events!) expect(event).not.toHaveProperty('time');
  });

  it('finds the waybill by its other numbers, turns rows that come oldest first around, drops repeats, and stages by its state when no row does', () => {
    const rows = [row('2026-11-17 17:30', 'Package information'), row('2026-11-17 17:30', 'Package information'), row('2026-11-19 08:00', 'Package information')];
    const result = parseQsexpReply(JSON.stringify({ code: 0, waybills: [
      { trackNo: 'QS0000001', refno: UNKNOWN, orderState: 'EXCEPTION', destName: '某国', timeline: rows }] }), UNKNOWN);
    expect(result.events!.map((event) => event.local_time)).toEqual(['2026-11-19T08:00:00', '2026-11-17T17:30:00']);
    expect(result).toMatchObject({ current_stage: 'exception', current_stage_source: 'carrier_map', destination_country_name: '某国' });
    expect(result).not.toHaveProperty('service_name');
    expect(parseQsexpReply(answer({ orderState: 'TRANSIT', timeline: rows }), UNKNOWN)).not.toHaveProperty('current_stage');
  });

  it('reads a waybill the OMS holds with no row yet as listed without a history', () => {
    for (const waybill of [{ orderState: 'PICKUP' }, { timeline: [] }, { jobno: '', refno: 'REF1', timeline: null }, { timeline: [row('2026-11-20 08:00', ' ')] }]) {
      expect(() => parseQsexpReply(answer(waybill), UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    }
  });

  it('never reads a failure, another number’s waybill or a malformed reply as not found', () => {
    const read = (body: string) => () => parseQsexpReply(body, UNKNOWN);
    expect(read('{"code":500,"error":"OMS unavailable"}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('{"code":0,"waybills":[]}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(NOT_FOUND.replace(UNKNOWN, 'TEST0000000002'))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"code":0,"waybills":null}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"code":0,"waybills":["x"]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"waybills":[]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ timeline: 'x' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ timeline: ['x'] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ timeline: [row('2026-11-20', 'x')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ timeline: [row('2026-02-30 08:15', 'x')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('{"code":400,"error":"noList required"}', { status: 400 }));
    await expect(new QsexpTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41), 'ABCDEFG', `${UNKNOWN}"`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeQsexpNumber('qs 123 456')).toBe('QS123456');
  });
});
