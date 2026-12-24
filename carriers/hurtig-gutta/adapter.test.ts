import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, HURTIG_GUTTA_BASE, HurtigGuttaTracker } from './adapter.js';
import { normalizeHurtigGuttaNumber, parseHurtigGutta } from './parser.js';
import { hurtigGuttaStage, statusMap } from './status.js';

// Made-up numbers: no Hurtig-Gutta number its tracker finds is public.
const NUMBER = '742518396';
const PACKAGE = '7425183960024';
const UNKNOWN = '742518391';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Hurtig-Gutta tracking lookup', () => {
  it('asks its Opter tenant for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new HurtigGuttaTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 742 518 396 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://hurtigguttano.opter.cloud/tt/api/internal/742518396');
    expect(String(url)).toBe(`${HURTIG_GUTTA_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'hurtig-gutta', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, with the missed delivery before it', () => {
    const result = parseHurtigGutta(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levert', last_update: null, last_update_local: '2026-05-20T13:05:00', signed_by: 'S PRØVLIE' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-05-20T13:05:00', 'Levert', 'delivered'],
      ['2026-05-20T08:21:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-05-19T16:44:00', 'Bomtur', 'failed_attempt'],
      ['2026-05-19T09:10:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-05-19T06:03:00', 'Ankomstregistrering', 'in_transit'],
      ['2026-05-18T15:32:00', 'Hentet', 'accepted'],
      ['2026-05-18T10:17:00', 'Ordre opprettet', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Eksempel Lager AS', receiver_name: 'Siri Prøvlie' });
    expect(viewerText(result)).not.toContain('Siri Prøvlie');
    expect(JSON.stringify(result)).not.toMatch(/Prøvliveien 3|Lagerveien 12|HG31|SKJ|Levert i|iVBOR|12,4/);
  });

  it('reads its page\'s day-first dates and Opter\'s year-first ones, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    expect(parseHurtigGutta(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '2026-05-20 13:05' }, ...rows.slice(1)] }), NUMBER))
      .toMatchObject({ last_update_local: '2026-05-20T13:05:00' });
    expect(() => parseHurtigGutta(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '05/20/2026 13:05' }, ...rows.slice(1)] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseHurtigGutta(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Bomtur' });
    expect(parseHurtigGutta(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-05-19T16:44:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new HurtigGuttaTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseHurtigGutta(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeHurtigGuttaNumber('742-518-396')).toBe(NUMBER);
    expect(() => normalizeHurtigGuttaNumber('742')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Hurtig-Gutta') }));
    expect(hurtigGuttaStage('Ingen hjemme')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Levert på terminal')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'hurtig-gutta', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
