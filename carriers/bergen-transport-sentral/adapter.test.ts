import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, BERGEN_TRANSPORT_SENTRAL_BASE, BergenTransportSentralTracker } from './adapter.js';
import { normalizeBergenTransportSentralNumber, parseBergenTransportSentral } from './parser.js';
import { bergenTransportSentralStage, statusMap } from './status.js';

// Made-up numbers: no Bergen Transport Sentral number its tracker finds is public.
const NUMBER = '468530172';
const PACKAGE = '4685301720045';
const UNKNOWN = '468530179';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Bergen Transport Sentral tracking lookup', () => {
  it('asks its opter.cloud tracker for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new BergenTransportSentralTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 468 530 172 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://bergentsno.opter.cloud/tt/api/internal/468530172');
    expect(String(url)).toBe(`${BERGEN_TRANSPORT_SENTRAL_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'bergen-transport-sentral', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed oldest first on wall clocks, with the missed delivery before it', () => {
    const result = parseBergenTransportSentral(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levert', last_update: null, last_update_local: '2026-07-02T10:58:00', signed_by: 'L PRØVIK' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-07-02T10:58:00', 'Levert', 'delivered'],
      ['2026-07-02T07:20:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-07-01T16:44:00', 'Bomtur', 'failed_attempt'],
      ['2026-07-01T08:15:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-06-30T19:02:00', 'Inventarskanning', 'in_transit'],
      ['2026-06-30T12:37:00', 'Hentet', 'accepted'],
      ['2026-06-30T09:05:00', 'Ordre opprettet', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Testfirma Vest AS', receiver_name: 'Lars Prøvik' });
    expect(viewerText(result)).not.toContain('Lars Prøvik');
    expect(JSON.stringify(result)).not.toMatch(/Bryggesmauet 5|Kaiveien 8|BTS|nabo|iVBOR|4,6/);
  });

  it('reads its page\'s day-first dates and Opter\'s year-first ones, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    const dated = (value: string) => reply({ OrderStatuses: rows.map((row, index) => (index === rows.length - 1 ? { ...row, DateAndTime: value } : row)) });
    expect(parseBergenTransportSentral(dated('2026-07-02 10:58'), NUMBER)).toMatchObject({ last_update_local: '2026-07-02T10:58:00' });
    expect(() => parseBergenTransportSentral(dated('02/07/2026 10:58'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseBergenTransportSentral(reply({ OrderStatuses: rows.slice(0, -2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Bomtur' });
    expect(parseBergenTransportSentral(reply({ OrderStatuses: rows.slice(0, -2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-07-01T16:44:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new BergenTransportSentralTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseBergenTransportSentral(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeBergenTransportSentralNumber('468-530-172')).toBe(NUMBER);
    expect(() => normalizeBergenTransportSentralNumber('468')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Bergen Transport Sentral') }));
    expect(bergenTransportSentralStage('Ingen hjemme')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Avgangsregistrering')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'bergen-transport-sentral', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
