import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeSxcbecNumber, parseSxcbecReply, SxcbecTracker } from './adapter.js';

// A made-up number, and the lookup's answer for a number the firm holds nothing under, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"code":1,"data":[{"Code":"TEST0000000001","Country_code":"","New_date":"","New_Comment":"","New_track_area":"",'
  + '"Status":"","Detail":[]}],"msg":"查询成功"}';
const row = (Occur_date: string, Comment: string, track_area = '', track_code = '') => ({ Occur_date, track_area, Comment, track_code });
const answer = (entry: Record<string, unknown>) => JSON.stringify({ code: 1, msg: '查询成功', data: [{ Code: UNKNOWN, WaybillNumber: 'SX0000001', ...entry }] });
// A synthetic found reply in the shape the tracking page reads: an entry with its numbers, destination, status code
// and rows newest first.
const FOUND = answer({ TrackingNumber: '1Z0000000000000001', Country_code: 'US', Status: 'CC', Detail: [
  row('2026-11-20 08:15:00', 'Delivered, front door', 'LOS ANGELES, CA', 'CC'),
  row('2026/11/18 9:05', 'Departed from origin airport', 'TAIYUAN', 'DF'),
  row('2026-11-17 17:30', '太原仓已收货', '', 'AF'),
] });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('SXCBEC', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['山西跨境电商物流', 'SXCBEC']) expect(carrierIdFromName(name), name).toBe('sxcbec');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('sxcbec');
  });

  it('asks the lookup as its tracking page does, and reads an entry with only the number asked as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://www.sxcbec.com/index/index/tracking');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: `code=${UNKNOWN}`, redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: 'https://www.sxcbec.com/index/index/tracking.html' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first with their places, the destination and the tracking number', () => {
    const result = parseSxcbecReply(FOUND, UNKNOWN);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered, front door',
      last_update: null, last_update_local: '2026-11-20T08:15:00', expected_delivery: null, destination_country: 'US',
      delivery_tracking_number: '1Z0000000000000001' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location])).toEqual([
      ['2026-11-20T08:15:00', 'Delivered, front door', 'LOS ANGELES, CA'],
      ['2026-11-18T09:05:00', 'Departed from origin airport', 'TAIYUAN'],
      ['2026-11-17T17:30:00', '太原仓已收货', undefined],
    ]);
    for (const event of result.events!) expect(event).not.toHaveProperty('time');
  });

  it('finds the entry by its other numbers, turns rows that come oldest first around, drops repeats, and stages by its code when no row does', () => {
    const rows = [row('2026-11-17 17:30', 'Package information'), row('2026-11-17 17:30', 'Package information'), row('2026-11-19 08:00', 'Package information')];
    const result = parseSxcbecReply(JSON.stringify({ code: 1, data: [{ Code: 'SX0000001', WaybillNumber: UNKNOWN, Status: 'ND', Detail: rows }] }), UNKNOWN);
    expect(result.events!.map((event) => event.local_time)).toEqual(['2026-11-19T08:00:00', '2026-11-17T17:30:00']);
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', current_stage_source: 'carrier_map' });
    expect(result).not.toHaveProperty('destination_country');
    expect(result).not.toHaveProperty('delivery_tracking_number');
    expect(parseSxcbecReply(answer({ Status: 'NT', Detail: rows }), UNKNOWN)).not.toHaveProperty('current_stage');
  });

  it('reads an entry the firm holds with no row yet as listed without a history', () => {
    for (const entry of [{ Status: 'IR' }, { Detail: [] }, { WaybillNumber: '', TrackingNumber: 'TN1', Detail: null }, { Detail: [row('2026-11-20 08:00', ' ')] }]) {
      expect(() => parseSxcbecReply(answer(entry), UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    }
  });

  it('never reads a failure, another number’s entry or a malformed reply as not found', () => {
    const read = (body: string) => () => parseSxcbecReply(body, UNKNOWN);
    expect(read('{"code":0,"msg":"请输入单号","data":null}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(NOT_FOUND.replace(UNKNOWN, 'TEST0000000002'))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"code":1,"data":[]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"code":1,"data":["x"]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"data":[]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ Detail: 'x' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ Detail: ['x'] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ Detail: [row('2026-11-20', 'x')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ Detail: [row('2026-02-30 08:15', 'x')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(new SxcbecTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41), 'ABCDEFG', `${UNKNOWN}&code=x`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeSxcbecNumber('sx 123 456')).toBe('SX123456');
  });
});
