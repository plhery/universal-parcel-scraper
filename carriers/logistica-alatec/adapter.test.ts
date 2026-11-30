import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { statusMap as irisStatusMap } from '../mundi-express/status.js';
import { adapter, LOGISTICA_ALATEC, LogisticaAlatecTracker } from './adapter.js';
import carrier from './carrier.json' with { type: 'json' };
import { normalizeLogisticaAlatecNumber, parseLogisticaAlatec } from './parser.js';
import { logisticaAlatecStage, statusMap } from './status.js';

// A made-up number: no Logística Alatec number is public.
const NUMBER = 'A0000990000108260311';
// The public number of another courier on the platform, which the tenant of Logística Alatec does not hold.
const PUBLIC = 'A0000312195534260112';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const html = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });

describe('Logística Alatec tracking page', () => {
  it('asks its IRIS tenant for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(html(fixture('found.html')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new LogisticaAlatecTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' a0000-990000108 260311 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'in_transit' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://logisticaalatec.factapp.es/IRIS/Seguimiento?s=A0000990000108260311');
    expect(String(url)).toBe(carrier.portal.url.replace('{trackingNumber}', NUMBER));
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'logistica-alatec', step: 'direct', outcome: 'ok' }));
  });

  it('reads the history newest first on wall clocks', () => {
    const result = parseLogisticaAlatec(fixture('found.html'), NUMBER);
    expect(result).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'EN TRANSITO (Bulto:1 / PLATAFORMA SINTETICA)', last_update: null, last_update_local: '2026-03-11T21:47:30', expected_delivery: null });
    expect(result.events!.every((event) => event.local_time && !event.time && !event.location)).toBe(true);
    expect(result.events!.map((event) => [event.local_time, event.provider_code])).toEqual([
      ['2026-03-11T21:47:30', 'EN_TRANSITO'],
      ['2026-03-11T19:03:09', 'PC_OFICINA'],
      ['2026-03-11T16:22:41', 'PC_APP_MENSAJERO'],
      ['2026-03-11T09:10:00', 'DOCUMENTADO'],
    ]);
  });

  it('reads the platform\'s alert for a number the tenant does not hold as not found', async () => {
    expect(() => parseLogisticaAlatec(fixture('not-found.html'), PUBLIC)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(html(fixture('not-found.html')));
    await expect(new LogisticaAlatecTracker({ fetcher }).fetch(PUBLIC, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('binds the page to the courier and the whole number', () => {
    expect(() => parseLogisticaAlatec(fixture('found.html'), PUBLIC)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseLogisticaAlatec(fixture('not-found.html'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const otherCourier = readFileSync(new URL('../mundi-express/fixtures/found.html', import.meta.url), 'utf8');
    expect(() => parseLogisticaAlatec(otherCourier, 'A0000990000101260302'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: expect.stringContaining('another courier') }));
  });

  it('takes a number as letters and digits, without a request for anything else', async () => {
    expect(normalizeLogisticaAlatecNumber(' a0000-990000108 260311 ')).toBe(NUMBER);
    const fetcher = vi.fn<typeof fetch>();
    await expect(new LogisticaAlatecTracker({ fetcher }).fetch('ABCDEFGH')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(LOGISTICA_ALATEC).toMatchObject({ carrier: 'logistica-alatec', host: 'logisticaalatec.factapp.es', agency: 'LOGISTICA ALATEC' });
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'logistica-alatec', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('stages rows as every courier on the platform does', () => {
    expect(statusMap).toBe(irisStatusMap);
    expect(logisticaAlatecStage('EN_REPARTO', 'EN REPARTO')).toEqual({ stage: 'out_for_delivery', source: 'carrier_map' });
  });
});
