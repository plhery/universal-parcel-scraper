import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, JET_EXPRESS_BASE, JetExpressTracker } from './adapter.js';
import { normalizeJetExpressNumber, parseJetExpress } from './parser.js';
import { jetExpressStage, statusMap } from './status.js';

// Made-up numbers: no Jet Express number its tracker finds is public.
const NUMBER = '740362917';
const PACKAGE = '7403629170048';
const UNKNOWN = '740362913';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Jet Express tracking lookup', () => {
  it('asks the tracker under the host\'s Opter folder for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new JetExpressTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 740 362 917 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://portal.kuller.ee/opter/tt/api/internal/740362917');
    expect(String(url)).toBe(`${JET_EXPRESS_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'jet-express-ee', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, with the missed delivery before it', () => {
    const result = parseJetExpress(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-07-09T14:36:00', signed_by: 'J KATSETAJA' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-07-09T14:36:00', 'Delivered', 'delivered'],
      ['2026-07-09T09:12:00', 'Loaded on distribution truck', 'out_for_delivery'],
      ['2026-07-08T16:04:00', 'Failed delivery', 'failed_attempt'],
      ['2026-07-08T08:51:00', 'Loaded on distribution truck', 'out_for_delivery'],
      ['2026-07-08T07:03:00', 'Arrived at terminal', 'in_transit'],
      ['2026-07-07T17:29:00', 'Pickup', 'accepted'],
      ['2026-07-07T12:47:00', 'Order created', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Näidis Kaubandus OÜ', receiver_name: 'Jaan Katsetaja' });
    expect(viewerText(result)).not.toContain('Jaan Katsetaja');
    expect(JSON.stringify(result)).not.toMatch(/Katse põik 3|Näidise tee 6|K23|TLLT|Left with neighbour|iVBOR|2,4/);
  });

  it('reads its page\'s dates only, year first, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    expect(() => parseJetExpress(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '09.07.2026 14:36' }, ...rows.slice(1)] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseJetExpress(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Failed delivery' });
    expect(parseJetExpress(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-07-08T16:04:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new JetExpressTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseJetExpress(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeJetExpressNumber('740-362-917')).toBe(NUMBER);
    expect(() => normalizeJetExpressNumber('740')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Jet Express') }));
    expect(jetExpressStage('Nobody home')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Loaded on linehaul')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'jet-express-ee', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
