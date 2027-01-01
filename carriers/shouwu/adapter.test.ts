import { readFileSync } from 'node:fs';
import { DateTime } from 'luxon';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NoHistoryError } from '../../core/errors/index.js';
import { readLateRegistrations } from '../../core/result/registration.js';
import { withReturnStates } from '../../core/status/returnState.js';
import { scanTemplate } from '../../core/status/templates.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { delayedFetcher } from '../../core/testing/hang.js';
import { viewerText } from '../../testing/viewerText.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { createTracker } from '../../facade/index.js';
import { dateLocalClocks } from '../../places/index.js';
import { sameInstantIdentityPolicy } from '../../app.js';
import { adapter, SHOUWU_API, SHOUWU_PAGE, ShouwuTracker } from './adapter.js';
import { normalizeShouwuNumber, parseShouwu } from './parser.js';
import { isShouwuFlightBooked, shouwuStage, shouwuStatusLabel, shouwuStatusStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = 'SWECN990000000001YQ';
const OTHER = 'SWECN990000000002YQ';
const UNKNOWN = 'SWECN990000000003YQ';

type Row = Record<string, unknown>;
type Entry = { order: Row; traces: Row[] };
type Reply = Row & { result: Row; data: Entry[] };

const text = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const fixture = (name: string) => JSON.parse(text(name)) as Reply;
const changed = (change: (traces: Row[], order: Row, reply: Reply) => void) => {
  const reply = fixture('delivered');
  change(reply.data[0]!.traces, reply.data[0]!.order, reply);
  return reply;
};
const trace = (traceTime: unknown, traceDesc: unknown, traceLocation: unknown = null): Row => ({ traceTime, traceDesc, traceLocation, traceType: 'TRACE_TYPE_TAIL' });
const reply = (body: string, init: ResponseInit = {}) => new Response(body,
  { ...init, headers: { 'Content-Type': 'application/json;charset=UTF-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

it.each([
  ['International transit', 'registered'],
  ['Failed delivery', 'failed_attempt'],
  ['In delivery', 'out_for_delivery'],
  ['Arrived at the origin international airport', 'in_transit'],
  ['Received by Carrier EXAMPLE CITY AIRPORT', 'in_transit'],
  ['Clearance processing completed - Import', 'in_transit'],
  ['Customs clearance is in progress', 'customs'],
  ['Goods leaving the operation center', 'in_transit'],
  ['International flight has arrived', 'in_transit'],
  ['Parcel arrived at exchange office', 'in_transit'],
  ['Shipment picked up', 'accepted'],
  // Colis Privé's notices, relayed while Shouwu's warehouse still has the parcel.
  ['Your parcel arrived at the shipping partner. It will be sent to Colis Privé.', 'accepted'],
  ['Your package is in transit to Colis Privé', 'accepted'],
  ['The shipment has been loaded onto the delivery vehicle', 'out_for_delivery'],
  ['Your package is being prepared by the sender and will be handed over to us soon', 'registered'],
  ['Accepted at USPS facility', 'in_transit'],
  ['Arrived at Post Office', 'in_transit'],
  ['Arrived at USPS facility', 'in_transit'],
  ['Departed USPS facility', 'in_transit'],
  ['SAMPLE, TOWN OF, WI, US, 00000, On the way', 'in_transit'],
  ['In transit to next facility', 'in_transit'],
  ['In transit to destination facility', 'in_transit'],
  ['Goods leaving the operation center | The outbound scan at the operation center is complete.', 'in_transit'],
  ['Goods leaving the operation center | The shipment has been loaded onto the transport vehicle.', 'in_transit'],
  ['Shipment started the customs clearance process at origin | Export declaration data has been prepared.', 'in_transit'],
  ['The shipment has been loaded onto the delivery vehicle | Delivery to the recipient address is in progress.', 'out_for_delivery'],
  ['The shipment has been loaded onto the delivery vehicle | The courier has the shipment for delivery.', 'out_for_delivery'],
  ['The shipment has been loaded onto the delivery vehicle | The courier is heading to the delivery address.', 'out_for_delivery'],
  ['The shipment has been loaded onto the delivery vehicle | The delivery round is still open.', 'out_for_delivery'],
  ['The shipment has been loaded onto the delivery vehicle | The out-for-delivery scan is on record.', 'out_for_delivery'],
  ['The shipment has been loaded onto the delivery vehicle | The parcel is still out with the courier.', 'out_for_delivery'],
  ['The shipment has been loaded onto the delivery vehicle | The shipment is on the delivery route.', 'out_for_delivery'],
  ['The shipment has been loaded onto the delivery vehicle | The shipment has not been signed for.', 'out_for_delivery'],
  // The milestone runs ahead of the scan after its pipe, which the map reads on its own: the scan's stage stands.
  ['Shipment is out for delivery | Arrived at sorting center', 'in_transit'],
  ['The shipment has been loaded onto the delivery vehicle | The shipment has been processed in the parcel center of origin', 'in_transit'],
  ['The shipment has been loaded onto the delivery vehicle | Arrived at sorting center.', 'in_transit'],
  ['Delivered, Front Door/Porch -> Your item was delivered at the front door or porch at noon.', 'delivered'],
  ['Delivered, In/At Mailbox -> Your item was delivered in or at the mailbox at 9:15 am on December 1, 2026 in EXAMPLE TOWN, NY 10001.', 'delivered'],
  ['On the way in transit, arriving on time -> Your package is moving within the USPS network.', 'in_transit'],
  ['On the way, Departed USPS facility -> Your item departed our USPS facility.', 'in_transit'],
  ['On the way, Arrived at USPS facility -> Your item arrived at our USPS facility in EXAMPLE TOWN IL DISTRIBUTION CENTER.', 'in_transit'],
  ['On the Way, Arrived at USPS Facility -> Your item arrived at our EXAMPLE TOWN CA DISTRIBUTION CENTER origin facility on January 1, 2026 at 10:22 pm. The item is currently in transit to the destination.', 'in_transit'],
  ['On the Way, In Transit, Arriving On Time -> Your package is moving within the USPS network and is on track to be delivered by the expected delivery date. As of January 1, 2026 at 9:00 am, it is currently in transit to the next facility.', 'in_transit'],
  ['Out for Delivery, Expected Delivery Between 9:00am and 1:00pm', 'out_for_delivery'],
  ['Out for Delivery, Expected Delivery Between', 'out_for_delivery'],
  ['Arrive at the delivery point', 'accepted'],
  ['Arrive at the sorting center for operation and transfer', 'in_transit'],
  ['arrive at international airport to abroad', 'in_transit'],
  ['departed from airport of origin', 'in_transit'],
  ['Receipt of goods at the cargo terminal', 'in_transit'],
  ['Receipt of goods at the cargo terminal.', 'in_transit'],
  ['CONSIGNMENT RECEIVED BY OVERSEAS FORWARDER', 'in_transit'],
  ['SHIPMENT RECEIVED BY DELIVERY FACILITY', 'in_transit'],
  ['Item processed at sorting facility', 'in_transit'],
  ['Arrived at Regional Destination Facility', 'in_transit'],
  ['Parcel shipped from branch', 'in_transit'],
  ['Parcel delivered to pick up location', 'ready_for_pickup'],
  ['Delivered to customer at pick up point', 'delivered'],
] as const)('maps the Shouwu scan %s to %s', (wording, stage) => {
  const payload = changed((rows) => rows.splice(0, rows.length, trace(1775990469, wording)));
  expect(parseShouwu(payload, DELIVERED).events?.[0]).toMatchObject({
    description: wording, stage, stage_source: 'carrier_map',
  });
  expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: wording })).toEqual({ kind: 'mapped', stage });
});

// Synthetic Chinese labels after La Poste's sentences, as Shouwu relays them.
it.each([
  ['FR, Votre envoi est en cours de traitement sur le site de tri local.,运输中', 'Votre envoi est en cours de traitement sur le site de tri local.', 'in_transit'],
  ['FR, Votre envoi est sur son site de distribution. Nous le préparons pour le mettre en livraison.,派送中',
    'Votre envoi est sur son site de distribution. Nous le préparons pour le mettre en livraison.', 'out_for_delivery'],
  ['FR, Votre envoi a été distribué dans la boîte à lettres.,已签收', 'Votre envoi a été distribué dans la boîte à lettres.', 'delivered'],
  ['FR, Votre envoi a été distribué dans la boîte à lettres.', 'FR, Votre envoi a été distribué dans la boîte à lettres.', 'delivered'],
  ['FR, Votre envoi a été distribué.,已签收', 'Votre envoi a été distribué.', 'delivered'],
  ['FR, Votre envoi est en cours dacheminement vers la plate-forme logistique.,运输中',
    'Votre envoi est en cours dacheminement vers la plate-forme logistique.', 'in_transit'],
  ['FR, Votre envoi na pas été retiré par son destinataire en point de retrait dans les délais impartis. Il va être retourné à lexpéditeur.,异常',
    'Votre envoi na pas été retiré par son destinataire en point de retrait dans les délais impartis. Il va être retourné à lexpéditeur.', 'exception'],
  ['FR, Votre envoi est disponible en point de retrait.,到达待取', 'Votre envoi est disponible en point de retrait.', 'ready_for_pickup'],
  ['FR, Votre envoi a été déposé dans un point postal.,运输中', 'Votre envoi a été déposé dans un point postal.', 'in_transit'],
] as const)('reads the French sentence Shouwu relays in %s', (wording, description, stage) => {
  const payload = changed((rows) => rows.splice(0, rows.length, trace(1775990469, wording)));
  expect(parseShouwu(payload, DELIVERED).events?.[0]).toMatchObject({ description, stage, stage_source: 'carrier_map' });
});

it('reads a pickup point arrival whatever carrier note follows it', () => {
  for (const wording of ['Arrived at pick-up point. Package available for collection.',
    'Arrived at pick-up point. Package available for collection., Carrier note: Waiting for you to pick-up']) {
    const payload = changed((rows) => rows.splice(0, rows.length, trace(1775990469, wording)));
    expect(parseShouwu(payload, DELIVERED).events?.[0]).toMatchObject({ stage: 'ready_for_pickup', stage_source: 'carrier_map' });
  }
});

it("reads a milestone's description after a carrier note as it does behind the milestone, and a delivery in person", () => {
  for (const [wording, stage, template] of [
    ['Arrived in transit country/region, Carrier note: Arrive at transit country or district.', 'in_transit', 'arrived_transit_country'],
    ['Leaving transit country/region, Carrier note: Parcel outbound from transit facility', 'in_transit', 'departed_facility'],
    ['Departed from transit country/region, Carrier note: Depart from transit country or district', 'in_transit', 'departed_transit_country'],
    ['Awaiting for transit to final delivery office, Carrier note: Package arrived at facility of the local delivery company', 'in_transit', 'arrived_facility'],
    ['Parcel departed from the transit facility', 'in_transit', 'departed_facility'],
    ['Arrived at Sort Facility SHENZHEN', 'in_transit', 'arrived_sorting_center'],
    ['Package delivered,In person (Jane Example), Carrier note: Package delivered', 'delivered', 'delivered_to_recipient'],
  ] as const) {
    const event = parseShouwu(changed((rows) => rows.splice(0, rows.length, trace(1775990469, wording))), DELIVERED).events![0]!;
    expect(event, wording).toMatchObject({ description: wording, stage, stage_source: 'carrier_map' });
    expect(scanTemplate('shouwu', { providerCode: null, description: wording, stage })?.id, wording).toBe(template);
  }
  // A title the map knows only with its description reads the same behind the note.
  expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null,
    description: 'Arrived in transit country/region, Carrier note: Arrive attransit country or district.' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  expect(shouwuStage('Example milestone, Carrier note: Example words')?.source).not.toBe('carrier_map');
});

it('keeps one copy of a scan the reply lists with its place and without', () => {
  const rows = (...traces: Row[]) => parseShouwu(changed((list) => list.splice(0, list.length, ...traces)), DELIVERED).events
    ?.map(({ description, location }) => [description, location]);
  expect(rows(trace(1775990469, 'Shipment information received'), trace(1775990469, 'Shipment information received', 'SAMPLE TOWN')))
    .toEqual([['Shipment information received', 'SAMPLE TOWN']]);
  expect(rows(trace(1775990469, 'Shipment information received', 'SAMPLE TOWN'), trace(1775990469, 'Shipment information received')))
    .toEqual([['Shipment information received', 'SAMPLE TOWN']]);
  // Another instant, another wording or two places are scans of their own.
  expect(rows(trace(1775990469, 'Shipment information received', 'SAMPLE TOWN'), trace(1775990409, 'Shipment information received')))
    .toHaveLength(2);
  expect(rows(trace(1775990469, 'Shipment information received', 'SAMPLE TOWN'), trace(1775990469, 'Shipment on the way'))).toHaveLength(2);
  expect(rows(trace(1775990469, 'Shipment on the way', 'SAMPLE TOWN'), trace(1775990469, 'Shipment on the way', 'OTHER TOWN'))).toHaveLength(2);
});

it('reads a milestone title repeated as its description, and a note that repeats its scan, once', () => {
  for (const [twice, once, stage] of [
    ['Out for delivery Out for delivery', 'Out for delivery', 'out_for_delivery'],
    ['Received by local delivery company Received by local  delivery company', 'Received by local delivery company', 'in_transit'],
    ['Delivery attempt unsuccessful, Carrier note: Delivery attempt unsuccessful', 'Delivery attempt unsuccessful', 'failed_attempt'],
    // The delivering carrier's reason follows the milestone in the same row.
    ['Delivery attempt unsuccessful Delivery attempt failure,Address is unknown / wrong', 'Delivery attempt unsuccessful Delivery attempt failure,Address is unknown / wrong', 'failed_attempt'],
    ['Delivery attempt unsuccessful Delivery attempt failure,Wrong phone number', 'Delivery attempt unsuccessful Delivery attempt failure,Wrong phone number', 'failed_attempt'],
  ] as const) {
    const payload = changed((rows) => rows.splice(0, rows.length, trace(1775990469, twice)));
    expect(parseShouwu(payload, DELIVERED).events?.[0]).toMatchObject({ description: once, stage, stage_source: 'carrier_map' });
    const policy = sameInstantIdentityPolicy('shouwu', { supportsScanMatching: true });
    const scan = { stage, description: once, location: 'SAMPLE TOWN', providerCode: '' };
    expect(policy?.matches?.(scan, { ...scan, description: twice })).toBe(true);
  }
  // A title and another description, or a note of its own, stay as written.
  for (const wording of ['Shipment on the way Shipment departed', 'Delivery failed, Carrier note: Recipient absent']) {
    const payload = changed((rows) => rows.splice(0, rows.length, trace(1775990469, wording)));
    expect(parseShouwu(payload, DELIVERED).events?.[0]?.description).toBe(wording);
  }
});

it("reads DPD's Predict notice without the recipient's e-mail address, as a notice, and lets the row stored with it keep its identity", () => {
  const named = 'Predict information sent to: recipient@example.com';
  const at = Date.UTC(2026, 3, 12, 10, 41, 9) / 1000;
  const read = parseShouwu(changed((rows) => rows.splice(0, rows.length, trace(at, named),
    trace(at - 1380, 'Parcel on the way', 'SAMPLE TOWN,AT'))), DELIVERED);
  expect(read.events!.map((event) => [event.description, event.stage, event.stage_source])).toEqual([
    ['Predict information sent', undefined, undefined], ['Parcel on the way', 'in_transit', 'carrier_map']]);
  expect(JSON.stringify(read)).not.toContain('@');
  expect(statusMap.stage(null, 'predict information sent')).toBeUndefined();
  expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: 'Predict information sent' })).toMatchObject({ kind: 'intentional_gap' });
  const policy = sameInstantIdentityPolicy('shouwu', { supportsScanMatching: true });
  const scan = { stage: 'in_transit', description: 'Predict information sent', location: '', providerCode: '' };
  expect(policy?.matches?.(scan, { ...scan, description: named })).toBe(true);
  // Wording without an address stays as written.
  expect(parseShouwu(changed((rows) => rows.splice(0, rows.length, trace(at, 'Notified to the recipient'))), DELIVERED)
    .events?.[0]?.description).toBe('Notified to the recipient');
});

it("reads CTT Express's customer service case as a notice, not a scan", () => {
  expect(statusMap.stage(null, 'cambio nueva fecha de entrega')).toBeUndefined();
  expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: 'Cambio nueva fecha de entrega' })).toMatchObject({ kind: 'intentional_gap' });
});

it("reads CTT Express's record that the promised day passed as the parcel on its way, not a failed round", () => {
  const description = 'Entrega dia siguiente por fecha de compromiso expirada';
  expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  expect(scanTemplate('shouwu', { providerCode: null, description, stage: 'in_transit' })?.id).toBe('delivery_postponed_next_day');
});

it('shows a relayed sentence without the country before it and Shouwu’s label after it, and lets the row stored with them keep its identity', () => {
  for (const [relayed, sentence, stage] of [
    ['FR, Votre envoi est en transit sur nos plateformes logistiques.,运输途中', 'Votre envoi est en transit sur nos plateformes logistiques.', 'in_transit'],
    ['FR, Votre envoi est sur son site de distribution. Nous le préparons pour le mettre en livraison.,null',
      'Votre envoi est sur son site de distribution. Nous le préparons pour le mettre en livraison.', 'out_for_delivery'],
    ['FR, Votre envoi a été distribué dans la boîte à lettres.,签收成功', 'Votre envoi a été distribué dans la boîte à lettres.', 'delivered'],
  ] as const) {
    const payload = changed((rows) => rows.splice(0, rows.length, trace(1775990469, relayed, 'FR')));
    expect(parseShouwu(payload, DELIVERED).events?.[0]).toMatchObject({ description: sentence, location: 'FR', stage, stage_source: 'carrier_map' });
    const policy = sameInstantIdentityPolicy('shouwu', { supportsScanMatching: true });
    const scan = { stage, description: sentence, location: 'FR', providerCode: '' };
    expect(policy?.matches?.(scan, { ...scan, description: relayed })).toBe(true);
  }
  // A sentence with no label after it, or a label in Latin letters, stays as written.
  for (const wording of ['FR, Votre envoi a été distribué.', 'US, Delivered,Front Door']) {
    const payload = changed((rows) => rows.splice(0, rows.length, trace(1775990469, wording)));
    expect(parseShouwu(payload, DELIVERED).events?.[0]?.description).toBe(wording);
  }
});

it('shows a sentence without the label after it where no country opens it, and keeps other Chinese after a comma', () => {
  for (const [relayed, sentence, stage, template] of [
    ["In transit, it's progressing through post network ,运输途中", "In transit, it's progressing through post network", 'in_transit', 'on_the_way'],
    ['PACKAGE RECEIVED AT DHL ECOMMERCE DISTRIBUTION CENTER,运输途中', 'PACKAGE RECEIVED AT DHL ECOMMERCE DISTRIBUTION CENTER', 'in_transit', 'arrived_facility'],
    ['The shipment has been successfully delivered,签收成功', 'The shipment has been successfully delivered', 'delivered', 'delivered'],
  ] as const) {
    const payload = changed((rows) => rows.splice(0, rows.length, trace(1775990469, relayed, 'Sample Town')));
    expect(parseShouwu(payload, DELIVERED).events?.[0], relayed).toMatchObject({ description: sentence, stage, stage_source: 'carrier_map' });
    expect(scanTemplate('shouwu', { providerCode: null, description: sentence, stage })?.id).toBe(template);
    // The row stored with the label has the stage of its sentence, and the scan takes it over.
    expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: relayed })).toEqual({ kind: 'mapped', stage });
    const scan = { stage, description: sentence, location: 'Sample Town', providerCode: '' };
    expect(sameInstantIdentityPolicy('shouwu', { supportsScanMatching: true })?.matches?.(scan, { ...scan, description: relayed })).toBe(true);
  }
  for (const wording of ['Arrived at facility,示例中心', 'Example note, 运输途中的包裹']) {
    const payload = changed((rows) => rows.splice(0, rows.length, trace(1775990469, wording)));
    expect(parseShouwu(payload, DELIVERED).events?.[0]?.description).toBe(wording);
  }
});

it("reads CTT Express's row in Spain without the comma after its title too", () => {
  const description = 'Enviado Te entregaremos tu envío lo antes posible.';
  expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  expect(scanTemplate('shouwu', { providerCode: null, description, stage: 'in_transit' })?.id).toBe('on_the_way');
});

it('leaves a relayed sentence the map has not seen to the shared wording rules', () => {
  const wording = 'FR, Votre envoi est en attente de dédouanement.,运输中';
  const payload = changed((rows) => rows.splice(0, rows.length, trace(1775990469, wording)));
  expect(parseShouwu(payload, DELIVERED).events?.[0]?.stage_source).not.toBe('carrier_map');
});

it('reads a last mile\'s sentences after its town, with its milestone or without, the delivery carrier\'s acceptance as transit', () => {
  for (const [description, stage] of [
    ['Sampleville,Your shipment has arrived at sorting center', 'in_transit'],
    ['Sampleville, Sorting Center Inbound, Your shipment has arrived at sorting center', 'in_transit'],
    ['Sampleville,Your shipment has been processed at sorting center and ready for shipping', 'in_transit'],
    ['Sampleville,Your shipment has been accepted by delivery carrier', 'in_transit'],
    ['Sampleville,Your shipment has arrived at last mile station', 'in_transit'],
    ['Sampleville,Your shipment is out for delivery', 'out_for_delivery'],
    ['签收,Sampleville,Your shipment has been delivered successfully', 'delivered'],
  ] as const) {
    expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
  }
});

it('reads a wording the map knows after an airport\'s code, a town, a town and country, or the country and its code', () => {
  expect(['HKG, Flight departure', 'China-Example, Parcel departed from facility', 'Example, China, Export customs declaration completed',
    'China-Example, parcel arrived at facility', 'Mainland China, CN, Arrived at origin facility', 'Mainland China CN Departed from sort facility',
    'Exampleville, Arrived at sorting center', 'Exampleville, The package left sorting center']
    .map((wording) => shouwuStage(wording)))
    .toEqual(Array(8).fill({ stage: 'in_transit', source: 'carrier_map' }));
  // The forwarder's first scan, after the order data, at the airport's code.
  expect(shouwuStage('SZX, Shipment arrived at facility')).toEqual({ stage: 'accepted', source: 'carrier_map' });
  expect(shouwuStage('HKG, Synthetic wording')?.source).not.toBe('carrier_map');
});

describe('Shouwu International HTTP adapter', () => {
  it('asks the tracking page’s lookup for the whole number through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(text('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new ShouwuTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' swecn 9900-0000-0001 yq ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [[url, init]] = fetcher.mock.calls as [[string, RequestInit]];
    expect(url).toBe(SHOUWU_API);
    expect(JSON.parse(String(init.body))).toEqual({ strs: [DELIVERED] });
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      Accept: 'application/json', 'Content-Type': 'application/json', Origin: 'https://admin.shshouwu.com', Referer: SHOUWU_PAGE,
      'x-locale': 'zh-cn', 'User-Agent': 'SyntheticHost/1.0',
    } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'shouwu', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads a delivered parcel’s scans as wall clocks on Beijing time, newest first, with their places, and its destination', () => {
    const result = parseShouwu(fixture('delivered'), DELIVERED);
    expect(result).toEqual({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered, Front Door', last_update: null, last_update_local: '2026-04-17T01:39:12', expected_delivery: null,
      destination_country: 'US', events: expect.any(Array) });
    expect(result.events!.map((event) => [event.local_time, event.location, event.description, event.stage])).toEqual([
      ['2026-04-17T01:39:12', 'SAMPLE CITY, CA', 'Delivered, Front Door', 'delivered'],
      ['2026-04-16T16:15:14', 'SAMPLE CITY, CA', 'Out for Delivery', 'out_for_delivery'],
      // A post office's ZIP code is a part of its own.
      ['2026-04-16T06:05:28', 'SAMPLE CITY, CA, 99999', 'Arrived at Sorting Facility', 'in_transit'],
      ['2026-04-13T14:20:00', 'EXAMPLE GATEWAY', 'Customs clearance completed', 'in_transit'],
      ['2026-04-12T18:41:09', 'Shanghai', 'Departed from origin airport', 'in_transit'],
      // The scan listed twice counts once.
      ['2026-04-11T10:00:12', '上海', '已出库', 'in_transit'],
      ['2026-04-10T17:30:45', '100 Sample Road', '已入库', 'accepted'],
      ['2026-04-10T11:12:00', undefined, 'Sample Status Note', undefined],
    ]);
    expect(result.events!.every((event) => !('time' in event) && !('provider_code' in event))).toBe(true);
    const json = JSON.stringify(result);
    for (const excluded of ['Sample Desk', 'Sample status text', 'United States', 'TRACE_TYPE', 'TRACE_STATUS']) {
      expect(json).not.toContain(excluded);
    }
  });

  it('reads epoch seconds as numbers or digits, milliseconds as the page does, and checks every clock', () => {
    const result = parseShouwu(changed((traces) => {
      traces.splice(0, traces.length, trace('1776361152', 'Delivered'), trace(1776327314999, 'Out for Delivery'), trace(1776290728, 'Arrived at Sorting Facility'));
    }), DELIVERED);
    expect(result.events!.map((event) => event.local_time)).toEqual(['2026-04-17T01:39:12', '2026-04-16T16:15:14', '2026-04-16T06:05:28']);
    // Equal instants keep the reply's order, newest first.
    const tied = parseShouwu(changed((traces) => {
      traces.splice(0, traces.length, trace(1776361152, 'Delivered'), trace(1776361152, 'Out for Delivery'));
    }), DELIVERED);
    expect(tied.events!.map((event) => event.description)).toEqual(['Delivered', 'Out for Delivery']);
    // The page shows no time for an empty or zero value; such a row places nothing.
    const timeless = parseShouwu(changed((traces) => {
      traces.splice(0, traces.length, trace(null, 'Delivered'), trace(0, 'Delivered'), trace('', 'Delivered'), trace(1776327314, 'Out for Delivery'));
    }), DELIVERED);
    expect(timeless.events!.map((event) => event.description)).toEqual(['Out for Delivery']);
    for (const time of [-1776361152, 1776361152.5, 177636115, 17763611520, '2026-04-16 17:39:12', '1776361152s', true, {}]) {
      expect(() => parseShouwu(changed((traces) => { traces[0]!.traceTime = time; }), DELIVERED), String(time))
        .toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('keeps scans of one instant in the carrier\'s order when it lists them oldest first', () => {
    const result = parseShouwu(changed((traces) => {
      traces.splice(0, traces.length, trace(1776290728, 'Arrived at Sorting Facility'), trace(1776327314, 'Out for Delivery'), trace(1776327314, 'Delivered'));
    }), DELIVERED);
    expect(result.events!.map((event) => event.description)).toEqual(['Delivered', 'Out for Delivery', 'Arrived at Sorting Facility']);
  });

  it('dates Poste Italiane’s notice of the order data on Italy’s clock, on the line to Italy alone', () => {
    const NOTICE = "Order information received. We're expecting your parcel to arrive with us.";
    const events = (country: string, seconds: number) => parseShouwu(changed((traces, order) => {
      order.countryCodeTwo = country;
      traces.splice(0, traces.length, trace(seconds, NOTICE), trace(seconds + 25_200, 'Shipment information received', 'CN'));
    }), DELIVERED).events!;
    // 11:20:30 in Beijing's reading, seven hours behind Beijing in winter and six in summer.
    const winter = Date.parse('2026-01-15T11:20:30+08:00') / 1000, summer = Date.parse('2026-07-15T11:20:30+08:00') / 1000;
    expect(events('IT', winter).find((event) => event.description === NOTICE)).toMatchObject({
      time: '2026-01-15T11:20:30+01:00', local_time: '2026-01-15T11:20:30', time_zone: 'Europe/Rome', time_zone_basis: 'carrier', stage: 'registered' });
    expect(events('IT', summer).find((event) => event.description === NOTICE)).toMatchObject({ time: '2026-07-15T11:20:30+02:00' });
    expect(events('MT', winter).find((event) => event.description === NOTICE)).not.toHaveProperty('time_zone', 'Europe/Rome');
  });

  it('leaves out the round Shouwu adds two hours before the last mile’s delivery', () => {
    const wordings = (round: number) => parseShouwu(changed((traces) => {
      traces.splice(0, traces.length, trace(1776361152, 'Votre envoi a été distribué dans la boîte à lettres.', 'FR'), trace(round, 'Shipment is out for delivery', 'FR'),
        trace(1776290728, 'Votre envoi est en cours de traitement sur le site de tri local.', 'FR'));
    }), DELIVERED).events!.map((event) => event.stage);
    expect(wordings(1776361152 - 7200)).toEqual(['delivered', 'in_transit']);
    // At any other time it is a scan.
    expect(wordings(1776361152 - 7201)).toEqual(['delivered', 'out_for_delivery', 'in_transit']);
    // So it is without the delivery.
    expect(parseShouwu(changed((traces) => {
      traces.splice(0, traces.length, trace(1776361152, 'Shipment is out for delivery', 'FR'));
    }), DELIVERED).events!.map((event) => event.stage)).toEqual(['out_for_delivery']);
  });

  it('lets the tracker’s status decide, refined by the newest staged scan within what the status covers', () => {
    const staged = (status: unknown, traces: Row[]) => parseShouwu(changed((rows, order) => {
      order.traceStatus = status;
      rows.splice(0, rows.length, ...traces);
    }), DELIVERED);
    // In Transit covers the delivery round, Preparing the warehouse taking the parcel.
    expect(staged('TRACE_STATUS_ON_THE_WAY', [trace(1776327314, 'Out for Delivery'), trace(1775990469, 'Departed from origin airport')]))
      .toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map' });
    expect(staged('TRACE_STATUS_ON_THE_WAY', [trace(1775990469, 'Departed from origin airport')]))
      .toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    // The page turns In Transit with the row Shouwu writes two hours after the order data, before
    // anyone has the parcel; a scan the map does not know may be the parcel moving.
    expect(staged('TRACE_STATUS_ON_THE_WAY', [trace(1776361152, 'Carrier received the shipment'), trace(1776353952, 'Shipment information received')]))
      .toMatchObject({ status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map',
        events: [{ stage: 'registered', stage_source: 'carrier_map' }, { stage: 'registered', stage_source: 'carrier_map' }] });
    // One written two days after the order data is the handover itself.
    expect(staged('TRACE_STATUS_ON_THE_WAY', [trace(1776353952 + 2 * 86_400, 'Carrier received the shipment'), trace(1776353952, 'Shipment information received')]))
      .toMatchObject({ status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map',
        events: [{ stage: 'accepted', stage_source: 'carrier_map' }, { stage: 'registered', stage_source: 'carrier_map' }] });
    // So it is in capitals, as some parcels carry both.
    expect(staged('TRACE_STATUS_ON_THE_WAY', [trace(1776353952 + 2 * 86_400, 'CARRIER RECEIVED THE SHIPMENT'), trace(1776353952, 'SHIPMENT INFORMATION RECEIVED')]))
      .toMatchObject({ status: 'in_transit', current_stage: 'accepted', events: [{ stage: 'accepted' }, { stage: 'registered' }] });
    // Nor has anyone the parcel with the pickup its timer writes 12 hours and 18 minutes after the order data; at another time the partner has it.
    const pickup = (after: number) => [trace(1776353952 + after, 'Picked up by Shipping Partner'), trace(1776361152, 'Carrier received the shipment'),
      trace(1776353952, 'Shipment information received')];
    for (const after of [44_279, 44_280]) {
      expect(staged('TRACE_STATUS_ON_THE_WAY', pickup(after))).toMatchObject({ status: 'pending', current_stage: 'registered',
        events: [{ stage: 'registered', stage_source: 'carrier_map' }, { stage: 'registered' }, { stage: 'registered' }] });
    }
    expect(staged('TRACE_STATUS_ON_THE_WAY', pickup(50_000))).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
    // Without a receipt that moved it, the first arrival at a carrier facility is the acceptance; the next is on the way.
    const facility = (at: number) => trace(at, 'Shipment arrived at a carrier facility');
    const received = [trace(1776361152, 'Carrier received the shipment'), trace(1776353952, 'Shipment information received')];
    expect(staged('TRACE_STATUS_ON_THE_WAY', [facility(1776500000), ...received]))
      .toMatchObject({ status: 'in_transit', current_stage: 'accepted', events: [{ stage: 'accepted' }, { stage: 'registered' }, { stage: 'registered' }] });
    expect(staged('TRACE_STATUS_ON_THE_WAY', [facility(1776600000), facility(1776500000), ...received]).events?.map((event) => event.stage))
      .toEqual(['in_transit', 'accepted', 'registered', 'registered']);
    expect(staged('TRACE_STATUS_ON_THE_WAY', [trace(1776361152, 'Carrier received the shipment'), trace(1776353952, 'Shipment information received'),
      trace(1776720000, 'Waybill printed at a partner depot')]))
      .toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(staged('TRACE_STATUS_READY', [trace(1775813445, '已入库')]))
      .toMatchObject({ status: 'in_transit', current_stage: 'accepted', current_stage_source: 'wording:language' });
    // The warehouse's own scans are the parcel at the warehouse, which Preparing covers.
    expect(staged('TRACE_STATUS_READY', [trace(1775990469, 'Package processing completed'), trace(1775813445, 'Arrival processing center')]))
      .toMatchObject({ status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map' });
    expect(staged('TRACE_STATUS_READY', [trace(1775990469, 'Departed from origin airport')]))
      .toMatchObject({ status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map' });
    expect(staged('TRACE_STATUS_FAILED', [trace(1776361152, 'Returned to sender'), trace(1776327314, 'Out for Delivery')]))
      .toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'wording:language' });
    expect(staged('TRACE_STATUS_FAILED', [trace(1776327314, 'Out for Delivery')]))
      .toMatchObject({ status: 'exception', current_stage: 'failed_attempt', current_stage_source: 'carrier_map' });
    // Undelivered while the parcel still moves between facilities, with no round or failure among the scans: they decide.
    expect(staged('TRACE_STATUS_FAILED', [trace(1776327314, 'Arrived at USPS Facility'), trace(1776290728, 'Departed USPS Facility')]))
      .toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    // Nor does a failed round hold the parcel once it moves on: Shouwu keeps the status for days after J&T's next round and departure.
    expect(staged('TRACE_STATUS_FAILED', [trace(1776672000, 'Departed the processing center'), trace(1776400000, 'Out for delivery'),
      trace(1776340000, 'could not be delivered'), trace(1776327314, 'Out for delivery')]))
      .toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    // A move after the parcel was sent back to its sender is its way back: the status stands.
    expect(staged('TRACE_STATUS_FAILED', [trace(1776672000, 'Arrived at USPS Regional Facility'), trace(1776400000, 'Returned to sender'),
      trace(1776327314, 'Out for Delivery')])).toMatchObject({ status: 'exception' });
    // Shouwu's own rows take the parcel through the flight and the clearance abroad, and the
    // delivering partner's pickup from its depot there is no step back to a handover.
    expect(staged('TRACE_STATUS_ON_THE_WAY', [trace(1777710000, 'Your consignment has been picked up'), trace(1777540000, '已交仓扫描'),
      trace(1777450000, '清关完成'), trace(1777370000, '已落地，清关提货中'), trace(1777200000, '二程预计27号的航班'), trace(1777100000, '航班已飞'),
      trace(1776800000, '1013C，申报过港中'), trace(1776500000, 'Package processing completed')]))
      .toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
        events: [{ stage: 'in_transit' }, { stage: 'in_transit' }, { stage: 'in_transit' }, { stage: 'customs' }, { stage: 'in_transit' },
          { stage: 'in_transit' }, { stage: 'in_transit' }, { stage: 'accepted' }] });
    // Delivered is the end: no scan but a return refines it, and no instant dates it.
    const signed = staged('TRACE_STATUS_SIGNED', [trace(1776361152, 'Sample Status Note'), trace(1776327314, 'Out for Delivery')]);
    expect(signed).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Sample Status Note' });
    expect(signed).not.toHaveProperty('delivered_at');
    // A status the map does not know, or none, leaves the newest staged scan; a late booking record is no step back.
    for (const status of ['TRACE_STATUS_SAMPLE', null]) {
      expect(staged(status, [trace(1776361152, 'Shipment information received'), trace(1776327314, 'Out for Delivery')]), String(status))
        .toMatchObject({ current_stage: 'out_for_delivery', current_stage_source: 'carrier_map', last_status_text: 'Shipment information received' });
      const unstaged = staged(status, [trace(1776361152, 'Sample Status Note')]);
      expect(unstaged, String(status)).toMatchObject({ status: 'unknown', last_status_text: 'Sample Status Note' });
      expect(unstaged, String(status)).not.toHaveProperty('current_stage');
    }
  });

  it('reads the flight booked before it flies as a notice on the stage of the scan before it', () => {
    const read = parseShouwu(changed((rows, order) => {
      order.traceStatus = 'TRACE_STATUS_ON_THE_WAY';
      rows.splice(0, rows.length, trace(1777540000, 'Estimated time of take-off'), trace(1777450000, 'The shipment begins at the point of origin.'),
        trace(1777370000, 'The warehouse is currently processing the goods.'));
    }), DELIVERED);
    expect(read.events!.map((event) => [event.stage, event.stage_source])).toEqual([
      ['in_transit', 'none'], ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map']]);
    expect(read).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map', last_status_text: 'Estimated time of take-off' });
  });

  it('reads a round told again on the days after it as a notice on that round, and a round after another scan as a new one', () => {
    const line = 'Shipment is out for delivery | ';
    const read = parseShouwu(changed((rows, order) => {
      order.traceStatus = 'TRACE_STATUS_ON_THE_WAY';
      rows.splice(0, rows.length,
        trace(1777953317, `${line}The delivery round is still open.`, 'FR'),
        trace(1777873441, `${line}The courier has the shipment for delivery.`, 'FR'),
        trace(1777780629, 'The shipment could not be delivered today.', 'FR'),
        trace(1777692113, `${line}The parcel is still out with the courier.`, 'FR'),
        trace(1777617847, `${line}The shipment is on the delivery route.`, 'FR'),
        trace(1777549259, `${line}The out-for-delivery scan is on record.`, 'FR'),
        trace(1777463731, 'Package arrived at destination country', 'FR'));
    }), DELIVERED);
    // The first is the round itself, though it opens with none of the line's own words for it.
    expect(read.events?.map(({ stage, stage_source }) => [stage, stage_source])).toEqual([
      ['out_for_delivery', 'none'], ['out_for_delivery', 'carrier_map'], ['failed_attempt', 'carrier_map'],
      ['out_for_delivery', 'none'], ['out_for_delivery', 'none'], ['out_for_delivery', 'carrier_map'], ['in_transit', 'carrier_map']]);
    expect(read).toMatchObject({ current_stage: 'out_for_delivery', current_stage_source: 'carrier_map' });
  });

  it("reads the flight's planned landing after its departure as a notice on the departure's stage", () => {
    const read = parseShouwu(changed((rows, order) => {
      order.traceStatus = 'TRACE_STATUS_ON_THE_WAY';
      rows.splice(0, rows.length, trace(1777540000, 'Estimated time of arrival of the flight May 1st'),
        trace(1777450000, 'Actual departure date of the flight April 30th'), trace(1777370000, 'Export customs declaration completed'));
    }), DELIVERED);
    expect(read.events!.map((event) => [event.stage, event.stage_source])).toEqual([
      ['in_transit', 'none'], ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map']]);
  });

  it('reads the inspection at the border with Hong Kong as customs, and its release with the flight booked again as transit', () => {
    const read = parseShouwu(changed((rows, order) => {
      order.traceStatus = 'TRACE_STATUS_ON_THE_WAY';
      rows.splice(0, rows.length, trace(1777540000, '中港查验放行 重新安排1月2日航班'), trace(1777450000, '中港查验清关中'),
        trace(1777370000, 'Export Clearance'));
    }), DELIVERED);
    expect(read.events!.map((event) => [event.stage, event.stage_source])).toEqual([
      ['in_transit', 'carrier_map'], ['customs', 'carrier_map'], ['in_transit', 'carrier_map']]);
    expect(read).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    for (const description of ['中港查验放行', '中港查验放行，重新安排12月3日航班']) {
      expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: '中港查验放行 重新安排航班' })).toEqual({ kind: 'unknown' });
  });

  it('reads a status without scans as a summary, and a parcel with neither as no history', () => {
    expect(parseShouwu(changed((traces, order) => { order.traceStatus = 'TRACE_STATUS_READY'; traces.splice(0); }), DELIVERED)).toEqual({
      status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map', provider_code: 'TRACE_STATUS_READY',
      last_status_text: 'Preparing', last_update: null, expected_delivery: null, destination_country: 'US', summary_only: true, events: [] });
    expect(parseShouwu(changed((_traces, order, whole) => { delete (whole.data[0] as Row).traces; order.countryCodeTwo = 'United States'; }), DELIVERED))
      .toMatchObject({ current_stage: 'delivered', summary_only: true, last_status_text: 'Delivered' });
    for (const status of ['TRACE_STATUS_SAMPLE', null]) {
      expect(() => parseShouwu(changed((traces, order) => { order.traceStatus = status; traces.splice(0); }), DELIVERED), String(status))
        .toThrow(NoHistoryError);
    }
    // Rows without wording or a time place nothing.
    expect(() => parseShouwu(changed((traces, order) => {
      order.traceStatus = null;
      traces.splice(0, traces.length, trace(1776361152, ''), trace(1776361152, null), trace(null, 'Delivered'));
    }), DELIVERED)).toThrow(NoHistoryError);
  });

  it('names Colis Privé as the carrier that delivers a parcel its relayed notices name it for, without its number to ask it', () => {
    const relayed = parseShouwu(changed((traces, order) => {
      order.countryCodeTwo = 'FR';
      traces.push(trace(1775790000, 'Your package is in transit to Colis Privé'));
    }), DELIVERED);
    expect(relayed).toMatchObject({ destination_country: 'FR', delivery_carrier: 'colis-prive' });
    expect(relayed).not.toHaveProperty('delivery_tracking_number');
    expect(deliveryHandoff('shouwu', DELIVERED, relayed, 'FR')).toBeNull();
    expect(parseShouwu(fixture('delivered'), DELIVERED)).not.toHaveProperty('delivery_carrier');
  });

  it("dates Colis Privé's notices, which name no place, on Paris's clock, after the order they tell of", () => {
    const rows = (written?: string) => parseShouwu(changed((traces, order) => {
      order.countryCodeTwo = 'FR';
      const notice = (at: string, words: string) => ({ ...trace(Date.parse(at) / 1000, words), ...(written ? { createTs: Date.parse(written) } : {}) });
      traces.splice(0, traces.length,
        notice('2026-12-11T11:30:00+08:00', 'Your parcel has been prepared by your web merchant. It will soon be delivered to Colis Privé.'),
        trace(Date.parse('2026-12-11T18:17:41+08:00') / 1000, 'Shipment information received', 'CN'),
        notice('2026-12-12T23:30:00+08:00', 'Your package is in transit to Colis Privé'));
    }), DELIVERED).events!.map((event) => [event.description!.slice(0, 20), event.time ?? event.local_time, event.time_zone, event.stage]);
    const inOrder = [
      ['Your package is in t', '2026-12-12T23:30:00+01:00', 'Europe/Paris', 'accepted'],
      ['Your parcel has been', '2026-12-11T11:30:00+01:00', 'Europe/Paris', 'registered'],
      ['Shipment information', '2026-12-11T18:17:41', undefined, 'registered'],
    ];
    expect(rows()).toEqual(inOrder);
    expect(rows('2026-12-14T10:00:00Z')).toEqual(inOrder);
    // Written before that hour in Paris: the row's own instant stands.
    expect(rows('2026-12-11T05:00:00Z').find(([words]) => words === 'Your parcel has been')).toEqual(
      ['Your parcel has been', '2026-12-11T11:30:00+08:00', 'Asia/Shanghai', 'registered']);
  });

  it("dates Colis Privé's notice of the sender's data on Paris's clock in either language", () => {
    for (const words of ["Votre colis est en cours de préparation par l'expéditeur. Il nous sera confié prochainement",
      'Your package is being prepared by the sender and will be handed over to us soon']) {
      const events = parseShouwu(changed((traces, order) => {
        order.countryCodeTwo = 'FR';
        traces.splice(0, traces.length, trace(Date.parse('2026-12-10T06:41:12+08:00') / 1000, words),
          trace(Date.parse('2026-12-10T13:41:11+08:00') / 1000, 'Shipment information received', 'CN'));
      }), DELIVERED).events!;
      expect(events.map((event) => [event.description, event.time ?? event.local_time, event.stage]), words).toEqual([
        [words, '2026-12-10T06:41:12+01:00', 'registered'], ['Shipment information received', '2026-12-10T13:41:11', 'registered']]);
    }
  });

  it('reads only the tracker’s empty answer as not found, and only the entries naming the whole number asked', () => {
    expect(() => parseShouwu(fixture('not-found'), UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // The reply names another number only.
    for (const number of [OTHER, `${DELIVERED}1`, DELIVERED.slice(2), '']) {
      expect(() => parseShouwu(changed((_traces, order) => { order.orderNo = number; }), DELIVERED), number)
        .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    // Beside another number's entry, ours is read; the number is matched in capitals without spaces.
    const mixed = changed((_traces, _order, whole) => {
      whole.data.unshift({ order: { orderNo: OTHER, traceStatus: 'TRACE_STATUS_READY' }, traces: [trace(1776400000, 'Sample Status Note')] });
      whole.data[1]!.order.orderNo = 'swecn990000000001yq ';
    });
    expect(parseShouwu(mixed, DELIVERED)).toMatchObject({ current_stage: 'delivered', last_update_local: '2026-04-17T01:39:12' });
    // Of two entries under the number, the one with the newest scan is the parcel.
    const twice = changed((_traces, _order, whole) => {
      whole.data.push({ order: { orderNo: DELIVERED, traceStatus: 'TRACE_STATUS_ON_THE_WAY' }, traces: [trace(1776400000, 'Departed from origin airport')] },
        { order: { orderNo: DELIVERED, traceStatus: 'TRACE_STATUS_READY' }, traces: [] });
    });
    expect(parseShouwu(twice, DELIVERED)).toMatchObject({ current_stage: 'in_transit', last_update_local: '2026-04-17T12:26:40' });
    expect(parseShouwu(twice, DELIVERED)).not.toHaveProperty('destination_country');
  });

  it('keeps a failed lookup apart, and rejects a changed reply', () => {
    for (const payload of [{ result: { code: 500 } }, { result: { code: 505, message: 'Content-Type not supported' } }, { result: { code: 1000 }, data: [] }]) {
      expect(() => parseShouwu(payload, DELIVERED), JSON.stringify(payload)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    for (const change of [
      (_traces: Row[], order: Row) => { delete order.orderNo; },
      (_traces: Row[], order: Row) => { order.orderNo = 990000000001; },
      (_traces: Row[], order: Row) => { order.traceStatus = 7; },
      (_traces: Row[], order: Row) => { order.traceStatus = 'Delivered'; },
      (_traces: Row[], order: Row) => { order.countryCodeTwo = ['US']; },
      (traces: Row[]) => { traces[0]!.traceDesc = 7; },
      (traces: Row[]) => { traces[0]!.traceLocation = ['SAMPLE CITY']; },
      (traces: Row[]) => { traces.push('scan' as unknown as Row); },
      (traces: Row[]) => { traces.push(...Array.from({ length: 500 }, () => trace(1776290728, 'Arrived at Sorting Facility'))); },
      (_traces: Row[], _order: Row, whole: Reply) => { (whole.data[0] as Row).traces = {}; },
      (_traces: Row[], _order: Row, whole: Reply) => { (whole.data[0] as Row).order = null; },
      (_traces: Row[], _order: Row, whole: Reply) => { whole.data.push(null as unknown as Entry); },
      (_traces: Row[], _order: Row, whole: Reply) => { whole.data.push(...Array.from({ length: 20 }, () => ({ order: { orderNo: OTHER }, traces: [] }))); },
      (_traces: Row[], _order: Row, whole: Reply) => { delete (whole as Row).data; },
      (_traces: Row[], _order: Row, whole: Reply) => { (whole as Row).data = {}; },
      (_traces: Row[], _order: Row, whole: Reply) => { whole.result.code = '0'; },
      (_traces: Row[], _order: Row, whole: Reply) => { delete (whole as Row).result; },
    ]) expect(() => parseShouwu(changed(change), DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    for (const payload of [null, [], 'reply', {}]) expect(() => parseShouwu(payload, DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps the newest hundred scans of a long history and says it cut the rest', () => {
    const result = parseShouwu(changed((traces) => {
      traces.splice(0, traces.length, ...Array.from({ length: 120 }, (_, index) => trace(1775000000 + index * 60, 'Arrived at Sorting Facility')));
    }), DELIVERED);
    expect(result.events).toHaveLength(100);
    expect(result).toMatchObject({ history_truncated: true, last_update_local: '2026-04-01T09:32:20' });
  });

  it('keeps an unknown number, a failed lookup, a moved route, a browser check and a broken reply apart', async () => {
    const lookup = (body: string, init?: ResponseInit) => carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init))).track({ number: UNKNOWN });
    await expect(lookup(text('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(JSON.stringify({ result: { code: 500 } }))).rejects.toMatchObject({ kind: 'indeterminate' });
    // The lookup answers every number with HTTP 200: a 404, as for a renamed route, or a redirect is a moved route.
    await expect(lookup(JSON.stringify({ status: 404, error: 'Not Found', path: '/order/PubOrder/getOrderTrace' }), { status: 404 }))
      .rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'https://admin.shshouwu.com/login.html' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>'))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><head><title>Attention Required! | Cloudflare</title></head></html>')).rejects.toMatchObject({ kind: 'challenge' });
    // The tracking page, or an empty body, in place of the reply.
    await expect(lookup('<!DOCTYPE html><html lang=en><head><title>包裹追踪</title></head></html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('')).rejects.toMatchObject({ kind: 'schema' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [502, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s, without a retry', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
      await expect(carrier(fetcher).track({ number: DELIVERED })).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledOnce();
    });

  it('refuses numbers Shouwu does not issue, and pre-aborted or spent lookups, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', 'SWECN9900000001YQ', 'SWECN99000000001YQ', 'SWECN9900000000011YQ', 'SWEUS990000000001YQ', 'SWECN990000000001', '990000000001', `SWECN${'0'.repeat(70)}YQ`]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: DELIVERED }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    await expect(carrier(fetcher).track({ number: DELIVERED }, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeShouwuNumber('swecn-990000-000001-yq')).toBe(DELIVERED);
  });

  it('sends a read that fails to connect or hangs once more inside the budget', async () => {
    fakeBudgetClock();
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply(text('delivered')));
    await expect(carrier(flaky).track({ number: DELIVERED })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const started = performance.now();
    const slow = delayedFetcher([{ afterMs: Infinity }, { afterMs: Infinity }]);
    const spent = expect(carrier(slow.fetcher).track({ number: DELIVERED }, { budgetMs: 120 })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120);
    await spent;
    expect(slow.fetcher).toHaveBeenCalledTimes(2);
    // Half of the budget, then the retry until it ends.
    expect(slow.ended.map((at) => at - started)).toEqual([60, 120]);
    const large = vi.fn<typeof fetch>().mockResolvedValue(new Response(new Uint8Array(256 * 1024 + 1)));
    await expect(carrier(large).track({ number: DELIVERED })).rejects.toThrow('unexpectedly large');
  });

  it('recognizes a number the tracker knows, and not one it does not know or Shouwu does not issue', async () => {
    const recognize = (body: string) => carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body))).recognize!(DELIVERED);
    await expect(recognize(text('delivered'))).resolves.toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2026-04-17T01:39:12', finished: true });
    await expect(recognize(text('not-found'))).resolves.toEqual({ known: false });
    const fetcher = vi.fn<typeof fetch>();
    await expect(carrier(fetcher).recognize!('SWECN99000000001YQ')).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
    await expect(recognize(JSON.stringify({ result: { code: 500 } }))).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('answers a lookup for a Shouwu number from its own tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url) === SHOUWU_API
      ? reply(text('delivered')) : new Response('', { status: 503 })));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'shouwu', source: 'shouwu', result: { current_stage: 'delivered', destination_country: 'US' } });
    expect(answer.result.events[0]).toMatchObject({ local_time: '2026-04-17T01:39:12', description: 'Delivered, Front Door' });
    expect(fetcher.mock.calls.filter(([url]) => String(url) === SHOUWU_API)).toHaveLength(1);
  });

  it('dates each Beijing wall clock on its place’s zone, so a flight out of Shanghai lasts as long as it did', async () => {
    const flown = changed((traces, order) => {
      order.countryCodeTwo = 'DE';
      traces.splice(0, traces.length, trace(1775950200, 'Arrived at airport of Destination', 'Frankfurt'),
        trace(1775930400, 'Departed from export airport', 'Shanghai'), trace(1775900000, 'Package processing completed'));
    });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url) === SHOUWU_API
      ? reply(JSON.stringify(flown)) : new Response('', { status: 503 })));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'shouwu' }, { budgetMs: 3000 });
    expect(answer.result.events.map((event) => [event.local_time, event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-04-12T07:30:00', '2026-04-12T07:30:00+02:00', 'Europe/Berlin', 'place'],
      ['2026-04-12T02:00:00', '2026-04-12T02:00:00+08:00', 'Asia/Shanghai', 'place'],
      // A scan without a place takes the clock of the nearest one that has one: in China, its instant is the epoch's.
      ['2026-04-11T17:33:20', '2026-04-11T17:33:20+08:00', 'Asia/Shanghai', 'neighbour'],
    ]);
  });

  it('dates DHL’s notice without a place on Germany’s clock, though the parcel is still in China', () => {
    const noticed = changed((traces, order) => {
      order.countryCodeTwo = 'DE';
      traces.splice(0, traces.length, trace(1775930400, 'Departed from export airport', 'Shanghai'),
        trace(1775850000, 'The shipment is in transit to DHL.'),
        trace(1775820000, 'The instruction data for this shipment have been provided by the sender to DHL electronically'),
        trace(1775790000, 'Shipment information received', 'CN'));
    });
    const events = parseShouwu(noticed, DELIVERED).events!;
    expect(events.find((event) => event.description!.startsWith('The instruction data')))
      .toMatchObject({ time: '2026-04-10T19:20:00+02:00', time_zone: 'Europe/Berlin', time_zone_basis: 'carrier' });
    expect(events.find((event) => event.description!.startsWith('The shipment is in transit')))
      .toMatchObject({ time: '2026-04-11T03:40:00+02:00', time_zone: 'Europe/Berlin' });
  });

  it('keeps the epoch as the instant of an agent’s note, iMile’s rows and an agent’s rows under an airport, but not the airline’s', async () => {
    const abroad = changed((traces, order) => {
      order.countryCodeTwo = 'IT';
      // The agent's rows come a day after the airline's and the arrival, so that every row keeps its order.
      traces.splice(0, traces.length, trace(1775950200 + 86400, '【ROM 10】Shipment out for delivery.', 'IT'),
        trace(1775946600 + 86400, '<User not at home>', 'IT'), trace(1775943000 + 86400, '因中港查验延误，需安排新航班。', 'GB'),
        trace(1775939400 + 86400, 'Flight arrival', 'MXP'), { ...trace(1775935800, 'Arrived at airport of Destination', 'MXP'), traceType: 'TRACE_TYPE_HEAD' },
        trace(1775932200, 'Shipment arrived in the destination country', 'IT'), trace(1775928600, '其他 | Shipment Announced', 'GB'));
    });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url) === SHOUWU_API
      ? reply(JSON.stringify(abroad)) : new Response('', { status: 503 })));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'shouwu' }, { budgetMs: 3000 });
    expect(answer.result.events.map((event) => [event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-04-13T07:30:00+08:00', 'Asia/Shanghai', 'carrier'],
      ['2026-04-13T06:30:00+08:00', 'Asia/Shanghai', 'carrier'],
      ['2026-04-13T05:30:00+08:00', 'Asia/Shanghai', 'carrier'],
      ['2026-04-13T04:30:00+08:00', 'Asia/Shanghai', 'carrier'],
      ['2026-04-12T03:30:00+02:00', 'Europe/Rome', 'place'],
      ['2026-04-12T02:30:00+02:00', 'Europe/Rome', 'place'],
      // A partner's row in English under the destination's code keeps its place's clock.
      ['2026-04-12T01:30:00+01:00', 'Europe/London', 'place'],
    ]);
    expect(answer.result.last_update).toBe('2026-04-13T07:30:00+08:00');
  });

  it("ends iMile's round with the remark that it was not completed, not with the parcel back at its station hours later", () => {
    const round = (remark: string) => parseShouwu(changed((traces, order) => {
      order.countryCodeTwo = 'IT';
      traces.splice(0, traces.length, trace(1775968200 + 86400, '【ROM 10】 Back To DS.', 'IT'), trace(1775950200 + 86400, remark, 'IT'),
        trace(1775943000 + 86400, '【ROM 10】Shipment out for delivery.', 'IT'), trace(1775932200, 'Shipment arrived in the destination country', 'IT'));
    }), DELIVERED).events!.slice(0, 2).map((event) => [event.stage, event.stage_source]);
    expect(round('<Route not completed>')).toEqual([['in_transit', 'carrier_map'], ['in_transit', 'carrier_map']]);
    // A reason of iMile's for a round that failed: its return to the station tells that attempt again.
    expect(round('<Traffic, Strike, Bad weather >')).toEqual([['failed_attempt', 'none'], ['failed_attempt', 'carrier_map']]);
  });

  it('reads an agent’s rows abroad on their place’s clock once its flight would land hours too early on Beijing’s', async () => {
    // Live shape: an agent's flight left Guangzhou at 03:23 and landed at Amsterdam at 07:51, which no flight does in four hours.
    const times = async (traces: Row[], country = 'ES') => {
      const flown = changed((rows, order) => { order.countryCodeTwo = country; rows.splice(0, rows.length, ...traces); });
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url) === SHOUWU_API
        ? reply(JSON.stringify(flown)) : new Response('', { status: 503 })));
      const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'shouwu' }, { budgetMs: 3000 });
      return answer.result.events.map((event) => [event.time, event.time_zone_basis]);
    };
    const landing = 1775951460; // 12 April 2026, 07:51 on Beijing's clock.
    const flight = [trace(landing + 12 * 3600, 'Customs clearance has been completed', 'AMS'),
      trace(landing + 3900, 'NOA received', 'AMS'), trace(landing, 'Flight arrival', 'AMS'), trace(landing - 16080, 'Flight departure', 'CAN')];
    expect(await times(flight)).toEqual([['2026-04-12T19:51:00+02:00', 'place'], ['2026-04-12T08:56:00+02:00', 'place'],
      ['2026-04-12T07:51:00+02:00', 'place'], ['2026-04-12T03:23:00+08:00', 'carrier']]);
    // Its milestones without a place follow the flight too.
    expect(await times([trace(landing + 20 * 3600, 'Shipment started the customs clearance process at destination'),
      trace(landing, 'Shipment arrived in the destination country'), trace(landing - 16080, 'Shipment of Flight departure', 'SZX')])).toEqual([
      ['2026-04-13T03:51:00+02:00', 'destination'], ['2026-04-12T07:51:00+02:00', 'destination'], ['2026-04-12T03:23:00+08:00', 'carrier']]);
    // Rows written before that clock, a flight long enough on Beijing's, and one to a country near China keep the epoch's instant.
    const early = flight.map((row) => ({ ...row, createTs: (row.traceTime as number) + 60 }));
    expect((await times(early)).map(([, basis]) => basis)).toEqual(['carrier', 'carrier', 'carrier', 'carrier']);
    expect((await times([...flight.slice(0, 3), trace(landing - 12 * 3600, 'Flight departure', 'CAN')])).map(([, basis]) => basis))
      .toEqual(['carrier', 'carrier', 'carrier', 'carrier']);
    expect((await times(flight.map((row) => ({ ...row, traceLocation: row.traceLocation === 'AMS' ? 'NRT' : 'CAN' })), 'JP')).map(([, basis]) => basis))
      .toEqual(['carrier', 'carrier', 'carrier', 'carrier']);
  });

  it('keeps the epoch as the instant of a row under a country\'s code or without a place that was written before its wall clock there', async () => {
    // Live shape: a flight's arrival under US, written five hours after its epoch, read on New York's clock came thirteen hours after it.
    const written = changed((traces, order) => {
      order.countryCodeTwo = 'US';
      traces.splice(0, traces.length, { ...trace(1775950200, 'Out for Delivery', null), createTs: (1775950200 + 9000) * 1000 },
        { ...trace(1775939400, 'Flight arrival', 'US'), createTs: (1775939400 + 18000) * 1000 },
        { ...trace(1775932200, 'Currently undergoing customs clearance in the destination country', 'US'), createTs: (1775932200 + 259200) * 1000 },
        { ...trace(1775900000, 'Departed from export airport', 'Shanghai'), createTs: (1775900000 + 60) * 1000 });
    });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url) === SHOUWU_API
      ? reply(JSON.stringify(written)) : new Response('', { status: 503 })));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'shouwu' }, { budgetMs: 3000 });
    expect(answer.result.events.map((event) => [event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-04-12T07:30:00+08:00', 'Asia/Shanghai', 'carrier'],
      ['2026-04-12T04:30:00+08:00', 'Asia/Shanghai', 'carrier'],
      // Written days later, its wall clock may be New York's, but there it would come after the round out for delivery
      // and the flight's arrival read at their epochs: it is read at its epoch too.
      ['2026-04-12T02:30:00+08:00', 'Asia/Shanghai', 'carrier'],
      ['2026-04-11T17:33:20+08:00', 'Asia/Shanghai', 'place'],
    ]);
  });

  it('reads a US last mile’s rows at their epochs once one that names its town was written before its digits came there', async () => {
    // Live shape: a day's first rows written together a day late, then each facility's scan minutes after its epoch.
    const noon = 1775966400; // 12 April 2026, 12:00 on Beijing's clock, 23:00 the day before in Chicago.
    const late = noon + 86_400;
    const read = async (prompt: number, country = 'US') => {
      const written = changed((traces, order) => {
        order.countryCodeTwo = country;
        traces.splice(0, traces.length, { ...trace(noon + 90_000, 'Out for Delivery', 'SAMPLE TOWN, OK'), createTs: noon + 90_000 + prompt },
          { ...trace(noon + 87_000, 'Departed USPS Facility', 'EXAMPLE CITY OK DISTRIBUTION CENTER'), createTs: noon + 87_000 + prompt },
          { ...trace(noon + 20_000, 'In Transit to Next Facility', 'US'), createTs: late },
          { ...trace(noon, 'Departed USPS Facility', 'SAMPLE CITY IL DISTRIBUTION CENTER'), createTs: late },
          { ...trace(noon - 172_800, 'Departed from export airport', 'Shanghai'), createTs: noon });
      });
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url) === SHOUWU_API
        ? reply(JSON.stringify(written)) : new Response('', { status: 503 })));
      const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'shouwu' }, { budgetMs: 3000 });
      return answer.result.events.map((event) => [event.time, event.time_zone_basis]);
    };
    const instants = [['2026-04-13T13:00:00+08:00', 'carrier'], ['2026-04-13T12:10:00+08:00', 'carrier'], ['2026-04-12T17:33:20+08:00', 'carrier'],
      ['2026-04-12T12:00:00+08:00', 'carrier'], ['2026-04-10T12:00:00+08:00', 'place']];
    expect(await read(120)).toEqual(instants);
    // Written once the digits had come there, or on UTC's clock, they are that place's as before.
    const digits = [['2026-04-13T13:00:00-05:00', 'place'], ['2026-04-13T12:10:00-05:00', 'place'], ['2026-04-12T17:33:20-05:00', 'neighbour'],
      ['2026-04-12T12:00:00-05:00', 'place'], ['2026-04-10T12:00:00+08:00', 'place']];
    expect(await read(14 * 3600)).toEqual(digits);
    expect(await read(8 * 3600 + 60)).toEqual(digits);
  });

  it('reads iMile’s rows six hours less from the write on that repeats them six hours later', async () => {
    // Live shape: iMile's scans in Europe went in on their own clock, then a day's batch gave them all again on Beijing's
    // with the summer offset, and every later row, the delivery among them, came on that clock alone.
    const START = 1766300000; // 21 December 2025, 14:53:20 on Beijing's clock.
    const at = (epoch: number, wording: string, place: string | null, written: number): Row => ({ ...trace(epoch, wording, place), createTs: written * 1000 });
    const LATE = 6 * 3600;
    const batch = START + 40 * 3600;
    const read = async (rows: Row[]) => {
      const doubled = changed((traces, order) => { order.countryCodeTwo = 'DE'; traces.splice(0, traces.length, ...rows); });
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url) === SHOUWU_API
        ? reply(JSON.stringify(doubled)) : new Response('', { status: 503 })));
      const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'shouwu' }, { budgetMs: 3000 });
      return answer.result.events.map((event) => [event.time, event.stage]);
    };
    const landed = at(START - 48 * 3600, 'Shipment arrived in the destination country', null, START - 47 * 3600);
    const first = [at(START + 18 * 3600, 'Out for delivery', 'Sample01', START + 30 * 3600), at(START, 'Arrival at the processing center', 'Sample01', START + 12 * 3600)];
    const again = [at(START + 18 * 3600 + LATE, 'Out for delivery', 'Sample01', batch + 1), at(START + LATE, 'Arrival at the processing center', 'Sample01', batch)];
    const alone = [at(START + 47 * 3600 + LATE, 'This parcel has been delivered', 'Sample02', batch + 20 * 3600),
      at(START + 25 * 3600 + LATE, '<User not at home>', 'Sample01', batch + 1)];
    expect(await read([alone[0]!, alone[1]!, again[0]!, first[0]!, again[1]!, first[1]!, landed])).toEqual([
      ['2025-12-23T13:53:20+01:00', 'delivered'],
      ['2025-12-22T15:53:20+01:00', 'failed_attempt'],
      ['2025-12-22T08:53:20+01:00', 'out_for_delivery'],
      ['2025-12-21T14:53:20+01:00', 'in_transit'],
      ['2025-12-19T14:53:20+08:00', 'in_transit'],
    ]);
    // Nothing repeated, or repeated at another distance, and every row keeps its clock.
    expect((await read([alone[0]!, first[0]!, first[1]!, landed]))[0]).toEqual(['2025-12-23T19:53:20+01:00', 'delivered']);
    expect((await read([alone[0]!, at(START + LATE + 60, 'Arrival at the processing center', 'Sample01', batch), first[1]!, landed])).slice(0, 3).map(([time]) => time))
      .toEqual(['2025-12-23T19:53:20+01:00', '2025-12-21T20:54:20+01:00', '2025-12-21T14:53:20+01:00']);
  });

  it('keeps the epoch as the instant of an agent’s milestones without a place, however late it wrote them', async () => {
    // Live shapes: an agent's arrival, clearances and round out for delivery, an hour or two apart on their epochs. Written
    // minutes after their epochs, the first three cannot be Madrid's wall clocks; the round, written hours later, would have
    // come seven hours after them on Madrid's clock. A batch written a day later was read on the destination's clock whole.
    const milestones = [[1775950200, 'Shipment is out for delivery'], [1775944800, 'Shipment completed the customs clearance process at destination'],
      [1775939400, 'Shipment started the customs clearance process at destination'], [1775934000, 'Shipment arrived in the destination country']] as const;
    const read = async (written: (epoch: number, index: number) => number) => {
      const late = changed((traces, order) => {
        order.countryCodeTwo = 'ES';
        traces.splice(0, traces.length, ...milestones.map(([epoch, wording], index) => ({ ...trace(epoch, wording, null), createTs: written(epoch, index) * 1000 })));
      });
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url) === SHOUWU_API
        ? reply(JSON.stringify(late)) : new Response('', { status: 503 })));
      const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'shouwu' }, { budgetMs: 3000 });
      return answer.result.events.map((event) => [event.time, event.time_zone, event.time_zone_basis]);
    };
    const onEpochs = [['2026-04-12T07:30:00+08:00', 'Asia/Shanghai', 'carrier'], ['2026-04-12T06:00:00+08:00', 'Asia/Shanghai', 'carrier'],
      ['2026-04-12T04:30:00+08:00', 'Asia/Shanghai', 'carrier'], ['2026-04-12T03:00:00+08:00', 'Asia/Shanghai', 'carrier']];
    expect(await read((epoch, index) => epoch + (index === 0 ? 47_000 : 1200))).toEqual(onEpochs);
    expect(await read(() => 1775950200 + 86_400)).toEqual(onEpochs);
  });

  it('reads an agent’s round without a place as the hand-over to the last mile, and the round that names its place as the round', () => {
    // Live shape: the milestone comes an hour and a half after the clearance, days before the delivery.
    const parcel = (place: string | null, status = 'TRACE_STATUS_ON_THE_WAY') => parseShouwu(changed((traces, order) => {
      order.traceStatus = status;
      traces.splice(0, traces.length, trace(1775950200, 'Shipment is out for delivery', place),
        trace(1775944800, 'Shipment completed the customs clearance process at destination', null));
    }), DELIVERED);
    expect(parcel(null)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Handed over to the delivery carrier',
      events: [{ stage: 'in_transit', stage_source: 'carrier_map', description: 'Handed over to the delivery carrier', original_description: 'Shipment is out for delivery' }, {}] });
    expect(parcel('DE')).toMatchObject({ current_stage: 'out_for_delivery', events: [{ stage: 'out_for_delivery', description: 'Shipment is out for delivery' }, {}] });
    // It takes over the row stored in the round's words without a place, and no round that names one.
    const policy = sameInstantIdentityPolicy('shouwu', { supportsScanMatching: true })!;
    const stored = { stage: 'in_transit', description: 'Shipment is out for delivery', location: '', providerCode: '' };
    const shown = { ...stored, description: 'Handed over to the delivery carrier' };
    expect([stored, { ...stored, stage: 'out_for_delivery' }, { ...stored, location: 'DE' }, { ...stored, description: 'Arrived at sorting center' }]
      .map((row) => policy.matches!(shown, row))).toEqual([true, true, false, false]);
    // It bears out no failed delivery either.
    expect(parcel(null, 'TRACE_STATUS_FAILED').current_stage).toBe('in_transit');
  });

  describe('an agent’s timer', () => {
    // Live shape: the timer's job, every ten minutes, writes each step within a minute of its clock, whole hours after the
    // one before, from the export clearance to a delivery no carrier made; the intake is a scan, written as it is made.
    const INTAKE = 1775900000;
    const START = INTAKE + 12 * 3600 + 35;
    const row = (hours: number, wording: string, place: string, late = 40): Row => ({ ...trace(START + hours * 3600, wording, place), createTs: (START + hours * 3600 + late) * 1000 });
    const STORY = [
      [0, 'Shipment started the customs clearance process at origin', 'sz'], [24, 'Shipment arrived in the destination country', 'US'],
      [37, 'Shipment started the customs clearance process at destination', 'US'], [61, 'completed the customs clearance process at destination', 'US'],
      [85, 'During transportation', 'US'], [109, 'During delivery', 'US'], [135, 'Shipment delivered to customer', 'US'],
    ] as const;
    const parcel = (steps: number, status: string, extra: Row[] = []) => changed((traces, order) => {
      order.countryCodeTwo = 'US';
      order.traceStatus = status;
      traces.splice(0, traces.length, ...extra, ...STORY.slice(0, steps).map(([hours, wording, place]) => row(hours, wording, place)).reverse());
    });
    const intake: Row = { ...trace(INTAKE, '到达收货点', 'CN'), createTs: INTAKE * 1000 };
    const data: Row = { traceTime: INTAKE - 50_000, traceDesc: 'Shipment information received', traceLocation: 'CN', traceType: 'TRACE_TYPE_OPERATE' };

    it('holds its rows back as written ahead, its delivery included, whatever the status says', () => {
      const read = parseShouwu(parcel(7, 'TRACE_STATUS_SIGNED', [intake, data]), DELIVERED);
      expect(read).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_status_text: '到达收货点', destination_country: 'US' });
      expect(read.events!.map((event) => event.description)).toEqual(['到达收货点', 'Shipment information received']);
      expect(read.written_ahead).toHaveLength(7);
      expect(read.planned_events).toHaveLength(7);
      expect(read.planned_events).toMatchObject([{ description: STORY[0][1], location: 'sz' }, {}, {}, {}, {}, {},
        { description: 'Shipment delivered to customer', location: 'US', stage: 'delivered', time: DateTime.fromSeconds(START + 135 * 3600, { zone: 'Asia/Shanghai' }).toISO({ suppressMilliseconds: true }) }]);
      // On the order data alone the parcel is registered, from the timer's first step on.
      for (const steps of [1, 2, 6]) {
        expect(parseShouwu(parcel(steps, 'TRACE_STATUS_ON_THE_WAY', [data]), DELIVERED), String(steps)).toMatchObject({ current_stage: 'registered', events: [{ description: 'Shipment information received' }] });
      }
    });

    it('reads an answer with nothing else as no history, with its steps', () => {
      expect(() => parseShouwu(parcel(7, 'TRACE_STATUS_SIGNED'), DELIVERED))
        .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'written_ahead' }));
    });

    it('keeps a last mile’s scans beside them', () => {
      const scan = { ...trace(START + 120 * 3600 + 1234, 'Arrived at USPS facility', 'SAMPLE TOWN, WI 00000'), createTs: (START + 140 * 3600) * 1000 };
      expect(parseShouwu(parcel(7, 'TRACE_STATUS_SIGNED', [scan, intake, data]), DELIVERED)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Arrived at USPS facility' });
    });

    it('leaves the same words of another agent alone, written hours later or at their own minute', () => {
      const other = (late: number, minutes: number, place: string) => parseShouwu(changed((traces, order) => {
        order.countryCodeTwo = place;
        order.traceStatus = 'TRACE_STATUS_ON_THE_WAY';
        traces.splice(0, traces.length, { ...row(37, STORY[2][1], place, late), traceTime: START + 37 * 3600 + minutes * 60 }, row(24, STORY[1][1], place, late), intake, data);
      }), DELIVERED);
      for (const answer of [other(18_000, 0, 'US'), other(40, 7, 'NL')]) {
        expect(answer).not.toHaveProperty('written_ahead');
        expect(answer).toMatchObject({ current_stage: 'customs', events: [{}, {}, {}, {}] });
      }
      // Two at one minute and second, whole hours apart and written at once, are a timer's wherever they are placed.
      expect(other(40, 0, 'NL')).toMatchObject({ current_stage: 'accepted', written_ahead: [expect.any(String), expect.any(String)] });
    });
  });

  it("reads Yanwen's line to the United States, and dates Yanwen's label on Yanwen's clock, not the last mile's label before it", async () => {
    // Live shape: Shouwu's receipt in Yiwu, USPS's label in the United States, then Yanwen's pickup and its own data
    // and label rows, seconds apart, before its facility sends the parcel on.
    const beijing = (wall: string) => DateTime.fromISO(wall, { zone: 'Asia/Shanghai' }).toSeconds();
    const line = changed((traces, order) => {
      order.countryCodeTwo = 'US';
      order.traceStatus = 'TRACE_STATUS_ON_THE_WAY';
      traces.splice(0, traces.length, ...[
        ['2026-04-10T17:01:00', 'Batch delivery to carrier'],
        ['2026-04-10T11:47:00', 'International shipment release - Import'],
        ['2026-04-10T11:37:00', 'Pick up by local carrier at destination port'],
        ['2026-04-09T21:27:00', 'Port of destination - Arrival'],
        ['2026-04-09T18:52:00', 'Port of departure - Departure'],
        ['2026-04-08T17:20:35', 'Arrived at domestic terminal station'],
        ['2026-04-08T16:33:44', 'Port of departure - Received by carrier'],
        ['2026-04-08T16:33:43', 'International shipment release - Export'],
        ['2026-04-08T12:33:16', 'Yanwen facility - Outbound'],
        ['2026-04-08T01:25:29', 'shipping label created'],
        ['2026-04-08T01:25:26', 'Processing information input'],
        ['2026-04-07T15:30:03', 'Yanwen Pickup Scan'],
        ['2026-04-07T13:25:00', 'Shipping Label Created, USPS Awaiting Item', 'Chicago, IL'],
        ['2026-03-31T15:09:00', '货物已收到', 'Yi Wu'],
        ['2026-03-31T15:05:52', 'shipping label created'],
        ['2026-03-31T15:02:59', 'Shipment information received'],
      ].map(([wall, wording, place]) => trace(beijing(wall!), wording, place ?? null)));
    });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url) === SHOUWU_API
      ? reply(JSON.stringify(line)) : new Response('', { status: 503 })));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'shouwu' }, { budgetMs: 3000 });
    const rows = answer.result.events.map((event) => [event.description, event.stage, event.stage_source, event.time_zone]);
    expect(rows.slice(9)).toEqual([
      // Yanwen's label, seconds after its data row, repeats Shouwu's word for word: a notice on the stage the parcel had.
      ['shipping label created', 'accepted', 'none', 'Asia/Shanghai'],
      ['Processing information input', 'accepted', 'carrier_map', 'Asia/Shanghai'],
      ['Yanwen Pickup Scan', 'accepted', 'carrier_map', 'Asia/Shanghai'],
      ['Shipping Label Created, USPS Awaiting Item', 'in_transit', 'carrier_map', 'America/Chicago'],
      ['货物已收到', 'accepted', 'carrier_map', 'Asia/Shanghai'],
      ['shipping label created', 'registered', 'carrier_map', 'Asia/Shanghai'],
      ['Shipment information received', 'registered', 'carrier_map', 'Asia/Shanghai'],
    ]);
    expect(rows.slice(0, 9).every(([, stage, source]) => stage === 'in_transit' && source === 'carrier_map')).toBe(true);
    expect(answer.result.current_stage).toBe('in_transit');
  });

  it('reads a row under a code that names no country, as EU, against the destination\'s clock', async () => {
    // Live shape: customs and the flight's arrival under EU, written together three hours after the customs epoch;
    // read on Vienna's clock, customs would come three hours after it was written.
    const written = changed((traces, order) => {
      order.countryCodeTwo = 'AT';
      traces.splice(0, traces.length, { ...trace(1775950200, 'Currently processing import customs clearance', 'EU'), createTs: (1775950200 + 10800) * 1000 },
        { ...trace(1775935800, 'Flight Arrived', 'EU'), createTs: (1775950200 + 10800) * 1000 },
        { ...trace(1775900000, 'Departed from export airport', 'Shanghai'), createTs: (1775900000 + 60) * 1000 });
    });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url) === SHOUWU_API
      ? reply(JSON.stringify(written)) : new Response('', { status: 503 })));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'shouwu' }, { budgetMs: 3000 });
    expect(answer.result.events.map((event) => [event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-04-12T07:30:00+08:00', 'Asia/Shanghai', 'carrier'],
      // Written after its wall clock in Vienna, which would still come after customs read at its epoch: read at its epoch too.
      ['2026-04-12T03:30:00+08:00', 'Asia/Shanghai', 'carrier'],
      ['2026-04-11T17:33:20+08:00', 'Asia/Shanghai', 'place'],
    ]);
  });


  it('reads the Spanish last mile\'s rows, in capitals without a place, as UTC\'s wall clocks', async () => {
    // Live shape: its manifest record came eight hours to the second before Shouwu's receipt of the order data in China.
    const rows = (country: string, change: (row: Row) => Row = (row) => row) => changed((traces, order) => {
      order.countryCodeTwo = country;
      traces.splice(0, traces.length, change({ ...trace(1775950200, 'IN DELIVERY', null), createTs: (1775950200 + 40000) * 1000 }),
        { ...trace(1775900000, 'Shipment information received', 'CN'), traceType: 'TRACE_TYPE_OPERATE' },
        change({ ...trace(1775900000 - 28800, 'MANIFESTED OR RECORDED', null), createTs: (1775900000 + 360000) * 1000 }));
    });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url) === SHOUWU_API
      ? reply(JSON.stringify(rows('ES'))) : new Response('', { status: 503 })));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'shouwu' }, { budgetMs: 3000 });
    expect(answer.result.events.map((event) => [event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-04-12T07:30:00Z', 'UTC', 'carrier'],
      ['2026-04-11T17:33:20+08:00', 'Asia/Shanghai', 'place'],
      ['2026-04-11T09:33:20Z', 'UTC', 'carrier'],
    ]);
    // Another destination, a place, wording not in capitals or another feed keeps the wall clock.
    for (const [country, change] of [['FR', undefined], ['ES', (row: Row) => ({ ...row, traceLocation: 'Madrid' })],
      ['ES', (row: Row) => ({ ...row, traceDesc: 'In delivery' })], ['ES', (row: Row) => ({ ...row, traceType: 'TRACE_TYPE_HEAD' })]] as const) {
      const events = parseShouwu(rows(country, change), DELIVERED).events!;
      expect(events[0]!.time, `${country} ${String(change)}`).toBeUndefined();
      expect(events[0]!.local_time).toBe('2026-04-12T07:30:00');
    }
  });

});

describe('Shouwu International stored scans', () => {
  it.each(['Picked up', 'Arrived at FedEx location', 'Departed FedEx location'])(
    'stages the FedEx relay %s when it includes the depot', (status) => {
      const wording = `Sampleville, CA, US, 00000, ${status}`;
      const payload = changed((rows) => rows.splice(0, rows.length, trace(1775990469, wording)));
      expect(parseShouwu(payload, DELIVERED).events?.[0]).toMatchObject({
        description: status, stage: 'in_transit', stage_source: 'carrier_map',
      });
      expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: wording }))
        .toEqual({ kind: 'mapped', stage: 'in_transit' });
    });

  it("reads a pickup as the acceptance when nothing but the order data comes before it, and as transit once the parcel moved", () => {
    const stages = (...wordings: string[]) => parseShouwu(changed((rows) => rows.splice(0, rows.length,
      ...wordings.map((wording, index) => trace(1775990469 - index * 7_200, wording)))), DELIVERED).events?.map((event) => event.stage);
    expect(stages('Departed from export airport', 'Picked up', 'Shipment information received')).toEqual(['in_transit', 'accepted', 'registered']);
    expect(stages('Picked up', 'Departed from export airport', 'Shipment information received')?.[0]).toBe('in_transit');
    expect(stages('Picked up', 'Departed from export airport', 'Picked up', 'Shipment information received')).toEqual(['in_transit', 'in_transit', 'accepted', 'registered']);
  });

  it('lets a scan abroad, stored at the instant its wall clock reads in Beijing, take over its row by wording and place', () => {
    const policy = sameInstantIdentityPolicy('shouwu', { supportsScanMatching: true });
    expect(policy).toMatchObject({ storedSources: ['shouwu'], requireProviderCode: false, matchEachScan: true,
      relabelledFrom: 'Asia/Shanghai', matchWallClock: true });
    const wall = (time: string, zone?: string) =>
      DateTime.fromISO(time, zone ? { zone } : { setZone: true }).toFormat("yyyy-MM-dd'T'HH:mm:ss");
    expect(wall('2026-04-11T23:30:00Z', policy?.relabelledFrom)).toBe(wall('2026-04-12T07:30:00+02:00'));
    const scan = { stage: 'in_transit', description: 'Arrived at airport of Destination', location: 'Frankfurt', providerCode: '' };
    expect(policy?.matches?.(scan, { ...scan, description: ' arrived at  airport of destination ' })).toBe(true);
    for (const other of [{ ...scan, location: 'Shanghai' }, { ...scan, description: 'Departed from export airport' }]) {
      expect(policy?.matches?.(scan, other)).toBe(false);
    }
  });

  it('puts the clearance after the landing in the country the flight landed in, whatever code its agent files it under', () => {
    const read = (...rows: Row[]) => parseShouwu(changed((traces, order) => {
      order.countryCodeTwo = 'US';
      traces.splice(0, traces.length, ...rows);
    }), DELIVERED).events!.map(({ location, description }) => [location, description]);
    const [cleared, landed, clearance] = ['Customs cleared to the airport.', 'The flight has arrived.', 'Customs clearance in progress'];
    expect(read(trace(1_776_100_000, clearance, 'CN'), trace(1_776_050_000, landed, 'US'), trace(1_775_900_000, cleared, 'CN')))
      .toEqual([['US', clearance], ['US', landed], ['CN', cleared]]);
    // Before a landing, or without one, it is the origin's.
    expect(read(trace(1_776_100_000, landed, 'US'), trace(1_776_050_000, clearance, 'CN'))).toEqual([['US', landed], ['CN', clearance]]);
    expect(read(trace(1_776_050_000, clearance, 'CN'))).toEqual([['CN', clearance]]);
  });

  it("leaves out the recipient's town an agent files its rows under, the flight's take-off and landing included", () => {
    const read = (...rows: Row[]) => parseShouwu(changed((traces) => {
      traces.splice(0, traces.length, ...rows);
    }), DELIVERED).events!.map(({ local_time, time_zone, location, description }) => [local_time, time_zone, location, description]);
    const sort = 'The international shipment has been processed in the parcel center of origin';
    const notice = 'The instruction data for this shipment have been provided by the sender to DHL electronically';
    expect(read(
      trace(1_776_200_000, 'Out for delivery', 'Sampleville'),
      // DHL's own copy of the sort, to the second, beside the agent's to the minute.
      trace(1_776_100_822, sort, 'Germany'), trace(1_776_100_800, sort, 'Sampleville'),
      trace(1_776_000_000, 'International flight has arrived', 'Sampleville'),
      trace(1_775_900_000, 'International flight has departed', 'Sampleville'),
      trace(1_775_890_000, 'Export customs clearance completed', 'CN'),
      trace(1_775_880_000, notice, 'Sampleville'),
    )).toEqual([
      ['2026-04-15T04:53:20', undefined, 'Sampleville', 'Out for delivery'],
      ['2026-04-14T01:20:22', undefined, 'Germany', sort],
      ['2026-04-12T21:20:00', undefined, undefined, 'International flight has arrived'],
      ['2026-04-11T17:33:20', undefined, undefined, 'International flight has departed'],
      ['2026-04-11T14:46:40', undefined, 'CN', 'Export customs clearance completed'],
      ['2026-04-11T12:00:00', 'Europe/Berlin', undefined, notice],
    ]);
    // A hub the parcel lands at and leaves again keeps its name, and so does a town with the landing alone.
    expect(read(trace(1_776_000_000, 'International flight has departed', 'Sample Hub'), trace(1_775_900_000, 'International flight has arrived', 'Sample Hub'),
      trace(1_775_890_000, 'International flight has departed', 'Shenzhen')).map(([, , location]) => location)).toEqual(['Sample Hub', 'Sample Hub', 'Shenzhen']);
    // Two rows of one wording in a minute stay two where neither is to the minute or says less of its place.
    expect(read(trace(1_776_100_822, sort, 'Germany'), trace(1_776_100_810, sort, null))).toHaveLength(2);
    expect(read(trace(1_776_100_822, sort, 'Germany'), trace(1_776_100_800, sort, 'Bonn'))).toHaveLength(2);
    // The scan takes over the row stored under that town.
    const policy = sameInstantIdentityPolicy('shouwu', { supportsScanMatching: true });
    const scan = { stage: 'in_transit', description: 'International flight has arrived', location: '', providerCode: '' };
    expect(policy?.matches?.(scan, { ...scan, location: 'Sampleville' })).toBe(true);
    expect(policy?.matches?.(scan, { ...scan, location: 'Sampleville', description: 'International flight has departed' })).toBe(false);
  });

  it('reads a place without the country\'s code it opens with, and lets the row stored with that code keep its identity', () => {
    const coded = changed((traces) => {
      traces.splice(0, traces.length, trace(1775900000, 'Package processing completed', 'CN,SWE Sample Sort Facility'));
    });
    expect(parseShouwu(coded, DELIVERED).events!.map((event) => event.location)).toEqual(['SWE Sample Sort Facility']);
    // The last mile's rows give an empty code before their town.
    const town = changed((traces) => {
      traces.splice(0, traces.length, trace(1775900000, 'arrival city', ',Sample Town'));
    });
    expect(parseShouwu(town, DELIVERED).events!.map((event) => event.location)).toEqual(['Sample Town']);
    const policy = sameInstantIdentityPolicy('shouwu', { supportsScanMatching: true });
    const scan = { stage: 'accepted', description: 'Package processing completed', location: 'SWE Sample Sort Facility', providerCode: '' };
    expect(policy?.matches?.(scan, { ...scan, location: 'CN,SWE Sample Sort Facility' })).toBe(true);
    for (const other of [{ ...scan, location: 'CN,SWE Other Sort Facility' }, { ...scan, location: 'CN,SWE Sample Sort Facility', description: 'Arrival processing center' }]) {
      expect(policy?.matches?.(scan, other)).toBe(false);
    }
  });

  it('reads FedEx\'s rows without the town, state, country and postcode before their wording, keeps that postcode in their place, and lets the rows stored otherwise keep their identity', () => {
    const relayed = changed((traces) => {
      traces.splice(0, traces.length,
        trace(1_776_009_600, 'SAMPLE TOWN, TX, US, 00000, Delivered', 'US,TX,SAMPLE TOWN'),
        trace(1_775_923_200, 'SAMPLE HUB, CA, US, 00000-0000, Arrived at FedEx location', 'US,CA,SAMPLE HUB'),
        trace(1_775_919_600, 'SAMPLE HUB, CA, US, 00000, Picked up', 'US,CA,SAMPLE HUB'),
        trace(1_775_916_000, 'Delivered, Front Door, SAMPLE', 'US,CA,SAMPLE HUB'),
        trace(1_775_915_000, 'SAMPLE HUB, CA, US, 00000, Departed FedEx location', null));
    });
    expect(parseShouwu(relayed, DELIVERED).events!.map((event) => [event.description, event.location, event.stage])).toEqual([
      ['Delivered', 'TX,SAMPLE TOWN, 00000', 'delivered'],
      ['Arrived at FedEx location', 'CA,SAMPLE HUB, 00000-0000', 'in_transit'],
      // FedEx collecting the parcel from Shouwu's depot abroad, after the clearance: no handover from the sender.
      ['Picked up', 'CA,SAMPLE HUB, 00000', 'in_transit'],
      ['Delivered, Front Door, SAMPLE', 'CA,SAMPLE HUB', 'delivered'],
      ['Departed FedEx location', 'SAMPLE HUB, CA, 00000', 'in_transit'],
    ]);
    const policy = sameInstantIdentityPolicy('shouwu', { supportsScanMatching: true });
    const scan = { stage: 'in_transit', description: 'Arrived at FedEx location', location: 'CA,SAMPLE HUB, 00000', providerCode: '' };
    for (const stored of [{ ...scan, location: 'CA,SAMPLE HUB', description: 'SAMPLE HUB, CA, US, 00000, Arrived at FedEx location' },
      { ...scan, location: 'CA,SAMPLE HUB' }, { ...scan, location: 'US,CA,SAMPLE HUB' }]) {
      expect(policy?.matches?.(scan, stored), JSON.stringify(stored)).toBe(true);
    }
    for (const other of [{ ...scan, description: 'SAMPLE HUB, CA, US, 00000, Departed FedEx location' },
      { ...scan, location: 'TX,SAMPLE TOWN', description: 'SAMPLE HUB, CA, US, 00000, Arrived at FedEx location' }]) {
      expect(policy?.matches?.(scan, other)).toBe(false);
    }
  });

  it('tells where USPS or GOFO left a delivered parcel, from the scan that says it', () => {
    const read = (wording: string) => parseShouwu(changed((traces) => { traces[0] = { ...traces[0]!, ...trace(1_776_009_600, wording, 'SAMPLE TOWN, MI 00000') }; }), DELIVERED);
    expect(read('Delivered, Front Door/Porch')).toMatchObject({ current_stage: 'delivered', delivery_note: 'Front Door/Porch' });
    expect(viewerText(read('Delivered, Front Door/Porch'))).not.toContain('Porch');
    expect(read('Delivered. Position: Lobby')).toMatchObject({ current_stage: 'delivered', delivery_note: 'Lobby' });
    expect(statusMap.stage(null, 'delivered. position: lobby')).toBe('delivered');
    expect(statusMap.stage(null, 'delivered. position:')).toBeUndefined();
    expect(read('Delivered by post man')).not.toHaveProperty('delivery_note');
  });

  it('writes a town in the United States before its state, so that it is not read as the country of its name', () => {
    const placed = (location: string) => parseShouwu(changed((traces) => {
      traces.splice(0, traces.length, trace(1_776_009_600, 'customs released', location));
    }), DELIVERED);
    const result = placed('US,PA,Lebanon,17042');
    expect(result.events![0]).toMatchObject({ location: 'Lebanon, PA, 17042', stage: 'in_transit' });
    expect(dateLocalClocks('shouwu', result).events![0]).toMatchObject({ time_zone: 'America/New_York', time_zone_basis: 'place' });
    expect(placed('PA,Lebanon,17042').events![0]!.location).toBe('Lebanon, PA, 17042');
    // A province of China's, and a postcode of another state than the one named, stay as they are.
    expect(placed('CN,GD,Guangzhou,510000').events![0]!.location).toBe('GD,Guangzhou,510000');
    expect(placed('US,PA,Lebanon,37087').events![0]!.location).toBe('PA,Lebanon,37087');
    const policy = sameInstantIdentityPolicy('shouwu', { supportsScanMatching: true });
    const scan = { stage: 'in_transit', description: 'customs released', location: 'Lebanon, PA, 17042', providerCode: '' };
    expect(policy?.matches?.(scan, { ...scan, location: 'PA,Lebanon,17042' })).toBe(true);
    expect(policy?.matches?.(scan, { ...scan, location: 'PA,York,17401' })).toBe(false);
  });

  it('reads USPS\'s rows without their own place before their wording, a post office\'s with its ZIP code apart, and lets the rows stored with it keep their identity', () => {
    const relayed = changed((traces) => {
      traces.splice(0, traces.length,
        trace(1_776_009_600, 'SAMPLE TOWN, MI 00000, Arrived at USPS Facility', 'SAMPLE TOWN, MI 00000'),
        trace(1_775_923_200, 'SAMPLE CITY MI DISTRIBUTION CENTER, Departed USPS Facility', 'SAMPLE CITY MI DISTRIBUTION CENTER'),
        trace(1_775_919_600, 'SAMPLE CITY MI DISTRIBUTION CENTER, Accepted at USPS Facility', 'SAMPLE CITY MI DISTRIBUTION CENTER'),
        // Another place before the wording than the row's own stays in the wording.
        trace(1_775_916_000, 'OTHER CITY MI DISTRIBUTION CENTER, Arrived at USPS Facility', 'SAMPLE CITY MI DISTRIBUTION CENTER'));
    });
    expect(parseShouwu(relayed, DELIVERED).events!.map((event) => [event.description, event.location, event.stage, event.stage_source])).toEqual([
      ['Arrived at USPS Facility', 'SAMPLE TOWN, MI, 00000', 'in_transit', 'carrier_map'],
      ['Departed USPS Facility', 'SAMPLE CITY MI DISTRIBUTION CENTER', 'in_transit', 'carrier_map'],
      // USPS taking the parcel in from the line after the flight: Shouwu had it long before.
      ['Accepted at USPS Facility', 'SAMPLE CITY MI DISTRIBUTION CENTER', 'in_transit', 'carrier_map'],
      ['OTHER CITY MI DISTRIBUTION CENTER, Arrived at USPS Facility', 'SAMPLE CITY MI DISTRIBUTION CENTER', 'in_transit', 'carrier_map'],
    ]);
    // Earlier releases showed the place in the wording, and the map still reads such a row.
    for (const description of ['SAMPLE CITY MI DISTRIBUTION CENTER, Accepted at USPS Facility', 'SAMPLE TOWN, MI 00000, Arrived at USPS Facility']) {
      expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    const policy = sameInstantIdentityPolicy('shouwu', { supportsScanMatching: true });
    const facility = { stage: 'in_transit', description: 'Accepted at USPS Facility', location: 'SAMPLE CITY MI DISTRIBUTION CENTER', providerCode: '' };
    expect(policy?.matches?.(facility, { ...facility, stage: 'accepted', description: 'SAMPLE CITY MI DISTRIBUTION CENTER, Accepted at USPS Facility' })).toBe(true);
    // A post office's place, with its ZIP code, was dropped: the row was stored without one.
    const office = { stage: 'in_transit', description: 'Arrived at USPS Facility', location: 'SAMPLE TOWN, MI, 00000', providerCode: '' };
    expect(policy?.matches?.(office, { ...office, location: '', description: 'SAMPLE TOWN, MI 00000, Arrived at USPS Facility' })).toBe(true);
    // So does a row whose wording did not name it, and one stored without the ZIP code alone.
    expect(policy?.matches?.(office, { ...office, location: 'SAMPLE TOWN, MI' })).toBe(true);
    expect(policy?.matches?.(office, { ...office, location: 'OTHER TOWN, MI' })).toBe(false);
    expect(policy?.matches?.({ ...office, description: 'Arrived at Sorting Facility' }, { ...office, location: '', description: 'Arrived at Sorting Facility' })).toBe(true);
    expect(policy?.matches?.({ ...office, location: 'SAMPLE TOWN', description: 'Arrived at Sorting Facility' },
      { ...office, location: '', description: 'Arrived at Sorting Facility' })).toBe(false);
    for (const other of [{ ...facility, description: 'SAMPLE CITY MI DISTRIBUTION CENTER, Departed USPS Facility' },
      { ...facility, location: 'OTHER CITY MI DISTRIBUTION CENTER', description: 'OTHER CITY MI DISTRIBUTION CENTER, Accepted at USPS Facility' },
      { ...office, location: '', description: 'OTHER TOWN, MI 00000, Arrived at USPS Facility' }]) {
      expect(policy?.matches?.(other.location === '' ? office : facility, other), other.description).toBe(false);
    }
  });

  it("reads a last mile's rows without their own town before their wording, and lets the rows stored with it keep their identity", () => {
    const relayed = changed((traces) => {
      traces.splice(0, traces.length,
        trace(1_776_009_600, 'Sampleville, Arrived at sorting center', 'Sampleville'),
        trace(1_775_994_000, 'Exampletown, Samplia, The package left sorting center', 'Exampletown, Samplia'),
        // Another town is not the row's own place, and a FedEx row's state and postcode go with its town.
        trace(1_775_923_200, 'Otherville, Arrived at sorting center', 'Sampleville'),
        trace(1_775_919_600, 'SAMPLE TOWN, CA, US, 00000, Arrived at FedEx location', 'SAMPLE TOWN'));
    });
    expect(parseShouwu(relayed, DELIVERED).events!.map((event) => [event.description, event.location])).toEqual([
      ['Arrived at sorting center', 'Sampleville'], ['The package left sorting center', 'Exampletown, Samplia'],
      ['Otherville, Arrived at sorting center', 'Sampleville'], ['Arrived at FedEx location', 'SAMPLE TOWN, 00000']]);
    const policy = sameInstantIdentityPolicy('shouwu', { supportsScanMatching: true });
    const scan = { stage: 'in_transit', description: 'Arrived at sorting center', location: 'Sampleville', providerCode: '' };
    expect(policy?.matches?.(scan, { ...scan, description: 'Sampleville, Arrived at sorting center' })).toBe(true);
    expect(policy?.matches?.(scan, { ...scan, description: 'Otherville, Arrived at sorting center' })).toBe(false);
    expect(policy?.matches?.(scan, { ...scan, description: 'Sampleville, The package left sorting center' })).toBe(false);
  });

  it('reads the town a wording opens with as the place of a row filed under a code, and lets the rows stored with it keep their identity', () => {
    const relayed = changed((traces, order) => {
      order.countryCodeTwo = 'MX';
      traces.splice(0, traces.length,
        trace(1_776_028_800, '签收,Tijuana,Your shipment has been delivered successfully', 'MX'),
        trace(1_776_025_200, 'Tijuana,Your shipment has arrived at last mile station', 'MX'),
        trace(1_776_021_600, 'SAMPLE CITY MI DISTRIBUTION CENTER, Accepted at USPS Facility', 'us'),
        trace(1_776_018_000, 'HKG, Flight departure', 'HKG'),
        trace(1_776_014_400, 'Shenzhen, China, Export customs declaration completed', 'HKG'),
        trace(1_776_010_800, 'China-Shenzhen, parcel arrived at facility', 'SZ'),
        trace(1_776_007_200, 'SZX, Shipment arrived at facility', 'SZ'),
        trace(1_776_003_600, 'Mainland China, CN, Arrived at origin facility', 'YIWU'),
        // Another place than the row's own stays in the wording.
        trace(1_776_000_000, 'PVG, Flight departure', 'HKG'),
        trace(1_775_996_400, 'Sampleville,Your shipment has arrived at sorting center', 'Otherville'));
    });
    const events = parseShouwu(relayed, DELIVERED).events!;
    expect(events.map((event) => [event.description, event.location, event.stage])).toEqual([
      ['Your shipment has been delivered successfully', 'Tijuana, MX', 'delivered'],
      ['Your shipment has arrived at last mile station', 'Tijuana, MX', 'in_transit'],
      ['Accepted at USPS Facility', 'SAMPLE CITY MI DISTRIBUTION CENTER', 'in_transit'],
      ['Flight departure', 'HKG', 'in_transit'],
      ['Export customs declaration completed', 'Shenzhen, China', 'in_transit'],
      ['parcel arrived at facility', 'Shenzhen, China', 'in_transit'],
      ['Shipment arrived at facility', 'SZ', 'accepted'],
      ['Arrived at origin facility', 'YIWU', 'in_transit'],
      ['PVG, Flight departure', 'HKG', 'in_transit'],
      ['Sampleville,Your shipment has arrived at sorting center', 'Otherville', 'in_transit'],
    ]);
    // Filed under Mexico, on its main clock, not Tijuana's.
    expect(events[0]).toMatchObject({ time_zone: 'America/Mexico_City', time: expect.stringMatching(/-06:00$/) });
    const policy = sameInstantIdentityPolicy('shouwu', { supportsScanMatching: true });
    const scan = { stage: 'in_transit', description: 'Your shipment has arrived at sorting center', location: 'Sampleville, MX', providerCode: '' };
    expect(policy?.matches?.(scan, { ...scan, description: 'Sampleville,Your shipment has arrived at sorting center', location: 'MX' })).toBe(true);
    expect(policy?.matches?.(scan, { ...scan, description: 'Otherville,Your shipment has arrived at sorting center', location: 'MX' })).toBe(false);
    expect(policy?.matches?.(scan, { ...scan, description: 'Sampleville,Your shipment is out for delivery', location: 'MX' })).toBe(false);
  });

  it('keeps of one scan told twice within a second the copy that names its place', () => {
    const places = (...rows: [seconds: number, place: string | null][]) => parseShouwu(changed((traces, order) => {
      order.countryCodeTwo = 'US';
      traces.splice(0, traces.length, ...rows.map(([seconds, place]) => trace(1_776_000_000 + seconds, 'Shipment information received', place)));
    }), DELIVERED).events!.map(({ location }) => location);
    expect(places([1, 'CN'], [0, 'SAMPLEVILLE'])).toEqual(['SAMPLEVILLE']);
    expect(places([0, 'SAMPLEVILLE'], [0, 'CN'])).toEqual(['SAMPLEVILLE']);
    expect(places([1, 'CN'], [0, null])).toEqual(['CN']);
    expect(places([1, 'US'], [0, 'CN'])).toEqual(['CN']);
    // Two seconds apart, or at two towns, they are two scans, and a word for no place says no more than the country.
    expect(places([2, 'CN'], [0, 'SAMPLEVILLE'])).toHaveLength(2);
    expect(places([0, 'EXAMPLETON'], [0, 'SAMPLEVILLE'])).toHaveLength(2);
    expect(places([0, 'CN'], [0, 'UNKNOWN'])).toContain('CN');
  });

  it('gives New York its first word back where a parcel to the United States lands at "York"', () => {
    const landed = (country: string) => parseShouwu(changed((traces, order) => {
      order.countryCodeTwo = country;
      traces.splice(0, traces.length, trace(1_776_025_200, 'Arrived at sorting center', 'York'), trace(1_776_018_000, 'Package arrived at destination country', 'York'));
    }), DELIVERED).events!.map(({ location }) => location);
    expect(landed('US')).toEqual(['York', 'New York, NY']);
    expect(landed('GB')).toEqual(['York', 'York']);
    const policy = sameInstantIdentityPolicy('shouwu', { supportsScanMatching: true });
    const scan = { stage: 'in_transit', description: 'Package arrived at destination country', location: 'New York, NY', providerCode: '' };
    expect(policy?.matches?.(scan, { ...scan, location: 'York' })).toBe(true);
    expect(policy?.matches?.(scan, { ...scan, location: 'Yorktown' })).toBe(false);
  });

  it('shows a cut sentence whole and the French last mile\'s sentence alone, and lets the rows stored otherwise keep their identity', () => {
    const relayed = changed((traces) => {
      traces.splice(0, traces.length,
        trace(1_776_025_200, '签收,FR, Votre colis est livré dans votre boite aux lettres.', 'FR'),
        trace(1_776_021_600, 'FR, Votre colis est en transit sur nos plateformes logistiques.', 'FR'),
        trace(1_776_018_000, '到达【地区 城市】', 'Paris'),
        trace(1_775_923_200, 'ms and is en route to the airport', 'CN'));
    });
    expect(parseShouwu(relayed, DELIVERED).events!.map((event) => [event.description, event.location, event.stage, event.stage_source])).toEqual([
      ['Votre colis est livré dans votre boite aux lettres.', 'FR', 'delivered', 'carrier_map'],
      ['Votre colis est en transit sur nos plateformes logistiques.', 'FR', 'in_transit', 'carrier_map'],
      ['到达', 'Paris', 'in_transit', 'carrier_map'],
      ['The shipment has cleared customs and is en route to the airport', 'CN', 'in_transit', 'carrier_map']]);
    const policy = sameInstantIdentityPolicy('shouwu', { supportsScanMatching: true });
    const row = (description: string, location: string) => ({ stage: 'in_transit', description, location, providerCode: '' });
    for (const [shown, stored, location] of [
      ['The shipment has cleared customs and is en route to the airport', 'ms and is en route to the airport', 'CN'],
      ['Votre colis est en transit sur nos plateformes logistiques.', 'FR, Votre colis est en transit sur nos plateformes logistiques.', 'FR'],
      ['到达', '到达【地区 城市】', 'Paris'],
    ] as const) {
      expect(policy?.matches?.(row(shown, location), row(stored, location)), stored).toBe(true);
      expect(policy?.matches?.(row('Flight departure', location), row(stored, location)), stored).toBe(false);
    }
  });

  it("reads a US last mile's place written with its offset, dates the row under it, and lets a row stored with it keep its identity", () => {
    const relayed = changed((traces, order) => {
      order.countryCodeTwo = 'US';
      traces.splice(0, traces.length,
        trace(1_776_028_800, 'Arrival at the processing center', ';VA;-04:00'),
        trace(1_776_025_200, 'Shipment in transit', 'US-04:00'),
        trace(1_776_018_000, 'Departed the processing center', 'SAMPLE TOWN;TX;00000;-05:00'),
        // An offset Virginia does not keep then is no evidence of the row's clock.
        trace(1_776_014_400, 'Arrival at the processing center', ';VA;-08:00'),
        trace(1_775_919_600, 'Shipment in transit', 'SAMPLE TX LOGISTICS CENTER SAMPLE TX LOGISTICS CENTER'));
    });
    const wall = (seconds: number) => new Date((seconds + 8 * 3600) * 1000).toISOString().slice(0, 19);
    expect(parseShouwu(relayed, DELIVERED).events!.map((event) => [event.location, event.time, event.time_zone])).toEqual([
      ['VA, US', `${wall(1_776_028_800)}-04:00`, 'America/New_York'], ['US', `${wall(1_776_025_200)}-04:00`, undefined],
      ['SAMPLE TOWN, TX, 00000, US', `${wall(1_776_018_000)}-05:00`, 'America/Chicago'], ['VA, US', undefined, undefined],
      ['SAMPLE TX LOGISTICS CENTER', undefined, undefined]]);
    const policy = sameInstantIdentityPolicy('shouwu', { supportsScanMatching: true });
    const scan = { stage: 'in_transit', description: 'Shipment in transit', location: 'US', providerCode: '' };
    expect(policy?.matches?.(scan, { ...scan, location: 'US-04:00' })).toBe(true);
    expect(policy?.matches?.({ ...scan, location: 'NY, US' }, { ...scan, location: ';NY;-04:00' })).toBe(true);
    expect(policy?.matches?.({ ...scan, location: 'NY, US' }, { ...scan, location: ';VA;-04:00' })).toBe(false);
  });
});

describe('Shouwu International numbers', () => {
  it('names Shouwu for SWECN, twelve digits and YQ', () => {
    expect(detectCarrierMatch(DELIVERED)).toMatchObject({ carrier: 'shouwu', confidence: 'high' });
  });
});

describe('Shouwu International status vocabulary', () => {
  it('reads the last mile\'s manifest record and its hubs, as its wording spells them, and leaves its stationed rows unmapped', () => {
    expect(shouwuStage('MANIFESTED OR RECORDED')).toEqual({ stage: 'registered', source: 'carrier_map' });
    // CTT Express awaits the parcel from abroad, which Shouwu may not have yet.
    expect(shouwuStage('INTERNATIONAL TRANSIT')).toEqual({ stage: 'registered', source: 'carrier_map' });
    expect(shouwuStage('TRNSIT HUB')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(shouwuStage('DESTIN HUB')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // The last mile's pickup after the destination's clearance, its hub and its local facility.
    for (const wording of ['Pick-up', 'HUB scan', 'Inbound']) expect(shouwuStage(wording)).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(shouwuStage('Hand over to airline')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // Some lines close the wording with a full stop, and name the arrival abroad after the hand-over.
    expect(shouwuStage('Hand over to airline.')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(shouwuStage('Arrived at destination airport.')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(shouwuStage('Parcel has been delivered')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(statusMap.stage(null, 'shipment information received.')).toBe('registered');
    // The page still shows the parcel in transit beside it, and it names no delivery.
    expect(shouwuStage('End of shipment')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // The origin facility the parcel reaches after its pickup.
    expect(shouwuStage('Arrived at origin facility')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(shouwuStage('Departed from sort facility')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(shouwuStage('STATIONED SHIPMENT')).toBeNull();
    // The import released in the destination, and the delivering partner's towns on its way.
    for (const wording of ['Import Released', 'arrival city', 'leave the city']) {
      expect(shouwuStage(wording), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    }
  });

  it("reads the partner's collection in China as the first scan in its hands, and its centre's and flight's departures as transit", () => {
    expect(shouwuStage('Arrive at the delivery location Picked up by Shipping Partner')).toEqual({ stage: 'accepted', source: 'carrier_map' });
    expect(shouwuStage('Cargo leaving the operation center')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(shouwuStage('Flight departed, package in transit')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
  });

  it("reads WanbExpress's sorting centres in China, whatever their town, as transit", () => {
    for (const wording of ['Parcel received at Shenzhen Sorting Centre.', 'Parcel processed at Guangzhou Sorting Centre', 'Parcel departure in Yiwu Sorting Centre.', 'Parcel departure in Sorting Centre.']) {
      expect(shouwuStage(wording), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    }
  });

  it("reads the parcel checked in and verified at Shouwu's facility, before its sorting, as transit", () => {
    for (const wording of ['Shipment Checked In and Verified', 'Shipment Sorting Completed']) expect(shouwuStage(wording)).toEqual({ stage: 'in_transit', source: 'carrier_map' });
  });

  it("reads the export release as transit and the customs warehouse as customs", () => {
    expect(shouwuStage('Released From Export Customs')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    expect(shouwuStage('Inbound to customs temporary warehouse')).toEqual({ stage: 'customs', source: 'carrier_map' });
  });

  it('reads the order data and the booked delivery as registered, and the postal line through the offices of exchange as transit', () => {
    expect(shouwuStage('运单电子信息已收到')).toEqual({ stage: 'registered', source: 'carrier_map' });
    expect(shouwuStage('The booking of the delivery is completed.')).toEqual({ stage: 'registered', source: 'carrier_map' });
    // CTT Express waits for the parcel, whose data it has.
    expect(shouwuStage('Pendiente de recepción en CTT Express, ya tenemos todos los detalles de tu envío. Te lo entregaremos muy pronto.'))
      .toEqual({ stage: 'registered', source: 'carrier_map' });
    for (const wording of ['Arriving at the airport', 'Office of exchange pre-alert/posting', 'The flight has taken off', 'The flight arrives',
      'Customs clearance is completed', 'Received at office of exchange', 'Departed from office of exchange']) {
      expect(shouwuStage(wording), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    }
    // The flight booked is a forecast, which keeps the stage of the scan before it.
    expect(shouwuStage('Scheduled flights')).toBeNull();
    expect(isShouwuFlightBooked('Scheduled flights')).toBe(true);
  });

  it("reads a sea line's rows in China, with the ship booked as a forecast, and a Romanian last mile's record", () => {
    for (const wording of ['Arrival at sorting center.', 'Departed from sorting center.', 'Export clearance completed', 'Departure from port of origin']) {
      expect(shouwuStage(wording), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    }
    expect(shouwuStage('Vessel and Voyage：EXAMPLE SHIP 001E ETD:2026/03/09 ETA:2026/03/20')).toBeNull();
    expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: 'Vessel and Voyage：EXAMPLE SHIP 001E ETD:2026/03/09 ETA:2026/03/20' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
    // Its town and country before it, as other lines write theirs.
    expect(shouwuStage('Bucuresti, Romania, Expedierea a fost înregistrată,Expeditorul nu ne-a predat coletul.'))
      .toEqual({ stage: 'registered', source: 'carrier_map' });
  });

  it("reads the last mile's first facility after the destination's customs as transit", () => {
    expect(shouwuStage('Processing at Origin Facility')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // The delivering partner's first hub after the clearance at destination is the way on, not an acceptance.
    for (const wording of ['Arrived at Origin Hub', 'Departed Origin Hub']) expect(shouwuStage(wording)).toEqual({ stage: 'in_transit', source: 'carrier_map' });
  });

  it("reads iMile's rows in Germany under iMile's step labels by iMile's sentence, and a Mexican centre's dispatch to a hub as transit", () => {
    for (const wording of ['Received, 【Example DC Center】Your order has been received.', 'Delivery, Your order has arrived at 【DEU D】', 'Delivery,Your order has arrived at 【DEU D】',
      'Delivery, Your order has been shipped from 【DEU D】.', 'Example Center,【Example Center】包裹已发往【Example.HUB】。']) {
      expect(shouwuStage(wording), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    }
  });

  it("reads the Mexican depot's delivery task as transit, its round and its signed delivery, whatever it was paid with", () => {
    for (const [wording, stage] of [['Example.DS,【Example.DS】派送任务已分配给派件员', 'in_transit'], ['Example.DS,【Example.DS】包裹正在派送中。', 'out_for_delivery'],
      ['Example.DS,【Example.DS】签收成功 货款支付方式<预付>。', 'delivered'], ['Example.DS,【Example.DS】签收成功 货款支付方式<到付>。', 'delivered']] as const) {
      expect(shouwuStage(wording), wording).toEqual({ stage, source: 'carrier_map' });
    }
  });

  it("reads USPS's pickup from the line after the import release as transit, and DHL's booked delivery day as a notice", () => {
    for (const wording of ['USPS picked up item', 'Departed Post Office', 'Processing at USPS Facility', 'In Transit, Arriving On Time']) {
      expect(shouwuStage(wording), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    }
    const booked = 'The preferred day delivery on 01.02.2026 was ordered by Recipient..';
    expect(shouwuStage(booked)).toBeNull();
    expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: booked })).toMatchObject({ kind: 'intentional_gap' });
  });

  it("reads La Poste's address it is correcting as an exception, DHL's delivery base and the delivering carrier's take-over without a town as transit", () => {
    const address = 'Ladresse indiquée sur votre envoi est incomplète ou incorrecte. Nous procédons à sa correction afin de permettre la distribution.';
    expect(shouwuStage(address)).toEqual({ stage: 'exception', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: address })).toEqual({ kind: 'mapped', stage: 'exception' });
    expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: `FR, ${address}` })).toEqual({ kind: 'mapped', stage: 'exception' });
    for (const wording of ['The shipment has been processed in the delivery base.', 'Your shipment has been accepted by delivery carrier']) {
      expect(shouwuStage(wording), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: wording }), wording).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });

  it('reads the last mile\'s return as on its way back, whatever reason it names', () => {
    expect(shouwuStage('Back to Sender for reason: refused by the recipient')).toEqual({ stage: 'exception', source: 'carrier_map' });
    expect(statusMap.stage(null, 'back to sender for reason: sample reason')).toBe('exception');
    expect(shouwuStage('Failed delivery for reason: recipient was not at home')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMap.stage(null, 'failed delivery for reason: sample reason')).toBe('failed_attempt');
    // SwiftX's failed round, whatever note and support line follow it.
    expect(shouwuStage('Delivery failed Note: Delivery address could not be located. Please verify and provide correct address information. For assistance, Contact SwiftX at +1 000 000-0000'))
      .toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: 'Delivery failed Note: Sample reason' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    // The Spanish last mile's failed round, in its own words.
    expect(shouwuStage('Reparto fallido')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    // A last mile's rows after Shouwu's Chinese label for the last mile: its round, then a courier who could not reach the door.
    expect(shouwuStage('末公里交接完成 | Out for Delivery')).toEqual({ stage: 'out_for_delivery', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: '末公里异常 | Unable to access delivery point' }))
      .toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    // DHL's failed round, then its way to the outlet that keeps it, whichever outlet it names.
    expect(shouwuStage('The shipment could not be delivered, and the recipient has been notified.')).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    expect(shouwuStage('The shipment is being brought to [Sample outlet].The earliest time when it can be picked up can be found on the notification card.'))
      .toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // A missort in the last mile is a delay: the parcel goes on to its round.
    expect(shouwuStage('Mis routed')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // Its partner collecting the parcel from the seller, right after the order data.
    expect(shouwuStage('Picked up by Shipping Partner')).toEqual({ stage: 'accepted', source: 'carrier_map' });
    // Its ship's departure, after the export clearance.
    expect(shouwuStage('The ship has already set sail')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // DPD's failed round with a wrong address joined: the parcel went back to the depot, not to the sender.
    expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null,
      description: 'Unfortunately we have not been able to deliver your parcel. Consignee address not correct.' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    // The last mile's station keeping the parcel after a failed delivery names no stage.
    for (const wording of ['STATIONED SHIPMENT', 'STATIONED LOCATED', 'Envío estacionado', 'Estacionado ubicado', 'Pendiente de extracción']) {
      expect(shouwuStage(wording), wording).toBeNull();
      expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: wording }), wording).toMatchObject({ kind: 'intentional_gap' });
    }
  });

  it("reads a last mile's hubs and sorting, USPS's mailbox delivery and its round with a window, the Spanish last mile's return to the line's warehouse and a parcel waiting at a pick-up location", () => {
    for (const [description, stage] of [['Hub sorted', 'in_transit'], ['Despatched from Sorting Facility', 'in_transit'], ['Arrival TS Hub', 'in_transit'],
      ['Delivered, In/At Mailbox', 'delivered'], ['Out for Delivery, Expected Delivery Between 9:00am and 1:00pm', 'out_for_delivery'],
      ['Out for Delivery, Expected Delivery Between 11:30am and 3:45pm', 'out_for_delivery'], ['Devolución', 'exception'],
      ['Delivery failed - Returned to overseas warehouse', 'returned'], ['Shipped, awaiting scanning.warehouse', 'in_transit'], ['Shipped', 'in_transit'],
      ['Your shipment has arrived at sorting center', 'in_transit'], ['Package at pick-up location', 'ready_for_pickup']] as const) {
      expect(shouwuStage(description), description).toEqual({ stage, source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
  });

  it('maps every status it recorded to the stage recorded for it, and keeps the page’s labels off scan wording', () => {
    for (const entry of statuses.entries as { code?: string; wording: string; stage: string | null }[]) {
      if (!entry.code && entry.stage === null) {
        // The flight booked, a forecast: a notice on the stage of the scan before it.
        expect(shouwuStage(entry.wording), entry.wording).toBeNull();
        expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: entry.wording }), entry.wording)
          .toMatchObject({ kind: 'intentional_gap' });
        continue;
      }
      if (!entry.code) {
        // Scan wording recorded without a code.
        expect(shouwuStage(entry.wording), entry.wording).toEqual({ stage: entry.stage, source: 'carrier_map' });
        expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: entry.wording }), entry.wording)
          .toEqual({ kind: 'mapped', stage: entry.stage });
        continue;
      }
      expect(shouwuStatusStage(entry.code), entry.code).toBe(entry.stage);
      expect(shouwuStatusLabel(entry.code), entry.code).toBe(entry.wording);
      expect(statusMap.stage(entry.code, ''), entry.code).toBe(entry.stage);
      expect(statusMapAnswer({ carrier: 'shouwu', providerCode: entry.code, description: entry.wording }), entry.code)
        .toEqual({ kind: 'mapped', stage: entry.stage });
    }
    // Shouwu's rows on a batch read alike whatever the batch, and its booked flight whatever the day.
    for (const wording of ['预计3号的航班', '二程预计27号的航班', '预计1-3号的航班，具体以实际起飞为准']) {
      expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: wording }), wording).toMatchObject({ kind: 'intentional_gap' });
    }
    for (const wording of ['0927A，申报过港中', '1101B,申报过港中',
      // And the partner's sort and departure in China, whatever the facility's town.
      'Arrived at Sort Facility GUANGZHOU', 'Departed Facility in HONG KONG']) {
      expect(shouwuStage(wording), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: wording }), wording).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(shouwuStage('预计航班')).toBeNull();
    // The flight's departure and arrival read alike whatever the day and its ordinal, and its planned landing is a forecast.
    for (const wording of ['Actual departure date of the flight January 3rd', 'Flight arrival January 4st', 'Flight arrival March 12th']) {
      expect(shouwuStage(wording), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: wording }), wording).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(shouwuStage('Estimated time of arrival of the flight January 4st')).toBeNull();
    expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: 'Estimated time of arrival of the flight January 4st' }))
      .toMatchObject({ kind: 'intentional_gap' });
    // A hub named by its code, a terminal by its number, and a letterbox delivery whatever note follows it; a line with
    // or without its closing full stop.
    for (const [wording, stage] of [['Arrived at AB CENTER', 'in_transit'], ['The package has arrived at terminal (T2).', 'in_transit'],
      ['Delivered by Mailbox, Example note: No. If you have any questions, please contact the carrier', 'delivered'],
      ['Delivered, Door/Yard. For Delivery Issues & Tracking Support, Contact GOFO at +1 000 000-0000', 'delivered'],
      ['Delivered, Front Door. For delivery issues and tracking support, contact GOFO', 'delivered'],
      // GOFO in France waits for the address the recipient corrects, from the missed round to the sorting centre.
      ...['Delivery failed, type', 'Your package has been back to the sorting center, type'].map((step) => [`${step}: Incorrect address or recipient has moved. Please check the email from GOFO to update your delivery details. If you have any questions, please contact GOFO at https://www.gofo.com/fr/.`, 'failed_attempt'] as const),
      ['Parcel received by local Facility', 'in_transit'], ['Parcel departed from facility.', 'in_transit'],
      ['Arrived at destination airport', 'in_transit'], ['Arrived at GOFO Regional Destination Facility', 'in_transit'],
      ['The driver is out for delivery', 'out_for_delivery'], ['Arrived At Warehouse', 'in_transit']] as const) {
      expect(shouwuStage(wording), wording).toEqual({ stage, source: 'carrier_map' });
    }
    // A delivering partner's warehouse on the way, as the app keys it.
    expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: 'arrived at warehouse' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // The delivering partner's data row is no step back once the parcel moved.
    const late = readLateRegistrations({ status: 'in_transit', last_status_text: '', last_update: null, expected_delivery: null, events: [
      { time: '2026-01-02T22:49:56Z', description: '其他 | Client Order Shipped', stage: 'registered', stage_source: 'carrier_map' },
      { time: '2026-01-02T12:40:18Z', description: 'Shipment arrived at a carrier facility', stage: 'in_transit', stage_source: 'carrier_map' }] });
    expect(late.events?.[0]).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
    // iMile, the delivering partner in Italy, opens its rows with its centre: its sentences read them whatever the centre.
    for (const [wording, stage] of [['【NAP 03】Arrived.', 'in_transit'], ['【NAP 03】Shipment out for delivery.', 'out_for_delivery'],
      ['【NAP 03】 Back To DS.', 'failed_attempt'], ['【Example Transit Center】Order Closed.', 'exception'],
      ['【Example RC】Shipment returned.', 'exception']] as const) {
      expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: wording }), wording).toEqual({ kind: 'mapped', stage });
    }
    // A last mile's wrong address at its station, with no round before it: a problem with the address, read by the map.
    expect(shouwuStage('<Wrong address>')).toEqual({ stage: 'exception', source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: '<Wrong address>' })).toEqual({ kind: 'mapped', stage: 'exception' });
    expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: 'Preparing' })).toEqual({ kind: 'unknown' });
    expect(statusMapAnswer({ carrier: 'shouwu', providerCode: 'TRACE_STATUS_SAMPLE', description: 'Sample Status Note' })).toEqual({ kind: 'unknown' });
    for (const wording of ['constructor', 'toString', 'Sample Status Note', 'Preparing']) expect(shouwuStage(wording), wording).toBeNull();
  });

  it("reads DHL's round that found no such recipient and its return, and its delivery after that as the return delivered to the sender", () => {
    const parsed = (status: string) => parseShouwu(changed((rows, order) => {
      order.traceStatus = status;
      rows.splice(0, rows.length, trace(1776900000, 'Shipment sent directly from parcel center to business customer'),
        trace(1776800000, 'The shipment has been processed in the parcel center of origin'),
        trace(1776700000, 'Shipment will be returned to origin-Bad address'), trace(1776699000, 'The recipient is unknown'),
        trace(1776600000, 'The shipment has been processed in the destination parcel center'));
    }), DELIVERED);
    for (const status of ['TRACE_STATUS_FAILED', 'TRACE_STATUS_SIGNED']) {
      expect(parsed(status), status).toMatchObject({ current_stage: 'returned', current_stage_source: 'carrier_map',
        events: [{ stage: 'returned' }, { stage: 'exception' }, { stage: 'exception' }, { stage: 'failed_attempt' }, { stage: 'in_transit' }] });
    }
    // Before that delivery, the way back is no transit to the recipient, though the tracker calls it In Transit.
    expect(parseShouwu(changed((rows, order) => {
      order.traceStatus = 'TRACE_STATUS_ON_THE_WAY';
      rows.splice(0, rows.length, trace(1776900000, 'Out for delivery.'), trace(1776800000, 'At parcel delivery centre.'),
        trace(1776700000, 'Shipment will be returned to sender.'), trace(1776600000, 'Unfortunately we have not been able to deliver your parcel.'));
    }), DELIVERED)).toMatchObject({ current_stage: 'exception', events: [{ stage: 'exception' }, { stage: 'exception' }, { stage: 'exception' }, { stage: 'failed_attempt' }] });
    // Without a return before it, the same row is a delivery to a business recipient.
    expect(shouwuStage('Shipment sent directly from parcel center to business customer')).toEqual({ stage: 'delivered', source: 'carrier_map' });
  });

  it("reads the moves after La Poste's announced return as the way back, with the apostrophes its feed drops or not", () => {
    for (const sender of ['lexpéditeur', "l'expéditeur"]) {
      const parsed = parseShouwu(changed((rows, order) => {
        order.traceStatus = 'TRACE_STATUS_ON_THE_WAY';
        rows.splice(0, rows.length, trace(1776900000, 'FR, Votre envoi est en cours de traitement sur le site de tri local.,运输中'),
          trace(1776800000, `Votre envoi na pas été retiré par son destinataire en point de retrait dans les délais impartis. Il va être retourné à ${sender}.`),
          trace(1776100000, 'Votre envoi est disponible en point de retrait. Il y sera conservé pendant 15 jours calendaires et sera remis au destinataire sur présentation dune pièce didentité originale.'));
      }), DELIVERED);
      expect(parsed, sender).toMatchObject({ current_stage: 'exception',
        events: [{ stage: 'exception', return_state: 'under_way' }, { stage: 'exception' }, { stage: 'ready_for_pickup' }] });
    }
  });

  it("says that the parcel goes back where iMile's return centre does, with the order it closes beside it", () => {
    const parsed = (...rows: Row[]) => withReturnStates(parseShouwu(changed((traces, order) => {
      order.traceStatus = 'TRACE_STATUS_FAILED';
      traces.splice(0, traces.length, ...rows);
    }), DELIVERED));
    const closed = trace(1776900002, '【Example RC】Order Closed.');
    const shipped = trace(1776500000, '【Example Town】Arrived.');
    for (const wording of ['【Example RC】Shipment returned.', '【Example RDC】Shipment received.']) {
      expect(parsed(closed, trace(1776900000, wording), shipped), wording).toMatchObject({ current_stage: 'exception',
        events: [{ stage: 'exception', return_state: 'under_way' }, { stage: 'exception', return_state: 'under_way' }, { stage: 'in_transit' }] });
      // A move after it is the way back, and a delivery the sender's.
      expect(parsed(trace(1776990000, 'Delivered.'), trace(1776950000, '【Example Town】Arrived.'), trace(1776900000, wording)).events, wording)
        .toMatchObject([{ stage: 'returned' }, { stage: 'exception', return_state: 'under_way' }, { stage: 'exception', return_state: 'under_way' }]);
    }
    // The order closed alone says nothing of a return, nor does the depot's receipt on the way to the recipient.
    for (const rows of [[closed, shipped], [trace(1776900000, '【Example DC Center】Received.'), shipped]]) {
      for (const event of parsed(...rows).events!) expect(event).not.toHaveProperty('return_state');
    }
  });

  it('holds a parcel at customs once the clearance agent has it, until its release and onward transfer', () => {
    for (const [wording, stage] of [['The customs clearance agent has collected the parcel.', 'customs'],
      ['Import customs cleared', 'in_transit'], ['转运', 'in_transit'], ['Parcel is leaving the airport', 'in_transit']] as const) {
      expect(shouwuStage(wording), wording).toEqual({ stage, source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: wording }), wording).toEqual({ kind: 'mapped', stage });
    }
  });

  it("reads DHL's round that found nobody in, and the parcel then kept for the recipient, as JRT's map does", () => {
    for (const [wording, stage] of [['Movement / tour vehicle arrived', 'in_transit'], ['Not delivered-Consignee could not be reached', 'failed_attempt'],
      ['Held for consignee collection', 'ready_for_pickup']] as const) {
      expect(shouwuStage(wording), wording).toEqual({ stage, source: 'carrier_map' });
      for (const carrier of ['shouwu', 'jrt'] as const) {
        expect(statusMapAnswer({ carrier, providerCode: null, description: wording }), `${carrier}: ${wording}`).toEqual({ kind: 'mapped', stage });
      }
    }
  });

  it("reads the last mile's round and its signed delivery in Chinese", () => {
    for (const [wording, stage] of [['已经在派送途中', 'out_for_delivery'], ['快件已经派送并签收', 'delivered']] as const) {
      expect(shouwuStage(wording), wording).toEqual({ stage, source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'shouwu', providerCode: null, description: wording }), wording).toEqual({ kind: 'mapped', stage });
    }
  });

  it("reads the line's own return to sender after DPD's delivered return as that same return", () => {
    const result = parseShouwu(changed((rows, order) => {
      order.traceStatus = 'TRACE_STATUS_FAILED';
      rows.splice(0, rows.length, trace(1776900000, 'Return to sender'),
        trace(1776800000, 'Returned shipment has been received by processing center'), trace(1776700000, 'Delivered.（Shipment returned to sender）'),
        trace(1776600000, 'Shipment will be returned to sender.'), trace(1776500000, 'Unfortunately we have not been able to deliver your parcel.'));
    }), DELIVERED);
    expect(result).toMatchObject({ current_stage: 'returned', current_stage_source: 'carrier_map', events: [{ stage: 'returned' },
      { stage: 'returned' }, { stage: 'returned' }, { stage: 'exception' }, { stage: 'failed_attempt' }] });
    // Before a return reached anyone, it is the parcel on its way back.
    expect(shouwuStage('Return to sender')).toEqual({ stage: 'exception', source: 'carrier_map' });
  });

  it('keeps a parcel its last mile left at a pickup point waiting there, though the tracker calls it Delivered', () => {
    const signed = (...scans: Row[]) => parseShouwu(changed((rows, order) => {
      order.traceStatus = 'TRACE_STATUS_SIGNED';
      rows.splice(0, rows.length, ...scans);
    }), DELIVERED);
    const code = 'Delivery,The parcel has been delivered to 【】. Please collect your parcel promptly at 【】 using your pickup code. If you have any questions, please contact the pickup point at 【】.';
    const round = trace(1776800000, 'Delivery,Our delivery associate is out for delivery.');
    expect(signed(trace(1776900000, code), round)).toMatchObject({ current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map',
      events: [{ stage: 'ready_for_pickup', stage_source: 'carrier_map' }, { stage: 'out_for_delivery', stage_source: 'carrier_map' }] });
    // DPD's hand-over to the shop, hours after its driver's own "Delivered.".
    expect(signed(trace(1776900000, 'Hand over from driver to ParcelShop'), trace(1776890000, 'Delivered.'), round).current_stage).toBe('ready_for_pickup');
    // The recipient's collection is a scan of its own.
    expect(signed(trace(1776990000, 'Delivered to customer at pick up point'), trace(1776900000, 'Package at pick-up location'), round).current_stage).toBe('delivered');
    // Any other newest scan leaves the tracker's word.
    expect(signed(round).current_stage).toBe('delivered');
  });
});
