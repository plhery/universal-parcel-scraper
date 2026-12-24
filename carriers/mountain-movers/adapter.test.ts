import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, MOUNTAIN_MOVERS } from './adapter.js';
import { HYPERION_LOAD, HYPERION_PRO, hyperionUrl, normalizeHyperionNumber, parseHyperion } from './hyperion.js';
import { hyperionStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

type Load = Record<string, unknown>;

// `in-transit` is the reply the vendor documents for its tracking lookup; `delivered` is the same load, synthetic, delivered by a carrier the catalog tracks.
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Load[];
const LOAD = '13793';
const PRO = '07200000001';
const reply = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const asLoad = (payload: unknown) => [{ type: HYPERION_LOAD, payload }];
const asPro = (payload: unknown) => [{ type: HYPERION_PRO, payload }];
const instance = (fetcher: typeof fetch) => adapter({
  fetcher, userAgent: 'Hyperion test agent', env: {}, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null,
});
const changed = (edit: (load: Load) => void) => {
  const body = fixture('in-transit');
  edit(body[0]!);
  return body;
};

describe('Mountain Movers on Hyperion TMS', () => {
  it('reads the vendor’s documented reply as one status row, with the delivery window’s day as the estimate', () => {
    expect(parseHyperion(MOUNTAIN_MOVERS, asLoad(fixture('in-transit')), LOAD)).toEqual({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'In Transit', last_update: null, expected_delivery: '2022-10-20',
      receiver_address: 'test address\nSpring, TX 77379', service_name: 'LTL', summary_only: true,
      events: [{ description: 'In Transit', stage: 'in_transit', stage_source: 'carrier_map' }],
    });
  });

  it('dates the row by its status’s own day without the clock, places a delivery in its town, and hands the load to the carrier that moved it', () => {
    const result = parseHyperion(MOUNTAIN_MOVERS, asLoad(fixture('delivered')), LOAD);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2022-10-20', expected_delivery: null, delivery_carrier: 'old-dominion', delivery_tracking_number: PRO,
      events: [{ local_time: '2022-10-20', location: 'Spring, TX', description: 'Delivered', stage: 'delivered', stage_source: 'carrier_map' }],
    });
    expect(JSON.stringify(result)).not.toMatch(/Westlake|44145|2468104|3978833|Pallets/);
    expect(deliveryHandoff('mountain-movers', LOAD, normalizeCarrierResult(result))).toMatchObject({ carrier: 'old-dominion', number: PRO });
  });

  it('reads the address the load is delivered to, which a viewer doesn’t see, and leaves out one it cannot split', () => {
    const at = (deliveryLocation: unknown) => parseHyperion(MOUNTAIN_MOVERS, asLoad(changed((load) => { load.deliveryLocation = deliveryLocation; load.status = 'In Transit'; })), LOAD);
    const result = at('Strada Exemplu 1, Etaj 2, Laval, QC H7T 2Y5');
    expect(result.receiver_address).toBe('Strada Exemplu 1, Etaj 2\nLaval, QC H7T 2Y5');
    expect(viewerText(result)).not.toContain('Strada Exemplu 1');
    expect(at('Spring, TX')).toMatchObject({ receiver_address: 'Spring, TX' });
    for (const other of ['', null, 7, 'TBD', 'Strada Exemplu 1, 12345, Spring']) expect(at(other), String(other)).not.toHaveProperty('receiver_address');
  });

  it('hands off to the carrier, among the SCACs of a load, whose link holds its PRO number', () => {
    const handoff = (changes: Load) => {
      const result = parseHyperion(MOUNTAIN_MOVERS, asLoad(changed((load) => { Object.assign(load, { carrierScac: 'AACT, FALV', proNumber: '70000001' }, changes); })), LOAD);
      return [result.delivery_carrier ?? null, result.delivery_tracking_number ?? null];
    };
    const link = (pro: string) => `https://www.aaacooper.com/workspace/action-trac?PG=ProNumber&id=${pro}`;
    expect(handoff({ carrierTrackingURL: link('70000001') })).toEqual(['aaa-cooper', '70000001']);
    expect(handoff({ carrierScac: 'FALV, AACT', carrierTrackingURL: link('70000001') })).toEqual(['aaa-cooper', '70000001']);
    for (const changes of [{}, { carrierTrackingURL: 7 }, { carrierTrackingURL: link('70000002') }, { carrierScac: 'EXLA, SAIA', carrierTrackingURL: link('70000001') }]) {
      expect(handoff(changes), JSON.stringify(changes)).toEqual([null, null]);
    }
  });

  it('dates an in-transit load by its pickup status and a dispatched one by its dispatch, and places a loading truck at the pickup', () => {
    const moving = changed((load) => { load.pickupStatusDate = '2022-10-18T16:40:00'; });
    expect(parseHyperion(MOUNTAIN_MOVERS, asLoad(moving), LOAD).events?.[0]).toEqual({
      local_time: '2022-10-18', description: 'In Transit', stage: 'in_transit', stage_source: 'carrier_map',
    });
    const dispatched = changed((load) => { load.status = 'Dispatched'; load.dispatchStatusDate = '10/17/2022 15:02:11'; });
    expect(parseHyperion(MOUNTAIN_MOVERS, asLoad(dispatched), LOAD)).toMatchObject({
      current_stage: 'registered', last_update_local: '2022-10-17', events: [{ local_time: '2022-10-17', description: 'Dispatched' }],
    });
    const loading = changed((load) => { load.status = 'Loading'; });
    expect(parseHyperion(MOUNTAIN_MOVERS, asLoad(loading), LOAD).events?.[0]).toEqual({
      location: 'Westlake, OH', description: 'Loading', stage: 'registered', stage_source: 'carrier_map',
    });
  });

  it('keeps no estimate for a cancelled load, and an unreadable window dates nothing', () => {
    const cancelled = changed((load) => { load.status = 'Canceled'; });
    expect(parseHyperion(MOUNTAIN_MOVERS, asLoad(cancelled), LOAD)).toMatchObject({ current_stage: 'exception', expected_delivery: null });
    const open = changed((load) => { load.deliveryDate = 'TBD'; });
    expect(parseHyperion(MOUNTAIN_MOVERS, asLoad(open), LOAD)).toMatchObject({ expected_delivery: null });
  });

  it('hands off only for one carrier the catalog tracks with one PRO number', () => {
    const handoff = (scac: string, pro: string) => {
      const result = parseHyperion(MOUNTAIN_MOVERS, asLoad(changed((load) => { load.carrierScac = scac; load.proNumber = pro; })), LOAD);
      return [result.delivery_carrier ?? null, result.delivery_tracking_number ?? null];
    };
    expect(handoff('EXLA', '2141234567')).toEqual(['estes', '2141234567']);
    expect(handoff('GLTR', '2141234567')).toEqual([null, null]);
    expect(handoff('AACC, RNIN', ', ')).toEqual([null, null]);
    expect(handoff('EXLA, SAIA', '2141234567')).toEqual([null, null]);
    expect(handoff('EXLA', '2141234567, 2141234568')).toEqual([null, null]);
    expect(handoff('EXLA', '')).toEqual([null, null]);
  });

  it('keeps a load only under the number asked, by load number or by one of its PRO numbers', () => {
    expect(() => parseHyperion(MOUNTAIN_MOVERS, asLoad(fixture('in-transit')), '13794')).toThrow(IndeterminateError);
    const listed = changed((load) => { load.proNumber = '0720-0000001, 0720-0000002'; });
    expect(parseHyperion(MOUNTAIN_MOVERS, asPro(listed), '07200000002')).toMatchObject({ last_status_text: 'In Transit' });
    expect(() => parseHyperion(MOUNTAIN_MOVERS, asPro(listed), '07200000003')).toThrow(IndeterminateError);
    const twice = [...fixture('in-transit'), { ...fixture('in-transit')[0], clientLoadId: 13794, proNumber: '0720-0000001' }];
    expect(() => parseHyperion(MOUNTAIN_MOVERS, asPro(changed((load) => { load.proNumber = '0720-0000001'; })), PRO)).not.toThrow();
    expect(() => parseHyperion(MOUNTAIN_MOVERS, asPro(twice.map((load, index) => index ? load : { ...load, proNumber: '0720-0000001' })), PRO))
      .toThrow(IndeterminateError);
  });

  it('reads an empty list for every kind as not found, a load without a status as no history, and a changed reply as such', () => {
    expect(() => parseHyperion(MOUNTAIN_MOVERS, [...asLoad([]), ...asPro([])], LOAD)).toThrow(NotFoundError);
    const silent = changed((load) => { load.status = ''; load.carrierScac = 'SAIA'; load.proNumber = '10123456789'; });
    expect(() => parseHyperion(MOUNTAIN_MOVERS, asLoad(silent), LOAD)).toThrow(expect.objectContaining({
      name: 'NoHistoryError', deliveryCarrier: 'saia', deliveryTrackingNumber: '10123456789',
    }));
    expect(() => parseHyperion(MOUNTAIN_MOVERS, asLoad(changed((load) => { load.status = ''; })), LOAD)).toThrow(NoHistoryError);
    expect(() => parseHyperion(MOUNTAIN_MOVERS, asLoad({ loads: [] }), LOAD)).toThrow(SchemaError);
    expect(() => parseHyperion(MOUNTAIN_MOVERS, asLoad([42]), LOAD)).toThrow(SchemaError);
    expect(() => parseHyperion(MOUNTAIN_MOVERS, asLoad(changed((load) => { load.status = { code: 'IT' }; })), LOAD)).toThrow(SchemaError);
  });

  it('takes three to thirty letters and digits with a digit', () => {
    expect(normalizeHyperionNumber(MOUNTAIN_MOVERS, ' 0720-0000001 ')).toBe(PRO);
    for (const number of ['12', 'ABCDEF', 'A'.repeat(30) + '1', '']) {
      expect(() => normalizeHyperionNumber(MOUNTAIN_MOVERS, number)).toThrow(InvalidInputError);
    }
  });

  it('asks the tenant by load number, then by PRO number, with the caller’s signal and user agent', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply([])).mockResolvedValueOnce(reply(changed((load) => { load.proNumber = '214-1234567'; })));
    await expect(instance(fetcher).track({ number: '2141234567' })).resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      'https://mountainmovers.hyperiontms.com/api/home/tracking?type=0&trackingnumbers=2141234567',
      'https://mountainmovers.hyperiontms.com/api/home/tracking?type=3&trackingnumbers=2141234567',
    ]);
    const [, init] = fetcher.mock.calls[0]!;
    expect(new Headers(init?.headers).get('User-Agent')).toBe('Hyperion test agent');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('stops at the load number that finds the load, and asks a number with letters or past ten digits by PRO number only', async () => {
    const found = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('in-transit')));
    await expect(instance(found).track({ number: LOAD })).resolves.toMatchObject({ last_status_text: 'In Transit' });
    expect(found).toHaveBeenCalledTimes(1);
    expect(hyperionUrl(MOUNTAIN_MOVERS, HYPERION_PRO, 'AB123')).toBe('https://mountainmovers.hyperiontms.com/api/home/tracking?type=3&trackingnumbers=AB123');
    const lettered = vi.fn<typeof fetch>().mockResolvedValue(reply([]));
    await expect(instance(lettered).track({ number: 'AB123' })).rejects.toThrow(NotFoundError);
    expect(lettered).toHaveBeenCalledTimes(1);
    const long = vi.fn<typeof fetch>().mockResolvedValue(reply([]));
    await expect(instance(long).track({ number: PRO })).rejects.toThrow(NotFoundError);
    expect(long.mock.calls.map(([url]) => String(url))).toEqual(['https://mountainmovers.hyperiontms.com/api/home/tracking?type=3&trackingnumbers=07200000001']);
  });

  it('tries once more after a failed connection', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValue(reply([]));
    await expect(instance(flaky).track({ number: 'AB123' })).rejects.toThrow(NotFoundError);
    expect(flaky).toHaveBeenCalledTimes(2);
  });

  it('records every status the map knows with the stage it gives', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
      expect(hyperionStage(entry.wording)?.stage, entry.wording).toBe(entry.stage);
    }
  });
});
