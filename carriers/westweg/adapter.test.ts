import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { itdidaLookupUrl } from '../whwdt/itdida.js';
import { adapter, WestwegTracker } from './adapter.js';
import { normalizeWestwegNumber, parseWestweg, WESTWEG_HOST } from './parser.js';
import { statusMap, westwegStage } from './status.js';

// Made-up numbers: no Westweg number is public.
const NUMBER = 'WW0000000001';
const UNKNOWN = 'WW0000000009';
const ONWARD = '00340000000000000001';
const fixture = (name: 'delivered' | 'not-found') => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const changed = (change: (reply: ReturnType<typeof fixture>) => void) => { const reply = fixture('delivered'); change(reply); return reply; };
const response = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { status: 200, headers: { 'content-type': 'application/json;charset=UTF-8' }, ...init });

describe('Westweg ITDIDA tenant', () => {
  it('asks the westweg tenant for the whole number through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(fixture('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new WestwegTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' ww00-0000-0001 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://westweg.itdida.com/itdida-api/queryTracks?no=${NUMBER}`);
    expect(String(url)).toBe(itdidaLookupUrl(WESTWEG_HOST, NUMBER));
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'westweg', step: 'direct', outcome: 'ok' }));
  });

  it('reads the platform\'s layout on wall clocks, with the destination and the onward number', () => {
    const result = parseWestweg(fixture('delivered'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'The shipment has been successfully delivered', last_update: null, last_update_local: '2026-04-20T13:22:00',
      expected_delivery: null, destination_country: 'DE', delivery_tracking_number: ONWARD });
    expect(result.events!.every((event) => event.local_time && !event.time)).toBe(true);
    expect(result.events!.map((event) => [event.description, event.location ?? null, event.stage ?? null])).toEqual([
      ['The shipment has been successfully delivered', 'Frankfurt am Main', 'delivered'],
      ['The shipment has been loaded onto the delivery vehicle', 'Frankfurt am Main', 'out_for_delivery'],
      ['The shipment has been processed in the parcel center', 'Obertshausen', 'in_transit'],
      ['Handed over to the delivery carrier', 'Frankfurt', 'in_transit'],
      ['Customs clearance completed', 'Frankfurt', 'in_transit'],
      ['Arrived at destination airport', 'Frankfurt', 'in_transit'],
      ['Departed from origin airport', 'Shenzhen', 'in_transit'],
      ['离开扫描', '深圳', null],
      ['收货扫描', '深圳', null],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/REF-0000/);
  });

  it('stages a parcel by the newest row the shared rules read', () => {
    const result = parseWestweg(changed((r) => { r.data[0].trackList.splice(0, 2); }), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'The shipment has been processed in the parcel center' });
    const onward = parseWestweg(changed((r) => { r.data[0].detail.zhuanDanHao = ''; }), NUMBER);
    expect(onward.delivery_tracking_number).toBeUndefined();
  });

  it('reads the unknown answer as not found and anything else as a failure, never as not found', async () => {
    expect(() => parseWestweg(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseWestweg(fixture('not-found'), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseWestweg(changed((r) => { r.data[0].no = UNKNOWN; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseWestweg(changed((r) => { r.data[0].errorMsg = '查询过于频繁'; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseWestweg(changed((r) => { r.data[0].trackList = []; }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseWestweg(changed((r) => { r.data[0].trackList[0].time = '2026-04-31 08:00:00'; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: unknown, init?: ResponseInit) => new WestwegTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(NUMBER, { budgetMs: 5000 });
    await expect(lookup(fixture('delivered'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html>maintenance</html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup({ data: 'too busy', statusCode: 503, success: false }, { status: 503 })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(lookup('<html>503 Service Temporarily Unavailable</html>', { status: 503 })).rejects.toMatchObject({ kind: 'maintenance' });
  });

  it('accepts the numbers the lookup takes, without a request for anything else', async () => {
    expect(normalizeWestwegNumber('ww 0000 0000 01')).toBe(NUMBER);
    for (const number of ['WW001', 'ABCDEFGHIJ', `WW${'1'.repeat(40)}`, 'WW0000/000001']) {
      expect(() => normalizeWestwegNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new WestwegTracker({ fetcher }).fetch('WW001')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'westweg', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('maps no wording of its own and leaves a row the shared rules do not read without a stage', () => {
    expect(westwegStage('The shipment has been successfully delivered')).toEqual({ stage: 'delivered', source: 'wording:language' });
    expect(westwegStage('离开扫描')).toBeNull();
    expect(statusMap.stage(null, 'delivered')).toBeUndefined();
  });
});
