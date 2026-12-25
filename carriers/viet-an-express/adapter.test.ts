import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, VietAnTracker, vietAnTrackingUrl } from './adapter.js';
import { normalizeVietAnNumber, parseVietAn } from './parser.js';
import { statusMap, vietAnStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// Public samples from a public rebuild of Viet An's portal: a parcel delivered in Australia and one
// delivered in London. The fixtures are the result blocks of their replies; the not-found block
// is a made-up number's.
const AUSTRALIA = '6177728';
const LONDON = '6165957';
const UNKNOWN = '6000001';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const answering = (reply: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => reply());
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const CHALLENGE = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={cType:"managed"};</script></body></html>';

describe('Viet An Express HTTP adapter', () => {
  it('opens the tracking page for the air waybill', async () => {
    const fetcher = answering(() => html(fixture('delivered-au')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new VietAnTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 617 7728 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://vietanexpress.com/tracking-2?tracking_num=6177728');
    expect(String(url)).toBe(vietAnTrackingUrl(AUSTRALIA));
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'viet-an-express', step: 'direct', outcome: 'ok' }));
  });

  it('merges Viet An\'s rows and the destination courier\'s, newest first, on their wall clocks', () => {
    const result = parseVietAn(fixture('delivered-au'), AUSTRALIA);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Freight delivered',
      last_update: null, last_update_local: '2026-10-29T12:52', expected_delivery: null, destination_country: 'AU', receiver_address: 'WANTIRNA',
    });
    expect(result).not.toHaveProperty('summary_only');
    expect(viewerText(result)).not.toContain('WANTIRNA');
    // A country alone, or a mark where the town stands, names no town.
    for (const to of ['Australia', '- - Australia']) {
      const bare = parseVietAn(fixture('delivered-au').replace('WANTIRNA - Australia', to), AUSTRALIA);
      expect(bare.destination_country).toBe('AU');
      expect(bare).not.toHaveProperty('receiver_address');
    }
    expect(result.events!.map((event) => [event.local_time, event.description, event.location ?? null, event.stage])).toEqual([
      ['2026-10-29T12:52', 'Freight delivered', 'Dandenong', 'delivered'],
      ['2026-10-29T12:52', 'Delivered', 'Wantirna, VIC', 'delivered'],
      ['2026-10-29T09:32', 'On for delivery', 'Dandenong', 'out_for_delivery'],
      ['2026-10-29T09:32', 'Out for delivery', 'Dandenong', 'out_for_delivery'],
      ['2026-10-29T06:19', 'Received into depot', 'Dandenong', 'in_transit'],
      ['2026-10-29T06:19', 'In transit', 'Dandenong', 'in_transit'],
      ['2026-10-28T14:43', 'Sorted to chute', 'Melbourne', 'in_transit'],
      ['2026-10-24T11:13', 'Information submitted to local courier', 'Australia', 'in_transit'],
      ['2026-10-24T08:41', 'Processed in Warehouse', 'Australia', 'in_transit'],
      ['2026-10-23T16:13', 'Processed in Warehouse', 'Australia', 'in_transit'],
      ['2026-10-23T14:25', 'Customs clearance progress', 'Australia', 'customs'],
      ['2026-10-23T09:45', 'Processed in Warehouse', 'Australia', 'in_transit'],
      ['2026-10-22T15:37', 'Manifest submited', 'Australia', 'in_transit'],
      ['2026-10-22T09:38', 'Manifest Update', 'HO CHI MINH - VN', 'in_transit'],
      ['2026-10-22T08:18', 'Departed', 'HO CHI MINH - VN', 'in_transit'],
      ['2026-10-21T18:52', 'Processed at Warehouse', 'HO CHI MINH - VN', 'in_transit'],
      ['2026-10-21T15:23', 'Customs clearance progress', 'HO CHI MINH - VN', 'customs'],
      ['2026-10-21T15:21', 'Customs clearance progress', 'HO CHI MINH - VN', 'customs'],
      ['2026-10-21T11:35', 'Shipment Checked Into Warehouse', 'HO CHI MINH - VN', 'in_transit'],
      ['2026-10-21T09:50', 'Shipment picked up', 'HO CHI MINH - VN', 'accepted'],
    ]);
    expect(result.events!.every((event) => event.stage_source === 'carrier_map' && !('time' in event))).toBe(true);
  });

  it('keeps the courier\'s delivery current when Viet An writes customs paperwork after it', () => {
    const result = parseVietAn(fixture('delivered-uk'), LONDON);
    expect(result).toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered', last_update_local: '2026-10-01T17:10',
      destination_country: 'GB', receiver_address: 'LONDON' });
    expect(result.events!.slice(0, 2)).toEqual([
      { local_time: '2026-10-01T17:10', description: 'Customs status updated', location: 'London, UK', stage: 'customs', stage_source: 'carrier_map' },
      { local_time: '2026-10-01T14:53', description: 'Delivered', stage: 'delivered', stage_source: 'carrier_map' },
    ]);
    // Without the courier's rows, Viet An's newest row is current.
    const own = fixture('delivered-uk').replace(/<div id="divCustom_6165957"[\s\S]*?<\/table>\s*<\/div>/, '');
    expect(parseVietAn(own, LONDON)).toMatchObject({ current_stage: 'customs', last_status_text: 'Customs status updated' });
    // A status the summary sets wins.
    const named = fixture('delivered-uk').replace(/(id="spanStatus_6165957">)\s*Updating/, '$1Delivered');
    expect(parseVietAn(named, LONDON)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered' });
  });

  it('reports the block marked not found for the requested number as not found', async () => {
    await expect(carrier(answering(() => html(fixture('not-found')))).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ name: 'NotFoundError', kind: 'not_found' });
    // The block repeats the number; another number's is inconclusive.
    expect(() => parseVietAn(fixture('not-found'), '6000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('tells another air waybill, a block page, a refusal and a changed page apart', async () => {
    expect(() => parseVietAn(fixture('delivered-au'), '6177729')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseVietAn(CHALLENGE, AUSTRALIA)).toThrow(expect.objectContaining({ name: 'ChallengeError' }));
    expect(() => parseVietAn('<html><body><p>Moved</p></body></html>', AUSTRALIA)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseVietAn(fixture('delivered-au').replace('data-trk-status="found"', 'data-trk-status="pending"'), AUSTRALIA))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseVietAn(fixture('delivered-au').replace('<td>11:13</td>', '<td>later</td>'), AUSTRALIA))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseVietAn(fixture('delivered-au').replace('<td colspan="3">2026-10-29</td>', '<td colspan="3">someday</td>'), AUSTRALIA))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    await expect(carrier(answering(() => html('', 429))).track({ number: AUSTRALIA })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(carrier(answering(() => html('', 403))).track({ number: AUSTRALIA })).rejects.toMatchObject({ name: 'ChallengeError' });
    await expect(carrier(answering(() => html(CHALLENGE))).track({ number: AUSTRALIA })).rejects.toMatchObject({ name: 'ChallengeError' });
    await expect(carrier(answering(() => new Response('', { status: 301, headers: { Location: '/' } }))).track({ number: AUSTRALIA }))
      .rejects.toMatchObject({ kind: 'transport' });
  });

  it('refuses a number its tracker does not issue without a request', async () => {
    const fetcher = answering(() => html(fixture('delivered-au')));
    for (const number of ['', '12345', 'VA6177728', '1'.repeat(11)]) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeVietAnNumber('617-7728')).toBe(AUSTRALIA);
  });

  it('tries a read that hangs once more, and ends inside the budget', async () => {
    fakeBudgetClock();
    const recovered = delayedFetcher([{ afterMs: Infinity }, { afterMs: 50, reply: () => html(fixture('delivered-au')) }]);
    const answered = carrier(recovered.fetcher).track({ number: AUSTRALIA }, { budgetMs: 400 });
    await vi.advanceTimersByTimeAsync(250);
    await expect(answered).resolves.toMatchObject({ current_stage: 'delivered', last_update_local: '2026-10-29T12:52' });
    // Half of the budget, then the retry within the rest.
    expect(recovered.ended).toEqual([200, 250]);
    const started = performance.now();
    const hanging = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(hanging.fetcher).track({ number: AUSTRALIA }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    expect(hanging.fetcher).toHaveBeenCalledTimes(2);
    expect(hanging.ended.map((at) => at - started)).toEqual([60, 120]);
  });

  it('routes an air waybill the caller names Viet An\'s to the adapter, and dates its rows by their places', async () => {
    const fetcher = answering(() => html(fixture('delivered-au')));
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    const answer = await tracker.track({ number: AUSTRALIA, carrier: 'viet-an-express' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'viet-an-express', source: 'viet-an-express', result: { current_stage: 'delivered' } });
    const departed = answer.result.events.find((event) => event.description === 'Departed');
    expect(departed).toMatchObject({ local_time: '2026-10-22T08:18', time: '2026-10-22T08:18:00+07:00' });
    expect(answer.result.events[0]).toMatchObject({ local_time: '2026-10-29T12:52', time: '2026-10-29T12:52:00+11:00' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(vietAnTrackingUrl(AUSTRALIA));
    // Detection does not claim the shape.
    expect(detectCarrierMatch(AUSTRALIA).carrier).not.toBe('viet-an-express');
  });
});

describe('Viet An Express status vocabulary', () => {
  it('records every activity the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as { wording: string; stage: string }[]) {
      expect(statusMap.stage(null, entry.wording), entry.wording).toBe(entry.stage);
      expect(vietAnStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(statusMapAnswer({ carrier: 'viet-an-express', providerCode: null, description: 'On for delivery' }))
      .toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
  });
});
