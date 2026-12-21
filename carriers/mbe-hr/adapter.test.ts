import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { boxNowStatus } from '../box-now/status.js';
import { MBE_HUB } from '../mbe-it/hub.js';
import { adapter, normalizeMbeHrNumber, parseMbeHr } from './adapter.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// Synthetic: BOX NOW's parcel ids are ten bare digits.
const BOX_NOW = '9000000017';
const CODE = 'HR9999-0X-000000AAAA';
// A synthetic UPS number, which UPS's rules claim whole.
const UPS = '1Z999AA10123456784';

const payload = () => JSON.parse(readFileSync(new URL('./fixtures/box-now.json', import.meta.url), 'utf8'));
const reply = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { ...init, headers: { 'Content-Type': 'application/json' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('MBE Croatia HTTP adapter', () => {
  it("asks the hub for a courier's own number as it is, and for MBE's code with its hyphens", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(payload()));
    await carrier(fetcher).track({ number: '9000 000 017' });
    await carrier(fetcher).track({ number: 'hr99990x000000aaaa' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      `${MBE_HUB}?trackingNumber=${BOX_NOW}&countryId=HR`, `${MBE_HUB}?trackingNumber=${CODE}&countryId=HR`]);
  });

  it("reads BOX NOW's scans with its own wording, on its UTC clock, and names it as the delivery carrier", () => {
    const result = parseMbeHr(payload(), BOX_NOW);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: boxNowStatus('in-depot').wording, last_update: '2026-12-02T09:10:20Z',
      delivery_carrier: 'box-now', delivery_tracking_number: BOX_NOW });
    expect(result).not.toHaveProperty('last_update_local');
    expect(result.events).toEqual([
      { time: '2026-12-02T09:10:20Z', description: boxNowStatus('in-depot').wording, provider_code: 'in-depot', location: 'Synthetic depot',
        stage: 'in_transit', stage_source: 'carrier_map' },
      // A new parcel's place is its sender, which stays behind.
      { time: '2026-12-01T10:15:30Z', description: boxNowStatus('new').wording, provider_code: 'new', stage: 'registered', stage_source: 'carrier_map' },
    ]);
    expect(JSON.stringify(result)).not.toContain('Synthetic sender');
  });

  it("moves BOX NOW's clock by two hours in summer", () => {
    const summer = payload();
    summer[1].histories[0].date = '2026-07-01T09:15:30Z';
    expect(parseMbeHr(summer, '9000000025').events![0]!.time).toBe('2026-07-01T11:15:30Z');
  });

  it('reads the package the number is on, and the first for the whole shipment', () => {
    expect(parseMbeHr(payload(), '9000000025')).toMatchObject({ current_stage: 'registered', delivery_tracking_number: '9000000025' });
    expect(parseMbeHr(payload().reverse(), CODE)).toMatchObject({ delivery_tracking_number: BOX_NOW });
    expect(parseMbeHr(payload(), `${CODE}-02`)).toMatchObject({ delivery_tracking_number: '9000000025' });
  });

  it("finds a package by its shipment's courier number when the package has none of its own", () => {
    const [first] = payload();
    Object.assign(first, { courierName: 'UPS', packageTrackingNumber: '', courierTracking: UPS });
    const result = parseMbeHr([first], UPS);
    expect(result).toMatchObject({ delivery_carrier: 'ups', delivery_tracking_number: UPS, last_update: null });
    expect(result.events!.every((event) => event.local_time && !event.time)).toBe(true);
  });

  it('binds the reply to one shipment that holds the number', () => {
    const others = payload();
    others[1].mbeTrackingNumber = 'HR9999-0X-000000AAAB-02';
    for (const [body, number] of [[payload(), '9000000033'], [others, BOX_NOW], [[], BOX_NOW], [{}, BOX_NOW]] as const) {
      expect(() => parseMbeHr(body, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const unnumbered = payload();
    unnumbered[0].mbeTrackingNumber = '';
    expect(() => parseMbeHr(unnumbered, BOX_NOW)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('hands over to BOX NOW when the hub lists the parcel without its scans', () => {
    const bare = payload().slice(0, 1);
    bare[0].histories = null;
    expect(() => parseMbeHr(bare, BOX_NOW)).toThrow(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate' }));
  });

  it('reads an unknown number as not found and refuses what is no number of the hub without a request', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply({ code: '', type: 'ERROR', message: 'Tracking number not found' }, { status: 404 }));
    await expect(carrier(fetcher).track({ number: BOX_NOW })).rejects.toMatchObject({ kind: 'not_found' });
    fetcher.mockClear();
    for (const number of ['HR9999-0X-000000AAA', 'IT9999-0X-000000AAAA', 'SAMPLETRACKING', '1234567', `9${'0'.repeat(40)}`]) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeMbeHrNumber('hr9999 0x 000000aaaa 01')).toBe(`${CODE}-01`);
  });

  it('routes a number filed under MBE Croatia to the adapter, and reads its links', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(payload()));
    await expect(createTracker({ fetcher, providers: [], env: {} }).track({ number: BOX_NOW, carrier: 'mbe-hr' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'mbe-hr', source: 'mbe-hr', result: { current_stage: 'in_transit', delivery_carrier: 'box-now' } });
    for (const link of [`https://www.mbe.hr/tracking/?trackingNumber=${BOX_NOW}`, `https://www.mbe.hr/en/tracking/?c=${BOX_NOW}`]) {
      expect(parseTrackingInput(link)).toMatchObject({ source: 'link', carrier: 'mbe-hr', trackingNumber: BOX_NOW });
    }
  });

  it('records the codes the map knows with the stage it gives', () => {
    for (const { code, wording, stage } of statuses.entries) expect(statusMap.stage(code, normalizeStatusWording(wording)), code).toBe(stage);
    expect(statusMapAnswer({ carrier: 'mbe-hr', providerCode: 'final-destination', description: boxNowStatus('final-destination').wording }))
      .toEqual({ kind: 'mapped', stage: 'ready_for_pickup' });
    expect(statusMapAnswer({ carrier: 'mbe-hr', providerCode: null, description: 'CONSEGNATA' })).toEqual({ kind: 'mapped', stage: 'delivered' });
  });
});
