import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, ENSET_BASE, EnsetTracker } from './adapter.js';
import { normalizeEnsetNumber, parseEnset } from './parser.js';
import { ensetStage, statusMap } from './status.js';

// Made-up numbers: no Enset number its tracker finds is public.
const NUMBER = '826341587';
const PACKAGE = '8263415870028';
const UNKNOWN = '826341583';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Enset tracking lookup', () => {
  it('asks its opter.cloud tracker for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new EnsetTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 826 341 587 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://ensetfi.opter.cloud/tt/api/internal/826341587');
    expect(String(url)).toBe(`${ENSET_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'enset', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed oldest first on wall clocks, staged by Opter\'s statuses', () => {
    const result = parseEnset(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Toimitettu', last_update: null, last_update_local: '2026-09-09T11:09:00', signed_by: 'M ESIMERKKI' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-09-09T11:09:00', 'Toimitettu', 'delivered'],
      ['2026-09-09T07:36:00', 'Lastattu toimitusautoon', 'out_for_delivery'],
      ['2026-09-09T05:52:00', 'Saapumisrekisteröinti', 'in_transit'],
      ['2026-09-08T21:30:00', 'Lastattu runkokuljetukseen', 'in_transit'],
      ['2026-09-08T16:05:00', 'Noutorekisteröinti', 'accepted'],
      ['2026-09-08T15:47:00', 'Noudettu', 'accepted'],
      ['2026-09-08T09:18:00', 'Tilaus on luotu', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Kuvitteellinen Tukku Oy', receiver_name: 'Matti Esimerkki' });
    expect(viewerText(result)).not.toContain('Matti Esimerkki');
    expect(JSON.stringify(result)).not.toMatch(/Keksitty katu 7|Testitie 4|R14|R21|TRM|vastaanottoon|iVBOR|12,4/);
  });

  it('reads its page\'s day-first dates, with or without leading zeros, and Opter\'s year-first ones, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    const dated = (value: string) => reply({ OrderStatuses: rows.map((row, index) => (index === rows.length - 1 ? { ...row, DateAndTime: value } : row)) });
    expect(parseEnset(dated('2026-09-09 11:09'), NUMBER)).toMatchObject({ last_update_local: '2026-09-09T11:09:00' });
    expect(parseEnset(dated('09.09.2026 11:09'), NUMBER)).toMatchObject({ last_update_local: '2026-09-09T11:09:00' });
    expect(() => parseEnset(dated('09/09/2026 11:09'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseEnset(reply({ OrderStatuses: rows.slice(0, -2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Saapumisrekisteröinti' });
    expect(parseEnset(reply({ OrderStatuses: rows.slice(0, -2), DeliveryProgress: 1 }), NUMBER))
      .toMatchObject({ current_stage: 'in_transit', last_update_local: '2026-09-09T05:52:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new EnsetTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseEnset(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeEnsetNumber('826-341-587')).toBe(NUMBER);
    expect(() => normalizeEnsetNumber('826')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Enset') }));
    expect(ensetStage('Ei kotona')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Saapunut terminaaliin')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'enset', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
