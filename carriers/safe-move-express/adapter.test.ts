import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { outsideCountryLast } from '../../core/testing/recognition.js';
import { createTracker } from '../../facade/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { adapter, SAFE_MOVE_API, SafeMoveTracker } from './adapter.js';
import { normalizeSafeMoveNumber, parseSafeMove } from './parser.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = 'LK000001';
type Row = Record<string, unknown>;
type Waybill = Row & { trackList: Row[] };
type Reply = Row & { AWBList: Waybill[] };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const changed = (change: (waybill: Waybill, reply: Reply) => void) => {
  const reply = fixture('out-for-delivery');
  change(reply.AWBList[0]!, reply);
  return reply;
};
const scan = (day: string, clock: string, code: string, remarks: string, to = ''): Row =>
  ({ DeliveredTo: to, Location: 'COLOMBO', Remarks: remarks, Status: code, TransTime: clock, Transdate: day });
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json; charset=utf-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answering = (response: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => response());

describe('Safe Move Express HTTP adapter', () => {
  it('posts the waybill to the tracking page’s lookup once, as its guest', async () => {
    const fetcher = answering(() => reply(fixture('out-for-delivery')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new SafeMoveTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' lk 000-001 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'out_for_delivery' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(SAFE_MOVE_API);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(JSON.parse(String(init!.body))).toEqual({ AccountNo: 'WEBONLINE', AccountPWD: expect.any(String), TrackingNos: [{ AwbNo: NUMBER }] });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'safe-move-express', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads the scans newest first on their wall clocks, with both names and without the delivery hub as a place', () => {
    const result = normalizeCarrierResult(parseSafeMove(fixture('out-for-delivery'), NUMBER));
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map',
      last_status_text: 'With Delivery Courier', last_update: null, last_update_local: '2026-03-07T08:20:00', expected_delivery: null,
      sender_name: 'SAMPLE SHOP', receiver_name: 'SAMPLE RECIPIENT' });
    expect(result.events!.map((event) => [event.local_time, event.location ?? null, event.provider_code, event.stage])).toEqual([
      ['2026-03-07T08:20:00', null, 'WC', 'out_for_delivery'], ['2026-03-06T18:45:00', null, 'IT', 'in_transit'],
      ['2026-03-06T16:10:00', 'COLOMBO', 'DF', 'in_transit'], ['2026-03-06T11:35:00', 'COLOMBO', 'PW', 'in_transit'],
      ['2026-03-06T11:30:00', 'COLOMBO', 'PU', 'in_transit'], ['2026-03-06T11:25:00', 'COLOMBO', 'PF', 'in_transit'],
      ['2026-03-06T11:20:00', 'COLOMBO', 'IL', 'registered'], ['2026-03-04T20:05:00', 'DUBAI', 'INF', 'registered']]);
    expect(result.events!.every((event) => event.time === undefined && event.stage_source === 'carrier_map')).toBe(true);
    expect(result).not.toHaveProperty('destination_country');
    expect(result).not.toHaveProperty('signed_by');
  });

  it('leaves the scans to be dated on their places’ clocks, the hub’s on the clock of the leg before it', () => {
    const dated = dateLocalClocks('safe-move-express', parseSafeMove(fixture('out-for-delivery'), NUMBER), Date.parse('2026-03-08T00:00:00Z'));
    expect(dated.events!.map((event) => event.time?.slice(-6))).toEqual([...Array<string>(7).fill('+05:30'), '+04:00']);
  });

  it('names who took a delivered parcel, and the country when the reply gives it', () => {
    const delivered = (waybill: Waybill) => {
      waybill.trackList.unshift({ ...scan('2026-03-07', '12:40', 'POD', 'Delivered', 'SAMPLE NEIGHBOUR'), Location: "Consignee's Address" });
      waybill.ConsigneeCountry = 'SRI LANKA';
    };
    expect(parseSafeMove(changed(delivered), NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered', signed_by: 'SAMPLE NEIGHBOUR', destination_country: 'LK' });
    // The recipient's address is no place a reader is shown, and the delivery keeps the clock of the leg before it.
    const event = parseSafeMove(changed(delivered), NUMBER).events![0]!;
    expect(event).toMatchObject({ provider_code: 'POD', stage: 'delivered', stage_source: 'carrier_map' });
    expect(event).not.toHaveProperty('location');
    expect(dateLocalClocks('safe-move-express', parseSafeMove(changed(delivered), NUMBER), Date.parse('2026-03-08T00:00:00Z')).events![0]!.time).toBe('2026-03-07T12:40:00+05:30');
    // An oldest-first reply is turned round.
    expect(parseSafeMove(changed((waybill) => { delivered(waybill); waybill.trackList.reverse(); }), NUMBER)).toEqual(parseSafeMove(changed(delivered), NUMBER));
  });

  it('does not take a moving parcel back when its details arrive after it', () => {
    const late = scan('2026-03-07', '09:15', 'INF', 'Shipment Information Received');
    expect(parseSafeMove(changed((waybill) => { waybill.trackList.unshift(late); }), NUMBER))
      .toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Shipment Information Received' });
    expect(parseSafeMove(changed((waybill) => { waybill.trackList = [late]; }), NUMBER)).toMatchObject({ status: 'pending', current_stage: 'registered' });
  });

  it('reads a code it does not know by its wording', () => {
    const read = (remarks: string) => parseSafeMove(changed((waybill) => { waybill.trackList.unshift(scan('2026-03-07', '09:15', 'SYN', remarks)); }), NUMBER).events![0]!;
    expect(read('Out for delivery')).toMatchObject({ stage: 'out_for_delivery', stage_source: expect.stringMatching(/^wording/) });
    expect(read('Sample note').stage).toBeUndefined();
  });

  it('reads an empty entry as not found, and a waybill without scans as listed', async () => {
    const unknown = answering(() => reply(fixture('not-found')));
    await expect(carrier(unknown).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(unknown).recognize!(NUMBER)).resolves.toEqual({ known: false });
    for (const rows of [[], null]) {
      expect(() => parseSafeMove(changed((waybill) => { waybill.trackList = rows as never; }), NUMBER))
        .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    }
  });

  it('keeps only the entry of the waybill asked for', () => {
    for (const other of ['LK000002', '']) {
      expect(() => parseSafeMove(changed((waybill) => { waybill.AWBNo = other; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    expect(() => parseSafeMove(changed((_waybill, body) => { body.code = '0'; }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('rejects a changed reply', () => {
    for (const [index, change] of ([
      (_waybill, body) => { body.AWBList = null as never; },
      (_waybill, body) => { body.AWBList = []; },
      (_waybill, body) => { body.AWBList.push(body.AWBList[0]!); },
      (_waybill, body) => { body.AWBList = ['waybill'] as never; },
      (waybill) => { waybill.AWBNo = 1; },
      (waybill) => { waybill.trackList = 'scans' as never; },
      (waybill) => { waybill.trackList = Array.from({ length: 301 }, () => waybill.trackList[0]!); },
      (waybill) => { waybill.trackList[0] = 'scan' as never; },
      (waybill) => { waybill.trackList[0]!.Status = 'With courier'; },
      (waybill) => { waybill.trackList[0]!.Remarks = ''; },
      (waybill) => { waybill.trackList[0]!.Transdate = '07/03/2026'; },
      (waybill) => { waybill.trackList[0]!.Transdate = '2026-02-30'; },
      (waybill) => { waybill.trackList[0]!.TransTime = '24:00'; },
      (waybill) => { waybill.trackList[0]!.TransTime = '8:20'; },
    ] as ((waybill: Waybill, body: Reply) => void)[]).entries()) {
      expect(() => parseSafeMove(changed(change), NUMBER), String(index)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseSafeMove('reply', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps a refusal, a moved route, a browser check and a broken reply apart', async () => {
    const lookup = (response: () => Response) => carrier(answering(response)).track({ number: NUMBER });
    await expect(lookup(() => reply('', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge', status: 403 });
    await expect(lookup(() => reply('<html><head><title>Just a moment...</title></head></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(() => reply('<p>Endpoint not found.</p>', { status: 404 }))).rejects.toMatchObject({ kind: 'transport', status: 404 });
    await expect(lookup(() => new Response(null, { status: 302, headers: { Location: 'https://smxcc.com/' } }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup(() => reply('<html><body>Sample maintenance page</body></html>'))).rejects.toMatchObject({ kind: 'schema' });
  });

  it.each([[429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s during retrieval and recognition', async (status, kind) => {
      const fetcher = answering(() => new Response('', { status }));
      await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(NUMBER)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

  it('refuses what is no waybill, or a cancelled lookup, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['LK001', 'SAMPLE', '0'.repeat(21), 'LK000001/2']) await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(carrier(fetcher).track({ number: NUMBER }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeSafeMoveNumber(' lk-000 001 ')).toBe(NUMBER);
  });

  it('tries a lookup that hangs once more inside the budget', async () => {
    fakeBudgetClock();
    const { fetcher, ended } = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(fetcher).track({ number: NUMBER }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    // Half of the budget, then the retry until it ends.
    expect(ended).toEqual([60, 120]);
  });

  it('is offered for LK and six digits, asked after the GLS networks outside its countries, and named by its page’s links', async () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(detectCarrierMatch(NUMBER).candidates).toContain('safe-move-express');
    for (const number of ['LK00001', 'LK0000001', 'LB000001']) expect(detectCarrierMatch(number).candidates, number).not.toContain('safe-move-express');
    expect(recognitionAskedCarriers(NUMBER, { countryHint: 'LK' })[0]).toBe('safe-move-express');
    expect(outsideCountryLast(NUMBER, 'safe-move-express', { countryHint: 'DE' })).toBe(true);
    expect(parseTrackingInput(`https://smxcc.com/tracking?track_id=${NUMBER}`)).toMatchObject({ carrier: 'safe-move-express', trackingNumber: NUMBER });
    const tracker = createTracker({ fetcher: answering(() => reply(fixture('out-for-delivery'))), providers: [], env: {} });
    await expect(tracker.track({ number: NUMBER, carrier: 'safe-move-express' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'safe-move-express', source: 'safe-move-express', result: { current_stage: 'out_for_delivery' } });
  });

  it('records every code the map knows with the stage it gives', () => {
    for (const entry of statuses.entries) {
      expect(statusMapAnswer({ carrier: 'safe-move-express', providerCode: entry.code, description: entry.wording }), entry.code).toEqual({ kind: 'mapped', stage: entry.stage });
    }
  });
});
