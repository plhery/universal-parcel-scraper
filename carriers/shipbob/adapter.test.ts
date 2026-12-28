import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { CARRIERS } from '../../core/catalog/index.js';
import { relayedWordingStage, statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, normalizeTrackingNumber, parseTrackingInput } from '../../core/detection/index.js';
import { UpstreamNetworkError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter, SHIPBOB_API, ShipbobTracker } from './adapter.js';
import { shipbobRequestNumber } from './number.js';
import { parseShipbob, parseShipbobShop, shipbobWords } from './parser.js';
import { shipbobPlace, shipbobPlaces } from './place.js';
import { shipbobStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The numbers of archived tracking links, and an invented one ShipBob holds nothing for.
const AMAZON = 'SBAAAAQM52MP9P294';
const USPS = 'SBAAAAQL3VN9YP292';
const GOFO = 'SBAAAAQMDLB51P290';
const ONTRAC = 'SBAAAAQLVSXJ8P296';
const ABROAD = 'SBAAAAQMNLX4WP226';
const LISTED = 'SBAAAAQHBXFNXP211';
const UNKNOWN = 'SBATEST000000P000';

type Row = Record<string, unknown>;
type Reply = Row & { history: Row[] };
const reply = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const changed = (name: string, edit: (payload: Reply) => void) => {
  const payload = reply(name);
  edit(payload);
  return payload;
};
/** The parcel as it stood before its newest scans. */
const without = (name: string, newest: number, edit: (payload: Reply) => void = () => {}) => changed(name, (payload) => {
  payload.history.splice(0, newest);
  edit(payload);
});
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { ...init, headers: { 'Content-Type': 'application/json' } });
const nothing = () => new Response(null, { status: 204 });
const malformed = () => json({ statusCode: 400, message: 'Invalid tracking number format.' }, { status: 400 });
/** Answers the history, and the shop's name with `shop`. */
const answering = (history: () => Response, shop: () => Response = nothing) => vi.fn<typeof fetch>()
  .mockImplementation(async (url) => (String(url).endsWith('/brand-assets') ? shop() : history()));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const CHALLENGE = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';

describe('ShipBob HTTP adapter', () => {
  it('asks for the one number and then for its shop, through the supplied transport', async () => {
    const fetcher = answering(() => json(reply('gofo')), () => json(reply('shop')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new ShipbobTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(` ${GOFO.toLowerCase()} `, { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'delivered', sender_name: 'Autobrush' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([`${SHIPBOB_API}${GOFO}`, `${SHIPBOB_API}${GOFO}/brand-assets`]);
    for (const [, init] of fetcher.mock.calls) {
      expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: { Accept: 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
    }
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'shipbob', step: 'direct', outcome: 'ok' }));
  });

  it('keeps the history when the shop\'s name does not come', async () => {
    const failures: (() => Response)[] = [nothing, () => json({}), () => json({ title: ' ' }), () => new Response(CHALLENGE, { status: 403 }),
      () => new Response('', { status: 500 }), () => { throw new TypeError('fetch failed'); }];
    for (const shop of failures) {
      const result = await carrier(answering(() => json(reply('gofo')), shop)).track({ number: GOFO });
      expect(result).toMatchObject({ current_stage: 'delivered' });
      expect(result).not.toHaveProperty('sender_name');
    }
    expect(parseShipbobShop(null)).toBe('');
  });

  it('stops at the caller\'s signal while it waits for the shop\'s name', async () => {
    const caller = new AbortController();
    const fetcher = answering(() => json(reply('gofo')), () => { caller.abort(); throw new TypeError('fetch failed'); });
    await expect(carrier(fetcher).track({ number: GOFO }, { signal: caller.signal })).rejects.toBeDefined();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('reads a parcel Amazon delivered: its codes in words, each scan once, and the open tracker\'s number', () => {
    const result = parseShipbob(reply('amazon'), AMAZON);
    expect(result).toEqual(expect.objectContaining({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivered to porch',
      last_update: '2026-12-07T18:33:48Z', delivered_at: '2026-12-07T18:33:48Z', expected_delivery: null, delivery_note: 'Porch',
      service_name: 'Amazon Shipping Ground', delivery_carrier: 'amazon-shipping', delivery_tracking_number: 'TBA337160023322',
    }));
    expect(result.events!.map(({ description, stage }) => [description, stage])).toEqual([
      ['Delivered to porch', 'delivered'], ['Out for delivery', 'out_for_delivery'], ['Arrived at local facility', 'in_transit'],
      ['Departed', 'in_transit'], ['Arrived at carrier facility', 'in_transit'], ['Departed', 'in_transit'], ['Arrived at carrier facility', 'in_transit'],
      ['Departed', 'in_transit'], ['Arrived at carrier facility', 'in_transit'], ['Shipment picked up', 'accepted'],
      ['Shipment information received', 'registered']]);
    expect(result.events![1]).toEqual({ time: '2026-12-07T13:52:30Z', description: 'Out for delivery', provider_code: 'Out For Delivery',
      location: 'DAYTONA BEACH, FL, US', stage: 'out_for_delivery', stage_source: 'carrier_map' });
  });

  it('reads the van\'s departure as part of the round, and one from another place or much later as its own scan', () => {
    const departing = (timestamp: string, location = 'DAYTONA BEACH FL US') => parseShipbob(without('amazon', 1, ({ history }) => {
      history.unshift({ display_name: 'In Transit', message: 'Departed', timestamp, location });
    }), AMAZON);
    expect(departing('2026-12-07T14:07:12Z')).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Departed' });
    expect(departing('2026-12-07T17:21:43Z')).toMatchObject({ current_stage: 'in_transit' });
    expect(departing('2026-12-07T14:07:12Z', 'JACKSONVILLE FL US')).toMatchObject({ current_stage: 'in_transit' });
  });

  it('gives the day of the estimate on the clock of the newest scan, and the hours USPS announces for the round', () => {
    // 04:00 in UTC is still the evening before in Florida.
    expect(parseShipbob(without('amazon', 1), AMAZON)).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-12-07' });
    const round = parseShipbob(without('usps', 1), USPS);
    expect(round).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-09-12 12:15–16:15', service_name: 'USPS Ground Advantage',
      delivery_carrier: 'usps', delivery_tracking_number: '9300120845500073554009' });
    // The scan that repeats the round without its hours is the same scan.
    expect(round.events!.filter(({ stage }) => stage === 'out_for_delivery')).toHaveLength(1);
    expect(parseShipbob(without('usps', 3), USPS).expected_delivery).toBe('2026-09-12');
    // A day the scans have passed is spent, and so is any day once the parcel is delivered.
    expect(parseShipbob(without('usps', 1, (payload) => { payload.history.splice(0, 2); payload.eta = '2026-09-10T21:15:00Z'; }), USPS).expected_delivery).toBeNull();
    expect(parseShipbob(reply('usps'), USPS).expected_delivery).toBeNull();
    // SpeedX's is a bare day, written as its midnight.
    const planned = (carrierName: string) => parseShipbob(without('usps', 3, (payload) => {
      payload.eta = '2026-09-14T00:00:00Z'; payload.lastmile_carrier = carrierName;
    }), USPS).expected_delivery;
    expect(planned('SpeedX')).toBe('2026-09-14');
    expect(planned('USPS')).toBe('2026-09-13');
  });

  it('reads a parcel GOFO delivered: a town named alone takes its state from the parcel\'s other scans', () => {
    const result = parseShipbob(reply('gofo'), GOFO);
    expect(result).toMatchObject({ current_stage: 'delivered', delivery_note: 'Door/Yard', service_name: 'GOFO Parcel',
      delivery_carrier: 'gofo', delivery_tracking_number: 'GFUS01083700318465' });
    expect([...new Set(result.events!.map(({ location }) => location))]).toEqual(['Lubbock, TX, US', 'Lewisville, TX, US', 'Vernon, CA, US', 'Ontario, CA, US']);
  });

  it('reads ShipBob\'s own warehouses without their street, and a doubled scan once', () => {
    const result = parseShipbob(reply('ontrac'), ONTRAC);
    expect(result).toMatchObject({ current_stage: 'delivered', service_name: 'OnTrac Ground', delivery_carrier: 'ontrac' });
    expect(result).not.toHaveProperty('delivery_note');
    const own = result.events!.filter(({ description }) => description!.endsWith('ShipBob Facility'));
    expect(own.map(({ time, location }) => [time, location])).toEqual([
      ['2026-05-13T00:57:04Z', 'Bethlehem, PA, US'], ['2026-05-12T12:41:57Z', 'Bethlehem, PA, US'], ['2026-05-07T08:23:57Z', 'Moreno Valley, CA, US'],
      ['2026-05-07T04:16:06Z', 'Moreno Valley, CA, US'], ['2026-05-06T22:50:11Z', 'Rancho Dominguez, CA, US']]);
  });

  it('reads a parcel on its way abroad', () => {
    const result = parseShipbob(reply('abroad'), ABROAD);
    expect(result).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-11-04', service_name: 'APC Postal Logistics Standard',
      delivery_carrier: 'apc-postal-logistics', delivery_tracking_number: '16889P1014260002740419' });
    expect(result.events!.slice(1, 3).map(({ location }) => location)).toEqual(['Eifuku, Tokyo, Japan', 'Los Angeles, California, US']);
    expect(result.events!.at(-2)).toMatchObject({ description: 'Arrived at APC.', stage: 'accepted' });
  });

  it('names the last-mile carrier with its service, and only one the catalog has', () => {
    const partner = (name: string | null, level: string | null, number: string | null = '9300120845500073554009') => {
      const result = parseShipbob(changed('usps', (payload) => {
        Object.assign(payload, { lastmile_carrier: name, lastmile_service_level: level, carrier_tracking_number: number, lastmile_tracking_url: null });
      }), USPS);
      return [result.service_name, result.delivery_carrier];
    };
    expect(partner('USPS', 'DGD')).toEqual(['USPS', 'usps']);
    expect(partner('OSMWorldwide', null)[0]).toBe('OSM Worldwide');
    expect(partner('Example Van Lines', 'Next Day', 'EVL-1')).toEqual(['Example Van Lines Next Day', undefined]);
    expect(partner('USPS', 'Priority Mail', null)).toEqual(['USPS Priority Mail', undefined]);
    expect(partner(null, null)).toEqual([undefined, undefined]);
  });

  it('dates a delivery by the first of the reports it ends with', () => {
    const result = parseShipbob(changed('usps', ({ history }) => {
      history.unshift({ display_name: 'Delivered', message: 'Delivered', timestamp: '2026-09-12T20:34:26Z', location: null });
    }), USPS);
    expect(result).toMatchObject({ last_update: '2026-09-12T20:34:26Z', delivered_at: '2026-09-12T18:59:52Z' });
  });

  it('drops a copy that lost its place or its words, and keeps the same words at another time', () => {
    const events = (rows: Row[]) => parseShipbob(changed('usps', (payload) => { payload.history = rows; }), USPS).events!;
    const scan = (timestamp: string, message: string | null, location: string | null, step = 'In Transit') => ({ display_name: step, message, timestamp, location });
    expect(events([scan('2026-09-11T11:05:42Z', 'Departed USPS Facility', 'DALLAS, TX, US'), scan('2026-09-11T11:05:13Z', 'Departed USPS Facility', null)])).toHaveLength(1);
    expect(events([scan('2026-09-11T11:05:42Z', 'Departed USPS Facility', 'DALLAS, TX, US'), scan('2026-09-11T08:27:51Z', 'Departed USPS Facility', null)])).toHaveLength(2);
    // A scan that never had words shows its step's name.
    expect(events([scan('2026-09-11T11:05:42Z', null, 'DALLAS, TX, US')])).toEqual([expect.objectContaining({ description: 'In Transit', stage: 'in_transit' })]);
    expect(events([scan('2026-09-11T11:05:42Z', null, null), scan('2026-09-11T11:05:42Z', null, null)])).toHaveLength(1);
  });

  it('keeps the newest hundred scans of a longer history', () => {
    const result = parseShipbob(changed('usps', (payload) => {
      payload.history = Array.from({ length: 101 }, (_, index) => ({ display_name: 'In Transit', message: 'Arrived at USPS Facility', location: null,
        timestamp: new Date(Date.UTC(2026, 8, 1, 3, 17, 41) + index * 3_600_000).toISOString() }));
    }), USPS);
    expect(result.events).toHaveLength(100);
    expect(result).toMatchObject({ history_truncated: true, last_update: '2026-09-05T07:17:41Z' });
  });

  it('refuses a changed reply, another parcel\'s, and one without a scan', () => {
    const kind = (payload: unknown, number = USPS) => { try { parseShipbob(payload, number); return 'read'; } catch (error) { return (error as { kind: string }).kind; } };
    expect(kind(reply('usps'), GOFO)).toBe('indeterminate');
    // OSM Worldwide's parcels are USPS's to track, under the number the listing already has.
    expect(() => parseShipbob(reply('listed'), LISTED)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed',
      deliveryCarrier: 'usps', deliveryTrackingNumber: '9261290318420016408127' }));
    const unlabelled = changed('listed', (payload) => { payload.carrier_tracking_number = null; });
    expect(() => parseShipbob(unlabelled, LISTED)).toThrow(expect.objectContaining({ reason: 'listed', deliveryCarrier: undefined, deliveryTrackingNumber: undefined }));
    expect(kind(changed('usps', (payload) => { (payload as Row).history = null; }))).toBe('indeterminate');
    for (const broken of [null, [], {}, { tracking_id: 7 }]) expect(kind(broken)).toBe('schema');
    const edits: ((payload: Reply) => void)[] = [
      (payload) => { (payload as Row).history = {}; }, (payload) => { (payload.history as unknown[])[0] = 'scan'; },
      ({ history }) => { history[0]!.timestamp = 'soon'; }, ({ history }) => { history[0]!.display_name = ''; },
      ({ history }) => { history[0]!.location = 7; }, (payload) => { payload.eta = 'soon'; payload.history.shift(); },
      (payload) => { payload.history = Array.from({ length: 501 }, () => payload.history[0]!); },
    ];
    for (const edit of edits) expect(kind(changed('usps', edit)), String(edit)).toBe('schema');
  });

  it('reads an answer without a body as not found, and tells the refusals apart', async () => {
    const lookup = (answer: () => Response) => carrier(answering(answer)).track({ number: UNKNOWN });
    await expect(lookup(nothing)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(malformed)).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(lookup(() => json({ statusCode: 400, message: 'Bad request' }, { status: 400 }))).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(() => json({ message: 'Forbidden' }, { status: 403 }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(() => json({ message: 'Too many requests' }, { status: 429 }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(lookup(() => new Response('<html><body>Maintenance</body></html>'))).rejects.toThrow('invalid tracking response');
    await expect(lookup(() => new Response(CHALLENGE, { headers: { 'Content-Type': 'text/html' } }))).rejects.toMatchObject({ kind: 'challenge' });
  });

  it('asks again once when ShipBob cannot be reached', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new UpstreamNetworkError('ShipBob', new TypeError('fetch failed')))
      .mockImplementation(async (url) => (String(url).endsWith('/brand-assets') ? nothing() : json(reply('usps'))));
    await expect(carrier(fetcher).track({ number: USPS })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('recognizes a number by its history alone', async () => {
    const fetcher = answering(() => json(reply('gofo')), () => json(reply('shop')));
    await expect(carrier(fetcher).recognize!(GOFO)).resolves.toMatchObject({ known: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(carrier(answering(() => json(reply('listed')))).recognize!(LISTED)).resolves.toMatchObject({ known: true });
    await expect(carrier(answering(nothing)).recognize!(UNKNOWN)).resolves.toMatchObject({ known: false });
  });

  it('answers a number through the tracker', async () => {
    const answer = await createTracker({ fetcher: answering(() => json(reply('usps'))), providers: [], env: {} }).track({ number: USPS }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'shipbob', source: 'shipbob', result: { current_stage: 'delivered' } });
  });
});

describe('ShipBob wording and places', () => {
  it('writes Amazon\'s codes out, and leaves a sentence as it is', () => {
    expect(shipbobWords('ArrivedAtCarrierFacility, ArrivedAtLocalFacility')).toBe('Arrived at local facility');
    expect(shipbobWords('PickupDone')).toBe('Shipment picked up');
    expect(shipbobWords('DeliveryAttempted, BusinessClosed')).toBe('Delivery attempted, business closed');
    for (const words of ['', 'Departed', 'Arrived at GOFO Regional Hub', 'Out for Delivery, Expected Delivery by 9:00pm']) expect(shipbobWords(words)).toBe(words);
  });

  it('stages a scan by ShipBob\'s step, unless the carrier\'s words say more', () => {
    const stage = (step: string, words: string) => shipbobStage(step, words)?.stage;
    expect(stage('In Transit', 'Held for pickup at the local facility')).toBe('ready_for_pickup');
    expect(stage('Delivered', 'Delivered to PUDO')).toBe('ready_for_pickup');
    expect(stage('Exception', 'Business closed')).not.toBe('delivered');
    // A step that says more than its words keeps its stage.
    expect(stage('Out For Delivery', 'Arrived at local facility')).toBe('out_for_delivery');
    expect(stage('Order Processing', 'Delivered')).toBe('registered');
    // A step ShipBob has not shown before is read by the words, and one that says nothing gives no stage.
    expect(shipbobStage('Label Voided', 'Out for delivery')).toMatchObject({ stage: 'out_for_delivery' });
    expect(shipbobStage('Xyzzy', '')).toBeNull();
  });

  it('writes an American place in one way, and leaves out its ZIP code and street', () => {
    const place = (raw: string) => shipbobPlace(raw).text;
    expect(place('PORTLAND, OR, 97230, USA, United States')).toBe('PORTLAND, OR, US');
    expect(place('Palm Coast FL US')).toBe('Palm Coast, FL, US');
    expect(place('100 Example Road, Suite 2, Bethlehem, PA, 18020, USA, US')).toBe('Bethlehem, PA, US');
    expect(place('32117')).toBe('FL, US');
    expect(place('United States')).toBe('US');
    expect(place('Eifuku, Tokyo, Japan')).toBe('Eifuku, Tokyo, Japan');
    // DE is Delaware's and Germany's.
    expect(place('Berlin, DE')).toBe('Berlin, DE');
    expect(place('')).toBe('');
  });

  it('completes a town named alone where the parcel\'s other places say its country', () => {
    const places = (...raw: string[]) => shipbobPlaces(raw).map(({ text }) => text);
    expect(places('Vernon', 'Vernon, CA, 90058', 'Lubbock', 'IND.H')).toEqual(['Vernon, CA, US', 'Vernon, CA, US', 'Lubbock, US', 'IND.H']);
    expect(places('Vernon', 'Eifuku, Tokyo, Japan')).toEqual(['Vernon', 'Eifuku, Tokyo, Japan']);
    expect(places('Vernon')).toEqual(['Vernon']);
  });
});

describe('ShipBob numbers and links', () => {
  it('takes SB and fifteen letters or digits, in either case', () => {
    expect(shipbobRequestNumber(` ${USPS.toLowerCase()} `)).toBe(USPS);
    for (const number of ['SBAAAAQL3VN9YP29', 'SBAAAAQL3VN9YP2920', 'SCAAAAQL3VN9YP292', '']) {
      expect(() => shipbobRequestNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('names ShipBob for the shape of its numbers alone', () => {
    expect(detectCarrierMatch(USPS)).toMatchObject({ carrier: 'shipbob', confidence: 'high' });
    for (const number of ['SBAAAAQL3VN9YX292', 'SB123456789012345', 'SB123456785IN']) expect(detectCarrierMatch(number).carrier, number).not.toBe('shipbob');
  });

  it('opens the page on the number, and reads it back from the links shops send', () => {
    expect(CARRIERS.shipbob.trackingUrl!(USPS)).toBe(`https://track.shipbob.com/tracking/${USPS}`);
    for (const url of [`https://track.shipbob.com/tracking/${USPS}`, `https://www.track.shipbob.com/tracking/${USPS}`, `https://track.shipbob.com/${USPS.toLowerCase()}?utm_source=email`]) {
      const read = parseTrackingInput(url);
      expect(read, url).toMatchObject({ carrier: 'shipbob', source: 'link' });
      expect(normalizeTrackingNumber(read.trackingNumber), url).toBe(USPS);
    }
  });
});

describe('ShipBob status map', () => {
  it('stages every recorded step and wording as the map does', () => {
    for (const { code, wording, stage } of statuses.entries as { code?: string; wording: string; stage: string }[]) {
      const answer = statusMapAnswer({ carrier: 'shipbob', providerCode: code ?? null, description: wording });
      expect(answer, wording).toMatchObject({ kind: 'mapped', stage });
    }
    // A provider relays the carrier's words without the step.
    expect(relayedWordingStage('shipbob', 'Accepted at USPS Facility')).toBe('accepted');
    expect(relayedWordingStage('shipbob', 'Order Packed')).toBe('registered');
    expect(statusMapAnswer({ carrier: 'shipbob', providerCode: 'Xyzzy', description: 'Xyzzy' })).toEqual({ kind: 'unknown' });
  });
});
