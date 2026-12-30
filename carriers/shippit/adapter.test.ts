import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { CARRIERS } from '../../core/catalog/index.js';
import { relayedWordingStage, statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, normalizeTrackingNumber, parseTrackingInput } from '../../core/detection/index.js';
import { UpstreamNetworkError } from '../../core/errors/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter, SHIPPIT_TRACKING, ShippitTracker } from './adapter.js';
import { shippitRequestNumber } from './number.js';
import { parseShippit, parseShippitMissing } from './parser.js';
import { shippitLabel, shippitStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// The numbers of archived tracking links, and an invented one Shippit holds nothing for.
const DELIVERED = 'PP3L5PVTE8TB5';
const RETURNED = 'PPXVLKJO638GM';
const WAITING = 'PPFYQPOVJXYKT';
const UNKNOWN = 'PPTEST0000000';

const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
type Row = Record<string, unknown>;
interface Summary { order: Row & { courier: Row; deliveryAddress: Row }; merchant: Row; tracking: Row & { parcels: (Row & { events: Row[] })[] }; deliveryTimeFrame: Row | null }
/** A page with its data edited, as the server writes it into the page. */
const changed = (name: string, edit: (summary: Summary, props: Row) => void) => page(name).replace(/(<script id="__NEXT_DATA__"[^>]*>)([^]*)(<\/script>)/,
  (_, open: string, json: string, close: string) => {
    const data = JSON.parse(json) as { props: { pageProps: Row & { orderSummary: Summary } } };
    edit(data.props.pageProps.orderSummary, data.props.pageProps);
    return `${open}${JSON.stringify(data).replaceAll('<', '\\u003c')}${close}`;
  });
/** The delivered parcel as its page stood before `clock`. */
const before = (clock: string, edit: (summary: Summary) => void = () => {}) => changed('delivered', (summary) => {
  const [parcel] = summary.tracking.parcels;
  parcel!.events = parcel!.events.filter((event) => String(event.datetime) < clock);
  edit(summary);
});
const html = (body: string, init: ResponseInit = {}) => new Response(body, { ...init, headers: { 'Content-Type': 'text/html; charset=utf-8', ...init.headers } });
const answering = (answer: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => answer());
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const CHALLENGE = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';

describe('Shippit HTTP adapter', () => {
  it('opens the page of the one number, through the supplied transport', async () => {
    const fetcher = answering(() => html(page('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new ShippitTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' pp3l5pvte8tb5 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [[url, init]] = fetcher.mock.calls as [[string, RequestInit]];
    expect(String(url)).toBe(`${SHIPPIT_TRACKING}${DELIVERED}`);
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'shippit', step: 'direct', outcome: 'ok' }));
  });

  it('reads a collected parcel: the shop\'s steps, the courier\'s scans, its own number and the collection point', () => {
    const result = parseShippit(page('delivered'), DELIVERED);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivered',
      last_update: '2026-07-14T13:03:34+10:00', delivered_at: '2026-07-14T13:03:34+10:00', expected_delivery: null,
      sender_name: 'Regal Sportswear Company', service_name: 'AusPost Standard Post', destination_country: 'AU', pickup_point: 'BANNOCKBURN LPO',
      delivery_carrier: 'australia-post', delivery_tracking_number: 'TZM0180815',
    });
    expect(result.receiver_address).toMatch(/^[^\d]+ VIC \d{4}$/);
    expect(result).not.toHaveProperty('unread_estimates');
    const events = result.events!;
    // The page's description of the wait is the point's name alone.
    expect(events[1]).toEqual({ time: '2026-07-14T09:21:41+10:00', description: 'Awaiting collection', provider_code: 'awaiting_collection',
      location: 'BANNOCKBURN LPO', stage: 'ready_for_pickup', stage_source: 'carrier_map' });
    expect(events.slice(-3).map(({ description, stage }) => [description, stage])).toEqual([
      ['Booked with carrier', 'registered'], ['Packing order', 'registered'], ['Order placed', 'registered']]);
    expect(events.every(({ time }) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+\d{2}:\d{2}$/.test(time!))).toBe(true);
    expect(events.map(({ time }) => Date.parse(time!))).toEqual(events.map(({ time }) => Date.parse(time!)).sort((a, b) => b - a));
  });

  it('reads a parcel that waits at a collection point, tracked by Aramex', () => {
    expect(parseShippit(page('waiting'), WAITING)).toMatchObject({ current_stage: 'ready_for_pickup',
      last_update: '2026-12-18T15:13:12+11:00', delivery_carrier: 'aramex-au', delivery_tracking_number: 'MP0101397941' });
    expect(parseShippit(page('waiting'), WAITING).events!.map(({ stage }) => stage)).toEqual(['ready_for_pickup', 'failed_attempt',
      'out_for_delivery', 'in_transit', 'accepted', 'registered', 'registered', 'registered']);
  });

  it('gives the forecast days while the parcel is on its way, else the service\'s last day, and none that has passed', () => {
    const moving = '2026-07-10T12:00:00';
    expect(parseShippit(before(moving), DELIVERED)).toMatchObject({ current_stage: 'in_transit',
      expected_delivery_from: '2026-07-11', expected_delivery: '2026-07-12' });
    const promised = parseShippit(before(moving, (summary) => { summary.deliveryTimeFrame = null; }), DELIVERED);
    expect(promised.expected_delivery).toBe('2026-07-16');
    expect(promised).not.toHaveProperty('expected_delivery_from');
    // On 13 July the forecast has passed.
    expect(parseShippit(before('2026-07-14T00:00:00'), DELIVERED).expected_delivery).toBeNull();
    // A parcel the courier does not have yet shows no day on the page.
    expect(parseShippit(before('2026-07-09T16:00:00'), DELIVERED)).toMatchObject({ current_stage: 'registered', expected_delivery: null });
  });

  it('names a booked slot or an express order\'s hours it does not read', () => {
    const body = before('2026-07-10T12:00:00', (summary) => {
      summary.order.deliveryWindow = '15:00-18:00';
      summary.tracking.parcels[0]!.events[0]!.bookIn = { stage: 'confirmed', slot: null };
    });
    expect(parseShippit(body, DELIVERED).unread_estimates).toEqual(['deliveryWindow', 'bookIn']);
  });

  it('reads an order of several parcels that went back: shared reports once, and the way back as the sender\'s', () => {
    const result = parseShippit(page('returned'), RETURNED);
    expect(result).toMatchObject({ current_stage: 'returned', last_status_text: 'Delivered back to Sender', delivery_tracking_number: '67E0304934' });
    expect(result).not.toHaveProperty('delivered_at');
    const events = result.events!;
    expect(events.filter(({ description }) => description === 'Order placed')).toHaveLength(1);
    expect(events.filter(({ description }) => description === 'Delivered back to Sender')).toHaveLength(2);
    expect(events.find(({ description }) => description === 'Returned to Sender - Item not collected')).toMatchObject({ stage: 'exception', return_state: 'under_way' });
    // The round before the return was the recipient's; the one after it, the sender's.
    expect(events.filter(({ provider_code: code }) => code === 'with_driver').map(({ stage }) => stage)).toEqual(['exception', 'exception', 'out_for_delivery']);
  });

  it('keeps an order where its least advanced parcel is', () => {
    const order = (edit: (second: Row & { events: Row[] }) => void) => changed('delivered', ({ tracking }) => {
      const second = structuredClone(tracking.parcels[0]!);
      edit(second);
      tracking.parcels.push(second);
    });
    expect(parseShippit(order((second) => { second.events.splice(0, 2); }), DELIVERED)).toMatchObject({ current_stage: 'in_transit',
      last_status_text: 'In transit to next facility', last_update: '2026-07-13T18:57:37+10:00' });
    // Once all are delivered, the order is delivered with the last of them.
    expect(parseShippit(order((second) => { second.events[0]!.datetime = '2026-07-15T10:26:41.000+10:00'; }), DELIVERED))
      .toMatchObject({ current_stage: 'delivered', delivered_at: '2026-07-15T10:26:41+10:00' });
    // Parcels with numbers of their own leave the courier's number unsaid.
    expect(parseShippit(order((second) => { second.courierShipmentId = 'TZM0190826'; }), DELIVERED)).not.toHaveProperty('delivery_tracking_number');
  });

  it('reads AMS eGroup\'s scans on the clock of their place, not with the shop\'s offset', () => {
    const rows = [
      { status: 'completed', datetime: '2026-11-12T15:20:00.000+10:00', location: 'Example Town', description: 'Delivered' },
      { status: 'in_transit', datetime: '2026-11-10T09:30:00.000+10:00', location: 'Sydney Australia', description: 'In Transit' },
      // The courier found nobody at the shop.
      { status: 'pickup_failed', datetime: '2026-11-09T17:40:00.000+10:00', location: 'Example Bay, QLD', description: null },
      { status: 'ready_for_pickup', datetime: '2026-11-09T16:40:12.000+10:00', location: 'Example Bay, QLD', description: null },
    ];
    const read = (courier: string, countryCode: string) => parseShippit(changed('delivered', ({ order, tracking }) => {
      Object.assign(order, { courier: { name: courier, code: 'example' }, deliveryAddress: { ...order.deliveryAddress, countryCode } });
      const template = tracking.parcels[0]!.events[0]!;
      tracking.parcels = [{ ...tracking.parcels[0]!, events: rows.map((row) => ({ ...template, ...row })) }];
    }), DELIVERED);
    const result = read('AMS eGroup', 'NZ');
    expect(result.events!.map(({ time, time_zone, time_zone_basis }) => [time, time_zone, time_zone_basis])).toEqual([
      ['2026-11-12T15:20:00+13:00', 'Pacific/Auckland', 'place'],
      ['2026-11-10T09:30:00+11:00', 'Australia/Sydney', 'place'],
      ['2026-11-09T17:40:00+10:00', undefined, undefined],
      // Shippit's own step, at the shop.
      ['2026-11-09T16:40:12+10:00', undefined, undefined],
    ]);
    expect(result).toMatchObject({ delivered_at: '2026-11-12T15:20:00+13:00', last_update: '2026-11-12T15:20:00+13:00' });
    // Within Australia only its warehouse says its town's clock, and another courier's times stay as stated.
    expect(read('AMS eGroup', 'AU').events!.map(({ time }) => time)).toEqual([
      '2026-11-12T15:20:00+10:00', '2026-11-10T09:30:00+11:00', '2026-11-09T17:40:00+10:00', '2026-11-09T16:40:12+10:00']);
    expect(read('Example Couriers', 'NZ').events!.map(({ time }) => time)).toEqual(rows.map(({ datetime }) => datetime.replace('.000', '')));
  });

  it('writes Shippit\'s label where the courier gives a code or a measurement, and keeps a courier\'s words', () => {
    const said = (status: string, description: string | null, extra: Row = {}) => parseShippit(changed('delivered', ({ tracking }) => {
      Object.assign(tracking.parcels[0]!.events[0]!, { status, description, ...extra });
    }), DELIVERED).events![0]!;
    expect(said('in_transit', 'CPM0200000000M')).toMatchObject({ description: 'On its way', stage: 'in_transit' });
    expect(said('in_transit', 'Reweigh:36.5x29.9x13.2 = 0.014m3').description).toBe('On its way');
    expect(said('in_transit', null).description).toBe('On its way');
    expect(said('in_transit', 'Picked up from Sender')).toMatchObject({ description: 'Picked up from Sender', stage: 'accepted' });
    // AMS eGroup says its status twice and the place the report names already; another town than the report's stays.
    expect(said('in_transit', 'In Transit - In Transit - Example Town', { location: 'Example Town' }))
      .toMatchObject({ description: 'In Transit', location: 'Example Town', stage: 'in_transit' });
    expect(said('in_transit', 'Received at Destination Warehouse - Arrival Scan - Example City', { location: 'Example City' }).description)
      .toBe('Received at Destination Warehouse - Arrival Scan');
    expect(said('in_transit', 'In Transit - Example City', { location: 'Example Town' }).description).toBe('In Transit - Example City');
    // A return whose words end with the place is a return as one that ends with the reason.
    for (const words of ['Returned to Sender - Example Town', 'Returned to Sender - Returned to Sender - Example Town']) {
      expect(said('in_transit', words, { location: 'Example Town' })).toMatchObject({ description: 'Returned to Sender', stage: 'exception', return_state: 'under_way' });
    }
    expect(said('awaiting_collection', 'Status:Accepted by Newsagent; 4493:POPShop', { collectionPointName: '4493:Sample Newsagency', location: null }))
      .toMatchObject({ description: 'Accepted by Newsagent; 4493:POPShop', location: 'Sample Newsagency' });
    expect(said('insufficient_address', null)).toMatchObject({ description: 'Unable to deliver', stage: 'exception', address_problem: true });
    // A status the page has no label for is read by its words, and one that says nothing of the parcel gives no stage.
    expect(said('left_with_neighbour', 'Delivered to a neighbour')).toMatchObject({ stage: 'delivered', stage_source: 'wording:language' });
    expect(said('untrackable', null)).not.toHaveProperty('stage');
  });

  it('says where a delivered parcel was left', () => {
    const left = parseShippit(changed('delivered', ({ tracking }) => {
      tracking.parcels[0]!.events[0]!.description = 'Delivered - Left in a safe place';
    }), DELIVERED);
    expect(left.delivery_note).toBe('Left in a safe place');
  });

  it('names the courier only where its tracker takes the number the page gives', () => {
    const partner = (code: string, edit: (summary: Summary) => void = () => {}) => {
      const { delivery_carrier: id, delivery_tracking_number: number } = parseShippit(changed('delivered', (summary) => {
        summary.order.courier.code = code; edit(summary);
      }), DELIVERED);
      return [id, number];
    };
    expect(partner('couriers_please')).toEqual(['couriersplease', 'TZM0180815']);
    expect(partner('aramex_au_nz', ({ order }) => { order.deliveryAddress.countryCode = 'NZ'; })).toEqual(['aramex-nz', 'TZM0180815']);
    // NZ Post's tracker takes the parcel's whole barcode.
    expect(partner('new_zealand_post_express', ({ tracking }) => { tracking.parcels[0]!.articleId = '0000000000000000AKL000AN'; }))
      .toEqual(['nz-post', '0000000000000000AKL000AN']);
    expect(partner('uber_ondemand')).toEqual([undefined, undefined]);
    expect(partner('eParcel', ({ tracking }) => { tracking.parcels[0]!.courierShipmentId = null; })).toEqual([undefined, undefined]);
  });

  it('words a customer\'s return as the page does, without calling the shop its sender', () => {
    const result = parseShippit(changed('delivered', ({ order }) => { order.returnOrder = true; }), DELIVERED);
    expect(result.events!.at(-1)!.description).toBe('Return started');
    expect(result).not.toHaveProperty('sender_name');
    expect(result).not.toHaveProperty('receiver_address');
  });

  it('reads only the page of the number asked, and refuses a changed one', () => {
    expect(() => parseShippit(page('delivered'), RETURNED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseShippit(changed('delivered', (_, props) => { props.orderSummary = null; }), DELIVERED)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseShippit(changed('delivered', ({ tracking }) => { tracking.parcels = []; }), DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'listed' }));
    expect(() => parseShippit(changed('delivered', ({ tracking }) => { tracking.parcels[0]!.events[0]!.datetime = 'soon'; }), DELIVERED))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseShippit('<html><body>Tracking</body></html>', DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseShippit(CHALLENGE, DELIVERED)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('reads Shippit\'s own HTTP 404 page as not found, and no other', async () => {
    const lookup = (answer: () => Response) => carrier(answering(answer)).track({ number: UNKNOWN });
    await expect(lookup(() => html(page('not-found'), { status: 404 }))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(() => html('<html><body>Not Found</body></html>', { status: 404 }))).rejects.toMatchObject({ kind: 'schema' });
    expect(() => parseShippitMissing(page('delivered'))).toThrow(expect.objectContaining({ kind: 'schema' }));
    await expect(lookup(() => html(CHALLENGE, { status: 403 }))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(() => html('', { status: 301, headers: { Location: 'https://www.shippit.com/' } }))).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(() => html('', { status: 429 }))).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('asks again once when Shippit cannot be reached', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new UpstreamNetworkError('Shippit', new TypeError('fetch failed')))
      .mockImplementation(async () => html(page('delivered')));
    await expect(carrier(fetcher).track({ number: DELIVERED })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('recognizes a known number and an unknown one as unknown', async () => {
    await expect(carrier(answering(() => html(page('delivered')))).recognize!(DELIVERED)).resolves.toMatchObject({ known: true });
    await expect(carrier(answering(() => html(page('not-found'), { status: 404 }))).recognize!(UNKNOWN)).resolves.toMatchObject({ known: false });
  });

  it('answers a number through the tracker, with the collection point it was collected from', async () => {
    const answer = await createTracker({ fetcher: answering(() => html(page('delivered'))), providers: [], env: {} }).track({ number: DELIVERED }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'shippit', source: 'shippit' });
    expect(answer.result.pickup_point).toBe('BANNOCKBURN LPO');
    // One brought to the door after a wait was not collected there.
    const door = changed('delivered', ({ tracking }) => {
      const [parcel] = tracking.parcels;
      parcel!.events.splice(1, 0, { ...parcel!.events[0], status: 'with_driver', description: 'Onboard for delivery', datetime: '2026-07-14T11:26:41.000+10:00' });
    });
    expect(normalizeCarrierResult(parseShippit(door, DELIVERED)).pickup_point ?? null).toBeNull();
  });
});

describe('Shippit numbers and links', () => {
  it('takes PP and eleven letters or digits, in either case', () => {
    expect(shippitRequestNumber(' pp3l5pvte8tb5 ')).toBe(DELIVERED);
    // A postal item number and a counter that open with PP are not Shippit's.
    for (const number of ['PP123456785IN', 'PP12345678901', 'PP3L5PVTE8TB', 'PP3L5PVTE8TB55', 'PQ3L5PVTE8TB5', '']) {
      expect(() => shippitRequestNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('names Shippit for its shape and leaves a postal item number to its post', () => {
    expect(detectCarrierMatch(DELIVERED)).toMatchObject({ carrier: 'shippit', confidence: 'high' });
    expect(detectCarrierMatch('PP123456785IN').candidates).not.toContain('shippit');
    expect(detectCarrierMatch('PP123456785IN').carrier).not.toBe('shippit');
  });

  it('opens the tracker on the number, and reads it back from the links shops send', () => {
    expect(CARRIERS.shippit.trackingUrl!(DELIVERED)).toBe(`${SHIPPIT_TRACKING}${DELIVERED}`);
    for (const url of [`${SHIPPIT_TRACKING}pp3l5pvte8tb5`, `${SHIPPIT_TRACKING}pp3l5pvte8tb5-1?order_type=normal`, 'https://app.shippit.com/track/PP3l5pVTE8Tb5?utm_source=email']) {
      const read = parseTrackingInput(url);
      expect(read, url).toMatchObject({ carrier: 'shippit', source: 'link' });
      expect(normalizeTrackingNumber(read.trackingNumber), url).toBe(DELIVERED);
    }
  });
});

describe('Shippit status map', () => {
  it('stages and labels every recorded status and wording as the map does', () => {
    for (const entry of statuses.entries as { code?: string; wording: string; stage?: string }[]) {
      const code = entry.code ?? 'in_transit';
      const name = entry.code ?? entry.wording;
      expect(shippitStage(code, entry.code ? '' : entry.wording), name).toEqual(entry.stage ? { stage: entry.stage, source: 'carrier_map' } : null);
      if (entry.code) {
        expect(shippitLabel(entry.code, false)).toBe(entry.wording);
        const answer = statusMapAnswer({ carrier: 'shippit', providerCode: entry.code, description: entry.wording });
        expect(answer.kind, name).toBe(entry.stage ? 'mapped' : 'intentional_gap');
      }
    }
    // Ship24 relays the label without its code.
    expect(relayedWordingStage('shippit', 'Packing order')).toBe('registered');
    expect(relayedWordingStage('shippit', 'Booked for delivery')).toBe('registered');
    expect(relayedWordingStage('shippit', 'Processing')).toBeUndefined();
    expect(statusMapAnswer({ carrier: 'shippit', providerCode: 'xyzzy', description: 'Xyzzy' })).toEqual({ kind: 'unknown' });
  });
});
