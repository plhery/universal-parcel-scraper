import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NotFoundError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { HYPERION_LOAD, parseHyperion } from '../mountain-movers/hyperion.js';
import { adapter, TENANT } from './adapter.js';

// The vendor's documented reply, as the shared reader's tests use it: no Associated Logistics Group load is public.
const documented = JSON.parse(readFileSync(new URL('../mountain-movers/fixtures/in-transit.json', import.meta.url), 'utf8')) as unknown;
const instance = (fetcher: typeof fetch) => adapter({ fetcher, env: {}, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null });

describe('Associated Logistics Group on Hyperion TMS', () => {
  it('reads a load summary as the shared reader does', () => {
    expect(parseHyperion(TENANT, [{ type: HYPERION_LOAD, payload: documented }], '13793')).toMatchObject({
      current_stage: 'in_transit', last_status_text: 'In Transit', expected_delivery: '2022-10-20', summary_only: true,
    });
  });

  it('asks its own tenant, and reads its empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('[]', { headers: { 'Content-Type': 'application/json' } }));
    await expect(instance(fetcher).track({ number: 'AB123' })).rejects.toThrow(NotFoundError);
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://associatedlogisticsgroup.hyperiontms.com/api/home/tracking?type=3&trackingnumbers=AB123');
  });
});
