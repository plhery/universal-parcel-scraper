import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, SANDAHLS_BASE, SandahlsTracker } from './adapter.js';
import { normalizeSandahlsNumber, parseSandahls } from './parser.js';
import { sandahlsStage, statusMap } from './status.js';

// Made-up numbers: no Sandahls number its tracker finds is public.
const NUMBER = '770654812';
const PACKAGE = '7706548120072';
const UNKNOWN = '770654815';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Sandahls tracking lookup', () => {
  it('asks the tracker under the host\'s Opter folder for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new SandahlsTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 770 654 812 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://portal.sandahlsbolagen.se/opter/tt/api/internal/770654812');
    expect(String(url)).toBe(`${SANDAHLS_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'sandahls', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, with the missed delivery before it', () => {
    const result = parseSandahls(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levererad', last_update: null, last_update_local: '2026-10-15T12:27:00', signed_by: 'K FÖRSÖKSSON' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-10-15T12:27:00', 'Levererad', 'delivered'],
      ['2026-10-15T06:58:00', 'Lastad på distributionsbil', 'out_for_delivery'],
      ['2026-10-14T13:46:00', 'Bomkörning', 'failed_attempt'],
      ['2026-10-14T07:15:00', 'Lastad på distributionsbil', 'out_for_delivery'],
      ['2026-10-14T02:39:00', 'Lastad på linjebil', 'in_transit'],
      ['2026-10-13T17:53:00', 'Hämtad', 'accepted'],
      ['2026-10-13T10:12:00', 'Order skapad', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Exempelgrossisten AB', receiver_name: 'Karin Försöksson' });
    expect(viewerText(result)).not.toContain('Karin Försöksson');
    expect(JSON.stringify(result)).not.toMatch(/Försöksvägen 6|Lagervägen 14|F73|VRNM|Kvitterad av granne|iVBOR|22,9/);
  });

  it('reads its page\'s dates only, year first, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    expect(() => parseSandahls(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '15.10.2026 12:27' }, ...rows.slice(1)] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseSandahls(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Bomkörning' });
    expect(parseSandahls(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-10-14T13:46:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new SandahlsTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseSandahls(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeSandahlsNumber('770-654-812')).toBe(NUMBER);
    expect(() => normalizeSandahlsNumber('770')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Sandahls') }));
    expect(sandahlsStage('Ingen hemma')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Avgångsregistrering')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'sandahls', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
