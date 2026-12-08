import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { createTracker } from '../../facade/index.js';
import { adapter, VNLIN_TRACKING, VnlinTracker } from './adapter.js';
import { normalizeVnlinNumber, parseVnlin } from './parser.js';
import { statusMap, vnlinStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The public sample Vnlin's app shows in its store listing. The fixture is its reply, with the
// phone number replaced; the page without results is the one a made-up waybill got.
const SAMPLE = 'CNB25487051';
const UNKNOWN = 'CNB00000001';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const answering = (reply: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => reply());
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const CHALLENGE = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={cType:"managed"};</script></body></html>';

describe('Vnlin HTTP adapter', () => {
  it('posts the waybill to the tracking page, as its form does', async () => {
    const fetcher = answering(() => html(fixture('destroyed')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new VnlinTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' cnb 2548-7051 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'exception' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(VNLIN_TRACKING);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), body: `documentCode=${SAMPLE}`,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: VNLIN_TRACKING, 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'vnlin', step: 'direct', outcome: 'ok' }));
  });

  it('reads the waybill\'s status code and its scans, newest first, on their wall clocks', () => {
    const result = parseVnlin(fixture('destroyed'), SAMPLE);
    expect(result).toMatchObject({
      status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map', last_status_text: 'Destroy Shipments',
      last_update: null, last_update_local: '2024-05-09T15:11:54', expected_delivery: null, destination_country: 'SA',
    });
    expect(result).not.toHaveProperty('summary_only');
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage])).toEqual([
      ['2024-05-09T15:11:54', 'Destroy Shipments', 'riyadh', 'exception'],
      ['2024-01-13T06:01:01', 'Shipment is Out for Delivery', 'Riyadh', 'out_for_delivery'],
      ['2024-01-13T05:55:59', 'Arrive to headquarters warehouse', 'Riyadh', 'in_transit'],
      ['2024-01-13T05:52:48', 'Shipment received by carrier', 'Riyadh', 'accepted'],
      // The first scan's place is a cut "Shipment Information", no place.
      ['2024-01-09T10:08:27', 'Shipment Information Received', undefined, 'registered'],
    ]);
    expect(result.events!.every((event) => event.stage_source === 'carrier_map' && !('time' in event))).toBe(true);
    // Nothing of the receiver, the agent or the phone number is read.
    expect(JSON.stringify(result)).not.toMatch(/\+0{12}|vnlin\.com/);
  });

  it('takes the newest scan\'s status when the summary names no code it knows', () => {
    const page = fixture('destroyed').replace('<p>DS</p>', '<p></p>').replace('<p>Destroy Shipments</p>', '<p>Shipment is Out for Delivery</p>');
    expect(parseVnlin(page, SAMPLE)).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Shipment is Out for Delivery' });
  });

  it('keeps a page without results inconclusive, since the form shows the same page before a search', async () => {
    const answer = carrier(answering(() => html(fixture('no-result')))).track({ number: UNKNOWN });
    await expect(answer).rejects.toMatchObject({ name: 'IndeterminateError', kind: 'indeterminate', reason: 'portal_not_found' });
  });

  it('tells another waybill, a block page, a refusal and a changed page apart', async () => {
    expect(() => parseVnlin(fixture('destroyed'), 'CNB25487052')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseVnlin(CHALLENGE, SAMPLE)).toThrow(expect.objectContaining({ name: 'ChallengeError' }));
    expect(() => parseVnlin('<html><body><p>Moved</p></body></html>', SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseVnlin(fixture('destroyed').replace('Tuesday,Jan 09,2024', 'Someday'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseVnlin(fixture('destroyed').replace('<p>10:08:27</p>', '<p>25:08:27</p>'), SAMPLE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    await expect(carrier(answering(() => html('', 429))).track({ number: SAMPLE })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(carrier(answering(() => html('', 403))).track({ number: SAMPLE })).rejects.toMatchObject({ name: 'ChallengeError' });
    await expect(carrier(answering(() => html(CHALLENGE))).track({ number: SAMPLE })).rejects.toMatchObject({ name: 'ChallengeError' });
    await expect(carrier(answering(() => new Response('', { status: 302, headers: { Location: '/' } }))).track({ number: SAMPLE }))
      .rejects.toMatchObject({ kind: 'transport' });
  });

  it('refuses a number its tracker does not issue without a request', async () => {
    const fetcher = answering(() => html(fixture('destroyed')));
    for (const number of ['', 'CNB', 'VNLIN', 'CNB-1', 'A'.repeat(21)]) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeVnlinNumber('cnb 2548-7051')).toBe(SAMPLE);
  });

  it('tries a read that hangs once more, and ends inside the budget', async () => {
    fakeBudgetClock();
    const recovered = delayedFetcher([{ afterMs: Infinity }, { afterMs: 50, reply: () => html(fixture('destroyed')) }]);
    const answered = carrier(recovered.fetcher).track({ number: SAMPLE }, { budgetMs: 400 });
    await vi.advanceTimersByTimeAsync(250);
    await expect(answered).resolves.toMatchObject({ current_stage: 'exception', last_update_local: '2024-05-09T15:11:54' });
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

  it('routes a waybill the caller names Vnlin\'s to the adapter, and dates its scans on Riyadh\'s clock', async () => {
    const fetcher = answering(() => html(fixture('destroyed')));
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    const answer = await tracker.track({ number: SAMPLE, carrier: 'vnlin' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'vnlin', source: 'vnlin', result: { current_stage: 'exception' } });
    expect(answer.result.events[0]).toMatchObject({ local_time: '2024-05-09T15:11:54', time: '2024-05-09T15:11:54+03:00' });
    expect(fetcher.mock.calls.some(([url]) => String(url) === VNLIN_TRACKING)).toBe(true);
    // Detection does not claim the shape.
    expect(detectCarrierMatch(SAMPLE).carrier).not.toBe('vnlin');
  });
});

describe('Vnlin status vocabulary', () => {
  it('records every status the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as { code?: string; wording: string; stage: string }[]) {
      expect(statusMap.stage(entry.code ?? null, entry.wording), entry.wording).toBe(entry.stage);
      if (!entry.code) expect(vnlinStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(statusMapAnswer({ carrier: 'vnlin', providerCode: 'DS', description: 'Destroy Shipments' })).toEqual({ kind: 'mapped', stage: 'exception' });
    expect(statusMapAnswer({ carrier: 'vnlin', providerCode: null, description: 'Shipment received by carrier' })).toEqual({ kind: 'mapped', stage: 'accepted' });
  });
});
