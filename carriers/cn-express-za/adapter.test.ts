import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, CnExpressTracker, normalizeCnExpressNumber, parseCnExpressReply } from './adapter.js';

// A made-up number, and the tracker's answer for a number it does not hold, as it gave it.
const UNKNOWN = 'CN0000000000001';
const NOT_FOUND = '{"code":0,"msg":"运单不存在","time":"1796329052","data":null}';
const scan = (createtime: string, admin_status: string, content = '', address = '') => ({ createtime, admin_status, content, address });
// A synthetic found reply in the shape the tracking page's script reads: scans newest first under `data.trailList`.
const answer = (trailList: unknown[], extra: Record<string, unknown> = {}) => JSON.stringify({ code: 1, msg: 'ok', time: '1796329052',
  data: { order_no: UNKNOWN, ...extra, trailList } });
const FOUND = answer([
  scan('2026-11-24 15:10:00', 'Delivered', 'Parcel delivered', 'Johannesburg'),
  scan('2026-11-20 09:05:12', 'In transit', 'Arrived at the destination hub', 'Johannesburg'),
  scan('2026-11-12 18:30:00', 'Shipment info received'),
]);
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('CN Express', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['CN Express', 'CN Express Intl']) expect(carrierIdFromName(name), name).toBe('cn-express-za');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('cn-express-za');
  });

  it('posts the number as the tracking page does, and reads the not-found message as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://portal.cnexpressintl.com/api/Official_Website/getShipTrail');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: JSON.stringify({ order_no: UNKNOWN }), redirect: 'manual',
      headers: { 'Content-Type': 'application/json', Referer: 'https://www.cnexpressintl.com/service-support/track' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the scans newest first on the page’s GMT +08:00, with their places', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(FOUND));
    const result = await adapter(environment(fetcher)).track({ number: UNKNOWN });
    expect(result.events!.map((event) => [event.time, event.location, event.description])).toEqual([
      ['2026-11-24T15:10:00+08:00', 'Johannesburg', 'Delivered: Parcel delivered'],
      ['2026-11-20T09:05:12+08:00', 'Johannesburg', 'In transit: Arrived at the destination hub'],
      ['2026-11-12T18:30:00+08:00', undefined, 'Shipment info received'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-11-24T15:10:00+08:00',
      last_status_text: 'Delivered: Parcel delivered' });
    for (const event of result.events!) expect(event).not.toHaveProperty('local_time');
  });

  it('orders scans that come oldest first and drops repeats and empty rows', () => {
    const result = parseCnExpressReply(answer([scan('2026-11-12 18:30', 'Received'), scan('2026-11-12 18:30', 'Received'), scan('2026-11-13 08:00', ''),
      scan('2026-11-14 10:00:00', 'Delivered')]), UNKNOWN);
    expect(result.events!.map((event) => event.description)).toEqual(['Delivered', 'Received']);
  });

  it('never reads a refusal, another number, a malformed or challenged reply as not found', () => {
    const read = (body: string) => () => parseCnExpressReply(body, UNKNOWN);
    expect(read('{"code":0,"msg":"系统繁忙","data":null}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"code":1,"msg":"ok","data":null}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([scan('2026-11-12 18:30', 'Received')], { order_no: 'CN0000000000002' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([scan('1763600000', 'Received')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([scan('2026-02-30 10:00', 'Received')]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([]))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable, and sends nothing for a bad number', async () => {
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Bad Gateway</html>', { status: 502 }));
    await expect(new CnExpressTracker({ fetcher: failing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
    const unused = vi.fn<typeof fetch>();
    for (const number of ['CN123', 'ABCDEFGH', `${UNKNOWN}-1`, '1'.repeat(41)]) {
      await expect(adapter(environment(unused)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(unused).not.toHaveBeenCalled();
    expect(normalizeCnExpressNumber('cn 0000000000001')).toBe(UNKNOWN);
  });
});
