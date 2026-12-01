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

describe('Yamasun International Supply Chain', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Yamasun International Supply Chain', '广州亚马孙国际供应链管理有限公司', '亚马孙国际供应链', 'Amason SCM']) expect(carrierIdFromName(name), name).toBe('yamasun-supply-chain');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('yamasun-supply-chain');
  });

  it('asks the platform for its own branch, and reads the platform’s unknown-number row as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://business.logistic.mobi/api/WayBillTrackInfo/GetTracksNoAuthAsync?branchId=661');
    expect(fetcher.mock.calls[0]![1]!.body).toBe(JSON.stringify([UNKNOWN]));
    expect((fetcher.mock.calls[0]![1]!.headers as Record<string, string>)['X-Tenant-Domain']).toBe('amasonscm.ollogistic.com');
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
