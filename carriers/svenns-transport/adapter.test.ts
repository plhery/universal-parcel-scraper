import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, SVENNS_BASE, SvennsTracker } from './adapter.js';
import { normalizeSvennsNumber, parseSvenns } from './parser.js';
import { svennsStage, statusMap } from './status.js';

// Made-up numbers: no Svenns Transport number its tracker finds is public.
const NUMBER = '618174963';
const PACKAGE = '6181749630081';
const UNKNOWN = '618174967';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Svenns Transport tracking lookup', () => {
  it('asks its Opter tenant for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new SvennsTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 618 174 963 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://svennsno.opter.cloud/tt/api/internal/618174963');
    expect(String(url)).toBe(`${SVENNS_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'svenns-transport', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, with the missed delivery before it', () => {
    const result = parseSvenns(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levert', last_update: null, last_update_local: '2026-08-18T12:11:00', signed_by: 'T EKSEMPELVIK' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-08-18T12:11:00', 'Levert', 'delivered'],
      ['2026-08-18T07:39:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-08-17T13:46:00', 'Ingen hjemme', 'failed_attempt'],
      ['2026-08-17T08:05:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-08-17T06:22:00', 'Ankomstregistrering', 'in_transit'],
      ['2026-08-16T15:03:00', 'Henteregistrering', 'accepted'],
      ['2026-08-16T09:58:00', 'Ordre opprettet', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Prøve Import AS', receiver_name: 'Tor Eksempelvik' });
    expect(viewerText(result)).not.toContain('Tor Eksempelvik');
    expect(JSON.stringify(result)).not.toMatch(/Eksempelvikveien 2|Importveien 18|SV3|BOO|Lagt i|iVBOR|5,6/);
  });

  it('reads its page\'s day-first dates and Opter\'s year-first ones, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    expect(parseSvenns(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '2026-08-18 12:11' }, ...rows.slice(1)] }), NUMBER))
      .toMatchObject({ last_update_local: '2026-08-18T12:11:00' });
    expect(() => parseSvenns(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '08/18/2026 12:11' }, ...rows.slice(1)] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseSvenns(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Ingen hjemme' });
    expect(parseSvenns(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-08-17T13:46:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new SvennsTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseSvenns(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeSvennsNumber('618-174-963')).toBe(NUMBER);
    expect(() => normalizeSvennsNumber('618')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Svenns Transport') }));
    expect(svennsStage('Ingen hjemme')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Levert på terminal')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'svenns-transport', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
