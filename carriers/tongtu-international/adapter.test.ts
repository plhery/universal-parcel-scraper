import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// A made-up number, and the tenant's answer for it.
const UNKNOWN = 'TEST0000000001';
const NOT_FOUND = JSON.stringify({ data: [{ cacheTime: null, detail: null, errorMsg: '单号不存在', no: UNKNOWN, trackList: [], zhuanDanHao: '' }],
  domain: '', statusCode: 200, success: true });
const reply = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Tongtu International Supply Chain', () => {
  it('takes the forwarder’s names and claims no shape', () => {
    for (const name of ['Tongtu International Supply Chain', '通途国际', '深圳市通途国际供应链服务有限公司', 'Shenzhen Tongtu International Supply Chain Service']) expect(carrierIdFromName(name), name).toBe('tongtu-international');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('tongtu-international');
  });

  it('asks its own ITDIDA tenant for the whole number, and reads the platform’s unknown answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NOT_FOUND));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`https://szttgj.itdida.com/itdida-api/queryTracks?no=${UNKNOWN}`);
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
