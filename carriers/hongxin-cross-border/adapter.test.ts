import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// A made-up number, and the tenant's answer for it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = JSON.stringify({ code: 0, data: [], count: 0 });
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Hongxin Cross-border Supply Chain', () => {
  it('takes the line’s names and claims no shape', () => {
    for (const name of ['Hongxin Cross-border Supply Chain', '宏信跨境', '深圳市宏信跨境供应链有限公司', 'HX LOGISTICS']) expect(carrierIdFromName(name), name).toBe('hongxin-cross-border');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('hongxin-cross-border');
  });

  it('searches its own T6 tenant for the whole number, and reads the platform’s empty answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://hxkj.t6soft.com/trackList');
    expect((fetcher.mock.calls[0]![1]!.body as URLSearchParams).get('searchList.waybillnumber')).toBe(UNKNOWN);
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['TEST', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
