import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { createTracker } from '../../facade/index.js';
import { adapter, FARDAR_PAGE, FARDAR_TRACKING, FardarTracker } from './adapter.js';
import { normalizeFardarNumber, parseFardar } from './parser.js';
import { fardarStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// A customer's review quotes this number; the fixture is the tracker's reply for it.
const SAMPLE = 'IND1021633';
const UNKNOWN = 'IND0000000';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const reply = (body: BodyInit, init: ResponseInit = {}) => new Response(body,
  { ...init, headers: { 'Content-Type': 'text/html; charset=UTF-8', ...init.headers } });
const answering = (respond: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => respond());
const page = (name: string) => answering(() => reply(fixture(name)));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
// The sample's reply with its status and clock replaced.
const sample = (status: string, update = 'Last Update : 2026-06-18 15:48:42') => fixture('public-sample')
  .replace('>Delivered<', `>${status}<`).replace('Last Update : 2026-06-18 15:48:42', update);
const CHALLENGE = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={cType:"managed"};</script></body></html>';

describe('Fardar Express Domestic HTTP adapter', () => {
  it('posts the whole tracking id as the home page does, through the supplied transport', async () => {
    const fetcher = page('public-sample');
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new FardarTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' ind 1021633 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(FARDAR_TRACKING);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), body: `track_number=${SAMPLE}`,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest',
        Referer: FARDAR_PAGE, 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'fardar-express-lk', step: 'direct', outcome: 'ok' }));
  });

  it('reads the public sample: delivered, at the branch that holds it, in Colombo time', () => {
    const result = parseFardar(fixture('public-sample'), SAMPLE);
    expect(result).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivered',
      last_update: '2026-06-18T15:48:42+05:30', expected_delivery: null, delivered_at: '2026-06-18T15:48:42+05:30',
      events: [{ time: '2026-06-18T15:48:42+05:30', description: 'Delivered', location: 'Yatiyanthota', stage: 'delivered',
        stage_source: 'carrier_map' }],
    });
  });

  it('stages another status by the shared wording rules, or leaves it without a stage', () => {
    expect(parseFardar(sample('Out for Delivery'), SAMPLE)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery',
      current_stage_source: 'wording:language' });
    const unlabelled = parseFardar(sample('Sample Status'), SAMPLE);
    expect(unlabelled).toMatchObject({ status: 'unknown', last_status_text: 'Sample Status', last_update: '2026-06-18T15:48:42+05:30' });
    expect(unlabelled).not.toHaveProperty('current_stage');
    expect(unlabelled).not.toHaveProperty('delivered_at');
    expect(unlabelled.events![0]).not.toHaveProperty('stage');
    // A reply without a branch keeps the status and clock.
    const placeless = parseFardar(fixture('public-sample').replace(/<a [^>]*>Yatiyanthota<\/a>/, ''), SAMPLE);
    expect(placeless.events![0]).not.toHaveProperty('location');
  });

  it('tells a missing parcel, another number, a block page and a changed reply apart', async () => {
    await expect(carrier(page('not-found')).track({ number: UNKNOWN })).rejects.toMatchObject({ name: 'NotFoundError', kind: 'not_found' });
    expect(() => parseFardar(fixture('public-sample'), 'IND1021634')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseFardar(CHALLENGE, SAMPLE)).toThrow(expect.objectContaining({ name: 'ChallengeError' }));
    expect(() => parseFardar('<div>Something else</div>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFardar(sample('Delivered', 'Last Update : 2026-02-30 15:48:42'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFardar(sample('Delivered', 'Last Update : yesterday'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFardar(sample(''), SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseFardar(fixture('public-sample') + fixture('public-sample'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps refusals, rate limits and moved routes out of not-found', async () => {
    await expect(carrier(answering(() => reply('', { status: 429 }))).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(carrier(answering(() => reply('', { status: 403 }))).track({ number: SAMPLE })).rejects.toMatchObject({ name: 'ChallengeError' });
    await expect(carrier(answering(() => reply('', { status: 302, headers: { Location: '/' } }))).track({ number: SAMPLE }))
      .rejects.toMatchObject({ kind: 'transport' });
    await expect(carrier(answering(() => reply(CHALLENGE))).track({ number: SAMPLE })).rejects.toMatchObject({ name: 'ChallengeError' });
  });

  it('refuses a number its tracker does not issue without a request', async () => {
    const fetcher = page('public-sample');
    for (const number of ['', 'IND', 'IND-12', 'ABCDE1234567', '1234567890123']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeFardarNumber('ind 102-1633')).toBe(SAMPLE);
    expect(normalizeFardarNumber('17185909')).toBe('17185909');
  });

  it('tries a read that hangs once more, and ends inside the budget', async () => {
    fakeBudgetClock();
    const recovered = delayedFetcher([{ afterMs: Infinity }, { afterMs: 50, reply: () => reply(fixture('public-sample')) }]);
    const answered = carrier(recovered.fetcher).track({ number: SAMPLE }, { budgetMs: 400 });
    await vi.advanceTimersByTimeAsync(250);
    await expect(answered).resolves.toMatchObject({ current_stage: 'delivered' });
    // Half of the budget, then the retry within the rest.
    expect(recovered.ended).toEqual([200, 250]);
    const started = performance.now();
    const hanging = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(hanging.fetcher).track({ number: SAMPLE }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    expect(hanging.fetcher).toHaveBeenCalledTimes(2);
    expect(hanging.ended.map((at) => at - started)).toEqual([60, 120]);
  });

  it('routes a number the caller names Fardar Express Domestic’s to the adapter', async () => {
    const fetcher = page('public-sample');
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    await expect(tracker.track({ number: SAMPLE, carrier: 'fardar-express-lk' }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'fardar-express-lk', source: 'fardar-express-lk', result: { current_stage: 'delivered' } });
    expect(fetcher.mock.calls.some(([url]) => String(url) === FARDAR_TRACKING)).toBe(true);
    // Detection does not claim the shape.
    expect(detectCarrierMatch(SAMPLE).carrier).not.toBe('fardar-express-lk');
  });
});

describe('Fardar Express Domestic status vocabulary', () => {
  it('records every status the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as { wording: string; stage?: string }[]) {
      expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
      expect(fardarStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(statusMapAnswer({ carrier: 'fardar-express-lk', providerCode: null, description: 'Delivered' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    expect(statusMapAnswer({ carrier: 'fardar-express-lk', providerCode: null, description: 'Sample Status' })).toEqual({ kind: 'unknown' });
  });
});
