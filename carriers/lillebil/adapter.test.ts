import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LILLEBIL_BASE, LillebilTracker } from './adapter.js';
import { normalizeLillebilNumber, parseLillebil } from './parser.js';
import { lillebilStage, statusMap } from './status.js';

// Made-up numbers: no Lillebil number its tracker finds is public.
const NUMBER = '750847231';
const PACKAGE = '7508472310056';
const UNKNOWN = '750847238';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Lillebil tracking lookup', () => {
  it('asks the tracker under the host\'s Opter folder for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new LillebilTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 750 847 231 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://kundportal.lillebil.se/opter/tt/api/internal/750847231');
    expect(String(url)).toBe(`${LILLEBIL_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'lillebil', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, with the missed delivery before it', () => {
    const result = parseLillebil(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levererad', last_update: null, last_update_local: '2026-08-20T10:58:00', signed_by: 'E TESTSSON' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-08-20T10:58:00', 'Levererad', 'delivered'],
      ['2026-08-20T07:26:00', 'Lastad på distributionsbil', 'out_for_delivery'],
      ['2026-08-19T15:11:00', 'Ingen hemma', 'failed_attempt'],
      ['2026-08-19T08:39:00', 'Lastad på distributionsbil', 'out_for_delivery'],
      ['2026-08-19T05:42:00', 'Levererat till terminal', 'in_transit'],
      ['2026-08-18T16:07:00', 'Upphämtningsregistrering', 'accepted'],
      ['2026-08-18T13:33:00', 'Order skapad', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Provföretaget AB', receiver_name: 'Erik Testsson' });
    expect(viewerText(result)).not.toContain('Erik Testsson');
    expect(JSON.stringify(result)).not.toMatch(/Testgatan 12|Provgränd 2|S56|SKRP|Ställd i trapphuset|iVBOR|9,8/);
  });

  it('reads its page\'s dates only, year first, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    expect(() => parseLillebil(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '20.08.2026 10:58' }, ...rows.slice(1)] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseLillebil(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Ingen hemma' });
    expect(parseLillebil(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-08-19T15:11:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new LillebilTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseLillebil(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeLillebilNumber('750-847-231')).toBe(NUMBER);
    expect(() => normalizeLillebilNumber('750')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Lillebil') }));
    expect(lillebilStage('Bomkörning')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Inventeringsskanning')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'lillebil', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
