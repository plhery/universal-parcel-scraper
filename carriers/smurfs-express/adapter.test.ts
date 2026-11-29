import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { createTracker } from '../../facade/index.js';
import { adapter, SMURFS_LOOKUP, SmurfsTracker } from './adapter.js';
import { normalizeSmurfsNumber, parseSmurfs } from './parser.js';
import { smurfsStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import numbers from './numbers.json' with { type: 'json' };

// The public sample's waybill, and FedEx's number for the same parcel.
const NUMBER = numbers.records[0]!.number;
const TRANSFER = '889232774156';
// A synthetic UPS number, which UPS's rules claim whole.
const UPS = '1Z999AA10123456784';

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json; charset=utf-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
interface Answer { trackNumber: string; track: Record<string, string>; items: Record<string, string>[] }
/** The delivered fixture with its answer changed. */
const edited = (change: (answer: Answer) => void) => {
  const payload = fixture('delivered');
  change(payload.data.returnDatas[0]);
  return payload;
};

describe("Smurf's Express HTTP adapter", () => {
  it('posts the tracking page’s lookup for the whole number in capitals, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new SmurfsTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(` ${NUMBER.toLowerCase()} `, { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [[url, init]] = fetcher.mock.calls as [[string, RequestInit]];
    expect(String(url)).toBe(SMURFS_LOOKUP);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      'Content-Type': 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(JSON.parse(String(init.body))).toEqual({ trackNumber: NUMBER, trackNumbers: [NUMBER] });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'smurfs-express', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads the Shenzhen scans on Beijing time and FedEx’s abroad on their station’s clock', () => {
    const result = parseSmurfs(fixture('delivered'), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: '已送达', last_update: null, last_update_local: '2026-03-06T11:30:00', expected_delivery: null,
      destination_country: 'US' });
    expect(result.events).toHaveLength(18);
    expect(result.events![0]).toEqual({ local_time: '2026-03-06T11:30:00', description: '已送达', location: 'PORT RICHEY US',
      stage: 'delivered', stage_source: 'carrier_map' });
    expect(result.events!.slice(8, 18).map((event) => [event.time, event.time_zone, event.location, event.stage])).toEqual([
      ['2026-03-05T03:04:00+09:00', 'Asia/Tokyo', 'SENNAN-SHI JP', 'in_transit'],
      [undefined, undefined, 'MEMPHIS US', 'in_transit'],
      [undefined, undefined, 'MEMPHIS US', 'in_transit'],
      ['2026-03-04T20:05:00+08:00', 'Asia/Hong_Kong', 'CHEK LAP KOK HK', 'in_transit'],
      ['2026-03-04T15:43:00+08:00', 'Asia/Hong_Kong', 'TSUEN WAN HK', 'in_transit'],
      ['2026-03-04T14:22:00+08:00', 'Asia/Hong_Kong', 'TSUEN WAN HK', 'accepted'],
      ['2026-03-04T10:06:04+08:00', 'Asia/Shanghai', '深圳机场分拣仓', 'in_transit'],
      ['2026-03-03T11:17:18+08:00', 'Asia/Shanghai', '深圳机场分拣仓', 'accepted'],
      ['2026-03-02T23:04:59+08:00', 'Asia/Shanghai', undefined, 'registered'],
      ['2026-03-02T15:51:47+08:00', 'Asia/Shanghai', '深圳机场分拣仓', 'registered'],
    ]);
    expect(result.events![1]).toMatchObject({ description: '已装上 FedEx 车辆等待递送', stage: 'out_for_delivery' });
    // FedEx's twelve digits are no number FedEx's rules claim whole, so no partner is named.
    expect(detectCarrierMatch(TRANSFER).confidence).not.toBe('high');
    expect(result).not.toHaveProperty('delivery_carrier');
  });

  it('has the rows in the United States dated by their place', () => {
    const result = dateLocalClocks('smurfs-express', parseSmurfs(fixture('delivered'), NUMBER));
    expect(result.events!.every((event) => typeof event.time === 'string')).toBe(true);
    expect(result.last_update).toMatch(/^2026-03-06T11:30:00-0[45]:00$/);
  });

  it('answers FedEx’s number with the same record, and names a partner whose own rules claim its number', () => {
    const transfer = edited((answer) => { answer.trackNumber = TRANSFER; });
    expect(parseSmurfs(transfer, TRANSFER)).toMatchObject({ current_stage: 'delivered', destination_country: 'US' });
    const ups = edited((answer) => { answer.track.transBillid = UPS; });
    expect(detectCarrierMatch(UPS)).toMatchObject({ carrier: 'ups', confidence: 'high' });
    expect(parseSmurfs(ups, NUMBER)).toMatchObject({ delivery_carrier: 'ups', delivery_tracking_number: UPS });
  });

  it('falls back to the record’s status code', () => {
    const coded = edited((answer) => { answer.items[0]!.info = 'Synthetic note'; });
    expect(smurfsStage('Synthetic note')).toBeNull();
    expect(parseSmurfs(coded, NUMBER)).toMatchObject({ last_status_text: 'Synthetic note', current_stage: 'delivered', current_stage_source: 'carrier_map' });
    const uncoded = edited((answer) => { answer.items[0]!.info = 'Synthetic note'; answer.track.trackstatusSid = '109'; });
    expect(parseSmurfs(uncoded, NUMBER)).toMatchObject({ status: 'unknown', last_status_text: 'Synthetic note' });
  });

  it('reads only the tracker’s message for an unknown number as not found, and binds the reply to the number asked', () => {
    expect(() => parseSmurfs(fixture('not-found'), 'LP00000000')).toThrow(expect.objectContaining({ kind: 'not_found', provider: "Smurf's Express" }));
    const other = fixture('not-found');
    other.data.returnDatas[0].message = '查询失败';
    expect(() => parseSmurfs(other, 'LP00000000')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseSmurfs(fixture('delivered'), 'LP80161916'))
      .toThrow(expect.objectContaining({ kind: 'schema', message: "Smurf's Express answered for another number" }));
    expect(() => parseSmurfs(edited((answer) => { answer.items = []; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
    expect(() => parseSmurfs(edited((answer) => { answer.items[0]!.dateTime = '06/03/2026'; }), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseSmurfs({ ok: true, data: { statusCode: 'success', returnDatas: [] } }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseSmurfs({ ok: false, httpStatus: 502, message: '查询失败' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'transport' }));
  });

  it('keeps an unknown number, a moved route, a browser check and a broken reply apart', async () => {
    const lookup = (body: unknown, init?: ResponseInit) => carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init))).track({ number: 'LP00000000' });
    await expect(lookup(fixture('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(fixture('not-found'), { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'http://www.smurfsexpress.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><head><title>Just a moment...</title></head></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>502 Bad Gateway</title></html>')).rejects.toMatchObject({ kind: 'schema' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
      await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind });
    });

  it('rejects what the tracker cannot be asked, and pre-aborted lookups, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['LP12', 'SAMPLETRACKING', `LP${'0'.repeat(40)}`, 'LP 8016/1915']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: NUMBER }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeSmurfsNumber('lp 8016 1915')).toBe(NUMBER);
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

  it("routes a number filed under Smurf's Express to the adapter", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('delivered')));
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    await expect(tracker.track({ number: NUMBER, carrier: 'smurfs-express' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'smurfs-express', source: 'smurfs-express', result: { current_stage: 'delivered' } });
  });

  it('recognizes a known number and the unknown answer', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(fixture('delivered')))
      .mockResolvedValueOnce(reply(fixture('not-found')));
    await expect(carrier(fetcher).recognize!(NUMBER)).resolves.toMatchObject({ known: true, lastActivityAt: expect.any(String) });
    await expect(carrier(fetcher).recognize!('LP00000000')).resolves.toEqual({ known: false });
    await expect(carrier(fetcher).recognize!('LP-0')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s during recognition', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
      await expect(carrier(fetcher).recognize!(NUMBER)).rejects.toMatchObject({ kind });
    });
});

describe("Smurf's Express status vocabulary", () => {
  type Entry = { code?: string; wording: string; stage?: string };
  it('records every code and wording the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as Entry[]) {
      if (entry.code) {
        expect(statusMap.stage(entry.code, normalizeStatusWording(entry.wording)), entry.code).toBe(entry.stage);
        continue;
      }
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
      expect(smurfsStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(statusMapAnswer({ carrier: 'smurfs-express', providerCode: null, description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
  });
});
