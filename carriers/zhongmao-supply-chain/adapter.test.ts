import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// A made-up number, which the tracker answers with its generic failure.
const UNKNOWN = 'TEST0000000001';
const shared = (name: string) => readFileSync(new URL(`../hosto/fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Zhongmao International Supply Chain', () => {
  it('takes the forwarder’s names and claims no shape', () => {
    for (const name of ['Zhongmao International Supply Chain', '中贸国际供应链', '中贸国际供应链管理（深圳）有限公司']) expect(carrierIdFromName(name), name).toBe('zhongmao-supply-chain');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('zhongmao-supply-chain');
  });

  it('asks its page on NextSLS’s shared tracker and leaves the platform’s generic failure inconclusive', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(shared('generic-failure.json')));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method]))
      .toEqual([['https://tracking.nextsls.com/rest/trace/tracking/lists?app=5fd88fa03aff97030609bfea&number=' + UNKNOWN, 'GET']]);
    const found = vi.fn<typeof fetch>().mockResolvedValue(json(shared('trace-found.json')));
    await expect(adapter(environment(found)).track({ number: '1ZH870646813349738' })).resolves.toMatchObject({ canonical_tracking_number: '26282420' });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
