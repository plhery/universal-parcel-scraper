import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, ITIDE_BASE, ItideTracker } from './adapter.js';
import { normalizeItideNumber, parseItide } from './parser.js';
import { itideStage, statusMap } from './status.js';

// Made-up numbers: no itide number its tracker finds is public.
const NUMBER = '764730528';
const PACKAGE = '7647305280046';
const UNKNOWN = '764730523';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('itide tracking lookup', () => {
  it('asks its Opter tenant for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new ItideTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 764 730 528 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://itideno.opter.cloud/tt/api/internal/764730528');
    expect(String(url)).toBe(`${ITIDE_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'itide', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, with the missed delivery before it', () => {
    const result = parseItide(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levert', last_update: null, last_update_local: '2026-06-09T10:03:00', signed_by: 'L TESTESEN' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-06-09T10:03:00', 'Levert', 'delivered'],
      ['2026-06-09T06:48:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-06-08T13:57:00', 'Bomtur', 'failed_attempt'],
      ['2026-06-08T07:25:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-06-08T05:12:00', 'Ankomstregistrering', 'in_transit'],
      ['2026-06-07T16:40:00', 'Henteregistrering', 'accepted'],
      ['2026-06-07T11:34:00', 'Ordre opprettet', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Prøvehandel AS', receiver_name: 'Liv Testesen' });
    expect(viewerText(result)).not.toContain('Liv Testesen');
    expect(JSON.stringify(result)).not.toMatch(/Testesens gate 8|Handelsveien 21|T08|STK|Ved bakdøren|iVBOR|2,1/);
  });

  it('reads its page\'s day-first dates and Opter\'s year-first ones, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    expect(parseItide(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '2026-06-09 10:03' }, ...rows.slice(1)] }), NUMBER))
      .toMatchObject({ last_update_local: '2026-06-09T10:03:00' });
    expect(() => parseItide(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '06/09/2026 10:03' }, ...rows.slice(1)] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseItide(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Bomtur' });
    expect(parseItide(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-06-08T13:57:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new ItideTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseItide(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeItideNumber('764-730-528')).toBe(NUMBER);
    expect(() => normalizeItideNumber('764')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('itide') }));
    expect(itideStage('Ingen hjemme')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Levert på terminal')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'itide', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
