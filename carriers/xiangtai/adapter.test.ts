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

describe('Xiangtai International Freight', () => {
  it('takes the forwarder’s names and claims no shape', () => {
    for (const name of ['Xiangtai International Freight', '翔泰国际', '广州市翔泰国际货运代理有限公司']) expect(carrierIdFromName(name), name).toBe('xiangtai');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('xiangtai');
  });

  it('asks its own NextSLS tracker and leaves the platform’s generic failure inconclusive', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(shared('generic-failure.json')));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method]))
      .toEqual([['https://gzxtgs.nextsls.com/tracking/app?inajax=1&tracking_number=' + UNKNOWN, 'GET']]);
    const found = vi.fn<typeof fetch>().mockResolvedValue(json(shared('found.json')));
    await expect(adapter(environment(found)).track({ number: 'XTSE2601-552' })).resolves.toMatchObject({ canonical_tracking_number: 'XT10009908' });
  });

  it('stages the freight steps by their Chinese and leaves bookings and forecasts without a stage', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(shared('found.json')));
    const { events } = await adapter(environment(fetcher)).track({ number: 'XTSE2601-552' });
    const stages = new Map(events!.map((event) => [event.description!.split(' ')[0], event.stage]));
    expect(Object.fromEntries(stages)).toMatchObject({ 出口放行: 'in_transit', 已开船: 'in_transit' });
    for (const step of ['待确认', '推迟开船', '船司甩柜', '推迟到港']) expect([step, stages.has(step), stages.get(step)]).toEqual([step, true, undefined]);
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
