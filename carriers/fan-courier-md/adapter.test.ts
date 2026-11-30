import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { statusMap as courierManagerStatusMap } from '../24curier/status.js';
import { adapter, FAN_COURIER_MD, FanCourierMdTracker } from './adapter.js';
import carrier from './carrier.json' with { type: 'json' };
import { normalizeFanCourierMdNumber, parseFanCourierMd } from './parser.js';
import { fanCourierMdStage, statusMap } from './status.js';

// A made-up number, and a public number from an archived tracking link (numbers.json) that the
// tracker no longer holds.
const NUMBER = 'FAN1739205';
const UNKNOWN = 'FAN1204215';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const html = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/html;charset=UTF-8' } });

describe('FAN Courier Moldova tracking page', () => {
  it('asks its CourierManager page for the whole AWB', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(html(fixture('found.html')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new FanCourierMdTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' fan 1739-205 ', { budgetMs: 5000 }))
      .resolves.toMatchObject({ current_stage: 'out_for_delivery' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://app.fancourier.md/fan/Main?tracking=true&appcont=3895&onlyCodes=false&awbno=FAN1739205');
    expect(String(url)).toBe(carrier.portal.url.replace('{trackingNumber}', NUMBER));
    expect(init).toMatchObject({ redirect: 'manual', headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'fan-courier-md', step: 'direct', outcome: 'ok' }));
  });

  it('reads the history newest first on wall clocks, where the platform\'s status leads the rows', () => {
    const result = parseFanCourierMd(fixture('found.html'), NUMBER);
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', current_stage_source: 'carrier_map', last_status_text: 'Expeditia este la curier pentru livrare',
      last_update: null, last_update_local: '2026-08-28T08:55:00', expected_delivery: null });
    expect(result.events!.every((event) => event.local_time && !event.time && !event.location)).toBe(true);
    expect(result.events!.map((event) => [event.local_time, event.description])).toEqual([
      ['2026-08-28T08:55:00', 'Expeditia este la curier pentru livrare'],
      ['2026-08-27T14:10:00', 'Expedierea este gata de ridicare'],
      ['2026-08-27T14:10:00', 'Datele expedierii au intrat in sistem'],
    ]);
  });

  it('reads the platform\'s empty answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(html(fixture('not-found.html')));
    await expect(new FanCourierMdTracker({ fetcher }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('binds the page to the courier and the whole AWB', () => {
    expect(() => parseFanCourierMd(fixture('found.html'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseFanCourierMd(fixture('not-found.html'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const otherCourier = readFileSync(new URL('../24curier/fixtures/found.html', import.meta.url), 'utf8');
    expect(() => parseFanCourierMd(otherCourier, '24C5081736')).toThrow(expect.objectContaining({ kind: 'indeterminate', message: expect.stringContaining('another courier') }));
  });

  it('takes an AWB as letters and digits, without a request for anything else', async () => {
    expect(normalizeFanCourierMdNumber(' fan 1739-205 ')).toBe(NUMBER);
    const fetcher = vi.fn<typeof fetch>();
    await expect(new FanCourierMdTracker({ fetcher }).fetch('ABCDEFGH')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(FAN_COURIER_MD).toMatchObject({ carrier: 'fan-courier-md', appcont: '3895' });
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'fan-courier-md', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('stages rows as every courier on the platform does', () => {
    expect(statusMap).toBe(courierManagerStatusMap);
    expect(fanCourierMdStage('Expedierea este gata de ridicare')).toEqual({ stage: 'registered', source: 'carrier_map' });
  });
});
