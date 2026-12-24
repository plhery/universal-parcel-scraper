import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, SPED_TRANS_BASE, SpedTransTracker } from './adapter.js';
import { normalizeSpedTransNumber, parseSpedTrans } from './parser.js';
import { spedTransStage, statusMap } from './status.js';

// Made-up numbers: no Sped Trans number its tracker finds is public.
const NUMBER = '780295163';
const PACKAGE = '7802951630080';
const UNKNOWN = '780295167';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Sped Trans tracking lookup', () => {
  it('asks the tracker under the host\'s Opter folder for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new SpedTransTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 780 295 163 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://amp.andmork.com/opter/tt/api/internal/780295163');
    expect(String(url)).toBe(`${SPED_TRANS_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'sped-trans', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, with the missed delivery before it', () => {
    const result = parseSpedTrans(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levert', last_update: null, last_update_local: '2026-11-12T11:22:00', signed_by: 'L TESTRUD' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-11-12T11:22:00', 'Levert', 'delivered'],
      ['2026-11-12T07:08:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-11-11T14:41:00', 'Bomtur', 'failed_attempt'],
      ['2026-11-11T08:33:00', 'Lastet på distribusjonsbil', 'out_for_delivery'],
      ['2026-11-11T05:19:00', 'Inventarskanning', 'in_transit'],
      ['2026-11-10T16:36:00', 'Henteregistrering', 'accepted'],
      ['2026-11-10T12:03:00', 'Ordre opprettet', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Prøve Import AS', receiver_name: 'Lise Testrud' });
    expect(viewerText(result)).not.toContain('Lise Testrud');
    expect(JSON.stringify(result)).not.toMatch(/Testbakken 8|Havneveien 17|F84|BORG|Levert til resepsjonen|iVBOR|31,4/);
  });

  it('reads its page\'s day-first dates and Opter\'s year-first ones only, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    expect(parseSpedTrans(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '2026-11-12 11:22' }, ...rows.slice(1)] }), NUMBER))
      .toMatchObject({ last_update_local: '2026-11-12T11:22:00' });
    expect(() => parseSpedTrans(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '11/12/2026 11:22' }, ...rows.slice(1)] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseSpedTrans(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Bomtur' });
    expect(parseSpedTrans(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-11-11T14:41:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new SpedTransTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseSpedTrans(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeSpedTransNumber('780-295-163')).toBe(NUMBER);
    expect(() => normalizeSpedTransNumber('780')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Sped Trans') }));
    expect(spedTransStage('Ingen hjemme')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Lastet på linjebil')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'sped-trans', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
