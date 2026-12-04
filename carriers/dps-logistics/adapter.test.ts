import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, DPS_LOOKUP, dpsData, DpsTracker } from './adapter.js';
import { normalizeDpsNumber, parseDps } from './parser.js';
import { dpsStatus, statusMap } from './status.js';

// The site's own answer for an invented number, and an invented reply in the layout the page's script reads:
// no DPS order number is public.
const NUMBER = 'DPSZZ0000000001';
const UNKNOWN = 'DPSZZ9900000001';
const found = readFileSync(new URL('./fixtures/found-synthetic.json', import.meta.url), 'utf8');
const missing = readFileSync(new URL('./fixtures/not-found.json', import.meta.url), 'utf8');
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'application/json;charset=UTF-8' }, ...init });
const lookup = (body: string, init?: ResponseInit, number = UNKNOWN) =>
  new DpsTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) }).fetch(number, { budgetMs: 5000 });

describe('DPS Logistics tracking lookup', () => {
  it('posts the whole number as the page does through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(found));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new DpsTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' dpszz-0000 000001 ', { budgetMs: 5000 });
    expect(result.events).toHaveLength(4);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(DPS_LOOKUP);
    expect(JSON.parse(String(init!.body))).toEqual({ odds: [NUMBER] });
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      'User-Agent': 'SyntheticHost/1.0', 'Content-Type': 'application/json;charset=utf-8' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'dps-logistics', step: 'direct', outcome: 'ok' }));
  });

  it('reads only the order named by the number, its rows newest first on their wall clocks', () => {
    const result = parseDps(dpsData(200, found), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      provider_code: '2', last_status_text: 'Arrived at destination airport', last_update: null,
      last_update_local: '2026-11-20T09:15:00', expected_delivery: null, destination_country: 'DE' });
    expect(result.events!.map((event) => event.local_time)).toEqual([
      '2026-11-20T09:15:00', '2026-11-18T23:40:00', '2026-11-17T16:05:12', '2026-11-15T10:22:31',
    ]);
    expect(result.events!.every((event) => !('timestamp' in event) || event.timestamp === undefined)).toBe(true);
    expect(parseDps(dpsData(200, found), 'DPSZZ0000000011')).toMatchObject({ status: 'delivered', destination_country: 'US' });
  });

  it('reads an empty list as not found and other people\'s orders or a broken reply as a failure', async () => {
    expect(() => parseDps(dpsData(200, missing), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // The lookup matches more than the order number: orders under other numbers settle nothing.
    expect(() => parseDps(dpsData(200, found), 'DPSZZ0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const order = (status: string, rows: unknown) => JSON.parse(found).data.slice(0, 1).map((entry: object) => ({ ...entry, status, logisticsInfors: rows }));
    expect(() => parseDps(order('9', []), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseDps(order('2', [{ nodeTime: '20/11/2026', nodeDesc: 'Departed' }]), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(parseDps(order('1', []), NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'accepted', summary_only: true, events: [] });
    expect(() => parseDps({}, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    await expect(lookup(missing)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(found, undefined, 'DPSZZ0000000002')).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup('{"code":500,"msg":"系统异常"}')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('<html><body>维护中</body></html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(missing, { status: 502 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts letters and digits with a digit only, without a request, and is never offered by detection', async () => {
    for (const number of ['1234567', 'DPSZZABCDEF', `D${'1'.repeat(40)}`, 'DPS0000/0001', '']) {
      expect(() => normalizeDpsNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new DpsTracker({ fetcher }).fetch('DPS1,DPS2')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'dps-logistics', steps: ['direct', 'retry'], recordsSteps: true });
    expect(detectCarrierMatch(NUMBER).candidates).not.toContain('dps-logistics');
  });

  it('maps the order status codes the page labels', () => {
    expect(dpsStatus('3')).toEqual({ stage: 'delivered', wording: '已签收' });
    expect(dpsStatus('4')).toMatchObject({ stage: 'exception' });
    expect(statusMap.stage('01', '')).toBe('registered');
    expect(statusMap.stage(null, '已签收')).toBeUndefined();
  });
});
