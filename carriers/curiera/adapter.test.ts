import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { statusMap as courierManagerStatusMap } from '../24curier/status.js';
import { adapter, CURIERA, CurieraTracker } from './adapter.js';
import carrier from './carrier.json' with { type: 'json' };
import { normalizeCurieraNumber, parseCuriera } from './parser.js';
import { curieraStage, statusMap } from './status.js';

// Made-up numbers: no Curiera AWB is public.
const NUMBER = 'CUR4061873';
const UNKNOWN = 'CUR4061870';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const html = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/html;charset=UTF-8' } });

describe('Curiera tracking page', () => {
  it('asks its CourierManager page for the whole AWB', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(html(fixture('found.html')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new CurieraTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' cur-406 1873 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'returned' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://app.curiera.ro/cscourier/Main?tracking=true&appcont=4416&onlyCodes=false&awbno=CUR4061873');
    expect(String(url)).toBe(carrier.portal.url.replace('{trackingNumber}', NUMBER));
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'curiera', step: 'direct', outcome: 'ok' }));
  });

  it('reads the history newest first on wall clocks, where the return the platform records stands', () => {
    const result = parseCuriera(fixture('found.html'), NUMBER);
    expect(result).toMatchObject({ current_stage: 'returned', current_stage_source: 'carrier_map', last_status_text: 'Expediere returnata la expeditor',
      last_update: null, last_update_local: '2026-07-08T15:20:00', expected_delivery: null });
    expect(result.events!.every((event) => event.local_time && !event.time && !event.location)).toBe(true);
    expect(result.events!.map((event) => [event.local_time, event.description])).toEqual([
      ['2026-07-08T15:20:00', 'Expediere returnata la expeditor'],
      ['2026-07-06T10:02:00', 'Expedierea este gata de ridicare'],
      ['2026-07-06T10:02:00', 'Datele expedierii au intrat in sistem'],
    ]);
  });

  it('reads the platform\'s empty answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(html(fixture('not-found.html')));
    await expect(new CurieraTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('binds the page to the courier and the whole AWB', () => {
    expect(() => parseCuriera(fixture('found.html'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseCuriera(fixture('not-found.html'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const otherCourier = readFileSync(new URL('../24curier/fixtures/found.html', import.meta.url), 'utf8');
    expect(() => parseCuriera(otherCourier, '24C5081736')).toThrow(expect.objectContaining({ kind: 'indeterminate', message: expect.stringContaining('another courier') }));
  });

  it('takes an AWB as letters and digits, without a request for anything else', async () => {
    expect(normalizeCurieraNumber(' cur-406 1873 ')).toBe(NUMBER);
    const fetcher = vi.fn<typeof fetch>();
    await expect(new CurieraTracker({ fetcher }).fetch('ABCDEFGH')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(CURIERA).toMatchObject({ carrier: 'curiera', appcont: '4416' });
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'curiera', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('stages rows as every courier on the platform does', () => {
    expect(statusMap).toBe(courierManagerStatusMap);
    expect(curieraStage('Expedierea este gata de ridicare')).toEqual({ stage: 'registered', source: 'carrier_map' });
  });
});
