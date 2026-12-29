import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { CARRIERS } from '../../core/catalog/index.js';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { UpstreamNetworkError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter, WALMART_API, WalmartTracker } from './adapter.js';
import { walmartRequestNumber } from './number.js';
import { parseWalmart } from './parser.js';
import { walmartStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// Made-up numbers.
const DELIVERED = '55500000000000000017';
const IN_TRANSIT = '55500000000000000024';
const RETURNED = '55500000000000000031';

type Row = Record<string, unknown>;
type Reply = Row & { trackingDetailList: { date: string; dateEventList: Row[] }[] };
const reply = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const changed = (name: string, edit: (payload: Reply) => void) => {
  const payload = reply(name);
  edit(payload);
  return payload;
};
/** The delivered parcel as it stood before its newest scans. */
const before = (newest: number, edit: (payload: Reply) => void = () => {}) => changed('delivered', (payload) => {
  payload.trackingDetailList[0]!.dateEventList.splice(0, newest);
  Object.assign(payload, { delivered: false, statusMessage: 'On its way' });
  edit(payload);
});
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { ...init, headers: { 'Content-Type': 'application/json' } });
const answering = (answer: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => answer());
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const unknown = () => json(reply('unknown'), { status: 520 });
const ROBOT = '<!DOCTYPE html><html><head><title>Robot or human?</title></head><body><div id="px-captcha"></div></body></html>';

describe('Walmart HTTP adapter', () => {
  it('asks for the one number, through the supplied transport', async () => {
    const fetcher = answering(() => json(reply('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new WalmartTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' 5550000 0000000 000017 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${WALMART_API}?trackingId=${DELIVERED}&language=en`);
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: { Accept: 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'walmart', step: 'direct', outcome: 'ok' }));
  });

  it('reads a parcel flown to another state and delivered there', () => {
    const result = parseWalmart(reply('delivered'), DELIVERED);
    expect(result).toEqual(expect.objectContaining({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivered',
      last_update: '2026-11-05T17:42:00-08:00', last_update_local: '2026-11-05T17:42:00', delivered_at: '2026-11-05T17:42:00-08:00', expected_delivery: null,
      sender_name: 'Sample Outfitters', receiver_address: 'WA 98499', destination_country: 'US',
    }));
    expect(result.events!.map(({ description, stage, location }) => [description, stage, location])).toEqual([
      ['Delivered', 'delivered', undefined], ['Arrived at customer location', 'out_for_delivery', undefined],
      ['Out for Delivery', 'out_for_delivery', undefined], ['Package Arrived at Local Walmart Facility', 'in_transit', undefined],
      ['Cargo Dropped Off at Store', 'in_transit', 'LAKEWOOD, WA, US'], ['Cargo Recovered', 'in_transit', 'SEATTLE, WA, US'],
      ['Flight Landed', 'in_transit', 'SEATTLE, WA, US'], ['Flight Departed', 'in_transit', 'CHICAGO, IL, US'],
      ['Arrived at Sort Facility', 'in_transit', 'CHICAGO, IL, US'], ['Cargo Picked Up From FC', 'accepted', 'JOLIET, IL, US'],
      ['Package Shipped', 'accepted', 'Joliet, IL, US']]);
  });

  it('leaves out the driver and the doorstep, which the page does not show', () => {
    const written = JSON.stringify(parseWalmart(reply('delivered'), DELIVERED));
    for (const hidden of ['Sample Driver', '5550100123', '47', '-122']) expect(written).not.toContain(hidden);
  });

  it('reads the round on the clock of the state the parcel goes to, and leaves the other scans their wall clock', () => {
    const { events } = parseWalmart(reply('delivered'), DELIVERED);
    expect(events!.slice(0, 5).map(({ time, local_time, time_zone, time_zone_basis }) => [time, local_time, time_zone, time_zone_basis])).toEqual([
      ['2026-11-05T17:42:00-08:00', '2026-11-05T17:42:00', 'America/Los_Angeles', 'destination'],
      ['2026-11-05T17:39:00-08:00', '2026-11-05T17:39:00', 'America/Los_Angeles', 'destination'],
      ['2026-11-05T15:16:00-08:00', '2026-11-05T15:16:00', 'America/Los_Angeles', 'destination'],
      ['2026-11-05T09:27:00-08:00', '2026-11-05T09:27:00', 'America/Los_Angeles', 'destination'],
      [undefined, '2026-11-05T08:51:00', undefined, undefined]]);
    // Nothing names a clock without the state.
    const lost = parseWalmart(changed('delivered', (payload) => { delete payload.destState; }), DELIVERED);
    expect(lost).toMatchObject({ current_stage: 'delivered', last_update: null, last_update_local: '2026-11-05T17:42:00', receiver_address: '98499' });
    expect(lost).not.toHaveProperty('delivered_at');
    expect(lost).not.toHaveProperty('destination_country');
    // A scan with a day alone keeps it.
    const bare = parseWalmart(changed('delivered', (payload) => { delete payload.trackingDetailList[0]!.dateEventList[0]!.eventTime; }), DELIVERED);
    expect(bare.events![0]).toMatchObject({ local_time: '2026-11-05' });
    expect(bare.events![0]).not.toHaveProperty('time');
  });

  it('gives the current estimate and a required signature while the parcel is on its way', () => {
    const result = parseWalmart(reply('in-transit'), IN_TRANSIT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Shipment loaded at Walmart Facility',
      last_update: null, last_update_local: '2026-11-10T08:14:00', expected_delivery: '2026-11-11', signature_required: true, sender_name: 'Walmart.com' });
    expect(parseWalmart(before(1), DELIVERED)).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-11-05' });
    const estimates = (edit: (payload: Reply) => void) => parseWalmart(before(1, edit), DELIVERED).expected_delivery;
    expect(estimates((payload) => { payload.deliveryDate = ''; payload.estDeliveryDate = '11-06-2026'; })).toBe('2026-11-06');
    // An attempt spends the day it was planned for.
    expect(estimates((payload) => {
      Object.assign(payload.trackingDetailList[0]!.dateEventList[0]!, { statusCode: '999', message: 'Delivery attempt failed' });
    })).toBeNull();
    expect(parseWalmart(changed('delivered', (payload) => { payload.sodRequired = true; }), DELIVERED)).not.toHaveProperty('signature_required');
  });

  it('reads a parcel sent back by its headline, with its scans and without', () => {
    expect(parseWalmart(reply('returned'), RETURNED)).toEqual({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map',
      last_status_text: 'Returned', last_update: null, expected_delivery: null, sender_name: 'Walmart.com', summary_only: true, events: [] });
    for (const edit of [{ statusMessage: 'Returned' }, { returned: true }]) {
      expect(parseWalmart(before(1, (payload) => { Object.assign(payload, edit); }), DELIVERED)).toMatchObject({ current_stage: 'returned', expected_delivery: null });
    }
  });

  it('reads a canceled parcel by its headline, with its scans and without', () => {
    expect(parseWalmart(changed('returned', (payload) => { payload.statusMessage = 'Canceled'; }), RETURNED))
      .toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Canceled', summary_only: true, events: [] });
    expect(parseWalmart(before(1, (payload) => { payload.statusMessage = 'Canceled'; }), DELIVERED))
      .toMatchObject({ status: 'exception', current_stage: 'exception', expected_delivery: null });
    // Any other headline leaves the stage to the scans.
    expect(parseWalmart(before(1, (payload) => { payload.statusMessage = 'Delayed'; }), DELIVERED)).toMatchObject({ current_stage: 'out_for_delivery' });
  });

  it('refuses a changed reply, another parcel\'s, and one that lists a parcel without a scan', () => {
    const kind = (payload: unknown, number = DELIVERED) => { try { parseWalmart(payload, number); return 'read'; } catch (error) { return (error as { kind: string }).kind; } };
    expect(kind(reply('delivered'), IN_TRANSIT)).toBe('indeterminate');
    expect(() => parseWalmart(changed('returned', (payload) => { payload.statusMessage = 'Order placed'; }), RETURNED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
    for (const broken of [null, [], {}, { trackingNumber: 7 }]) expect(kind(broken)).toBe('schema');
    const scan = (edit: Row) => (payload: Reply) => { Object.assign(payload.trackingDetailList[0]!.dateEventList[0]!, edit); };
    const edits: ((payload: Reply) => void)[] = [
      (payload) => { (payload as Row).trackingDetailList = {}; }, (payload) => { (payload.trackingDetailList as unknown[])[0] = 'day'; },
      (payload) => { (payload.trackingDetailList[0]!.dateEventList as unknown[])[0] = 'scan'; },
      scan({ eventDate: 'soon' }), scan({ eventDate: '' }), scan({ eventTime: 'soon' }), scan({ eventTime: 1742 }), scan({ message: '', status: '' }),
      (payload) => { payload.trackingDetailList[0]!.dateEventList = Array.from({ length: 301 }, () => ({})); },
    ];
    for (const edit of edits) expect(kind(changed('delivered', edit)), String(edit)).toBe('schema');
  });

  it('leaves the answer for a number it does not hold open, since a fault gets the same', async () => {
    const lookup = (answer: () => Response) => carrier(answering(answer)).track({ number: DELIVERED });
    await expect(lookup(unknown)).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(() => json({ message: 'Too many requests' }, { status: 429 }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(lookup(() => new Response('<html><body>Maintenance</body></html>'))).rejects.toThrow('invalid tracking response');
    await expect(lookup(() => new Response(null, { status: 302, headers: { Location: 'https://www.walmart.com/' } }))).rejects.toMatchObject({ kind: 'transport' });
  });

  it('tells the robot check from an answer', async () => {
    const checks: (() => Response)[] = [() => new Response(ROBOT, { headers: { 'Content-Type': 'text/html' } }), () => new Response(ROBOT, { status: 412 }),
      () => json({}, { status: 403 }), () => new Response(null, { status: 307, headers: { Location: '/blocked?url=L3RyYWNraW5n' } })];
    for (const check of checks) await expect(carrier(answering(check)).track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('asks again once when Walmart cannot be reached', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new UpstreamNetworkError('Walmart', new TypeError('fetch failed')))
      .mockImplementation(async () => json(reply('in-transit')));
    await expect(carrier(fetcher).track({ number: IN_TRANSIT })).resolves.toMatchObject({ current_stage: 'in_transit' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('recognizes a number by its reply alone, and not by a fault', async () => {
    await expect(carrier(answering(() => json(reply('delivered')))).recognize!(DELIVERED)).resolves.toMatchObject({ known: true });
    await expect(carrier(answering(unknown)).recognize!(DELIVERED)).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('answers a number through the tracker', async () => {
    const answer = await createTracker({ fetcher: answering(() => json(reply('delivered'))), providers: [], env: {} })
      .track({ number: DELIVERED, carrier: 'walmart' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'walmart', source: 'walmart', result: { current_stage: 'delivered' } });
  });
});

describe('Walmart numbers and links', () => {
  it('takes 555 and seventeen digits', () => {
    expect(walmartRequestNumber(' 55500 00000 00000 00017 ')).toBe(DELIVERED);
    for (const number of [DELIVERED.slice(1), `${DELIVERED}0`, `556${DELIVERED.slice(3)}`, '']) {
      expect(() => walmartRequestNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('is offered and asked for its own numbers, without claiming them', () => {
    expect(detectCarrierMatch(DELIVERED)).toMatchObject({ carrier: 'unknown', candidates: expect.arrayContaining(['walmart']) });
    expect(recognitionCandidates(DELIVERED).map((candidate) => candidate.carrier)).toEqual(['walmart']);
    expect(detectCarrierMatch(`556${DELIVERED.slice(3)}`).candidates).not.toContain('walmart');
  });

  it('opens the page on the number, and reads it back from Walmart\'s links', () => {
    expect(CARRIERS.walmart.trackingUrl!(DELIVERED)).toBe(`https://www.walmart.com/tracking?tracking_id=${DELIVERED}`);
    expect(parseTrackingInput(`https://www.walmart.com/tracking?tracking_id=${DELIVERED}&order_id=1`))
      .toMatchObject({ carrier: 'walmart', source: 'link', trackingNumber: DELIVERED });
    // Walmart links the parcels of other carriers the same way.
    expect(parseTrackingInput('https://www.walmart.com/tracking?tracking_id=1Z999AA10123456784')).toMatchObject({ carrier: 'ups', trackingNumber: '1Z999AA10123456784' });
  });
});

describe('Walmart status map', () => {
  it('stages every recorded code and wording as the map does', () => {
    for (const { code, wording, stage } of statuses.entries as { code?: string; wording: string; stage: string }[]) {
      expect(statusMapAnswer({ carrier: 'walmart', providerCode: code ?? null, description: wording }), wording).toMatchObject({ kind: 'mapped', stage });
    }
  });

  it('reads a code not seen before by its words', () => {
    expect(walmartStage('499', 'Out for Delivery')).toMatchObject({ stage: 'out_for_delivery', source: expect.not.stringMatching('carrier_map') });
    expect(walmartStage('999', 'Xyzzy')).toBeNull();
  });
});
