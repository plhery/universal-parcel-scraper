import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, DpxExpressTracker, normalizeDpxExpressNumber, parseDpxExpressReply } from './adapter.js';

// A made-up number, and the system's answer for a number the firm does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"success":true,"data":[],"notEmpty":false,"empty":true}';
const answer = (data: unknown[]) => JSON.stringify({ success: true, data, notEmpty: data.length > 0, empty: !data.length });
const route = (oprDate: string, descriptionCn: string, city = '', barCode = '') => ({ oprDate, city, descriptionCn, barCode });
const parcel = (routes: unknown[], change: Record<string, unknown> = {}) => ({ trackingNo: UNKNOWN, agentMailno: 'AG000000001RU',
  agentCode: 'CL', routes, ...change });
// A synthetic found reply in the shape the tracking page reads: routes newest first, each a wall clock, a city and a text.
const FOUND = answer([parcel([
  route('2026-11-20 08:15:00', '已到达莫斯科分拣中心', 'MOSCOW'),
  route('2026/11/18 9:05', '已从深圳发出', '深圳'),
  route('2026-11-17 17:30:12', '已入库', '51800W'),
])]);
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('DPX Express', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['DPX Express', '地平线速运']) expect(carrierIdFromName(name), name).toBe('dpx-express');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('dpx-express');
  });

  it('posts the number as its tracking page does, and reads an empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://www.dpx-express.com/rms/api/track/query');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      body: `{"trackingNos":["${UNKNOWN}"],"ticket":null,"randstr":null}`,
      headers: { 'Content-Type': 'application/json; charset=UTF-8', Referer: 'https://www.dpx-express.com/package-tracking.html' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the parcel’s routes newest first on their wall clocks, with their cities but no warehouse code', () => {
    const result = parseDpxExpressReply(FOUND, UNKNOWN);
    expect(result).toMatchObject({ last_status_text: '已到达莫斯科分拣中心', last_update: null, last_update_local: '2026-11-20T08:15:00',
      expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.location, event.description])).toEqual([
      ['2026-11-20T08:15:00', 'MOSCOW', '已到达莫斯科分拣中心'],
      ['2026-11-18T09:05:00', '深圳', '已从深圳发出'],
      ['2026-11-17T17:30:12', undefined, '已入库'],
    ]);
    for (const event of result.events!) expect(event).not.toHaveProperty('time');
    expect(JSON.stringify(result)).not.toMatch(/AG000000001RU|51800W/u);
  });

  it('words a Wildberries parcel’s hand-over to its agent as the page does', () => {
    const result = parseDpxExpressReply(answer([parcel([route('2026-11-21 10:00:00', 'W604 raw', '', 'W604')],
      { agentMailno: 'WB000000001', agentCode: 'TN' })]), 'WB000000001');
    expect(result.events!.map((event) => event.description)).toEqual(['已签收国际物流仓库TANAIS']);
  });

  it('turns routes that come oldest first around, and drops repeated and empty routes', () => {
    const routes = [route('2026-11-17 17:30:12', '已入库'), route('2026-11-17 17:30:12', '已入库'), route('2026-11-18 09:05:00', ''),
      route('2026-11-20 08:15:00', '已签收')];
    const result = parseDpxExpressReply(answer([parcel(routes)]), UNKNOWN);
    expect(result.events!.map((event) => event.description)).toEqual(['已签收', '已入库']);
    expect(result.current_stage).toBe('delivered');
  });

  it('finds the parcel by its agent number, and refuses a reply for another', () => {
    const routes = [route('2026-11-20 08:15:00', 'In transit')];
    expect(parseDpxExpressReply(answer([parcel(routes, { trackingNo: 'DPX000000001', agentMailno: UNKNOWN })]), UNKNOWN).events).toHaveLength(1);
    expect(() => parseDpxExpressReply(answer([parcel(routes, { trackingNo: 'DPX000000001' })]), UNKNOWN))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('never reads a failed, challenged or malformed reply as not found', () => {
    const read = (body: string) => () => parseDpxExpressReply(body, UNKNOWN);
    expect(read('{"success":false,"errCode":"500","errMessage":"系统繁忙"}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('{"success":false,"errMessage":"need_ticket"}')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('{"success":true}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([parcel([route('1763600000000', 'x')])]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([parcel([route('2026-02-30 08:15:00', 'x')])]))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer([parcel([])]))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(read(answer([parcel([], { routes: null })]))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(new DpxExpressTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41), 'ABCDEFG']) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeDpxExpressNumber('abc-1234 56789')).toBe('ABC-123456789');
  });
});
