import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, QUICK_TRANSPORT_BASE, QuickTransportTracker } from './adapter.js';
import { normalizeQuickTransportNumber, parseQuickTransport } from './parser.js';
import { quickTransportStage, statusMap } from './status.js';

// Made-up numbers: no Quick Transport number its tracker finds is public.
const NUMBER = '786952741';
const PACKAGE = '7869527410068';
const UNKNOWN = '786952745';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Quick Transport tracking lookup', () => {
  it('asks its Opter tenant for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new QuickTransportTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 786 952 741 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://quickno.opter.cloud/tt/api/internal/786952741');
    expect(String(url)).toBe(`${QUICK_TRANSPORT_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'quick-transport', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, with the missed delivery before it', () => {
    const result = parseQuickTransport(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levert', last_update: null, last_update_local: '2026-10-14T09:27:00', signed_by: 'E PRØVENES' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-10-14T09:27:00', 'Levert', 'delivered'],
      ['2026-10-14T05:51:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-10-13T12:38:00', 'Bomtur', 'failed_attempt'],
      ['2026-10-13T06:14:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-10-12T22:45:00', 'Lastet på linjebil', 'in_transit'],
      ['2026-10-12T15:19:00', 'Henteregistrering', 'accepted'],
      ['2026-10-12T11:08:00', 'Ordre opprettet', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Testfisk Eksport AS', receiver_name: 'Eva Prøvenes' });
    expect(viewerText(result)).not.toContain('Eva Prøvenes');
    expect(JSON.stringify(result)).not.toMatch(/Prøvenesveien 6|Kaiveien 30|Q41|BRY|Kjølevare, satt|iVBOR|22,8/);
  });

  it('reads its page\'s day-first dates and Opter\'s year-first ones, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    expect(parseQuickTransport(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '2026-10-14 09:27' }, ...rows.slice(1)] }), NUMBER))
      .toMatchObject({ last_update_local: '2026-10-14T09:27:00' });
    expect(() => parseQuickTransport(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '10/14/2026 09:27' }, ...rows.slice(1)] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseQuickTransport(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Bomtur' });
    expect(parseQuickTransport(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-10-13T12:38:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new QuickTransportTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseQuickTransport(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeQuickTransportNumber('786-952-741')).toBe(NUMBER);
    expect(() => normalizeQuickTransportNumber('786')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Quick Transport') }));
    expect(quickTransportStage('Ingen hjemme')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Levert på terminal')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'quick-transport', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
