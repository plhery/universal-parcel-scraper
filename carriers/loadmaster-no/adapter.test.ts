import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOADMASTER_BASE, LoadMasterTracker } from './adapter.js';
import { normalizeLoadMasterNumber, parseLoadMaster } from './parser.js';
import { loadMasterStage, statusMap } from './status.js';

// Made-up numbers: no LoadMaster number its tracker finds is public.
const NUMBER = '775841639';
const PACKAGE = '7758416390057';
const UNKNOWN = '775841634';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('LoadMaster tracking lookup', () => {
  it('asks its Opter tenant for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new LoadMasterTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 775 841 639 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://loadmasterno.opter.cloud/tt/api/internal/775841639');
    expect(String(url)).toBe(`${LOADMASTER_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'loadmaster-no', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, with the missed delivery before it', () => {
    const result = parseLoadMaster(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levert', last_update: null, last_update_local: '2026-09-03T14:49:00', signed_by: 'N PRØVESTAD' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-09-03T14:49:00', 'Levert', 'delivered'],
      ['2026-09-03T09:12:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-09-02T17:06:00', 'Ingen hjemme', 'failed_attempt'],
      ['2026-09-02T10:31:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-09-02T06:27:00', 'Levert på terminal', 'in_transit'],
      ['2026-09-01T14:02:00', 'Hentet', 'accepted'],
      ['2026-09-01T08:43:00', 'Ordre opprettet', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Eksempel Møbler AS', receiver_name: 'Nils Prøvestad' });
    expect(viewerText(result)).not.toContain('Nils Prøvestad');
    expect(JSON.stringify(result)).not.toMatch(/Prøvestadveien 14|Møbelveien 2|L22|LIL|Båret inn|iVBOR|61,5/);
  });

  it('reads its page\'s day-first dates and Opter\'s year-first ones, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    expect(parseLoadMaster(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '2026-09-03 14:49' }, ...rows.slice(1)] }), NUMBER))
      .toMatchObject({ last_update_local: '2026-09-03T14:49:00' });
    expect(() => parseLoadMaster(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '09/03/2026 14:49' }, ...rows.slice(1)] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseLoadMaster(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Ingen hjemme' });
    expect(parseLoadMaster(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-09-02T17:06:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new LoadMasterTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseLoadMaster(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeLoadMasterNumber('775-841-639')).toBe(NUMBER);
    expect(() => normalizeLoadMasterNumber('775')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('LoadMaster') }));
    expect(loadMasterStage('Ingen hjemme')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Levert på terminal')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'loadmaster-no', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
