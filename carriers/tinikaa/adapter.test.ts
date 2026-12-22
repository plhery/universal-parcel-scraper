import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { decodeTurboStream } from '../../core/transport/turboStream.js';
import { adapter, lookupUrl } from './adapter.js';
import { normalizeTinikaaNumber, parseTinikaaStream } from './parser.js';

// The synthetic replies' references, and the one the live not-found reply answers.
const DELIVERED = 'TIN-PD-TEST2345';
const MOVING = 'TIN-PD-TEST6789';
const UNKNOWN = 'TIN-PD-TESTTEST';

const raw = (name: string) => readFileSync(new URL(`./fixtures/${name}.data`, import.meta.url), 'utf8');
const stream = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'text/x-script; charset=utf-8', 'X-Remix-Response': 'yes', ...headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const track = (response: Response, number = DELIVERED) => carrier(vi.fn<typeof fetch>().mockResolvedValue(response)).track({ number });

/** A fixture's stream with one string value replaced, the way the server would write another one. */
const edited = (name: string, from: string, to: string) => raw(name).replace(JSON.stringify(from), JSON.stringify(to));

describe('Tinikaa HTTP adapter', () => {
  it('reads the tracking route’s data for the reference, hyphens put back, and its steps newest first', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(stream(raw('delivered')));
    const result = await carrier(fetcher).track({ number: 'tinpdtest2345' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(lookupUrl(DELIVERED));
    expect(String(url)).toBe('https://tinikaa.com/track/TIN-PD-TEST2345.data');
    expect(init).toMatchObject({ redirect: 'manual' });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: 'Completed',
      last_status_text: 'Completed', last_update: '2026-05-04T11:20:41Z' });
    expect(result.events!.map((event) => [event.time, event.description, event.provider_code, event.stage])).toEqual([
      ['2026-05-04T11:20:41Z', 'Completed', 'Completed', 'delivered'],
      ['2026-05-04T11:15:09Z', 'Delivered', 'Delivered', 'delivered'],
      ['2026-05-04T09:02:11Z', 'On the way', 'InTransit', 'in_transit'],
      ['2026-05-04T08:49:05Z', 'Picked up', 'PickedUp', 'accepted'],
      ['2026-05-04T08:42:30Z', 'Courier at pickup', 'PickupArrived', 'registered'],
      ['2026-05-04T08:10:15Z', 'Courier assigned', 'CourierAssigned', 'registered'],
      ['2026-05-04T08:03:48Z', 'Finding a courier', 'Dispatching', 'registered'],
      ['2026-05-04T08:03:47Z', 'Payment arranged', 'Paid', 'registered'],
      ['2026-05-04T08:01:02Z', 'Fare quoted', 'Quoted', 'registered'],
      ['2026-05-04T07:58:10Z', 'Request received', 'Draft', 'registered'],
    ]);
    // The notes beside steps, which can name people and telephones, are left out.
    expect(JSON.stringify(result)).not.toMatch(/Test Rider|Test Recipient|0970000000/);
  });

  it('reads instants written as turbo-stream dates', async () => {
    const result = await track(stream(raw('in-transit')), MOVING);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', provider_code: 'InTransit',
      last_status_text: 'On the way', last_update: '2026-05-06T13:47:22Z' });
    expect(result.events!.map((event) => [event.time, event.description])).toEqual([
      ['2026-05-06T13:47:22Z', 'On the way'], ['2026-05-06T13:31:09Z', 'Picked up'],
      ['2026-05-06T12:52:40Z', 'Courier assigned'], ['2026-05-06T12:30:00Z', 'Booking confirmed'],
    ]);
  });

  it('reads the route’s own not-found outcome, and only it, as not found', async () => {
    await expect(track(stream(raw('not-found'), 404), UNKNOWN)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(track(new Response('<html>Not Found</html>', { status: 404 }), UNKNOWN)).rejects.toMatchObject({ kind: 'transport' });
    // The outcome for another reference is not this one's.
    await expect(track(stream(raw('not-found'), 404), 'TIN-PD-TEST2222')).rejects.toMatchObject({ kind: 'schema' });
  });

  it('keeps a busy answer, rate limits, verification pages and malformed replies apart from not found', async () => {
    await expect(track(stream(edited('not-found', 'not-found', 'busy'), 200), UNKNOWN)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(track(new Response('', { status: 429, headers: { 'Retry-After': '60' } }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(track(new Response('<title>Just a moment...</title>', { status: 403 }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(track(new Response('<html>maintenance</html>', { status: 200 }))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(stream('[["SingleFetchRedirect",1],{"_2":3},"redirect","/sign-in"]', 202))).rejects.toMatchObject({ kind: 'transport' });
    await expect(track(stream('[{"_1":2},"root",{}]'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(track(stream(edited('delivered', '2026-05-04T08:49:05.000Z', '2026-05-04 08:49')))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('rejects a delivery under another reference, or an order of several parcels', async () => {
    await expect(track(stream(edited('delivered', DELIVERED, 'TIN-PD-TEST9999')))).rejects.toMatchObject({ kind: 'schema' });
    // Echoed for the reference asked, but the delivery is another's.
    const swapped = '[{"_1":2},"routes/track",{"_3":4},"data",{"_5":6,"_7":8},"reference","TIN-PD-TEST2345","outcome",{"_9":10,"_11":12},'
      + '"state","found","tracking",{"_5":13,"_14":15,"_16":17},"TIN-PD-TEST9999","status","Delivered","steps",[]]';
    await expect(track(stream(swapped))).rejects.toMatchObject({ kind: 'schema' });
    const order = swapped.replace('"TIN-PD-TEST9999"', '"TIN-PD-TEST2345"').replace('"steps",[]]', '"parcels",[18],{"_5":6}]');
    expect(decodeTurboStream(order, 'Tinikaa')).toMatchObject({ 'routes/track': { data: { outcome: { tracking: { parcels: [{ reference: DELIVERED }] } } } } });
    await expect(track(stream(order))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('leaves a status it does not know without a stage, and a dispute without one on purpose', () => {
    const result = parseTinikaaStream(edited('in-transit', 'InTransit', 'OnHold'), MOVING);
    expect(result).toMatchObject({ status: 'unknown', provider_code: 'OnHold' });
    expect(result).not.toHaveProperty('current_stage');
  });

  it('accepts only Pick & Drop references', () => {
    expect(normalizeTinikaaNumber(' tin-pd-test2345 ')).toBe(DELIVERED);
    for (const number of ['TIN-PD-TEST234', 'TIN-PD-TEST2340', 'TIN-PD-TESTOOOO', '17-04821-63905', '']) {
      expect(() => normalizeTinikaaNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});
