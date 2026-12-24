import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, SMAFRAKT_BASE, SmafraktTracker } from './adapter.js';
import { normalizeSmafraktNumber, parseSmafrakt } from './parser.js';
import { smafraktStage, statusMap } from './status.js';

// Made-up numbers: no Småfrakt number its tracker finds is public.
const NUMBER = '797063852';
const PACKAGE = '7970638520079';
const UNKNOWN = '797063856';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Småfrakt tracking lookup', () => {
  it('asks its Opter tenant for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new SmafraktTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 797 063 852 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://smafraktse.opter.cloud/tt/api/internal/797063852');
    expect(String(url)).toBe(`${SMAFRAKT_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'smafrakt', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, with the missed delivery before it', () => {
    const result = parseSmafrakt(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levererad', last_update: null, last_update_local: '2026-03-26T13:52:00', signed_by: 'A PROVSSON' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-03-26T13:52:00', 'Levererad', 'delivered'],
      ['2026-03-26T08:34:00', 'Lastad på distributionsbil', 'out_for_delivery'],
      ['2026-03-25T15:17:00', 'Bomkörning', 'failed_attempt'],
      ['2026-03-25T07:49:00', 'Lastad på distributionsbil', 'out_for_delivery'],
      ['2026-03-25T04:56:00', 'Levererat till terminal', 'in_transit'],
      ['2026-03-24T16:08:00', 'Hämtad', 'accepted'],
      ['2026-03-24T10:41:00', 'Order skapad', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Exempel Grossist AB', receiver_name: 'Anna Provsson' });
    expect(viewerText(result)).not.toContain('Anna Provsson');
    expect(JSON.stringify(result)).not.toMatch(/Provgatan 11|Exempelvägen 3|S18|VST|Ställd vid|iVBOR|7,3/);
  });

  it('reads its page\'s dates only, year first, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    expect(() => parseSmafrakt(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '26.03.2026 13:52' }, ...rows.slice(1)] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseSmafrakt(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Bomkörning' });
    expect(parseSmafrakt(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-03-25T15:17:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new SmafraktTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseSmafrakt(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeSmafraktNumber('797-063-852')).toBe(NUMBER);
    expect(() => normalizeSmafraktNumber('797')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Småfrakt') }));
    expect(smafraktStage('Ingen hemma')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Levererat till terminal')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'smafrakt', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
