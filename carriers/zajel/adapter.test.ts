import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { createTracker } from '../../facade/index.js';
import { adapter, ZAJEL_SCANS, ZAJEL_TRACKING, ZajelTracker, zajelResultsUrl } from './adapter.js';
import { normalizeZajelNumber, parseZajel, readZajelScans } from './parser.js';
import { statusMap, zajelStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import { viewerText } from '../../testing/viewerText.js';

// Public samples: a delivered Emirates ID card and one at the delivery hub. The fixtures are their
// replies, with the sender's, the recipient's and the delivery's details replaced.
const DELIVERED = 'EID102663025Z';
const AT_HUB = 'EIT3000207';
const UNKNOWN = 'EIT0000001';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const empty = () => new Response(null, { status: 204 });
// Answers the tracking service and the booking service by their address.
const routed = (track: () => Response, scans: () => Response) => vi.fn<typeof fetch>().mockImplementation(async (url) =>
  (String(url).startsWith(ZAJEL_SCANS) ? scans() : track()));
const sample = (name: 'delivered' | 'at-hub') => routed(() => json(fixture(`track-${name}`)), () => json(fixture(`events-${name}`)));
const missing = (scans: () => Response) => routed(() => json(fixture('track-missing'), 502), scans);
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const CHALLENGE = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={cType:"managed"};</script></body></html>';

describe('Zajel HTTP adapter', () => {
  it('asks the tracking service, then the booking service, as the results page does', async () => {
    const fetcher = sample('delivered');
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new ZajelTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' eid 102663025z ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      `${ZAJEL_TRACKING}?q=${DELIVERED}&type=awb`, `${ZAJEL_SCANS}?referenceNumber=${DELIVERED}`]);
    for (const [, init] of fetcher.mock.calls) {
      expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal),
        headers: { Referer: zajelResultsUrl(DELIVERED), 'User-Agent': 'SyntheticHost/1.0' } });
    }
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'zajel', step: 'direct', outcome: 'ok' }));
  });

  it('reads the booking service\'s scans, newest first, with their wall clocks and Zajel sites', () => {
    const result = parseZajel(fixture('track-delivered'), readZajelScans(fixture('events-delivered')), DELIVERED);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivered Successfully',
      last_update: null, last_update_local: '2026-06-19T18:01:31', expected_delivery: null, service_name: 'Emirates ID',
    });
    expect(result).not.toHaveProperty('summary_only');
    expect(result.events![0]).toEqual({ local_time: '2026-06-19T18:01:31', description: 'Delivered Successfully', location: 'ZAJEL HQ',
      provider_code: 'delivered', stage: 'delivered', stage_source: 'carrier_map' });
    expect(result.events!.map((event) => [event.local_time, event.provider_code, event.stage])).toEqual([
      ['2026-06-19T18:01:31', 'delivered', 'delivered'],
      ['2026-06-19T18:00:26', 'out_for_delivery', 'out_for_delivery'],
      ['2026-06-19T18:00:04', 'reached_at_hub', 'in_transit'],
      ['2026-06-19T14:54:12', 'out_for_delivery', 'out_for_delivery'],
      ['2026-06-19T14:38:30', 'reached_at_hub', 'in_transit'],
      ['2026-06-18T18:30:45', 'inscan_at_hub', 'in_transit'],
      ['2026-06-18T18:30:44', 'pickup_completed', 'accepted'],
      ['2026-06-18T11:09:45', 'pickup_awaited', 'registered'],
    ]);
    expect(result.events!.at(-1)).toMatchObject({ description: 'Yet to receive', location: 'Zajel GDRFA' });
    // The parties' names, the recipient's town, the weight and who took the parcel are read; what the page blurs is not.
    expect(result).toMatchObject({ sender_name: 'Sample Sender', receiver_name: 'Sample Receiver', signed_by: 'Sample Receiver',
      weight_kg: 1, destination_country: 'AE', receiver_address: 'DUBAI' });
    expect(viewerText(result)).not.toMatch(/Sample Receiver|DUBAI/);
    expect(JSON.stringify(result)).not.toMatch(/Sample (?:Street|Building|note)|971000|example\.com|25\.2/);
  });

  it('keeps the current status the tracking service names', () => {
    expect(parseZajel(fixture('track-at-hub'), readZajelScans(fixture('events-at-hub')), AT_HUB)).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Reached at Zajel Delivery Hub',
      last_update_local: '2026-09-09T11:08:22',
      events: [{ description: 'Reached at Zajel Delivery Hub', location: 'ZAJEL HQ', provider_code: 'inscan_at_hub' }, {}, {}, {}],
    });
    // Nobody has taken a parcel that is still on its way, and a detail of another type is none.
    const odd = JSON.stringify({ ...JSON.parse(fixture('track-at-hub')) as object, proofOfDelivery: { receivedBy: 'Sample Receiver' }, sender: 'x',
      receiver: { name: 5 }, service: { weightKg: '1' }, destination: null });
    const early = parseZajel(odd, null, AT_HUB);
    for (const field of ['signed_by', 'sender_name', 'receiver_name', 'receiver_address', 'weight_kg', 'destination_country']) expect(early).not.toHaveProperty(field);
    // A country alone, or a place whose country has no name in the catalog, gives no town.
    for (const destination of ['UNITED ARAB EMIRATES', 'SAMPLETON, ATLANTIS']) {
      expect(parseZajel(JSON.stringify({ ...JSON.parse(odd) as object, destination }), null, AT_HUB)).not.toHaveProperty('receiver_address');
    }
  });

  it('reads a parcel on its way back from its scan and from the headline', () => {
    const scans = JSON.parse(fixture('events-at-hub')) as { shipmentEvents: Record<string, unknown>[] };
    Object.assign(scans.shipmentEvents[0]!, { type: 'RTO', customerUpdate: 'Return to Origin', statusExternal: 'RTO' });
    expect(readZajelScans(JSON.stringify(scans))[0]).toMatchObject({ provider_code: 'rto', stage: 'exception', return_state: 'under_way' });
    const headline = JSON.stringify({ ...JSON.parse(fixture('track-at-hub')) as object, status: 'rto', statusLabel: 'Return to Origin' });
    expect(parseZajel(headline, readZajelScans(fixture('events-at-hub')), AT_HUB))
      .toMatchObject({ status: 'exception', current_stage: 'exception', return_state: 'under_way' });
  });

  it('falls back to the timeline\'s days when the booking service holds no scans or fails', async () => {
    const days = [
      ['2026-06-19T18:01', 'delivered', 'Delivered Successfully'],
      ['2026-06-19', 'accept', 'Out For Delivery'],
      ['2026-06-19', 'reached_at_hub', 'Reached at Zajel Delivery Hub'],
      ['2026-06-18', 'inscan_at_hub', 'Reached at Zajel Sorting Hub'],
      ['2026-06-18', 'pickup_completed', 'Shipment Received'],
    ];
    const timeline = parseZajel(fixture('track-delivered'), null, DELIVERED);
    expect(timeline.events!.map((event) => [event.local_time, event.provider_code, event.description])).toEqual(days);
    expect(timeline.events![0]).toMatchObject({ location: 'DUBAI, UNITED ARAB EMIRATES', stage: 'delivered' });
    expect(timeline).toMatchObject({ current_stage: 'delivered', last_update_local: '2026-06-19T18:01' });
    for (const scans of [empty, () => json('', 500), () => { throw new TypeError('fetch failed'); }]) {
      const result = await carrier(routed(() => json(fixture('track-delivered')), scans)).track({ number: DELIVERED });
      expect(result.events!.map((event) => event.provider_code)).toEqual(days.map(([, code]) => code));
    }
    // Steps still to come have no day, and are no scans.
    expect(parseZajel(fixture('track-at-hub'), [], AT_HUB).events!.map((event) => event.provider_code))
      .toEqual(['inscan_at_hub', 'pickup_completed']);
  });

  it('reports a number neither service holds as not found, and nothing less sure', async () => {
    await expect(carrier(missing(empty)).track({ number: UNKNOWN })).rejects.toMatchObject({ name: 'NotFoundError', kind: 'not_found' });
    // The booking service holds scans for it, or could not be asked: the tracking service failed.
    await expect(carrier(missing(() => json(fixture('events-at-hub')))).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'transport' });
    await expect(carrier(missing(() => json('', 500))).track({ number: UNKNOWN })).rejects.toMatchObject({ name: 'UpstreamHttpError', status: 500 });
    // Another 502 is an outage.
    await expect(carrier(routed(() => json('{"message":"Bad gateway"}', 502), empty)).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ kind: 'transport' });
  });

  it('tells another shipment, a block page, a refusal and a changed reply apart', async () => {
    expect(() => parseZajel(fixture('track-at-hub'), null, 'EIT3000208')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseZajel(CHALLENGE, null, AT_HUB)).toThrow(expect.objectContaining({ name: 'ChallengeError' }));
    expect(() => parseZajel('{"trackingNumber":"EIT3000207"}', null, AT_HUB)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseZajel(fixture('track-at-hub').replace('09 Sep 2026', 'Someday'), null, AT_HUB)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => readZajelScans('{"shipmentEvents":[{"type":"Out For Delivery","eventTime":"tomorrow"}]}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(readZajelScans('{"shipmentEvents":[{"type":"Out For Delivery","eventTime":"2026-06-19T14:54:12+04:00"}]}')[0])
      .toMatchObject({ time: '2026-06-19T14:54:12+04:00', provider_code: 'out_for_delivery' });
    // A booking service reply that is not what the page reads fails the lookup, not quietly.
    await expect(carrier(routed(() => json(fixture('track-at-hub')), () => json('[1]'))).track({ number: AT_HUB }))
      .rejects.toMatchObject({ kind: 'schema' });
    await expect(carrier(routed(() => json('', 429), empty)).track({ number: AT_HUB })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(carrier(routed(() => json('', 403), empty)).track({ number: AT_HUB })).rejects.toMatchObject({ name: 'ChallengeError' });
    await expect(carrier(routed(() => new Response(CHALLENGE, { headers: { 'Content-Type': 'text/html' } }), empty)).track({ number: AT_HUB }))
      .rejects.toMatchObject({ name: 'ChallengeError' });
    await expect(carrier(routed(() => new Response('', { status: 302, headers: { Location: '/' } }), empty)).track({ number: AT_HUB }))
      .rejects.toMatchObject({ kind: 'transport' });
  });

  it('refuses a number its tracker does not issue without a request', async () => {
    const fetcher = sample('at-hub');
    for (const number of ['', 'EID', 'ZAJEL', 'EID-1', 'A'.repeat(21)]) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeZajelNumber('eit 300-0207')).toBe(AT_HUB);
  });

  it('tries a read that hangs once more, and ends inside the budget', async () => {
    fakeBudgetClock();
    const recovered = delayedFetcher([{ afterMs: Infinity }, { afterMs: 50, reply: () => json(fixture('track-at-hub')) },
      { afterMs: 10, reply: () => json(fixture('events-at-hub')) }]);
    const answered = carrier(recovered.fetcher).track({ number: AT_HUB }, { budgetMs: 400 });
    await vi.advanceTimersByTimeAsync(260);
    await expect(answered).resolves.toMatchObject({ current_stage: 'in_transit', last_update_local: '2026-09-09T11:08:22' });
    // Half of the budget, then the retry within the rest.
    expect(recovered.ended).toEqual([200, 250, 260]);
    const started = performance.now();
    const hanging = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(hanging.fetcher).track({ number: AT_HUB }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    expect(hanging.fetcher).toHaveBeenCalledTimes(2);
    expect(hanging.ended.map((at) => at - started)).toEqual([60, 120]);
  });

  it('routes a number the caller names Zajel\'s to the adapter, and dates its scans on Dubai\'s clock', async () => {
    const fetcher = sample('delivered');
    const tracker = createTracker({ fetcher, providers: [], env: {} });
    const answer = await tracker.track({ number: DELIVERED, carrier: 'zajel' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'zajel', source: 'zajel', result: { current_stage: 'delivered' } });
    expect(answer.result.events[0]).toMatchObject({ local_time: '2026-06-19T18:01:31', time: '2026-06-19T18:01:31+04:00' });
    expect(fetcher.mock.calls.some(([url]) => String(url).startsWith(ZAJEL_TRACKING))).toBe(true);
    // Detection does not claim the shapes.
    for (const number of [DELIVERED, AT_HUB]) expect(detectCarrierMatch(number).carrier).not.toBe('zajel');
  });
});

describe('Zajel status vocabulary', () => {
  it('records every status the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as { code: string; wording: string; stage: string }[]) {
      expect(statusMap.stage(entry.code, entry.wording), entry.code).toBe(entry.stage);
      expect(zajelStage(entry.code, entry.wording), entry.code).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(zajelStage('Inscan At Hub', '')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'zajel', providerCode: 'accept', description: 'Out For Delivery' })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(statusMapAnswer({ carrier: 'zajel', providerCode: 'sample_code', description: 'Sample Status' })).toEqual({ kind: 'unknown' });
  });
});
