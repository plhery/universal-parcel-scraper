import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeSzcyexNumber, parseSzcyexReply, SzcyexTracker } from './adapter.js';

// A made-up number, and the portal's answer for a number it holds nothing under, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"code":200,"msg":"成功，系统处理正常","data":[{"id":null,"type":0,"numberNo":"TEST0000000001","trackNumber":null,'
  + '"inDepotCostQuoteChannelName":null,"inDepotTime":null,"inDepotBusinessType":null,"countryEn":null,"countryCn":null,'
  + '"newMsg":"未查询到该单号信息","activities":null}],"time":null}';
const row = (trackTime: string, content: string) => ({ trackTime, content });
const answer = (entry: Record<string, unknown>) => JSON.stringify({ code: 200, msg: '成功，系统处理正常', data: [{ type: 1, numberNo: UNKNOWN, ...entry }], time: null });
// A synthetic found reply in the shape the tracking page reads: an entry with its forwarding number, channel,
// destination and rows.
const FOUND = answer({ trackNumber: '1Z0000000000000001', inDepotCostQuoteChannelName: '美国UPS红单', countryCn: '美国', countryEn: 'United States',
  newMsg: 'Delivered, front door', activities: [
    row('2026-11-20 08:15:00', 'Delivered, front door'),
    row('2026/11/18 9:05', 'Departed from origin airport'),
    row('2026-11-17', '深圳仓已收货'),
  ] });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Chengyun International', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['成运国际', 'SZCYEX']) expect(carrierIdFromName(name), name).toBe('szcyex');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('szcyex');
  });

  it('asks the open lookup as its tracking page does, and reads an entry of type 0 with no row as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://user.szcyex.com/user/api/open/getTrackInfo?number=${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Referer: 'https://user.szcyex.com/trackInfo' } });
    expect(fetcher.mock.calls[0]![1]).not.toHaveProperty('body');
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the rows newest first, with the service, destination and forwarding number', () => {
    const result = parseSzcyexReply(FOUND, UNKNOWN);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered, front door',
      last_update: null, last_update_local: '2026-11-20T08:15:00', expected_delivery: null, service_name: '美国UPS红单',
      destination_country: 'US', delivery_tracking_number: '1Z0000000000000001' });
    expect(result.events!.map((event) => [event.local_time, event.description])).toEqual([
      ['2026-11-20T08:15:00', 'Delivered, front door'],
      ['2026-11-18T09:05:00', 'Departed from origin airport'],
      ['2026-11-17', '深圳仓已收货'],
    ]);
    for (const event of result.events!) expect(event).not.toHaveProperty('time');
  });

  it('finds the entry by its forwarding number too, turns rows that come oldest first around, and drops repeats', () => {
    const rows = [row('2026-11-17 17:30', 'Received'), row('2026-11-17 17:30', 'Received'), row('2026-11-18 09:05', ' '), row('2026-11-19 08:00', 'Departed')];
    const result = parseSzcyexReply(answer({ numberNo: 'CY0000001', trackNumber: UNKNOWN, countryCn: '某国', activities: rows }), UNKNOWN);
    expect(result.events!.map((event) => event.description)).toEqual(['Departed', 'Received']);
    expect(result).toMatchObject({ destination_country_name: '某国' });
    expect(result).not.toHaveProperty('delivery_tracking_number');
    expect(result).not.toHaveProperty('service_name');
  });

  it('reads an entry with no row yet as listed without a history', () => {
    for (const activities of [null, [], [row('2026-11-20 08:15', '')]]) {
      expect(() => parseSzcyexReply(answer({ newMsg: '运输商暂未更新轨迹或信息有误。', activities }), UNKNOWN))
        .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    }
  });

  it('never reads a failure, another number’s entry or a malformed reply as not found', () => {
    const read = (body: string) => () => parseSzcyexReply(body, UNKNOWN);
    expect(read('{"code":1003,"msg":"用户未登录","data":null,"time":null}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('{"code":500,"msg":"error","data":null}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(NOT_FOUND.replace(UNKNOWN, 'TEST0000000002'))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"code":200,"data":[]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"code":200,"data":null}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ type: '0' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ activities: 'x' }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ activities: ['x'] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ activities: [row('20/11/2026 08:15', 'x')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(answer({ activities: [row('2026-02-30 08:15', 'x')] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"data":[]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads any status but 200 as the tracker being unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(new SzcyexTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', '   ', 'TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41), 'ABCDEFG', `${UNKNOWN}&number=x`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeSzcyexNumber('fba 15abc123')).toBe('FBA15ABC123');
  });
});
