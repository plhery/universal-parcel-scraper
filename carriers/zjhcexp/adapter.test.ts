import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseNiumaiReply } from '../ywycgj/niumai.js';
import { adapter, HECHEN } from './adapter.js';

// A made-up number, and the API's answer for a number the firm does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = '{"code":101,"message":"对象不存在"}';
const reply = (body: string) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Hechen Freight on Niumai’s order system', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['浙江禾辰', '浙江禾辰货运代理有限公司', 'Hechen Freight']) expect(carrierIdFromName(name), name).toBe('zjhcexp');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('zjhcexp');
  });

  it('asks the API its tracking page names, and reads code 101 as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`http://47.111.153.161:3000/api/traces/${UNKNOWN}`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: 'manual', headers: { Referer: 'http://www.zjhcexp.com:8080/track.html' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads a found waybill under its own carrier', () => {
    const body = JSON.stringify({ code: 0, data: { no: UNKNOWN, status: 6, traces: [{ happened_at: '2026-11-20 08:15:00', place: 'HANGZHOU', detail: 'Delivered' }] } });
    expect(parseNiumaiReply(body, UNKNOWN, HECHEN)).toMatchObject({ current_stage: 'delivered', last_update_local: '2026-11-20T08:15:00' });
    expect(() => parseNiumaiReply('{"code":0,"data":{"no":"TEST0000000002"}}', UNKNOWN, HECHEN))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});
