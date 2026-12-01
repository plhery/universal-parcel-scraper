import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// A made-up number, and the system's answer for a number the firm does not hold.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = JSON.stringify({ body: [], message: '请求成功', result_code: 0, solution: '请求成功', traceId: '1796166663087PzxymUZQ' });
const reply = (body: string) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('JR International', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['JR International', '深圳市巨人国际货运代理有限公司']) expect(carrierIdFromName(name), name).toBe('jr-international');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('jr-international');
  });

  it('asks the firm’s 跨境V5 API for any of a waybill’s numbers as its guest page does, and reads an empty body as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0]))
      .toBe(`http://39.108.124.3:21000/tms-saas-all/oms/tms/tracequery/out/list?noList=${UNKNOWN}&queryType=99&companyId=32`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', headers: { Referer: 'http://39.108.124.3:20000/' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });
});
