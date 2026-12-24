import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeYsfNumber, parseYsfReply, YsfTracker } from './adapter.js';

// A made-up number, and the lookup's answer for a number the firm holds nothing under, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"ReturnValue":1,"RecList":[{"no":"TEST0000000001","status":-1}]}';
const row = (date: string, details: string, place = '') => ({ date, details, place });
const answer = (record: Record<string, unknown>) => JSON.stringify({ ReturnValue: 1, RecList: [{ no: UNKNOWN, ...record }] });
// A synthetic found reply in the shape the tracking page reads: a record with its status, last-mile number, rows,
// delivery date and signature.
const FOUND = answer({ status: 3, cDes: 'US', cNum: '1Z0000000000000001', cRNo: 'REF1', fWeight: 1.2,
  deliveryDate: '2026-11-20 08:15', signature: 'J SMITH', trackingEventList: [
    row('2026-11-17 17:30:12', '深圳仓已收货', 'SHENZHEN'),
    row('2026-11-20 08:15:00', 'Delivered, front door', 'LOS ANGELES,CA'),
    row('2026/11/18 9:05', 'Departed from origin airport'),
  ] });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('YSF', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['YSF', '易斯福']) expect(carrierIdFromName(name), name).toBe('ysf');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('ysf');
  });

  it('asks the lookup as its tracking page does, and reads a record with status -1 and no row as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://www.ysf56.com/proxy.php');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: `{"nos":["${UNKNOWN}"],"lan":0}`, redirect: 'manual',
      signal: expect.any(AbortSignal), headers: { 'Content-Type': 'application/json', Referer: `https://www.ysf56.com/track/?tracking=${UNKNOWN}` } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first with their places, the last-mile number and who signed', () => {
    const result = parseYsfReply(FOUND, UNKNOWN);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered, front door',
      last_update: null, last_update_local: '2026-11-20T08:15:00', expected_delivery: null,
      delivery_tracking_number: '1Z0000000000000001', signed_by: 'J SMITH' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location])).toEqual([
      ['2026-11-20T08:15:00', 'Delivered, front door', 'LOS ANGELES,CA'],
      ['2026-11-18T09:05:00', 'Departed from origin airport', undefined],
      ['2026-11-17T17:30:12', '深圳仓已收货', 'SHENZHEN'],
    ]);
    for (const event of result.events!) expect(event).not.toHaveProperty('time');
  });

  it('reads the destination country, by its code or name, and the weight the page’s template writes in kilograms', () => {
    const rows = [row('2026-11-20', 'Package information')];
    expect(parseYsfReply(FOUND, UNKNOWN)).toMatchObject({ destination_country: 'US', weight_kg: 1.2 });
    expect(parseYsfReply(answer({ status: 2, cDes: 'Germany', fWeight: '0.5', trackingEventList: rows }), UNKNOWN))
      .toMatchObject({ destination_country: 'DE', weight_kg: 0.5 });
    for (const record of [{}, { cDes: '', fWeight: 0 }, { cDes: null, fWeight: null }, { cDes: 'N/A', fWeight: 'x' }]) {
      const result = parseYsfReply(answer({ status: 2, trackingEventList: rows, ...record }), UNKNOWN);
      expect(result).not.toHaveProperty('destination_country');
      expect(result).not.toHaveProperty('weight_kg');
    }
  });

  it('stages the parcel by the record’s delivered or returned status only when no row does, and drops repeats', () => {
    const rows = [row('2026-11-20', 'Package information'), row('2026-11-20', 'Package information'), row('2026-11-21 10:00', ' ')];
    const delivered = parseYsfReply(answer({ status: 3, cNum: UNKNOWN, trackingEventList: rows }), UNKNOWN);
    expect(delivered.events!.map((event) => event.description)).toEqual(['Package information']);
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map' });
    expect(delivered).not.toHaveProperty('delivery_tracking_number');
    expect(delivered).not.toHaveProperty('signed_by');
    expect(parseYsfReply(answer({ status: 8, trackingEventList: rows }), UNKNOWN)).toMatchObject({ current_stage: 'returned' });
    expect(parseYsfReply(answer({ status: 2, signature: 'X', trackingEventList: rows }), UNKNOWN)).not.toHaveProperty('signed_by');
  });

  it('reads a record with no row as listed without a history', () => {
    for (const record of [{ status: 0 }, { status: 2, trackingEventList: [] }, { status: 1, trackingEventList: null }]) {
      expect(() => parseYsfReply(answer(record), UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    }
  });

  it('never reads a failure, another number’s record or a malformed reply as not found', () => {
    const read = (body: string) => () => parseYsfReply(body, UNKNOWN);
    expect(read('{"ReturnValue":-2,"cMess":"No tracking number[nos] ."}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('{"ReturnValue":1,"RecList":[{"no":"TEST0000000002","status":-1}]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"ReturnValue":1,"RecList":[]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"ReturnValue":1}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ status: '-1' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ status: 2, trackingEventList: 'x' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ status: 2, trackingEventList: ['x'] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ status: 2, trackingEventList: [row('20/11/2026 08:15', 'x')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ status: 2, trackingEventList: [row('2026-02-30 08:15', 'x')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"RecList":[]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(new YsfTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'TEST1', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(31), 'ABCDEFG', 'TEST-000001', `${UNKNOWN}"`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeYsfNumber('ysf 123 456')).toBe('YSF123456');
  });
});
