import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, AiwenqiTracker, normalizeAiwenqiNumber, parseAiwenqiReply } from './adapter.js';

// A made-up number, and the lookup's answer for a number the firm does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = `{"code":0,"message":"成功","result":[{"message":"无此单号","success":false,"trackNo":"${UNKNOWN}"}]}`;
const answer = (entry: Record<string, unknown>) => JSON.stringify({ code: 0, message: '成功', result: [{ trackNo: UNKNOWN, ...entry }] });
// A synthetic found reply in the shape the tracking page reads: the line, the status and route, and the scans.
const FOUND = answer({ success: true, logisticName: 'Line', status: '运输中', from: '上海', to: 'US', date: '2026-11-20', traces: [
  { scanDate: '2026-11-17 17:30:12', scanSite: '上海仓库已收货' },
  { scanDate: '2026-11-20 08:15', scanSite: 'Arrived at destination airport' },
] });
const reply = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Aiwenqi Logistics', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Aiwenqi Logistics', '爱文琪']) expect(carrierIdFromName(name), name).toBe('aiwenqi');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('aiwenqi');
  });

  it('asks the lookup as its tracking page does, and reads 无此单号 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://erp.51kdlm.com/open/trace.html');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: `track=${UNKNOWN}`, redirect: 'manual' });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the scans newest first on their wall clocks', () => {
    const result = parseAiwenqiReply(FOUND, UNKNOWN);
    expect(result).toMatchObject({ last_status_text: 'Arrived at destination airport', last_update: null, last_update_local: '2026-11-20T08:15:00' });
    expect(result.events!.map((event) => [event.local_time, event.description])).toEqual([
      ['2026-11-20T08:15:00', 'Arrived at destination airport'], ['2026-11-17T17:30:12', '上海仓库已收货']]);
    for (const event of result.events!) expect(event).not.toHaveProperty('time');
  });

  it('reads the country the route ends in, by its code or its name', () => {
    const country = (to: unknown) => parseAiwenqiReply(FOUND.replace('"to":"US"', `"to":${JSON.stringify(to)}`), UNKNOWN).destination_country;
    expect([country('US'), country('德国')]).toEqual(['US', 'DE']);
    for (const to of ['', 'LAX', '洛杉矶', null, 7]) expect(country(to), String(to)).toBeUndefined();
  });

  it('never reads another refusal, another number or a malformed reply as not found', async () => {
    const read = (body: string) => () => parseAiwenqiReply(body, UNKNOWN);
    expect(read('{"code":10000,"message":"运单号不能为空"}')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(answer({ success: false, message: '系统繁忙' }))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read(answer({ success: true, traces: [] }))).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(read(answer({ success: true, traces: [{ scanDate: 'yesterday', scanSite: 'x' }] }))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read(NOT_FOUND.replace(UNKNOWN, 'TEST0000000002'))).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    const failing = vi.fn<typeof fetch>().mockImplementation(async () => reply('<html>Not Found</html>', { status: 404 }));
    await expect(new AiwenqiTracker({ fetcher: failing }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', 'TEST', `${UNKNOWN},${UNKNOWN}`, 'ABCDEFG']) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeAiwenqiNumber('aw 123 456')).toBe('AW123456');
  });
});
