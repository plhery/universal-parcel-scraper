import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, ALFTA_FRAKT_BASE, AlftaFraktTracker } from './adapter.js';
import { normalizeAlftaFraktNumber, parseAlftaFrakt } from './parser.js';
import { alftaFraktStage, statusMap } from './status.js';

// Made-up numbers: no Alfta Frakt number its tracker finds is public.
const NUMBER = '642097318';
const PACKAGE = '6420973180024';
const UNKNOWN = '642097311';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Alfta Frakt tracking lookup', () => {
  it('asks its opter.cloud tracker for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new AlftaFraktTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 642 097 318 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://alftafraktse.opter.cloud/tt/api/internal/642097318');
    expect(String(url)).toBe(`${ALFTA_FRAKT_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'alfta-frakt', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, with the missed delivery before it', () => {
    const result = parseAlftaFrakt(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levererad', last_update: null, last_update_local: '2026-05-20T13:44:00', signed_by: 'S TESTSSON' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-05-20T13:44:00', 'Levererad', 'delivered'],
      ['2026-05-20T06:58:00', 'Lastad på distributionsbil', 'out_for_delivery'],
      ['2026-05-19T15:21:00', 'Ingen hemma', 'failed_attempt'],
      ['2026-05-19T07:12:00', 'Lastad på distributionsbil', 'out_for_delivery'],
      ['2026-05-18T22:40:00', 'Levererat till terminal', 'in_transit'],
      ['2026-05-18T14:05:00', 'Hämtad', 'accepted'],
      ['2026-05-18T10:27:00', 'Order skapad', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Påhittad Grossist AB', receiver_name: 'Sven Testsson' });
    expect(viewerText(result)).not.toContain('Sven Testsson');
    expect(JSON.stringify(result)).not.toMatch(/Provgatan 9|Exempelvägen 3|ALF-|TERM-G|Lämnad|iVBOR|7,9/);
  });

  it('reads its page\'s dates only, year first, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    const dated = (value: string) => reply({ OrderStatuses: rows.map((row, index) => (index === 0 ? { ...row, DateAndTime: value } : row)) });
    expect(() => parseAlftaFrakt(dated('20.05.2026 13:44'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseAlftaFrakt(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Ingen hemma' });
    expect(parseAlftaFrakt(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-05-19T15:21:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new AlftaFraktTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseAlftaFrakt(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeAlftaFraktNumber('642-097-318')).toBe(NUMBER);
    expect(() => normalizeAlftaFraktNumber('642')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Alfta Frakt') }));
    expect(alftaFraktStage('Bomkörning')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Avgångsregistrering')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'alfta-frakt', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
