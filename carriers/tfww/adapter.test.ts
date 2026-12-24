import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NotFoundError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { HYPERION_LOAD, parseHyperion } from '../mountain-movers/hyperion.js';
import { adapter, TENANT } from './adapter.js';

// The vendor's documented reply, as the shared reader's tests use it, and TFWW's live reply for a public load.
const documented = JSON.parse(readFileSync(new URL('../mountain-movers/fixtures/in-transit.json', import.meta.url), 'utf8')) as unknown;
const completed = JSON.parse(readFileSync(new URL('./fixtures/completed.json', import.meta.url), 'utf8')) as unknown;
const instance = (fetcher: typeof fetch) => adapter({ fetcher, env: {}, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null });

describe('TFWW on Hyperion TMS', () => {
  it('reads a load summary as the shared reader does', () => {
    expect(parseHyperion(TENANT, [{ type: HYPERION_LOAD, payload: documented }], '13793')).toMatchObject({
      current_stage: 'in_transit', last_status_text: 'In Transit', expected_delivery: '2022-10-20', summary_only: true,
    });
  });

  it('reads a completed load as delivered in the delivery\'s town, without an estimate, and hands it to the carrier its link names', () => {
    const result = parseHyperion(TENANT, [{ type: HYPERION_LOAD, payload: completed }], '21319451');
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', last_status_text: 'Completed', expected_delivery: null, summary_only: true,
      service_name: 'LTL', events: [{ description: 'Completed', stage: 'delivered', location: 'Concord, NC' }],
      // The load names two SCACs, its carrier's and an insurer's; the tracking link holds the carrier's PRO number.
      delivery_carrier: 'aaa-cooper', delivery_tracking_number: '70026214',
    });
    expect(result.receiver_address).toMatch(/\nConcord, NC 28027$/);
    expect(result.events?.[0]).not.toHaveProperty('local_time');
  });

  it('asks its own tenant, and reads its empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('[]', { headers: { 'Content-Type': 'application/json' } }));
    await expect(instance(fetcher).track({ number: 'AB123' })).rejects.toThrow(NotFoundError);
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://tfww.hyperiontms.com/api/home/tracking?type=3&trackingnumbers=AB123');
  });
});
