import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// A made-up number, and the platform's answer for it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = JSON.stringify({ data: [{ preBillCode: UNKNOWN, returnStatus: -1 }], code: 200, message: '单号不存在' });
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Wanshang International Supply Chain', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Wanshang International Supply Chain', '万商国际供应链管理（东莞）有限公司', '万商国际供应链', '万商国际']) expect(carrierIdFromName(name), name).toBe('wanshang-supply-chain');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('wanshang-supply-chain');
  });

  it('asks the platform for its own branch, and reads the platform’s unknown-number row as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://business.logistic.mobi/api/WayBillTrackInfo/GetTracksNoAuthAsync?branchId=734');
    expect(fetcher.mock.calls[0]![1]!.body).toBe(JSON.stringify([UNKNOWN]));
    expect((fetcher.mock.calls[0]![1]!.headers as Record<string, string>)['X-Tenant-Domain']).toBe('wanshang.ollogistic.com');
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, '1'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
