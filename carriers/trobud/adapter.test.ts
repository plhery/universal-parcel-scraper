import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, TROBUD_BASE, TrobudTracker } from './adapter.js';
import { normalizeTrobudNumber, parseTrobud } from './parser.js';
import { trobudStage, statusMap } from './status.js';

// Made-up numbers: no Trobud number its tracker finds is public.
const NUMBER = '710264358';
const PACKAGE = '7102643580015';
const UNKNOWN = '710264351';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Trobud tracking lookup', () => {
  it('asks the tracker under its Opter subdomain for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new TrobudTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 710 264 358 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://trobudno.opter.cloud/tt/api/internal/710264358');
    expect(String(url)).toBe(`${TROBUD_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'trobud', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, with the missed delivery before it', () => {
    const result = parseTrobud(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levert', last_update: null, last_update_local: '2026-04-16T13:18:00', signed_by: 'O TESTMANN' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-04-16T13:18:00', 'Levert', 'delivered'],
      ['2026-04-16T08:04:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-04-15T15:37:00', 'Ingen hjemme', 'failed_attempt'],
      ['2026-04-15T07:49:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-04-15T05:56:00', 'Levert på terminal', 'in_transit'],
      ['2026-04-14T17:12:00', 'Henteregistrering', 'accepted'],
      ['2026-04-14T10:25:00', 'Ordre opprettet', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Testmann Handel AS', receiver_name: 'Ola Testmann' });
    expect(viewerText(result)).not.toContain('Ola Testmann');
    expect(JSON.stringify(result)).not.toMatch(/Testveien 4|Handelsveien 3|V17|TNORD|Lagt i gangen|iVBOR|4,7/);
  });

  it('reads its page\'s day-first dates and Opter\'s year-first ones only, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    expect(parseTrobud(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '2026-04-16 13:18' }, ...rows.slice(1)] }), NUMBER))
      .toMatchObject({ last_update_local: '2026-04-16T13:18:00' });
    expect(() => parseTrobud(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '04/16/2026 13:18' }, ...rows.slice(1)] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseTrobud(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Ingen hjemme' });
    expect(parseTrobud(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-04-15T15:37:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new TrobudTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseTrobud(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeTrobudNumber('710-264-358')).toBe(NUMBER);
    expect(() => normalizeTrobudNumber('710')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Trobud') }));
    expect(trobudStage('Bomtur')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Lastet på linjebil')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'trobud', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
