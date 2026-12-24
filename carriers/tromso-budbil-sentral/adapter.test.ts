import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, TROMSO_BUDBIL_BASE, TromsoBudbilTracker } from './adapter.js';
import { normalizeTromsoBudbilNumber, parseTromsoBudbil } from './parser.js';
import { tromsoBudbilStage, statusMap } from './status.js';

// Made-up numbers: no Tromsø Budbil Sentral number its tracker finds is public.
const NUMBER = '629285174';
const PACKAGE = '6292851740092';
const UNKNOWN = '629285178';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Tromsø Budbil Sentral tracking lookup', () => {
  it('asks its Opter tenant for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new TromsoBudbilTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 629 285 174 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://tbsno.opter.cloud/tt/api/internal/629285174');
    expect(String(url)).toBe(`${TROMSO_BUDBIL_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'tromso-budbil-sentral', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, with the missed delivery before it', () => {
    const result = parseTromsoBudbil(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levert', last_update: null, last_update_local: '2026-01-21T11:54:00', signed_by: 'I PRØVSUND' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-01-21T11:54:00', 'Levert', 'delivered'],
      ['2026-01-21T08:17:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-01-20T14:29:00', 'Bomtur', 'failed_attempt'],
      ['2026-01-20T09:03:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-01-20T06:41:00', 'Levert på terminal', 'in_transit'],
      ['2026-01-19T13:25:00', 'Hentet', 'accepted'],
      ['2026-01-19T08:12:00', 'Ordre opprettet', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Testkontor AS', receiver_name: 'Ingrid Prøvsund' });
    expect(viewerText(result)).not.toContain('Ingrid Prøvsund');
    expect(JSON.stringify(result)).not.toMatch(/Prøvsundveien 10|Kontorveien 1|TB7|TOS|Overlevert på|iVBOR|1,8/);
  });

  it('reads its page\'s day-first dates and Opter\'s year-first ones, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    expect(parseTromsoBudbil(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '2026-01-21 11:54' }, ...rows.slice(1)] }), NUMBER))
      .toMatchObject({ last_update_local: '2026-01-21T11:54:00' });
    expect(() => parseTromsoBudbil(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '01/21/2026 11:54' }, ...rows.slice(1)] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseTromsoBudbil(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Bomtur' });
    expect(parseTromsoBudbil(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-01-20T14:29:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new TromsoBudbilTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseTromsoBudbil(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeTromsoBudbilNumber('629-285-174')).toBe(NUMBER);
    expect(() => normalizeTromsoBudbilNumber('629')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Tromsø Budbil Sentral') }));
    expect(tromsoBudbilStage('Ingen hjemme')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Levert på terminal')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'tromso-budbil-sentral', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
