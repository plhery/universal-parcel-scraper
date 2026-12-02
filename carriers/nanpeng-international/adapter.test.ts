import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// A made-up number, and the system's answer for a number the firm does not hold, as it gave it.
const UNKNOWN = 'TEST0000000001';
const reply = (body: string) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('NPE on 宇腾’s member system', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['NPE', '南鹏国际', '东莞市南鹏国际货运代理有限公司']) expect(carrierIdFromName(name), name).toBe('nanpeng-international');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('nanpeng-international');
  });

  it('posts the number to the firm’s API as its tracking page does, and reads an empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply('[]'));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[0]![0])).toBe('http://47.107.103.136:8000/cms/tracking');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: `{"order_numbers":["${UNKNOWN}"],"uuid":""}`,
      headers: { Referer: 'http://47.107.103.136:5001/' } });
  });

  it('reads the waybill that carries the number', async () => {
    const found = JSON.stringify([{ packno: UNKNOWN, supcode: null, zycode: null, kdzt: '已发货', childOrder: [],
      details: [{ zztm: '2026-11-20 08:15:00', guiji: 'Departed from origin airport' }] }]);
    const result = await adapter(environment(vi.fn<typeof fetch>().mockImplementation(async () => reply(found)))).track({ number: UNKNOWN });
    expect(result.events).toMatchObject([{ local_time: '2026-11-20T08:15:00', description: 'Departed from origin airport' }]);
  });
});
