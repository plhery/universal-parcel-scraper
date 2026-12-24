import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, MEYERSHIP_BASE, MeyershipTracker } from './adapter.js';
import { normalizeMeyershipNumber, parseMeyership } from './parser.js';
import { meyershipStage, statusMap } from './status.js';

// Made-up numbers: no Meyership number its tracker finds is public.
const NUMBER = '760129584';
const PACKAGE = '7601295840064';
const UNKNOWN = '760129586';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Meyership tracking lookup', () => {
  it('asks the tracker under the host\'s Opter folder for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new MeyershipTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 760 129 584 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://kundeportal.meyership.no/ms/opter/tt/api/internal/760129584');
    expect(String(url)).toBe(`${MEYERSHIP_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'meyership', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, with the missed delivery before it', () => {
    const result = parseMeyership(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levert', last_update: null, last_update_local: '2026-09-17T13:44:00', signed_by: 'S PRØVESTAD' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-09-17T13:44:00', 'Levert', 'delivered'],
      ['2026-09-17T08:17:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-09-16T14:52:00', 'Ingen hjemme', 'failed_attempt'],
      ['2026-09-16T07:58:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-09-16T06:31:00', 'Avgangsregistrering', 'in_transit'],
      ['2026-09-15T15:24:00', 'Hentet', 'accepted'],
      ['2026-09-15T09:06:00', 'Ordre opprettet', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Eksempel Verksted AS', receiver_name: 'Siri Prøvestad' });
    expect(viewerText(result)).not.toContain('Siri Prøvestad');
    expect(JSON.stringify(result)).not.toMatch(/Prøvebakken 5|Verkstedveien 21|M61|MORN|Satt i garasjen|iVBOR|7,6/);
  });

  it('reads its page\'s day-first dates and Opter\'s year-first ones only, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    expect(parseMeyership(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '2026-09-17 13:44' }, ...rows.slice(1)] }), NUMBER))
      .toMatchObject({ last_update_local: '2026-09-17T13:44:00' });
    expect(() => parseMeyership(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '09/17/2026 13:44' }, ...rows.slice(1)] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseMeyership(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Ingen hjemme' });
    expect(parseMeyership(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-09-16T14:52:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new MeyershipTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseMeyership(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeMeyershipNumber('760-129-584')).toBe(NUMBER);
    expect(() => normalizeMeyershipNumber('760')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Meyership') }));
    expect(meyershipStage('Bomtur')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Ankomstregistrering')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'meyership', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
