import { describe, expect, it, vi } from 'vitest';
import { normalizeCarrierInputs } from '../../core/catalog/inputs.js';
import { validateBudbeeTrackingUrl } from '../../core/catalog/urls.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER, type StepRecord } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter } from './adapter.js';
import { budbeeReplyShape } from './parser.js';
import { receivedFrom, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const number = '9900000000017';
const code = 'synthetic-link-code';
const locker = `https://track.budbee.com/sv/${number}?authCode=${code}`;
const door = `https://tracking.budbee.com/${number}?auth=${code}`;
const PRIVATE = ['PRIVATE', code, 'person@example.test', '+46700000000', '4711', 'Robin', 'Testgatan', '000 17'];

// Made up in the layout the tracker's script reads.
const envelope = (payload: unknown) => ({ status: 'COMPLETED', payload, errorCode: null, errorMsg: null });
const meta = (type: string) => envelope({ type, country: 'SE', brand: 'BUDBEE', defaultLocale: 'sv_SE', system: 'INSTABOX' });
const consumer = { name: 'Robin van Example', phoneNumber: '+46700000000', email: 'person@example.test' };
const home = { street: 'Testgatan 1', postalCode: '000 17', city: 'Example City', countryCode: 'SE', doorCode: '4711' };
const box = (changes: Record<string, unknown> = {}) => ({
  authorized: true, createdAt: '2031-04-16T10:00:00.000Z', timeZone: 'Europe/Stockholm', token: number, status: 'Delivered', pickedUpFromMerchant: true,
  recall: { recalled: false, reason: null }, consignment: { type: 'DELIVERY', cancellation: null, stop: null },
  lockerAddress: { name: 'Example Shop', street: 'Example Square 2', city: 'Example City', postalCode: '00001', countryCode: 'SE', directions: 'By the door' },
  lockerAttributes: { entryAccessCode: '4711' }, identificationAtLocker: { type: 'PRIVATE' }, latestPickupDate: '2031-04-21T21:59:00Z', eta: null,
  merchant: { name: 'Example Merchant', supportEmail: 'PRIVATE' }, consumer, consumerAddress: home, deliveredAt: null, ...changes,
});
// What Budbee answers under the ID alone, in the layout of its replies to public parcel IDs.
const HIDDEN = '*****';
const masked = (changes: Record<string, unknown> = {}) => box({
  authorized: false, consumer: { name: HIDDEN, phoneNumber: HIDDEN, email: HIDDEN },
  consumerAddress: { street: HIDDEN, street2: HIDDEN, postalCode: HIDDEN, city: HIDDEN, countryCode: 'SE' }, ...changes,
});
const history = [
  { state: 'COMPLETED', city: null, countryCode: null, timestamp: '2031-04-16T10:00:00.000Z', message: 'Vi har fått information om en kommande leverans' },
  { state: 'COMPLETED', city: 'Example City', countryCode: 'SE', timestamp: '2031-04-17T18:00:00.000Z', message: 'Vi har tagit emot ditt paket' },
  { state: 'COMPLETED', city: 'Example City', countryCode: 'SE', timestamp: '2031-04-18T10:00:00.000Z', message: 'Ditt paket är framme i skåpet' },
];
const order = (changes: Record<string, unknown> = {}) => ({
  authorized: true, orderToken: number, createdAt: '2031-04-16T10:00:00.000Z', status: { state: 'OnRouteDelivery', date: '2031-04-18T15:00:00.000Z' },
  consignment: { type: 'DELIVERY', start: '2031-04-18T15:00:00.000Z', stop: '2031-04-18T20:00:00.000Z', cancellation: null },
  merchant: { name: 'Example Merchant' }, consumer, address: home, deliveryPinCode: '4711', identification: { needsVerification: false, id: 'PRIVATE' },
  events: [
    { date: '2031-04-18T09:00:00.000Z', sender: 'Budbee', message: '**Hello!** We come today, van and all. ![map](https://example.test/PRIVATE.png)', icon: 'PRIVATE' },
    ...['Hej Robin!', 'Robins paket', 'We come to Testgatan', 'Postcode 000 17', 'Code: 4711', 'Mail person@example.test', 'Call 070-000 00 00']
      .map((message, minute) => ({ date: `2031-04-18T08:0${minute}:00.000Z`, sender: 'Budbee', message })),
  ], ...changes,
});

/** A fetch that answers each route it knows, and the environment of an adapter on it. */
function tracker(replies: Record<string, unknown>) {
  const steps: StepRecord[] = [];
  const fetcher = vi.fn<typeof fetch>(async input => {
    await Promise.resolve();
    const reply = replies[String(input).replace('https://tracking.budbee.com/api', '')];
    if (reply === undefined) throw new Error('Unexpected request');
    return typeof reply === 'function' ? (reply as () => Response)() : Response.json(reply);
  });
  const carrier = adapter({ fetcher, env: {}, trawl: null, browserExecutablePath: null, recorder: { ...NOOP_RECORDER, step: step => { steps.push(step); } } });
  return { fetcher, steps, track: (trackingUrl?: string, context = {}) => carrier.track({ number, trackingUrl }, context) };
}
const META = `/v3/orders/${number}/meta`;
const BOX = `/box/${number}`;
const CHECKPOINTS = `${BOX}/checkpoints`;
const ORDER = `/v3/orders/${number}`;
const lockerReplies = (changes: Record<string, unknown> = {}) => ({ [META]: meta('BOX'), [BOX]: box(changes), [CHECKPOINTS]: { history } });
const failure = (promise: Promise<unknown>) => promise.then(() => { throw new Error('Expected a failure'); }, (error: unknown) => error);

describe('Budbee tracking links', () => {
  it('keeps a link to one parcel on either tracker with its code alone', () => {
    expect(validateBudbeeTrackingUrl(`${locker}&utm_source=sms&lang=sv#top`, number)).toBe(locker);
    expect(validateBudbeeTrackingUrl(door, number)).toBe(door);
    // The code is kept as it is written: it goes into a request header.
    expect(new URL(validateBudbeeTrackingUrl(door.replace(code, 'a.b%2Bc%2Fd%3D%3D'), number)).searchParams.get('auth')).toBe('a.b+c/d==');
    expect(normalizeCarrierInputs('budbee', number, locker, '')).toEqual({ trackingUrl: locker, postcode: null, phoneDigits: null, houseNumber: null });
    expect(normalizeCarrierInputs('budbee', number, '', '')).toMatchObject({ trackingUrl: null });
    for (const invalid of [locker.replace('https:', 'http:'), locker.replace('track.budbee.com', 'example.test'), locker.replace('track.', 'user@track.'),
      `${locker}&auth=${code}`, locker.replace(number, `${number}0`), locker.replace(`/${number}`, `/${number}/code`), locker.replace(code, 'a b c d'),
      'https://bdb.ee/abcdef', 'not a link']) {
      expect(() => validateBudbeeTrackingUrl(invalid, number), invalid).toThrow(TypeError);
    }
  });

  it('names the parcel from a pasted link, with or without a code', () => {
    expect(parseTrackingInput(`Track it: ${locker}`)).toMatchObject({ trackingNumber: number, carrier: 'budbee', trackingUrl: locker });
    expect(parseTrackingInput(door)).toMatchObject({ trackingNumber: number, carrier: 'budbee', trackingUrl: door });
    for (const bare of [`https://track.budbee.com/sv/${number}/verify`, `https://track.budbee.com/?verifyTrackingId=${number}`, `https://tracking.budbee.com/?verifyTrackingId=${number}`]) {
      const match = parseTrackingInput(bare);
      expect(match, bare).toMatchObject({ trackingNumber: number, carrier: 'budbee' });
      expect(match.trackingUrl, bare).toBeUndefined();
    }
    // A shop's link names the parcel alone: it is taken, and opens nothing.
    const shop = `https://track.budbee.com/${number}`;
    expect(normalizeCarrierInputs('budbee', number, parseTrackingInput(shop).trackingUrl!, '')).toMatchObject({ trackingUrl: shop });
  });
});

describe('Budbee', () => {
  it('reads a locker parcel with its history, through the link’s code', async () => {
    const { fetcher, track } = tracker(lockerReplies());
    const result = await track(locker);
    expect(result).toMatchObject({
      current_stage: 'ready_for_pickup', status: 'out_for_delivery', last_status_text: 'Ditt paket är framme i skåpet', last_update: '2031-04-18T10:00:00Z',
      pickup_point: 'Example Shop\nExample Square 2\n00001 Example City', pickup_deadline: '2031-04-21T21:59:00Z', sender_name: 'Example Merchant', destination_country: 'SE',
      events: [{ stage: 'ready_for_pickup', location: 'Example City, SE' }, { stage: 'in_transit' }, { stage: 'registered' }],
    });
    for (const field of ['summary_only', 'delivered_at', 'receiver_name', 'receiver_address']) expect(result).not.toHaveProperty(field);
    for (const kept of PRIVATE) expect(JSON.stringify(result)).not.toContain(kept);
    // The first request names the kind of order and carries no code.
    const headers = fetcher.mock.calls.map(([, init]) => new Headers(init?.headers));
    expect(fetcher.mock.calls.map(([url]) => String(url).replace('https://tracking.budbee.com/api', ''))).toEqual([META, BOX, CHECKPOINTS]);
    expect(headers.map(sent => sent.get('Authorization'))).toEqual([null, code, code]);
    expect(headers.map(sent => sent.get('App-Locale'))).toEqual([null, 'sv_SE', 'sv_SE']);
  });

  it('keeps a locker parcel’s state when its history cannot be read, and records only the shape of it', async () => {
    const collected = lockerReplies({ status: 'PickedUp', deliveredAt: '2031-04-19T12:00:00.000Z', latestPickupDate: '2031-04-21T21:59:00Z' });
    for (const [reply, outcome] of [
      [{ checkpoints: [{ message: 'PRIVATE' }] }, 'schema'], [{ history: [{ text: 'PRIVATE', at: 1 }] }, 'schema'],
      [() => new Response(null, { status: 401 }), 'indeterminate'], [() => new Response('gateway', { status: 502 }), 'indeterminate'],
    ] as const) {
      const { steps, track } = tracker({ ...collected, [CHECKPOINTS]: reply });
      const result = await track(locker);
      expect(result).toMatchObject({ current_stage: 'delivered', last_update: '2031-04-19T12:00:00Z', provider_code: 'BOX/PickedUp', summary_only: true, events: [] });
      for (const field of ['pickup_deadline', 'delivered_at']) expect(result).not.toHaveProperty(field);
      expect(steps.map(step => [step.step, step.outcome])).toEqual([['direct', outcome], ['summary', 'ok']]);
      for (const kept of PRIVATE) expect(String(steps[0]!.error)).not.toContain(kept);
    }
    const { steps, track } = tracker({ ...collected, [CHECKPOINTS]: { history: [{ text: 'PRIVATE', at: 1 }] } });
    await track(locker);
    expect(String(steps[0]!.error)).toContain('{history: 1 rows of {text, at}}');
  });

  it('gives a locker order the state its tracker means', async () => {
    const stage = async (changes: Record<string, unknown>) => {
      const { track } = tracker({ ...lockerReplies(changes), [CHECKPOINTS]: { history: [] } });
      return await track(locker);
    };
    expect(await stage({ status: 'NotStarted', pickedUpFromMerchant: false, eta: '2031-04-18T12:00:00Z' })).toMatchObject({ current_stage: 'registered', expected_delivery: '2031-04-18T12:00:00Z' });
    expect(await stage({ status: 'NotStarted' })).toMatchObject({ current_stage: 'accepted', last_status_text: 'Picked up from the merchant' });
    expect(await stage({ status: 'Delivered' })).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Ready to be picked up' });
    expect(await stage({ status: 'ReturnedToTerminal', recall: { recalled: true } })).toMatchObject({ current_stage: 'in_transit', return_state: 'under_way' });
    expect(await stage({ status: 'ReturnedToMerchant' })).toMatchObject({ current_stage: 'returned' });
    // The recipient's own return ends at the shop, which is not its sender.
    const sentBack = await stage({ status: 'ReturnedToMerchant', consignment: { type: 'RETURN' } });
    expect(sentBack).toMatchObject({ current_stage: 'delivered' });
    for (const field of ['sender_name', 'pickup_point', 'destination_country']) expect(sentBack).not.toHaveProperty(field);
    // The tracker words no waiting or collected parcel for a return.
    for (const status of ['Delivered', 'PickedUp']) expect(await stage({ status, consignment: { type: 'RETURN' } })).not.toHaveProperty('current_stage');
    const unknown = await stage({ status: 'SomethingNew' });
    expect(unknown).toMatchObject({ status: 'unknown', last_status_text: 'Something new' });
    expect(unknown).not.toHaveProperty('current_stage');
  });

  it('dates a parcel taken from the locker by its history, which names no recipient', async () => {
    const rows = [...history, { state: 'COMPLETED', city: 'Example City', countryCode: 'SE', timestamp: '2031-04-19T12:00:00.000Z', message: 'Ditt paket har hämtats upp' },
      { state: 'COMPLETED', city: 'Example City', countryCode: 'SE', timestamp: '2031-04-19T12:01:00.000Z', message: 'Hämtat av Robin' }];
    const result = await tracker({ ...lockerReplies({ status: 'PickedUp', deliveredAt: '2031-04-18T10:00:00.000Z' }), [CHECKPOINTS]: { history: rows } }).track(locker);
    expect(result).toMatchObject({ current_stage: 'delivered', delivered_at: '2031-04-19T12:00:00Z', last_status_text: 'Ditt paket har hämtats upp' });
    expect(result.events).toHaveLength(4);
  });

  it('reads a failed step and a delivery to the locker for what they are', async () => {
    const rows = [...history.slice(0, 1), { state: 'FAILED', city: 'Example City', countryCode: 'SE', timestamp: '2031-04-17T18:00:00Z', message: 'Something went wrong' },
      { state: 'COMPLETED', city: 'Example City', countryCode: 'SE', timestamp: '2031-04-18T10:00:00Z', message: 'Your package has been delivered' }];
    const result = await tracker({ ...lockerReplies(), [CHECKPOINTS]: { history: rows } }).track(locker);
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', events: [{ description: 'Your package has been delivered' }, { stage: 'exception' }, { stage: 'registered' }] });
    expect(result.events![0]).not.toHaveProperty('stage');
  });

  it('reads a door delivery’s state, window and messages, with or without the inner object', async () => {
    for (const payload of [order(), { conspectus: order() }]) {
      const { fetcher, track } = tracker({ [META]: meta('DELIVERY'), [ORDER]: envelope(payload) });
      const result = await track(door);
      expect(result).toMatchObject({
        current_stage: 'out_for_delivery', last_status_text: 'On route delivery', last_update: '2031-04-18T15:00:00Z', expected_delivery: '2031-04-18T20:00:00Z',
        expected_delivery_from: '2031-04-18T15:00:00Z', destination_country: 'SE', history_truncated: true,
        events: [{ provider_code: 'DELIVERY/OnRouteDelivery', stage: 'out_for_delivery' }, { time: '2031-04-18T09:00:00Z', description: 'Hello! We come today, van and all.' }],
      });
      expect(result.events).toHaveLength(2);
      expect(result.events![1]).not.toHaveProperty('stage');
      for (const field of ['receiver_name', 'receiver_address']) expect(result).not.toHaveProperty(field);
      for (const kept of PRIVATE) expect(JSON.stringify(result)).not.toContain(kept);
      expect(fetcher).toHaveBeenCalledTimes(2);
    }
    const delivered = await tracker({ [META]: meta('DELIVERY'), [ORDER]: envelope(order({ status: { state: 'Delivered', date: '2031-04-18T17:00:00Z' }, events: null })) }).track(door);
    expect(delivered).toMatchObject({ current_stage: 'delivered', delivered_at: '2031-04-18T17:00:00Z', events: [{ stage: 'delivered' }] });
    expect(delivered).not.toHaveProperty('expected_delivery');
  });

  it('keeps a hidden door delivery’s messages in known words, and dates the parcel’s receipt by its own', async () => {
    const say = (date: string, message: string, sender = 'Budbee') => ({ date, sender, message, icon: 'PRIVATE' });
    const receipt = say('2031-04-17T16:45:10.000Z', 'Vi har mottagit ditt paket från **Example Merchant**');
    const others = [say('2031-04-16T10:00:05.000Z', 'Vi har fått information om en kommande leverans', 'Example Merchant'),
      say('2031-04-16T10:00:05.000Z', 'Robin, we call you on *****'), say('2031-04-17T17:00:00.000Z', 'Vi har mottagit ditt paket från Robin')];
    const hidden = (events: unknown, changes: Record<string, unknown> = {}) => order({ authorized: false, consumer: masked().consumer, address: { countryCode: 'SE', city: HIDDEN },
      status: { state: 'NotStarted', date: '2031-04-16T13:20:30.000Z' }, orderLocation: { parcelsPickedUpFromMerchant: true }, events, ...changes });
    const read = (payload: unknown, link?: string) => tracker({ [META]: meta('DELIVERY'), [ORDER]: envelope(payload) }).track(link);
    const received = { time: '2031-04-17T16:45:10Z', description: 'Vi har mottagit ditt paket från Example Merchant', stage: 'accepted', stage_source: 'carrier_map' };
    const notice = { time: '2031-04-16T10:00:05Z', description: 'Vi har fått information om en kommande leverans', stage: 'registered', stage_source: 'carrier_map' };
    const result = await read(hidden([receipt, ...others]));
    expect(result).toMatchObject({ current_stage: 'accepted', last_status_text: received.description, last_update: received.time, history_truncated: true });
    expect(result.events).toEqual([received, notice]);
    expect(JSON.stringify(result)).not.toMatch(/Robin|PRIVATE/);
    // `NotStarted` keeps the date it began at: without the receipt the pickup from the shop has none.
    const undated = await read(hidden(others));
    expect(undated).toMatchObject({ current_stage: 'accepted', last_status_text: 'Picked up from the merchant', last_update: null, summary_only: true, events: [notice] });
    // On its way, the state leads and the receipt is a scan before it.
    const riding = await read(hidden([receipt, ...others], { status: { state: 'OnRouteDelivery', date: '2031-04-18T15:00:00.000Z' } }));
    expect(riding.events?.map(event => [event.time, event.stage])).toEqual([
      ['2031-04-18T15:00:00Z', 'out_for_delivery'], [received.time, 'accepted'], [notice.time, 'registered'],
    ]);
    // A link Budbee takes opens the free text too, and adds nothing to what the known words tell.
    const linked = await read(order({ events: [receipt, say('2031-04-17T18:00:00.000Z', 'We come tomorrow')] }), door);
    expect(linked.events?.map(event => event.stage)).toEqual(['out_for_delivery', undefined, 'accepted']);
    // The recipient's own return keeps its state alone: a receipt from a shop is none of its steps.
    expect((await read(hidden([receipt], { consignment: { type: 'RETURN' } }))).events).toEqual([]);
  });

  it('reads the receipt in every language of the tracker', () => {
    for (const { wording, stage } of statuses.entries.filter(entry => entry.wording?.includes('…'))) {
      expect(statusMap.stage(null, wording!.replace('…', 'Example Merchant')), wording).toBe(stage);
      expect(receivedFrom(wording!.replace('…', 'Example Merchant')), wording).toBe('Example Merchant');
    }
    expect(receivedFrom('We have received your parcel')).toBeNull();
  });

  it('reads a locker parcel by its number alone, and asks for no history', async () => {
    const { fetcher, steps, track } = tracker({ [META]: meta('BOX'), [BOX]: masked() });
    const result = await track();
    expect(result).toEqual({
      status: 'out_for_delivery', current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map', sender_name: 'Example Merchant',
      last_status_text: 'Ready to be picked up', provider_code: 'BOX/Delivered', last_update: null, pickup_point: 'Example Shop\nExample Square 2\n00001 Example City',
      pickup_deadline: '2031-04-21T21:59:00Z', destination_country: 'SE', summary_only: true, events: [],
    });
    expect(fetcher.mock.calls.map(([url]) => String(url).replace('https://tracking.budbee.com/api', ''))).toEqual([META, BOX]);
    expect(fetcher.mock.calls.map(([, init]) => new Headers(init?.headers).get('Authorization'))).toEqual([null, null]);
    expect(steps.map(step => [step.step, step.outcome])).toEqual([['direct', 'ok']]);
    // The time beside a state is when it began, as far as the order says.
    const at = async (changes: Record<string, unknown>) => (await tracker({ [META]: meta('BOX'), [BOX]: masked(changes) }).track()).last_update;
    expect(await at({ status: 'NotStarted', pickedUpFromMerchant: false })).toBe('2031-04-16T10:00:00Z');
    expect(await at({ status: 'Collected' })).toBeNull();
    expect(await at({ status: 'PickedUp', deliveredAt: '2031-04-19T12:00:00.000Z' })).toBe('2031-04-19T12:00:00Z');
    // A link without a code, as a shop's, is the number alone.
    expect(await tracker({ [META]: meta('BOX'), [BOX]: masked() }).track(`https://track.budbee.com/${number}`)).toEqual(result);
  });

  it('keeps nothing of the recipient even when Budbee shows them', async () => {
    const shownLocker = await tracker({ [META]: meta('BOX'), [BOX]: box({ authorized: false }) }).track();
    const shownDoor = await tracker({ [META]: meta('DELIVERY'), [ORDER]: envelope(order({ authorized: false })) }).track();
    expect(shownLocker).toMatchObject({ current_stage: 'ready_for_pickup' });
    // Budbee's messages can name whom they are for, so none is read while it hides the recipient.
    expect(shownDoor).toMatchObject({ current_stage: 'out_for_delivery', events: [{ provider_code: 'DELIVERY/OnRouteDelivery' }] });
    for (const result of [shownLocker, shownDoor]) for (const kept of PRIVATE) expect(JSON.stringify(result)).not.toContain(kept);
  });

  it('reads the number alone when Budbee refuses the link’s code', async () => {
    // The refusal can be the masked order itself, or an HTTP one.
    const own = tracker({ [META]: meta('BOX'), [BOX]: masked() });
    expect(await own.track(locker)).toMatchObject({ current_stage: 'ready_for_pickup', summary_only: true });
    expect(own.fetcher).toHaveBeenCalledTimes(2);
    for (const status of [401, 403]) {
      let asked = 0;
      const { fetcher, track } = tracker({ [META]: meta('BOX'), [BOX]: () => (asked++ ? Response.json(masked()) : Response.json({ title: 'PRIVATE', status }, { status })) });
      expect(await track(locker)).toMatchObject({ current_stage: 'ready_for_pickup', summary_only: true });
      expect(fetcher.mock.calls.map(([, init]) => new Headers(init?.headers).get('Authorization'))).toEqual([null, code, null]);
    }
  });

  it('names the link for a parcel Budbee shows to nobody else', async () => {
    for (const link of [undefined, door]) {
      const error = await failure(tracker({ [META]: meta('DELIVERY'), [ORDER]: () => new Response(null, { status: 401 }) }).track(link));
      expect(error).toMatchObject({ kind: 'input_required', field: 'trackingUrl', reason: 'parcel_found' });
      for (const kept of PRIVATE) expect(String(error)).not.toContain(kept);
    }
    // A refusal before Budbee names the order's kind tells nothing of the parcel.
    expect(await failure(tracker({ [META]: () => new Response(null, { status: 401 }) }).track())).toMatchObject({ kind: 'indeterminate' });
    const other = await failure(tracker({ [META]: meta('BOX'), [BOX]: masked({ token: '9900000000024' }) }).track());
    expect(other).toMatchObject({ kind: 'indeterminate' });
    expect(String(other)).not.toContain('9900000000024');
  });

  it('answers through the tracker with no provider, and takes no H&M parcel number for its own', async () => {
    const { fetcher } = tracker({ [META]: meta('BOX'), [BOX]: masked() });
    await expect(createTracker({ fetcher, env: {}, providers: [] }).track({ number, carrier: 'budbee' }))
      .resolves.toMatchObject({ carrier: 'budbee', source: 'budbee', result: { current_stage: 'ready_for_pickup' } });
    // "HM" and nine digits is H&M's own number, which Budbee does not know.
    const match = detectCarrierMatch('HM123456789');
    expect([match.carrier, ...match.candidates]).not.toContain('budbee');
  });

  it('keeps an unknown parcel, a bot check, a new layout and an outage apart, without the code in any error', async () => {
    const answer = async (replies: Record<string, unknown>) => await failure(tracker(replies).track(locker));
    expect(await answer({ [META]: { status: 'FAILED', payload: null, errorCode: 'ORDER_NOT_FOUND', errorMsg: null } })).toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    expect(await answer({ [META]: { status: 'FAILED', payload: null, errorCode: 'TRY_LATER', errorMsg: 'PRIVATE' } })).toMatchObject({ kind: 'indeterminate', message: expect.stringContaining('TRY_LATER') });
    expect(await answer({ [META]: () => new Response('<!DOCTYPE html><title>Just a moment...</title>', { status: 403 }) })).toMatchObject({ kind: 'challenge' });
    expect(await answer({ [META]: meta('PARCEL_SHOP') })).toMatchObject({ kind: 'schema', message: expect.stringContaining('PARCEL_SHOP') });
    const layout = await answer({ [META]: meta('BOX'), [BOX]: box({ status: { state: 'PRIVATE' } }) });
    expect(layout).toMatchObject({ kind: 'schema', message: expect.stringContaining('consumer: {name, phoneNumber, email}') });
    for (const kept of [...PRIVATE, 'Example']) expect(String(layout)).not.toContain(kept);
    expect(await answer({ [META]: () => new Response('not json') })).toMatchObject({ kind: 'schema' });

    const network = tracker({ [META]: meta('BOX'), [BOX]: () => { throw new Error(`${locker} ${code}`); } });
    const lost = await failure(network.track(locker));
    expect(lost).toMatchObject({ kind: 'transport' });
    expect(String((lost as Error).cause)).not.toContain(code);
    expect(network.steps.map(step => step.step)).toEqual(['direct', 'retry']);
    const refused = await answer({ [META]: meta('BOX'), [BOX]: () => new Response(code, { status: 500 }) });
    expect(JSON.stringify(refused) + String(refused)).not.toContain(code);
    expect(await answer({ [META]: meta('BOX'), [BOX]: () => new Response('', { status: 429, headers: { 'Retry-After': '30' } }) })).toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(lockerReplies()).track(locker, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
  });

  it('names fields and never values in a shape', () => {
    expect(budbeeReplyShape({ name: 'PRIVATE', list: [{ inner: 'PRIVATE', deep: { deeper: 'PRIVATE' } }], '9900000000017': 1, A1B2C3D4: 1 })).toBe('{name, list: 1 rows of {inner, deep}}');
    expect(budbeeReplyShape('PRIVATE')).toBe('string');
    expect(budbeeReplyShape(null)).toBe('null');
  });

  it('keeps the two kinds of order apart in its status map', () => {
    expect(statusMap.stage('BOX/Delivered', 'ready to be picked up')).toBe('ready_for_pickup');
    expect(statusMap.stage('DELIVERY/Delivered', 'delivered')).toBe('delivered');
    expect(statusMap.stage('Delivered', '')).toBeUndefined();
    expect(statusMap.stage(null, 'ditt paket har hämtats upp')).toBe('delivered');
  });
});
