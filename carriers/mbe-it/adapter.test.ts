import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { createTracker } from '../../facade/index.js';
import { adapter, MbeItTracker, normalizeMbeItNumber, parseMbeIt } from './adapter.js';
import { MBE_HUB, parseMbeHub } from './hub.js';
import { mbeHubStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import numbers from './numbers.json' with { type: 'json' };

// The public sample, and MBE Spain's, whose three packages the hub follows scan by scan.
const NUMBER = numbers.records[0]!.number;
const SPAIN = 'ES0061-0L-000000VTHP';
// A synthetic UPS number, which UPS's rules claim whole.
const UPS = '1Z999AA10123456784';

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const hub = (payload: unknown, code: string) => parseMbeHub(payload, code, 'mbe-it', 'MBE Italy');
/** The BRT fixture's package with its fields changed. */
const edited = (change: (entry: Record<string, unknown>) => void) => {
  const payload = fixture('delivered-brt');
  change(payload[0]);
  return payload;
};

describe('MBE Italy HTTP adapter', () => {
  it("is named by its code or a package's, whose counter is padded with zeros", () => {
    for (const code of [NUMBER, `${NUMBER}-01`]) expect(detectCarrierMatch(code), code).toMatchObject({ carrier: 'mbe-it', confidence: 'high' });
    for (const other of ['IT00860V1234562ESY', `${NUMBER}1`, SPAIN]) expect(detectCarrierMatch(other).carrier, other).not.toBe('mbe-it');
  });

  it("asks the MBE hub for the code with its hyphens, in capitals, through the supplied transport", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('delivered-brt')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new MbeItTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' it00860v0000002esy ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${MBE_HUB}?trackingNumber=${NUMBER}&countryId=IT`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', headers: { Accept: 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'direct', outcome: 'ok' }));
  });

  it("keeps a courier's current status, dated by its wall clock, when the hub has no scans", () => {
    const result = parseMbeIt(fixture('delivered-brt'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'CONSEGNATA', last_update: null, last_update_local: '2025-12-10T12:00:00' });
    expect(result.events).toEqual([{ local_time: '2025-12-10T12:00:00', description: 'CONSEGNATA', stage: 'delivered', stage_source: 'carrier_map' }]);
    // BRT's eighteen-digit label number is no number BRT's rules claim whole.
    expect(result).not.toHaveProperty('delivery_carrier');
  });

  it("reads the courier's scans on their wall clock, with their town, and names the courier the hub and UPS's rules agree on", () => {
    const result = hub(fixture('history-es'), SPAIN);
    expect(result.events!).toHaveLength(9);
    expect(result.events![0]).toEqual({ local_time: '2026-11-13T10:45:01', description: 'ENTREGADO', location: 'ALGETE', stage: 'delivered',
      stage_source: expect.any(String) });
    expect(result.events!.map((event) => event.local_time)).toEqual([...result.events!.map((event) => event.local_time!)].sort().reverse());
    expect(result.events!.every((event) => !event.time && !event.time_zone)).toBe(true);
    expect(result.events!.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', ...Array(6).fill('in_transit'), 'registered']);
    expect(result.events!.at(-1)).toMatchObject({ local_time: '2026-11-12T16:17:05', stage_source: 'carrier_map' });
    expect(result.events!.at(-1)).not.toHaveProperty('location');
    expect(result).toMatchObject({ status: 'delivered', delivery_carrier: 'ups', delivery_tracking_number: fixture('history-es')[0].packageTrackingNumber,
      last_update: null, last_update_local: '2026-11-13T10:45:01' });
    // The fixture's signer is removed.
    expect(result).not.toHaveProperty('signed_by');
    const signed = fixture('history-es');
    signed[0].signature = 'SAMPLE SIGNER';
    expect(hub(signed, SPAIN)).toMatchObject({ signed_by: 'SAMPLE SIGNER' });
  });

  it("reads SEUR's scans in UTC, which the hub turns SEUR's Spanish clock into", () => {
    const payload = fixture('history-es');
    payload[0].courierName = 'SEUR';
    const scan = payload[0].histories[0];
    payload[0].histories = [{ ...scan, date: '2026-02-11T11:48:20Z', courierStatusDescription: 'ENTREGA EFECTUADA', city: null },
      { ...scan, date: '2026-02-11T05:04:10Z', courierStatusDescription: 'MERCANCÍA EN REPARTO', city: null }];
    const result = parseMbeHub(payload, SPAIN, 'mbe-it', 'MBE Italy');
    expect(result.last_update).toBe('2026-02-11T11:48:20Z');
    expect(result).not.toHaveProperty('last_update_local');
    expect(result.events!.map(({ time, local_time, description }) => [time, local_time, description])).toEqual([
      ['2026-02-11T11:48:20Z', undefined, 'ENTREGA EFECTUADA'], ['2026-02-11T05:04:10Z', undefined, 'MERCANCÍA EN REPARTO']]);
  });

  it('reads the package a code names, and the first for the whole shipment', () => {
    const payload = fixture('history-es');
    expect(hub(payload, `${SPAIN}-02`)).toMatchObject({ last_status_text: 'DELIVERED', delivery_tracking_number: payload[1].packageTrackingNumber });
    expect(hub([...payload].reverse(), SPAIN)).toMatchObject({ last_status_text: 'ENTREGADO', delivery_tracking_number: payload[0].packageTrackingNumber });
    expect(() => hub(payload, `${SPAIN}-04`)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it("reads the package a courier's own number is on", () => {
    const payload = fixture('history-es');
    expect(parseMbeIt(fixture('delivered-brt'), fixture('delivered-brt')[0].courierTracking)).toMatchObject({ last_status_text: 'CONSEGNATA' });
    expect(parseMbeIt(payload, payload[1].packageTrackingNumber)).toMatchObject({ last_status_text: 'DELIVERED' });
    expect(() => parseMbeIt(payload, UPS)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('names a courier only when its rules claim the number and the hub calls it by that name', () => {
    expect(parseMbeIt(edited((entry) => { entry.courierName = 'UPS'; entry.packageTrackingNumber = UPS; }), NUMBER))
      .toMatchObject({ delivery_carrier: 'ups', delivery_tracking_number: UPS });
    expect(parseMbeIt(edited((entry) => { entry.packageTrackingNumber = UPS; }), NUMBER)).not.toHaveProperty('delivery_carrier');
  });

  it('binds the reply to the code asked and refuses broken fields', () => {
    expect(() => parseMbeIt(fixture('delivered-brt'), 'IT0000-0V-0000000000'))
      .toThrow(expect.objectContaining({ kind: 'schema', message: 'MBE Italy answered for another code' }));
    expect(() => parseMbeIt([], NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseMbeIt({ message: 'Tracking number not found' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => hub(((payload) => { payload[0].histories[0].date = '13/11/2026'; return payload; })(fixture('history-es')), SPAIN))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseMbeIt(edited((entry) => { entry.trackingDate = null; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
  });

  it('keeps an unknown code, a refused one, a moved service, a browser check and a broken reply apart', async () => {
    const lookup = (body: unknown, init?: ResponseInit) => carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init))).track({ number: NUMBER });
    await expect(lookup(fixture('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup({ code: '', type: 'ERROR', message: 'Not Found' }, { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup({ code: '', type: 'ERROR', message: 'Invalid tracking number' }, { status: 400 })).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', { status: 302, headers: { Location: 'https://www.mbe.it/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><head><title>Just a moment...</title></head></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>Maintenance</title></html>')).rejects.toMatchObject({ kind: 'schema' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('not-found'), { status }));
      await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind });
    });

  it('rejects what the hub cannot be asked for MBE Italy, and pre-aborted lookups, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of [SPAIN, 'IT0086-0V-0000002E', 'IT86-0V-0000002ESY', `${NUMBER}-1`, 'SAMPLETRACKING', `IT${'0'.repeat(70)}`]) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: NUMBER }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeMbeItNumber('it0086 0v 0000002esy 01')).toBe(`${NUMBER}-01`);
    expect(normalizeMbeItNumber(`${NUMBER}-01`)).toBe(`${NUMBER}-01`);
  });

  it('sends a read that hangs once more inside the budget', async () => {
    fakeBudgetClock();
    const { fetcher, ended } = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(fetcher).track({ number: NUMBER }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(ended).toEqual([60, 120]);
  });

  it('routes a code filed under MBE Italy to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('delivered-brt')));
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    await expect(tracker.track({ number: NUMBER, carrier: 'mbe-it' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'mbe-it', source: 'mbe-it', result: { current_stage: 'delivered' } });
  });
});

describe('MBE Italy status vocabulary', () => {
  type Entry = { code?: string; wording: string; stage?: string };
  it('records every code and wording the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as Entry[]) {
      if (entry.code) {
        expect(statusMap.stage(entry.code, normalizeStatusWording(entry.wording)), entry.code).toBe(entry.stage);
        expect(mbeHubStage('Synthetic courier note', entry.code), entry.code).toEqual({ stage: entry.stage, source: 'carrier_map' });
        continue;
      }
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
      expect(mbeHubStage(entry.wording, ''), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(mbeHubStage('Synthetic courier note', '9')).toBeNull();
    expect(statusMapAnswer({ carrier: 'mbe-it', providerCode: null, description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
  });
});
