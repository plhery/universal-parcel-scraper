import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// A made-up number, which the tracker answers with its generic failure.
const UNKNOWN = 'TEST0000000001';
const shared = (name: string) => readFileSync(new URL(`../hosto/fixtures/${name}`, import.meta.url), 'utf8');
// The tracker's reply for the example number in the search field of https://www.xyffai.com/tracking.html.
const found = readFileSync(new URL('./fixtures/found.json', import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Xinyuanfa International Logistics', () => {
  it('takes the forwarder’s names and claims no shape', () => {
    for (const name of ['Xinyuanfa International Logistics', 'SZXYF', '鑫源发国际物流', '鑫源发']) expect(carrierIdFromName(name), name).toBe('xinyuanfa');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('xinyuanfa');
  });

  it('asks its page on NextSLS’s shared tracker and leaves the platform’s generic failure inconclusive', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(shared('generic-failure.json')));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method]))
      .toEqual([['https://tracking.nextsls.com/rest/trace/tracking/lists?app=65112be873f0423ff313ef1f&number=' + UNKNOWN, 'GET']]);
    const found = vi.fn<typeof fetch>().mockResolvedValue(json(shared('trace-found.json')));
    await expect(adapter(environment(found)).track({ number: '1ZH870646813349738' })).resolves.toMatchObject({ canonical_tracking_number: '26282420' });
  });

  it('reads the shipment its own page gives as its example, delivered by DHL Express', async () => {
    const result = await adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(json(found)))).track({ number: 'xyf86513' });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: null, last_update_local: '2026-10-27T12:49:00',
      destination_country: 'AU', delivery_carrier: 'dhl-express', delivery_tracking_number: '7006362171' });
    expect(result).not.toHaveProperty('canonical_tracking_number');
    expect(result.events).toHaveLength(15);
    expect(result.events!.map((event) => event.stage)).toEqual(expect.arrayContaining(['delivered', 'customs', 'accepted', 'registered']));
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
