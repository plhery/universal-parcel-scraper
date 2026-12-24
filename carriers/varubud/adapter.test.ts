import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, VARUBUD_BASE, VarubudTracker } from './adapter.js';
import { normalizeVarubudNumber, parseVarubud } from './parser.js';
import { varubudStage, statusMap } from './status.js';

// Made-up numbers: no Varubud number its tracker finds is public.
const NUMBER = '720583146';
const PACKAGE = '7205831460023';
const UNKNOWN = '720583149';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const json = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
const found = () => JSON.parse(fixture('found.json')) as { SearchResults: Record<string, unknown>[] } & Record<string, unknown>;
const reply = (changes: Record<string, unknown>) => JSON.stringify({ ...found(), SearchResults: [{ ...found().SearchResults[0], ...changes }] });

describe('Varubud tracking lookup', () => {
  it('asks the tracker under its Opter subdomain for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('found.json')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new VarubudTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 720 583 146 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://varubudse.opter.cloud/tt/api/internal/720583146');
    expect(String(url)).toBe(`${VARUBUD_BASE}/tt/api/internal/${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'varubud', step: 'direct', outcome: 'ok' }));
  });

  it('reads a log listed newest first on wall clocks, with the missed delivery before it', () => {
    const result = parseVarubud(fixture('found.json'), PACKAGE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Levererad', last_update: null, last_update_local: '2026-05-07T11:51:00', signed_by: 'A PROVSSON' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2026-05-07T11:51:00', 'Levererad', 'delivered'],
      ['2026-05-07T07:33:00', 'Lastad på distributionsbil', 'out_for_delivery'],
      ['2026-05-06T14:20:00', 'Bomkörning', 'failed_attempt'],
      ['2026-05-06T08:02:00', 'Lastad på distributionsbil', 'out_for_delivery'],
      ['2026-05-06T06:14:00', 'Ankomstregistrering', 'in_transit'],
      ['2026-05-05T16:45:00', 'Hämtad', 'accepted'],
      ['2026-05-05T09:38:00', 'Order skapad', 'registered'],
    ]);
    expect(result).toMatchObject({ sender_name: 'Exempel Leverantör AB', receiver_name: 'Anna Provsson' });
    expect(viewerText(result)).not.toContain('Anna Provsson');
    expect(JSON.stringify(result)).not.toMatch(/Provvägen 8|Exempelgatan 5|D31|VSTE|Lämnad vid dörren|iVBOR|6,1/);
  });

  it('reads its page\'s dates only, year first, and the page\'s delivery progress over the newest row', () => {
    const rows = found().SearchResults[0]!.OrderStatuses as Record<string, unknown>[];
    expect(() => parseVarubud(reply({ OrderStatuses: [{ ...rows[0], DateAndTime: '07.05.2026 11:51' }, ...rows.slice(1)] }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseVarubud(reply({ OrderStatuses: rows.slice(2) }), NUMBER)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Bomkörning' });
    expect(parseVarubud(reply({ OrderStatuses: rows.slice(2), DeliveryProgress: 3 }), NUMBER))
      .toMatchObject({ current_stage: 'failed_attempt', last_update_local: '2026-05-06T14:20:00' });
  });

  it('reads the platform\'s empty answer as not found, and another shipment as indeterminate', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('not-found.json')));
    await expect(new VarubudTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
    expect(() => parseVarubud(fixture('found.json'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes a number as letters and digits and shares Opter\'s statuses', () => {
    expect(normalizeVarubudNumber('720-583-146')).toBe(NUMBER);
    expect(() => normalizeVarubudNumber('720')).toThrow(expect.objectContaining({ kind: 'invalid_input', message: expect.stringContaining('Varubud') }));
    expect(varubudStage('Ingen hemma')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'Levererat till terminal')).toBe('in_transit');
    expect(adapter({ recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'varubud', steps: ['direct', 'retry'], recordsSteps: true });
  });
});
