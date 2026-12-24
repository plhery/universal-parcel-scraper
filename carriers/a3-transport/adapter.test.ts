import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, A3_TRANSPORT_BASE, A3TransportTracker } from './adapter.js';
import { normalizeA3TransportNumber, parseA3Transport } from './parser.js';
import { a3TransportStage, statusMap } from './status.js';

// Made-up numbers: no A3 Transport number its tracker finds is public.
const NUMBER = '731846205';
const PACKAGE = '7318462050011';
const UNKNOWN = '731846208';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('A3 Transport tracking lookup', () => {
  it('asks its opter.cloud tracker for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new A3TransportTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 731 846 205 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://a3transportno.opter.cloud/tt/api/internal/731846205');
    expect(String(url)).toBe(`${A3_TRANSPORT_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'a3-transport', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed oldest first on wall clocks, staged by Opter\'s statuses', () => {
    const result = parseA3Transport(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levert', last_update: null, last_update_local: '2026-04-15T11:09:00', signed_by: 'O PRØVEMANN' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-04-15T11:09:00', 'Levert', 'delivered'],
      ['2026-04-15T07:36:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-04-15T05:52:00', 'Ankomstregistrering', 'in_transit'],
      ['2026-04-14T21:30:00', 'Lastet på linjebil', 'in_transit'],
      ['2026-04-14T16:05:00', 'Henteregistrering', 'accepted'],
      ['2026-04-14T15:47:00', 'Hentet', 'accepted'],
      ['2026-04-14T09:18:00', 'Ordre opprettet', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Fiktiv Grossist AS', receiver_name: 'Ola Prøvemann' });
    expect(viewerText(result)).not.toContain('Ola Prøvemann');
    expect(JSON.stringify(result)).not.toMatch(/Oppdiktet gate 7|Testveien 4|R14|R21|TRM|resepsjonen|iVBOR|12,4/);
  });

  it('reads its page\'s day-first dates and Opter\'s year-first ones, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    const dated = (value: string) => reply({ OrderStatuses: rows.map((row, index) => (index === rows.length - 1 ? { ...row, DateAndTime: value } : row)) });
    expect(parseA3Transport(dated('2026-04-15 11:09'), NUMBER)).toMatchObject({ last_update_local: '2026-04-15T11:09:00' });
    expect(() => parseA3Transport(dated('15/04/2026 11:09'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseA3Transport(reply({ OrderStatuses: rows.slice(0, -2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Ankomstregistrering' });
    expect(parseA3Transport(reply({ OrderStatuses: rows.slice(0, -2), DeliveryProgress: 1 }), NUMBER))
      .toMatchObject({ current_stage: 'in_transit', last_update_local: '2026-04-15T05:52:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new A3TransportTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseA3Transport(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeA3TransportNumber('731-846-205')).toBe(NUMBER);
    expect(() => normalizeA3TransportNumber('731')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('A3 Transport') }));
    expect(a3TransportStage('Ingen hjemme')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Levert på terminal')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'a3-transport', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
