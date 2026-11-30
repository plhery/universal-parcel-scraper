import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { statusMap as courierManagerStatusMap } from '../24curier/status.js';
import { adapter, SINAPSERIA, SinapseriaTracker } from './adapter.js';
import carrier from './carrier.json' with { type: 'json' };
import { normalizeSinapseriaNumber, parseSinapseria } from './parser.js';
import { sinapseriaStage, statusMap } from './status.js';

// Made-up numbers: no Sinapseria AWB is public.
const NUMBER = 'SNP3820591';
const UNKNOWN = 'SNP3820594';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const html = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/html;charset=UTF-8' } });

describe('Sinapseria tracking page', () => {
  it('asks its CourierManager page for the whole AWB', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(html(fixture('found.html')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new SinapseriaTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' snp 382-0591 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'failed_attempt' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://app.couriermanager.eu/cscourier/Main?tracking=true&appcont=17&onlyCodes=false&awbno=SNP3820591');
    expect(String(url)).toBe(carrier.portal.url.replace('{trackingNumber}', NUMBER));
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'sinapseria', step: 'direct', outcome: 'ok' }));
  });

  it('reads the history newest first on wall clocks, where the failed attempt the platform records leads', () => {
    const result = parseSinapseria(fixture('found.html'), NUMBER);
    expect(result).toMatchObject({ current_stage: 'failed_attempt', current_stage_source: 'carrier_map', last_status_text: 'Destinatar absent la adresa',
      last_update: null, last_update_local: '2026-06-03T12:30:00', expected_delivery: null });
    expect(result.events!.every((event) => event.local_time && !event.time && !event.location)).toBe(true);
    expect(result.events!.map((event) => [event.local_time, event.description])).toEqual([
      ['2026-06-03T12:30:00', 'Destinatar absent la adresa'],
      ['2026-06-02T17:05:00', 'Expedierea este gata de ridicare'],
      ['2026-06-02T17:05:00', 'Datele expedierii au intrat in sistem'],
    ]);
  });

  it('reads the platform\'s empty answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(html(fixture('not-found.html')));
    await expect(new SinapseriaTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('binds the page to the courier and the whole AWB', () => {
    expect(() => parseSinapseria(fixture('found.html'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseSinapseria(fixture('not-found.html'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const otherCourier = readFileSync(new URL('../24curier/fixtures/found.html', import.meta.url), 'utf8');
    expect(() => parseSinapseria(otherCourier, '24C5081736')).toThrow(expect.objectContaining({ kind: 'indeterminate', message: expect.stringContaining('another courier') }));
  });

  it('takes an AWB as letters and digits, without a request for anything else', async () => {
    expect(normalizeSinapseriaNumber(' snp 382-0591 ')).toBe(NUMBER);
    const fetcher = vi.fn<typeof fetch>();
    await expect(new SinapseriaTracker({ fetcher }).fetch('ABCDEFGH')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(SINAPSERIA).toMatchObject({ carrier: 'sinapseria', appcont: '17' });
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'sinapseria', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('stages rows as every courier on the platform does', () => {
    expect(statusMap).toBe(courierManagerStatusMap);
    expect(sinapseriaStage('Expedierea este gata de ridicare')).toEqual({ stage: 'registered', source: 'carrier_map' });
  });
});
