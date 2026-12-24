import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, EEK_LOGISTIKK_BASE, EekLogistikkTracker } from './adapter.js';
import { normalizeEekLogistikkNumber, parseEekLogistikk } from './parser.js';
import { eekLogistikkStage, statusMap } from './status.js';

// Made-up numbers: no Eek Logistikk number its tracker finds is public.
const NUMBER = '730918425';
const PACKAGE = '7309184250031';
const UNKNOWN = '730918427';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Eek Logistikk tracking lookup', () => {
  it('asks the tracker under the host\'s Opter folder for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new EekLogistikkTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 730 918 425 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://eek.driftcentral.net/opter/tt/api/internal/730918425');
    expect(String(url)).toBe(`${EEK_LOGISTIKK_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'eek-logistikk', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, with the missed delivery before it', () => {
    const result = parseEekLogistikk(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levert', last_update: null, last_update_local: '2026-06-11T12:09:00', signed_by: 'P EKSEMPELSEN' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-06-11T12:09:00', 'Levert', 'delivered'],
      ['2026-06-11T07:41:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-06-10T13:55:00', 'Bomtur', 'failed_attempt'],
      ['2026-06-10T08:22:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-06-10T04:47:00', 'Lastet på linjebil', 'in_transit'],
      ['2026-06-09T15:58:00', 'Hentet', 'accepted'],
      ['2026-06-09T11:16:00', 'Ordre opprettet', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Prøvefirma Bygg AS', receiver_name: 'Per Eksempelsen' });
    expect(viewerText(result)).not.toContain('Per Eksempelsen');
    expect(JSON.stringify(result)).not.toMatch(/Eksempelgata 9|Byggveien 11|L42|HJUK|Levert på rampen|iVBOR|18,3/);
  });

  it('reads its page\'s day-first dates and Opter\'s year-first ones only, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    expect(parseEekLogistikk(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '2026-06-11 12:09' }, ...rows.slice(1)] }), NUMBER))
      .toMatchObject({ last_update_local: '2026-06-11T12:09:00' });
    expect(() => parseEekLogistikk(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '06/11/2026 12:09' }, ...rows.slice(1)] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseEekLogistikk(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Bomtur' });
    expect(parseEekLogistikk(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-06-10T13:55:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new EekLogistikkTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseEekLogistikk(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeEekLogistikkNumber('730-918-425')).toBe(NUMBER);
    expect(() => normalizeEekLogistikkNumber('730')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Eek Logistikk') }));
    expect(eekLogistikkStage('Ingen hjemme')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Avgangsregistrering')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'eek-logistikk', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
