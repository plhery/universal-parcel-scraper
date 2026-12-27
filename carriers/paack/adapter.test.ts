import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording, statusGapNote } from '../../core/status/statusMap.js';
import { NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { viewerText } from '../../testing/viewerText.js';
import {
  adapter,
  PaackTracker,
  normalizePaackPostcode,
  normalizePaackTrackingNumber,
  paackTrackingUrl,
  parsePaackTrackingHtml,
  parsePaackTrackingResponse,
} from './adapter.js';
import { PAACK_EVRI_NUMBER, parsePaackEvriReply } from './evri.js';
import { sameInstantIdentityPolicy } from './identity.js';
import { sameInstantIdentityPolicy as policyOf } from '../../core/catalog/eventIdentity.js';
import { classifyPaackEvent, paackScan, statusKey, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// Paack publishes this synthetic exchange order in its official Postman
// examples: https://www.postman.com/paacklogistics/paack-apis/folder/1uuw6iw/orders-api
// The response below is a fully synthetic provider-shaped fixture.
const OFFICIAL_EXAMPLE_NUMBER = 'EXCHANGE000001D';
const OFFICIAL_EXAMPLE_POSTCODE = '08006';

function json(relativePath: string): unknown {
  return JSON.parse(readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8'));
}

const carrier = json('./carrier.json') as { capabilities: readonly string[] };

function successRoute(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...json('./fixtures/delivered-order.json') as Record<string, unknown>, ...overrides };
}

// Paack finds an order by its label barcode too, and then echoes the
// retailer's own reference in external_id instead of the number typed.
// Synthetic barcode; the fixture's delivery postcode is LABEL_POSTCODE.
const LABEL_BARCODE = '100000000000000001';
const LABEL_POSTCODE = '75001';

function labelRoute(orderOverrides: Record<string, unknown> = {}): Record<string, unknown> {
  const route = json('./fixtures/label-barcode-order.json') as Record<string, unknown>;
  return { ...route, orderTrackData: { ...route.orderTrackData as object, ...orderOverrides } };
}

// An order waiting at a PaackGo Point, built from the tracking page's code:
// synthetic point, placeholder pickup code, QR link and recipient fields.
const PUDO_POSTCODE = '75001';

function pudoRoute(
  orderOverrides: Record<string, unknown> = {},
  routeOverrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const route = json('./fixtures/pudo-ready-order.json') as Record<string, unknown>;
  return { ...route, ...routeOverrides, orderTrackData: { ...route.orderTrackData as object, ...orderOverrides } };
}

function trackingPage(route: unknown = successRoute()): string {
  const context = {
    state: {
      loaderData: {
        root: { ENV: { PUBLIC_CONFIG: 'not retained' } },
        'routes/tracking.order': route,
      },
    },
  };
  return `<!doctype html><html><body><main>Tracking</main>
    <script>window.__remixContext = ${JSON.stringify(context)};</script>
  </body></html>`;
}

function producedCapabilities(...results: CarrierResult[]): Set<string> {
  const produced = new Set<string>();
  for (const result of results) {
    const events = result.events ?? [];
    if (events.length > 0) produced.add('history');
    if (events.some((event) => event.location)) produced.add('location');
    if (events.some((event) => event.provider_code)) produced.add('provider_code');
    if (result.expected_delivery) produced.add('eta');
    if (result.expected_delivery_from) produced.add('eta_window');
    if (result.sender_name) produced.add('sender_name');
    if (result.pickup_point) produced.add('pickup_point');
    if (result.pickup_deadline) produced.add('pickup_deadline');
    if (result.destination_country) produced.add('destination_country');
    if (result.weight_kg != null) produced.add('weight');
    if (result.dimensions_text) produced.add('dimensions');
    if (result.delivered_at) produced.add('delivered_at');
    if (result.delivery_note) produced.add('delivery_note');
  }
  return produced;
}

afterEach(() => vi.restoreAllMocks());

describe('Paack anonymous tracking request', () => {
  it('validates the order and 3- to 10-character destination postcode independently', () => {
    expect(normalizePaackTrackingNumber(` ${OFFICIAL_EXAMPLE_NUMBER.toLowerCase()} `))
      .toBe(OFFICIAL_EXAMPLE_NUMBER);
    expect(normalizePaackPostcode(' 75 001 ')).toBe('75001');
    expect(normalizePaackPostcode('4445-027')).toBe('4445-027');
    expect(normalizePaackPostcode('1201')).toBe('1201');
    expect(normalizePaackPostcode('sw1a 1aa')).toBe('SW1A1AA');

    for (const value of [
      'ABC',
      'ABCD',
      'ORDER-NUMBER',
      'ORDER_PRIVATE',
      'ORDER?admin=true',
      'ORDER/PRIVATE',
      'ORDÉR',
      '1'.repeat(41),
    ]) {
      expect(() => normalizePaackTrackingNumber(value)).toThrow('4 to 40 ASCII');
    }
    for (const value of [
      '12',
      '12 - 345',
      '75001&admin=true',
      'ABCDEFGHIJ',
      '75_001',
      '75001É',
    ]) {
      expect(() => normalizePaackPostcode(value)).toThrow('3- to 10-character');
    }
  });

  it('builds the official two-factor query without allowing parameter injection', () => {
    const url = new URL(paackTrackingUrl(
      OFFICIAL_EXAMPLE_NUMBER,
      OFFICIAL_EXAMPLE_POSTCODE,
    ));
    expect(url.origin).toBe('https://mydeliveries.paack.app');
    expect(url.pathname).toBe('/tracking/order');
    expect(url.searchParams.get('tracking_number')).toBe(OFFICIAL_EXAMPLE_NUMBER);
    expect(url.searchParams.get('postal_code')).toBe(OFFICIAL_EXAMPLE_POSTCODE);
    expect([...url.searchParams]).toHaveLength(2);
  });
});

describe('Paack status vocabulary', () => {
  it('keys on the stable identifiers and leaves unknown ones unmapped', () => {
    expect(statusKey('returnedToSender')).toBe('returnedtosender');
    expect(classifyPaackEvent({ id: 'pudoAssignedHeader', label: 'pudoAssignedHeader' }))
      .toMatchObject({ stage: 'in_transit' });
    expect(classifyPaackEvent({ id: 'brandNewState', label: 'brandNewState' })).toEqual({
      status: 'unknown',
      stage: 'in_transit',
      description: 'Shipment update',
    });
  });

  it('files every recorded status under its stage', () => {
    for (const entry of statuses.entries) {
      if (entry.wording !== undefined) {
        // An aggregator's label, or the adapter's own wording.
        expect(paackScan(entry.wording)?.stage ?? statusMap.stage('', normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
      }
      else if (entry.stage === null) {
        // A gap: no stage, and the map says why.
        expect(classifyPaackEvent({ id: entry.code }).status, entry.code).toBe('unknown');
        expect(statusGapNote(statusMap, entry.code.toUpperCase(), 'shipment update'), entry.code).toBeDefined();
      } else expect(classifyPaackEvent({ label: entry.code ?? '' }).stage, entry.code).toBe(entry.stage);
    }
  });

  it.each([
    ['SM001', 'manifested', 'pending', 'registered', 'Shipment registered'],
    ['SM002', 'scannedAtOrigin', 'in_transit', 'accepted', 'Shipment accepted'],
    ['SP002', 'inDelivery', 'out_for_delivery', 'out_for_delivery', 'Out for delivery'],
    ['SP003', 'delivered', 'delivered', 'delivered', 'Delivered'],
  ] as const)('maps the live timeline step %s (%s)', (id, label, status, stage, description) => {
    expect(classifyPaackEvent({ id, label })).toEqual({ status, stage, description });
  });

  it('maps the history steps of a failed attempt and the new one', () => {
    // A failed attempt comes without a label.
    expect(classifyPaackEvent({ id: 'SA014' }))
      .toEqual({ status: 'exception', stage: 'failed_attempt', description: 'Delivery attempt failed' });
    expect(classifyPaackEvent({ id: 'SA014', label: 'absent' })).toMatchObject({ description: 'Delivery issue (Customer absent)' });
    expect(classifyPaackEvent({ id: 'SA013' }))
      .toEqual({ status: 'exception', stage: 'failed_attempt', description: 'Delivery attempt failed' });
    // A round that ended with no outcome, which the page labels as a logistic issue opened.
    expect(classifyPaackEvent({ id: 'SI000' }))
      .toEqual({ status: 'exception', stage: 'failed_attempt', description: 'Delivery issue' });
    expect(classifyPaackEvent({ id: 'SI000', label: 'logisticIssueOpen' }))
      .toEqual({ status: 'exception', stage: 'failed_attempt', description: 'Delivery issue' });
    expect(classifyPaackEvent({ id: 'SI014', label: 'logisticIssueOpen' })).toMatchObject({ status: 'unknown' });
    // Stored beside "Shipment update" by a release that did not know them, they read by their code.
    expect(statusMap.stage('SA013', 'shipment update')).toBe('failed_attempt');
    expect(statusMap.stage('SI000', 'shipment update')).toBe('failed_attempt');
    // A step the page shows nothing for keeps the stage before it, on purpose.
    expect(statusMap.stage('SI014', 'shipment update')).toBeUndefined();
    expect(statusGapNote(statusMap, 'SI014', 'shipment update')).toMatch(/keeps the stage/);
    // So does any step of a delivery on its way: Paack gives those that mean something a label, which stands after the code.
    for (const code of ['SP028', 'SP031', 'SP043', 'SP099']) expect(statusGapNote(statusMap, code, 'shipment update'), code).toMatch(/keeps the stage/);
    for (const code of ['SP099-brandNewState', 'SI015', 'SA099']) expect(statusGapNote(statusMap, code, 'shipment update'), code).toBeUndefined();
    expect(classifyPaackEvent({ id: 'SA015', label: 'additionalDeliveryAttemptScheduled' }))
      .toEqual({ status: 'exception', stage: 'failed_attempt', description: 'New delivery attempt scheduled' });
    expect(classifyPaackEvent({ id: 'SA016', label: 'driverAssigned' }))
      .toEqual({ status: 'out_for_delivery', stage: 'out_for_delivery', description: 'Courier assigned' });
    expect(classifyPaackEvent({ id: 'SA017', label: 'inProgress' })).toMatchObject({ stage: 'in_transit' });
  });

  it.each([
    ['absent', 'failed_attempt', 'Delivery issue (Customer absent)'],
    ['incorrectAddress', 'failed_attempt', 'Delivery issue (Incorrect address)'],
    ['codNotAccepted', 'failed_attempt', 'Delivery issue (Missing cash on delivery)'],
    ['attemptedOther', 'failed_attempt', 'Delivery issue'],
    ['returnAbsent', 'failed_attempt', 'Delivery issue (Customer absent, return in progress)'],
    ['returnOther', 'failed_attempt', 'Delivery issue (Return in progress)'],
    ['pudoFull', 'failed_attempt', 'Delivery issue (PaackGo Point full)'],
    ['rejected', 'exception', 'Shipment exception (Rejected by customer)'],
    ['logisticIssueClosed', 'exception', 'Shipment exception (Logistic issue)'],
    ['inPudoToReturnExpired', 'exception', 'Returning to sender (Expired at PaackGo Point)'],
  ] as const)('tells why the step %s failed, in the words of the page', (label, stage, description) => {
    expect(classifyPaackEvent({ id: 'SA001', label })).toEqual({ status: 'exception', stage, description });
    expect(statusMap.stage('', normalizeStatusWording(description))).toBe(stage);
    // A row stored without the reason is the same step.
    const scan = (words: string) => ({ stage, description: words, providerCode: '', location: '' });
    expect(sameInstantIdentityPolicy.matches?.(scan(description), scan(description.replace(/ \(.*/, '')))).toBe(true);
    expect(sameInstantIdentityPolicy.matches?.(scan(description), scan('Courier assigned'))).toBe(false);
  });

  it.each([
    ['deliveredSafePlace', 'Delivered (In a safe place)'],
    ['delivered3rdParty', 'Delivered (With a 3rd party)'],
    ['deliveredHousehold', 'Delivered (To a household member)'],
    ['collectedByCustomer', 'Delivered (Collected from PaackGo Point)'],
  ] as const)('tells who has the parcel after %s, in the words of the page', (label, description) => {
    expect(classifyPaackEvent({ id: 'SP037', label })).toEqual({ status: 'delivered', stage: 'delivered', description });
    expect(statusMap.stage('', normalizeStatusWording(description))).toBe('delivered');
    const scan = (words: string) => ({ stage: 'delivered', description: words, providerCode: '', location: '' });
    expect(sameInstantIdentityPolicy.matches?.(scan(description), scan('Delivered'))).toBe(true);
  });

  it.each([
    ['deliveredSafePlace', 'In a safe place'],
    ['delivered3rdParty', 'With a 3rd party'],
    ['collectedByCustomer', undefined],
    ['delivered', undefined],
  ] as const)('notes where %s left the parcel, for its owner alone', (label, note) => {
    const route = successRoute();
    route.activeEvent = { ...(route.activeEvent as object), id: 'SP037', label };
    const result = parsePaackTrackingResponse(route, OFFICIAL_EXAMPLE_POSTCODE);
    expect(result.current_stage).toBe('delivered');
    expect(result.delivery_note).toBe(note);
    if (note) expect(viewerText(result)).not.toContain(note);
  });

  it.each([
    ['Customer absent', 'Delivery issue (Customer absent)', 'failed_attempt'],
    ['Incorrect address', 'Delivery issue (Incorrect address)', 'failed_attempt'],
    ['Rejected by customer', 'Shipment exception (Rejected by customer)', 'exception'],
  ])('keeps the row stored in a provider\'s label "%s"', (label, description, stage) => {
    const scan = (words: string) => ({ stage, description: words, providerCode: '', location: 'ES' });
    // The provider's next copy and Paack's own answer both take it over.
    for (const source of ['unknown', 'paack']) {
      const policy = policyOf(source, { supportsScanMatching: true })!;
      expect(policy.storedSources, source).toContain('unknown');
      expect(policy.matches?.(scan(description), scan(label)), source).toBe(true);
      expect(policy.matches?.(scan('Out for delivery'), scan(label)), source).toBe(false);
    }
  });

  it('keeps the row of a delivery day moved that was stored as the registration', () => {
    const scan = (stage: string, words: string) => ({ stage, description: words, providerCode: '', location: 'ES' });
    for (const stored of ['Shipment registered', 'Livraison reprogrammée']) {
      expect(sameInstantIdentityPolicy.matches?.(scan('failed_attempt', 'Delivery rescheduled'), scan('registered', stored)), stored).toBe(true);
    }
    expect(sameInstantIdentityPolicy.matches?.(scan('registered', 'Not received from retailer'), scan('registered', 'Shipment registered'))).toBe(true);
    expect(sameInstantIdentityPolicy.matches?.(scan('registered', 'Shipment registered'), scan('failed_attempt', 'Delivery rescheduled'))).toBe(false);
  });

  it('reads a delivery slot Paack corrected as a delivery day moved, no exception', () => {
    expect(classifyPaackEvent({ id: 'SM004', label: 'integrationError' }))
      .toEqual({ status: 'pending', stage: 'registered', description: 'Shipment registered' });
  });

  it.each([
    ['pudoAssigned', 'in_transit', 'in_transit'],
    ['droppedInPudo', 'out_for_delivery', 'ready_for_pickup'],
    ['collectedByCustomer', 'delivered', 'delivered'],
    ['pudoClosed', 'exception', 'failed_attempt'],
    ['pudoFull', 'exception', 'failed_attempt'],
    ['rejectedByPudo', 'exception', 'failed_attempt'],
    ['inPudoToReturnExpired', 'exception', 'exception'],
    ['inPudoToReturnRejected', 'exception', 'exception'],
    ['inPudoToReturnCODNotAccepted', 'exception', 'exception'],
    ['inPudoToReturnDamaged', 'exception', 'exception'],
    ['lostByPudo', 'exception', 'exception'],
  ] as const)('maps the PaackGo Point step %s from the page vocabulary', (label, status, stage) => {
    expect(classifyPaackEvent({ id: 'PUDO1', label })).toMatchObject({ status, stage });
  });

  it('gives the labels an aggregator relays the stage and wording of the direct lookup', () => {
    // Paack's English page labels for manifested, scannedAtOrigin, inDelivery and delivered.
    expect(paackScan('Order details received'))
      .toEqual({ stage: 'registered', wording: 'Shipment registered' });
    expect(paackScan('In Paack’s distribution centre'))
      .toEqual({ stage: 'accepted', wording: 'Shipment accepted' });
    expect(paackScan("In Paack's distribution centre")).toEqual(paackScan('In Paack’s distribution centre'));
    expect(paackScan('Out for delivery')).toEqual({ stage: 'out_for_delivery', wording: 'Out for delivery' });
    expect(paackScan('Delivered')).toEqual({ stage: 'delivered', wording: 'Delivered' });
    // A provider's words for driverAssigned and inProgress.
    expect(paackScan('Driver assigned')).toEqual({ stage: 'out_for_delivery', wording: 'Courier assigned' });
    expect(paackScan('In progress')).toEqual({ stage: 'in_transit', wording: 'In transit' });
    // The French labels of a French lookup, with or without their accents.
    expect(paackScan('Détails de la commande reçus')).toEqual({ stage: 'registered', wording: 'Shipment registered' });
    expect(paackScan('Dans le centre de distribution de Paack')).toEqual({ stage: 'accepted', wording: 'Shipment accepted' });
    expect(paackScan('Conducteur assigné')).toEqual({ stage: 'out_for_delivery', wording: 'Courier assigned' });
    expect(paackScan('Conducteur assigne')).toEqual(paackScan('Conducteur assigné'));
    expect(paackScan('En cours')).toEqual({ stage: 'in_transit', wording: 'In transit' });
    expect(paackScan('En cours de livraison')).toEqual({ stage: 'out_for_delivery', wording: 'Out for delivery' });
    expect(paackScan('Customer absent')).toEqual({ stage: 'failed_attempt', wording: 'Delivery issue (Customer absent)' });
    expect(paackScan('Refusé par le client')).toEqual({ stage: 'exception', wording: 'Shipment exception (Rejected by customer)' });
    expect(paackScan('Livré')).toEqual({ stage: 'delivered', wording: 'Delivered' });
    expect(paackScan('A été reprogrammé')).toEqual({ stage: 'failed_attempt', wording: 'Delivery issue' });
    expect(paackScan('Livraison reprogrammée')).toEqual({ stage: 'registered', wording: 'Shipment registered' });
    expect(paackScan('Votre date de livraison a été avancée.')).toEqual({ stage: 'registered', wording: 'Shipment registered' });
    // A retailer's hand-over that has not happened is no step.
    expect(paackScan('Non reçu du détaillant')).toBeUndefined();
    // Exact labels only: free text is left to the shared wording rules.
    expect(paackScan('Order details received by the depot')).toBeUndefined();
    expect(paackScan('Not delivered')).toBeUndefined();
  });
});

describe('Paack response normalization', () => {
  it('parses a provider-shaped fixture with the recipient, while excluding contacts and event variables', () => {
    const result = parsePaackTrackingResponse(successRoute(), OFFICIAL_EXAMPLE_POSTCODE);

    expect(result).toMatchObject({
      status: 'delivered',
      last_status_text: 'Delivered',
      last_update: '2024-07-28T13:02:00.000Z',
      expected_delivery: null,
      timezone: 'Europe/Paris',
      sender_name: 'Example Shop',
      receiver_name: 'Sample Recipient',
      receiver_address: '10 Sample Street',
    });
    for (const retailer_name of [null, '', '-', 12]) {
      const unnamed = successRoute();
      Object.assign(unnamed.orderTrackData as object, { retailer_name });
      expect(parsePaackTrackingResponse(unnamed, OFFICIAL_EXAMPLE_POSTCODE)).not.toHaveProperty('sender_name');
    }
    expect(result.events).toEqual([
      {
        time: '2024-07-28T13:02:00.000Z',
        description: 'Delivered',
        stage: 'delivered',
      },
      {
        time: '2024-07-28T10:05:00.000Z',
        description: 'Courier assigned',
        stage: 'out_for_delivery',
      },
      {
        time: '2024-07-27T16:30:00.000Z',
        description: 'Delivery issue (Incorrect address)',
        stage: 'failed_attempt',
      },
    ]);
    const serialized = JSON.stringify(result);
    for (const privateValue of [
      'PRIVATE INTERNAL ORDER',
      'PRIVATE RECIPIENT',
      'private@example.test',
      'PRIVATE PHONE',
      'PRIVATE STREET',
    ]) expect(serialized).not.toContain(privateValue);
  });

  it('extracts the Remix loader response from provider HTML', () => {
    expect(parsePaackTrackingHtml(trackingPage(), OFFICIAL_EXAMPLE_POSTCODE))
      .toMatchObject({ status: 'delivered', last_status_text: 'Delivered' });
  });

  it('reads a courier Paack assigns after the delivery as no run, as its page does', () => {
    // Paack's page keeps its banner on "Delivered" when it assigns a courier to a parcel already collected at its point.
    const result = parsePaackTrackingResponse(successRoute({
      triggeredEventList: [
        { id: 'SP021', label: 'driverAssigned', timestamp: '2024-07-29T09:45:03+02:00', timeline: false },
        { id: 'SP016', timestamp: '2024-07-27T18:32:00+02:00' },
      ],
    }), OFFICIAL_EXAMPLE_POSTCODE);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', expected_delivery: null });
    expect(result.events?.[0]).toEqual({ time: '2024-07-28T13:02:00.000Z', description: 'Delivered', stage: 'delivered' });
    // Neither that step nor one without a label says anything: they are left out, and read as gaps where they are stored.
    expect(result.events?.map((event) => event.description)).not.toContain('Shipment update');
    // The courier of the delivery run itself, before the delivery, is still one.
    expect(result.events).toContainEqual({ time: '2024-07-28T10:05:00.000Z', description: 'Courier assigned', stage: 'out_for_delivery' });
    for (const code of ['SP021', 'SP016']) {
      expect(statusMap.stage(code, 'shipment update'), code).toBeUndefined();
      expect(statusGapNote(statusMap, code, 'shipment update'), code).toMatch(/keeps the stage/);
    }
    expect(statusMap.stage('SP021', 'courier assigned')).toBe('out_for_delivery');
  });

  it('retains the delivery window only for a non-terminal shipment', () => {
    const result = parsePaackTrackingResponse(successRoute({
      eventList: [{
        id: 'driver-assigned',
        label: 'inProgress',
        timestamp: '2024-07-28T12:05:00+02:00',
        timeline: true,
      }],
      activeEvent: {
        id: 'driver-assigned',
        label: 'inProgress',
        time: '2024-07-28T12:05:00+02:00',
      },
    }), OFFICIAL_EXAMPLE_POSTCODE);
    expect(result).toMatchObject({
      status: 'out_for_delivery',
      expected_delivery: '2024-07-28 08:00–20:00',
      timezone: 'Europe/Paris',
    });
  });

  it('produces every capability carrier.json declares', () => {
    const delivered = parsePaackTrackingResponse(successRoute(), OFFICIAL_EXAMPLE_POSTCODE);
    const atPickupPoint = parsePaackTrackingResponse(pudoRoute(), PUDO_POSTCODE);
    const inFlight = parsePaackTrackingResponse(successRoute({
      eventList: [{
        id: 'driver-assigned',
        label: 'inProgress',
        timestamp: '2024-07-28T12:05:00+02:00',
        timeline: true,
      }],
      activeEvent: { id: 'driver-assigned', label: 'inProgress' },
    }), OFFICIAL_EXAMPLE_POSTCODE);
    const throughEvri = parsePaackEvriReply(
      readFileSync(fileURLToPath(new URL('./fixtures/evri-international.html', import.meta.url)), 'utf8'),
      'PK000000000000000001',
    );
    const inSafePlace = parsePaackTrackingResponse(successRoute({ activeEvent: { ...(successRoute().activeEvent as object), id: 'SP037', label: 'deliveredSafePlace' } }),
      OFFICIAL_EXAMPLE_POSTCODE);
    const produced = producedCapabilities(delivered, inFlight, atPickupPoint, throughEvri, inSafePlace);
    expect(carrier.capabilities.length).toBeGreaterThan(0);
    for (const capability of carrier.capabilities) expect([...produced]).toContain(capability);
  });

  it('classifies not-delivered wording before the delivered substring', () => {
    const result = parsePaackTrackingResponse(successRoute({
      eventList: [{
        id: 'not-delivered',
        label: 'notDelivered',
        timestamp: '2024-07-28T15:02:00+02:00',
        timeline: true,
      }],
      activeEvent: {
        id: 'not-delivered',
        label: 'notDelivered',
      },
    }), OFFICIAL_EXAMPLE_POSTCODE);
    expect(result).toMatchObject({
      status: 'exception',
      events: [{ stage: 'failed_attempt' }],
    });
  });

  it('maps the official Paack return and recipient-absent identifiers', () => {
    const returned = parsePaackTrackingResponse(successRoute({
      eventList: [{
        id: 'returnedToSender',
        label: 'returnedToSender',
        timestamp: '2024-07-28T15:02:00+02:00',
        timeline: true,
      }],
      activeEvent: {
        id: 'returnedToSender',
        label: 'returnedToSender',
      },
    }), OFFICIAL_EXAMPLE_POSTCODE);
    expect(returned).toMatchObject({
      status: 'exception',
      events: [{ stage: 'returned' }],
    });

    const absent = parsePaackTrackingResponse(successRoute({
      eventList: [{
        id: 'absent',
        label: 'absent',
        timestamp: '2024-07-28T15:02:00+02:00',
        timeline: true,
      }],
      activeEvent: {
        id: 'absent',
        label: 'absent',
      },
    }), OFFICIAL_EXAMPLE_POSTCODE);
    expect(absent).toMatchObject({
      status: 'exception',
      events: [{ stage: 'failed_attempt' }],
    });
  });

  it.each(['returnToSenderScheduled', 'returnAbsent', 'returnOther'])(
    'keeps the non-final %s return state active',
    (identifier) => {
      const result = parsePaackTrackingResponse(successRoute({
        eventList: [{
          id: identifier,
          label: identifier,
          timestamp: '2024-07-28T15:02:00+02:00',
          timeline: true,
        }],
        activeEvent: { id: identifier, label: identifier },
      }), OFFICIAL_EXAMPLE_POSTCODE);
      expect(result).toMatchObject({
        status: 'exception',
        events: [{ stage: 'failed_attempt' }],
      });
    },
  );

  it('uses the official active event when it is newer than the timeline', () => {
    const result = parsePaackTrackingResponse(successRoute({
      eventList: [{
        id: 'received-at-hub',
        label: 'receivedAtHub',
        timestamp: '2024-07-28T12:05:00+02:00',
        timeline: true,
      }],
      activeEvent: {
        id: 'returnedToSender',
        label: 'returnedToSender',
      },
    }), OFFICIAL_EXAMPLE_POSTCODE);
    expect(result).toMatchObject({
      status: 'exception',
      last_status_text: 'Shipment returned',
      events: [{ stage: 'in_transit' }],
    });
  });

  it.each([
    ['scannedAtOriginHeader', 'in_transit', 'accepted'],
    ['orderReactivated', 'pending', 'registered'],
    ['appointmentBroughtForward', 'pending', 'registered'],
    ['appointmentRescheduled', 'pending', 'registered'],
    ['pudoAssignedHeader', 'in_transit', 'in_transit'],
    ['integrationError', 'pending', 'registered'],
  ] as const)('maps the official active label %s', (label, status, stage) => {
    const result = parsePaackTrackingResponse(successRoute({
      eventList: [{
        id: label,
        label,
        timestamp: '2024-07-28T15:02:00+02:00',
        timeline: true,
      }],
      activeEvent: { id: label, label },
    }), OFFICIAL_EXAMPLE_POSTCODE);
    expect(result).toMatchObject({
      status,
      events: [{ stage }],
    });
    expect(result.last_status_text).toBeTruthy();
  });

  it('rejects an order for another postcode and malformed data, and maps explicit not-found', () => {
    const otherPostcode = successRoute({
      orderTrackData: { external_id: OFFICIAL_EXAMPLE_NUMBER, delivery_address: { post_code: '08021' } },
    });
    expect(() => parsePaackTrackingResponse(otherPostcode, OFFICIAL_EXAMPLE_POSTCODE))
      .toThrow(SchemaError);
    expect(() => parsePaackTrackingResponse(otherPostcode, OFFICIAL_EXAMPLE_POSTCODE))
      .toThrow('different shipment');
    expect(() => parsePaackTrackingResponse({ orderTrackData: {
      external_id: OFFICIAL_EXAMPLE_NUMBER,
    } }, OFFICIAL_EXAMPLE_POSTCODE)).toThrow('incomplete tracking details');
    expect(() => parsePaackTrackingHtml(
      '<main>Order not found. Incorrect order number or postal code.</main>',
      OFFICIAL_EXAMPLE_POSTCODE,
    )).toThrow(NotFoundError);
  });

  it('reports its own parse failures without an HTTP status', () => {
    for (const payload of [
      successRoute({ orderTrackData: { delivery_address: { post_code: '08021' } } }),
      { orderTrackData: {} },
      { state: {} },
    ]) {
      let failure: unknown;
      try {
        parsePaackTrackingResponse(payload, OFFICIAL_EXAMPLE_POSTCODE);
      } catch (error) {
        failure = error;
      }
      expect(failure).toMatchObject({ kind: 'schema' });
      // Consumers read the deepest status in the cause chain as the upstream answer.
      for (let current = failure; current instanceof Error; current = current.cause) {
        expect((current as Error & { status?: unknown }).status).toBeUndefined();
      }
    }
  });
});

describe('Paack label barcode lookup', () => {
  it('accepts the order the number and postcode pair resolved to', () => {
    const result = parsePaackTrackingResponse(labelRoute(), LABEL_POSTCODE);
    expect(result).toEqual({
      status: 'in_transit',
      current_stage: 'accepted',
      last_status_text: 'Shipment accepted',
      last_update: '2024-07-27T16:38:19.000Z',
      // The page shows the day's window, 07:00 to 20:00 UTC, on the Paris clock.
      expected_delivery: '2024-07-28 09:00–22:00',
      // The reply names no recipient; its delivery postcode is the address.
      sender_name: 'Example Shop',
      receiver_address: LABEL_POSTCODE,
      destination_country: 'FR',
      timezone: 'Europe/Paris',
      // The steps still to come carry no timestamp and are not history.
      events: [
        { time: '2024-07-27T16:38:19.000Z', description: 'Shipment accepted', stage: 'accepted' },
        { time: '2024-07-27T10:50:30.000Z', description: 'Shipment registered', stage: 'registered' },
      ],
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('PRIVATE');
  });

  it('compares the echoed delivery postcode by its letters and digits', () => {
    expect(parsePaackTrackingResponse(labelRoute({
      delivery_address: { country: 'GB', post_code: 'SW1A 1AA' },
    }), 'sw1a1aa')).toMatchObject({ current_stage: 'accepted' });
    expect(parsePaackTrackingResponse(labelRoute({
      delivery_address: { country: 'PT', post_code: '4445027' },
    }), '4445-027')).toMatchObject({ current_stage: 'accepted' });
    // Without an echoed postcode the lookup pair alone identifies the order.
    expect(parsePaackTrackingResponse(labelRoute({ delivery_address: null }), LABEL_POSTCODE))
      .toMatchObject({ current_stage: 'accepted' });
    expect(() => parsePaackTrackingResponse(labelRoute({
      delivery_address: { country: 'FR', post_code: '75002' },
    }), LABEL_POSTCODE)).toThrow(expect.objectContaining({
      kind: 'schema',
      message: 'Paack returned a different shipment',
    }));
  });
});

describe('Paack history beside the timeline', () => {
  // A failed attempt and a new run, in the structure of a live reply: the banner
  // and the timeline stay on the first "Out for delivery", while the history
  // (`triggeredEventList`) lists the steps kept off the timeline. Synthetic times.
  const step = (id: string, label: string | null, timestamp: string, timeline: boolean) => ({
    id, ...(label ? { label } : {}), timeline, event_type: 'direct',
    uniq_id: `${timestamp.replace('T', ' ').replace('.000Z', ' +0000 UTC')}${id}0`, timestamp,
  });
  const manifested = step('SM001', 'manifested', '2024-07-27T10:50:30.000Z', true);
  const scanned = step('SM002', 'scannedAtOrigin', '2024-07-27T16:38:19.000Z', true);
  const inDelivery = step('SP002', 'inDelivery', '2024-07-28T06:12:00.000Z', true);
  const failed = step('SA014', null, '2024-07-28T15:40:00.000Z', false);
  const rescheduled = step('SA015', 'additionalDeliveryAttemptScheduled', '2024-07-28T15:40:02.000Z', false);
  const assigned = step('SA016', 'driverAssigned', '2024-07-30T05:58:00.000Z', false);
  const reassigned = step('SA016', 'driverAssigned', '2024-07-30T06:03:00.000Z', false);

  function failedAttemptRoute(history: object[], orderOverrides: Record<string, unknown> = {}): Record<string, unknown> {
    const route = labelRoute({
      expected_delivery_ts: { start: '2024-07-30T07:00:00.000Z', end: '2024-07-30T20:00:00.000Z' },
      ...orderOverrides,
    });
    return {
      ...route,
      activeEvent: { ...inDelivery, icon: 'Truck-Side', variables: { Text: [{ poe: 'retailerName', path: 'retailer_name' }] } },
      eventList: [manifested, scanned, inDelivery, { id: 'SP003', label: 'delivered', timeline: true, uniq_id: 'SP003' }],
      triggeredEventList: history,
    };
  }

  it('shows the failed attempt and the new run the banner leaves out', () => {
    const result = parsePaackTrackingResponse(
      failedAttemptRoute([reassigned, assigned, rescheduled, failed, inDelivery, scanned, manifested]),
      LABEL_POSTCODE,
    );
    expect(result).toMatchObject({
      status: 'out_for_delivery',
      current_stage: 'out_for_delivery',
      last_status_text: 'Courier assigned',
      last_update: '2024-07-30T06:03:00.000Z',
      expected_delivery: '2024-07-30 09:00–22:00',
    });
    // Steps on both lists are listed once.
    expect(result.events).toEqual([
      { time: '2024-07-30T06:03:00.000Z', description: 'Courier assigned', stage: 'out_for_delivery' },
      { time: '2024-07-30T05:58:00.000Z', description: 'Courier assigned', stage: 'out_for_delivery' },
      { time: '2024-07-28T15:40:02.000Z', description: 'New delivery attempt scheduled', stage: 'failed_attempt' },
      { time: '2024-07-28T15:40:00.000Z', description: 'Delivery attempt failed', stage: 'failed_attempt' },
      { time: '2024-07-28T06:12:00.000Z', description: 'Out for delivery', stage: 'out_for_delivery' },
      { time: '2024-07-27T16:38:19.000Z', description: 'Shipment accepted', stage: 'accepted' },
      { time: '2024-07-27T10:50:30.000Z', description: 'Shipment registered', stage: 'registered' },
    ]);
  });

  it('reads the failed attempt as current until the courier sets out again', () => {
    expect(parsePaackTrackingResponse(
      failedAttemptRoute([rescheduled, failed, inDelivery, scanned, manifested]),
      LABEL_POSTCODE,
    )).toMatchObject({
      status: 'exception',
      current_stage: 'failed_attempt',
      last_status_text: 'New delivery attempt scheduled',
      last_update: '2024-07-28T15:40:02.000Z',
      expected_delivery: '2024-07-30 09:00–22:00',
    });
  });

  it('reads a parcel on its way back from its point as current, whatever the banner says, until it is returned', () => {
    const back = step('SA030', 'inPudoToReturnExpired', '2024-07-31T09:00:00.000Z', false);
    const returned = step('SA031', 'returnedToSender', '2024-08-02T09:00:00.000Z', false);
    expect(parsePaackTrackingResponse(failedAttemptRoute([back, inDelivery, scanned, manifested]), LABEL_POSTCODE)).toMatchObject({
      status: 'exception', current_stage: 'exception', last_status_text: 'Returning to sender (Expired at PaackGo Point)', expected_delivery: null });
    const ended = parsePaackTrackingResponse(failedAttemptRoute([returned, back, inDelivery, scanned, manifested]), LABEL_POSTCODE);
    expect(ended).toMatchObject({ status: 'exception', current_stage: 'returned', last_status_text: 'Shipment returned' });
    expect(ended.events?.slice(0, 2).map((event) => event.stage)).toEqual(['returned', 'exception']);
  });

  it('reads a delivery day moved after a run as rescheduled, where Paack lists it as its registration', () => {
    const moved = step('SA020', 'appointmentRescheduled', '2024-07-29T09:00:00.000Z', false);
    const forward = step('SA021', 'appointmentBroughtForward', '2024-07-29T10:00:00.000Z', false);
    const result = parsePaackTrackingResponse(failedAttemptRoute([forward, moved, failed, inDelivery, scanned, manifested]), LABEL_POSTCODE);
    expect(result.events?.slice(0, 2)).toEqual([
      { time: forward.timestamp, description: 'Delivery rescheduled', stage: 'failed_attempt' },
      { time: moved.timestamp, description: 'Delivery rescheduled', stage: 'failed_attempt' },
    ]);
    expect(result).toMatchObject({ current_stage: 'failed_attempt', last_status_text: 'Delivery rescheduled',
      expected_delivery: '2024-07-30 09:00–22:00' });
    // After a courier was assigned, and on the banner.
    const courier = step('SA016', 'driverAssigned', '2024-07-29T06:00:00.000Z', false);
    const afterCourier = parsePaackTrackingResponse({ ...failedAttemptRoute([moved, courier, scanned, manifested]),
      eventList: [manifested, scanned], activeEvent: moved }, LABEL_POSTCODE);
    expect(afterCourier).toMatchObject({ current_stage: 'failed_attempt', last_status_text: 'Delivery rescheduled' });
    // The slot corrected while the round goes on, on its day: still out for delivery, on the banner too.
    const today = { expected_delivery_ts: { start: '2024-07-28T08:00:00.000Z', end: '2024-07-28T20:00:00.000Z' } };
    const corrected = step('SM004', 'integrationError', '2024-07-28T07:30:00.000Z', true);
    const route = failedAttemptRoute([corrected, inDelivery, scanned, manifested], today);
    for (const activeEvent of [route.activeEvent, corrected]) {
      const onRound = parsePaackTrackingResponse({ ...route, activeEvent }, LABEL_POSTCODE);
      expect(onRound).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', expected_delivery: '2024-07-28 10:00–22:00' });
      expect(onRound.events?.[0]).toEqual({ time: corrected.timestamp, description: 'Delivery rescheduled', stage: 'out_for_delivery' });
    }
    // On its way back, the parcel has no delivery day.
    const back = step('SA030', 'incorrectAddressReturn', '2024-07-28T16:00:00.000Z', true);
    expect(parsePaackTrackingResponse({ ...failedAttemptRoute([back, inDelivery, scanned, manifested]), activeEvent: back }, LABEL_POSTCODE))
      .toMatchObject({ current_stage: 'failed_attempt', last_status_text: 'Delivery issue (Incorrect address, return in progress)', expected_delivery: null });
  });

  it('leaves the parcel where it was when its delivery day moves before any run', () => {
    const early = step('SA020', 'appointmentRescheduledOther', '2024-07-27T14:00:00.000Z', false);
    const late = step('SA020', 'appointmentRescheduledOther', '2024-07-27T23:40:00.000Z', false);
    const history = { ...failedAttemptRoute([late, scanned, early, manifested]), eventList: [manifested, scanned] };
    for (const [activeEvent, words] of [[scanned, 'Shipment accepted'], [late, 'Delivery rescheduled'], [{ ...late, timestamp: null }, 'Delivery rescheduled']] as const) {
      const result = parsePaackTrackingResponse({ ...history, activeEvent }, LABEL_POSTCODE);
      expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_status_text: words });
      expect(result.events).toEqual([
        { time: late.timestamp, description: 'Delivery rescheduled', stage: 'accepted' },
        { time: scanned.timestamp, description: 'Shipment accepted', stage: 'accepted' },
        { time: early.timestamp, description: 'Delivery rescheduled', stage: 'registered' },
        { time: manifested.timestamp, description: 'Shipment registered', stage: 'registered' },
      ]);
    }
  });

  it('reads the next available day, set as the parcel reaches Paack, as a delivery day moved', () => {
    const next = step('SP031', 'appointmentChangedToNextAvailableDay', scanned.timestamp, false);
    const history = { ...failedAttemptRoute([scanned, next, manifested]), eventList: [manifested, scanned] };
    for (const activeEvent of [scanned, next]) {
      const result = parsePaackTrackingResponse({ ...history, activeEvent }, LABEL_POSTCODE);
      expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
      expect(result.events).toEqual([
        { time: scanned.timestamp, description: 'Shipment accepted', stage: 'accepted' },
        { time: scanned.timestamp, description: 'Delivery rescheduled', stage: 'accepted' },
        { time: manifested.timestamp, description: 'Shipment registered', stage: 'registered' },
      ]);
    }
    // Stored under its code and label, cut at 40 characters, by a release that did not know the label: its row is taken over.
    const code = 'SP031-appointmentChangedToNextAvailableD';
    expect(statusMap.stage(code, 'shipment update')).toBeUndefined();
    expect(statusGapNote(statusMap, code, 'shipment update')).toMatch(/delivery day moved/);
    const stored = { stage: 'in_transit', description: 'Shipment update', providerCode: code, location: 'ES' };
    const scan = (description: string) => ({ stage: 'accepted', description, providerCode: '', location: 'ES' });
    expect(sameInstantIdentityPolicy.matches?.(scan('Delivery rescheduled'), stored)).toBe(true);
    expect(sameInstantIdentityPolicy.matches?.(scan('Shipment accepted'), stored)).toBe(false);
    expect(sameInstantIdentityPolicy.matches?.(scan('Delivery rescheduled'), { ...stored, providerCode: 'SP099-brandNewState' })).toBe(false);
  });

  it('tells each day the shop did not bring the parcel, not the registration again', () => {
    const missed = step('SA022', 'notReceivedFromRetailer', '2024-07-27T12:55:00.000Z', false);
    const result = parsePaackTrackingResponse({ ...failedAttemptRoute([missed, manifested]), eventList: [manifested], activeEvent: manifested }, LABEL_POSTCODE);
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered' });
    expect(result.events).toEqual([
      { time: missed.timestamp, description: 'Not received from retailer', stage: 'registered' },
      { time: manifested.timestamp, description: 'Shipment registered', stage: 'registered' },
    ]);
  });

  it('keeps the banner over a newer scheduling note', () => {
    const note = step('SA020', 'appointmentRescheduledOther', '2024-07-28T09:00:00.000Z', false);
    const result = parsePaackTrackingResponse(
      { ...labelRoute(), triggeredEventList: [note, ...labelRoute().triggeredEventList as object[]] },
      LABEL_POSTCODE,
    );
    expect(result).toMatchObject({
      status: 'in_transit',
      current_stage: 'accepted',
      last_update: '2024-07-27T16:38:19.000Z',
    });
    expect(result.events?.map((event) => event.stage)).toEqual(['accepted', 'accepted', 'registered']);
  });

  it('lets a newer problem replace the banner', () => {
    const refused = step('SA001', 'rejected', '2024-07-28T09:00:00.000Z', true);
    const result = parsePaackTrackingResponse(failedAttemptRoute([refused, inDelivery, scanned, manifested]), LABEL_POSTCODE);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Shipment exception (Rejected by customer)',
      last_update: refused.timestamp });
  });

  it('gives a state the map does not know no stage, so it is no step before the acceptance', () => {
    const unknown = step('SX999', 'brandNewState', '2024-07-27T16:38:18.000Z', true);
    const result = parsePaackTrackingResponse(
      { ...labelRoute(), triggeredEventList: [...labelRoute().triggeredEventList as object[], unknown] },
      LABEL_POSTCODE,
    );
    expect(result.current_stage).toBe('accepted');
    expect(result.events?.find((event) => event.description === 'Shipment update')).toEqual({ time: '2024-07-27T16:38:18.000Z', description: 'Shipment update', provider_code: 'SX999-brandNewState' });
  });

  it('keeps scans of one instant in the carrier’s order', () => {
    const scannedAtOnce = step('SM002', 'scannedAtOrigin', manifested.timestamp, true);
    const timeline = parsePaackTrackingResponse({ ...labelRoute(), eventList: [manifested, scannedAtOnce, inDelivery], triggeredEventList: [] },
      LABEL_POSTCODE);
    expect(timeline.events?.map((event) => event.description)).toEqual(['Out for delivery', 'Shipment accepted', 'Shipment registered']);
  });

  it('reads a new attempt written at the failed attempt’s instant as part of that step', () => {
    const rescheduledAtOnce = step('SA015', 'additionalDeliveryAttemptScheduled', failed.timestamp, false);
    const history = parsePaackTrackingResponse(failedAttemptRoute([rescheduledAtOnce, failed, inDelivery, scanned, manifested]), LABEL_POSTCODE);
    expect(history.events?.map((event) => event.description).slice(0, 2)).toEqual(['Delivery attempt failed', 'Out for delivery']);
    expect(history).toMatchObject({ current_stage: 'failed_attempt', last_status_text: 'Delivery attempt failed' });
  });
});

describe('Paack delivery window', () => {
  const slot = { start: '2024-07-28T12:00:00.000Z', end: '2024-07-28T13:00:00.000Z' };

  it.each([
    ['FR', '75001', 'Europe/Paris', '2024-07-28 14:00–15:00'],
    ['ES', '28001', 'Europe/Madrid', '2024-07-28 14:00–15:00'],
    ['ES', '35001', 'Atlantic/Canary', '2024-07-28 13:00–14:00'],
    ['PT', '4445-027', 'Europe/Lisbon', '2024-07-28 13:00–14:00'],
    ['GB', 'SW1A 1AA', 'Europe/London', '2024-07-28 13:00–14:00'],
  ])('shows a slot in %s (%s) on the %s clock', (country, postcode, timezone, window) => {
    const result = parsePaackTrackingResponse(labelRoute({
      delivery_address: { country, post_code: postcode },
      expected_delivery_ts: slot,
    }), postcode);
    expect(result).toMatchObject({ expected_delivery: window, timezone });
    expect(result).not.toHaveProperty('expected_delivery_from');
  });

  it('keeps the first and last days of a window across days on the delivery clock', () => {
    const window = (start: string, end: string) => parsePaackTrackingResponse(labelRoute({
      expected_delivery_ts: { start, end },
    }), LABEL_POSTCODE);
    expect(window('2024-07-28T07:00:00.000Z', '2024-07-30T18:00:00.000Z'))
      .toMatchObject({ expected_delivery_from: '2024-07-28', expected_delivery: '2024-07-30' });
    // 22:00 to 00:30 on Paris clocks.
    expect(window('2024-07-28T20:00:00.000Z', '2024-07-28T22:30:00.000Z'))
      .toMatchObject({ expected_delivery_from: '2024-07-28', expected_delivery: '2024-07-29' });
  });

  it('keeps the last day alone without an offset, or for a window that does not end after it starts', () => {
    for (const [start, end, day] of [
      ['2024-07-28T09:00:00', '2024-07-28T22:00:00', '2024-07-28'],
      ['2024-07-28T09:00:00', '2024-07-30T22:00:00', '2024-07-30'],
      ['2024-07-29T12:00:00.000Z', '2024-07-29T12:00:00.000Z', '2024-07-29'],
      ['2024-07-30T12:00:00.000Z', '2024-07-29T12:00:00.000Z', '2024-07-29'],
    ]) {
      const result = parsePaackTrackingResponse(labelRoute({ expected_delivery_ts: { start, end } }), LABEL_POSTCODE);
      expect(result.expected_delivery, `${start} ${end}`).toBe(day);
      expect(result).not.toHaveProperty('expected_delivery_from');
    }
  });

  it('drops a window that ended before the newest scan', () => {
    expect(parsePaackTrackingResponse(labelRoute({
      expected_delivery_ts: { start: '2024-07-27T12:00:00.000Z', end: '2024-07-27T13:00:00.000Z' },
    }), LABEL_POSTCODE)).toMatchObject({ current_stage: 'accepted', expected_delivery: null });
  });
});

describe('Paack PaackGo Point', () => {
  it('names the point and its address while the parcel waits there', () => {
    const result = parsePaackTrackingResponse(pudoRoute(), PUDO_POSTCODE);
    expect(result).toMatchObject({
      status: 'out_for_delivery',
      current_stage: 'ready_for_pickup',
      last_status_text: 'Ready for pickup',
      last_update: '2024-07-29T09:12:00.000Z',
      pickup_point: 'Relais Exemple\n1 Rue Exemple, 75002, Paris, France',
      pickup_deadline: '2024-08-05',
      pickup_code: '000000',
      receiver_name: 'Sample Recipient',
      receiver_address: PUDO_POSTCODE,
    });
    // Newer orders give the day as a midnight in UTC.
    expect(parsePaackTrackingResponse(pudoRoute({ pudo_expiration_date: '2024-08-05T00:00:00.000Z' }), PUDO_POSTCODE).pickup_deadline).toBe('2024-08-05');
    // The collection still to come carries no timestamp and is not history.
    expect(result.events?.map((event) => event.stage))
      .toEqual(['ready_for_pickup', 'accepted', 'in_transit', 'registered']);
  });

  it('reads the pickup code and never copies the QR link, the delivery passcode or the recipient’s contacts', () => {
    const numericCode = '738201';
    for (const [route, code] of [[pudoRoute(), '000000'], [pudoRoute({ pudo_passcode: Number(numericCode), pudo_pickup_link: null }), numericCode]] as const) {
      const result = parsePaackTrackingResponse(route, PUDO_POSTCODE);
      expect(result.pickup_code).toBe(code);
      const serialized = JSON.stringify(result);
      for (const privateValue of ['PRIVATE', 'private@', 'example.test']) {
        expect(serialized).not.toContain(privateValue);
      }
      expect(serialized).not.toMatch(/passcode|pickup_link|expiration/);
    }
    // A code hidden behind asterisks opens nothing.
    expect(parsePaackTrackingResponse(pudoRoute({ pudo_passcode: '******' }), PUDO_POSTCODE)).not.toHaveProperty('pickup_code');
    // Once collected, the code is no longer given.
    expect(parsePaackTrackingResponse(successRoute(), OFFICIAL_EXAMPLE_POSTCODE)).not.toHaveProperty('pickup_code');
  });

  it('takes the point\'s postcode in the echo for a parcel sent on to the point', () => {
    // Paack still checks the recipient's postcode, and echoes the point's address as the delivery address.
    const sentOn = parsePaackTrackingResponse(pudoRoute({ delivery_address: { country: 'FR', post_code: '75 002' } }), PUDO_POSTCODE);
    expect(sentOn).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'Relais Exemple\n1 Rue Exemple, 75002, Paris, France' });
    // The point's postcode is no address of the recipient's, nor is its street.
    expect(sentOn.receiver_address).toBeUndefined();
    expect(parsePaackTrackingResponse(pudoRoute({ delivery_address: { country: 'FR', post_code: '75002' }, address: '1 rue Exemple' }), PUDO_POSTCODE))
      .not.toHaveProperty('receiver_address');
    expect(parsePaackTrackingResponse(pudoRoute({ address: '2 rue Exemple' }), PUDO_POSTCODE).receiver_address).toBe(`2 rue Exemple\n${PUDO_POSTCODE}`);
    expect(parsePaackTrackingResponse(pudoRoute({ delivery_address: { country: 'PT', post_code: '1000001' },
      pudo_address: 'Rua Exemplo 1\n1000-001 Lisboa' }), '1000-002')).toMatchObject({ current_stage: 'ready_for_pickup' });
    // A postcode the point's address does not hold whole is another shipment, as is any other without a point's address.
    for (const order of [{ delivery_address: { country: 'FR', post_code: '75003' } }, { delivery_address: { country: 'FR', post_code: '7500' } },
      { delivery_address: { country: 'FR', post_code: '5002' } }, { delivery_address: { country: 'FR', post_code: '75002' }, pudo_address: null }]) {
      expect(() => parsePaackTrackingResponse(pudoRoute(order), PUDO_POSTCODE)).toThrow('Paack returned a different shipment');
    }
  });

  it('keeps the name alone without an address and the lines the address holds', () => {
    const pickup = (order: Record<string, unknown>) => parsePaackTrackingResponse(pudoRoute(order), PUDO_POSTCODE).pickup_point;
    expect(pickup({ pudo_address: '' })).toBe('Relais Exemple');
    expect(pickup({ pudo_address: null })).toBe('Relais Exemple');
    expect(pickup({ pudo_address: ' 1 Rue Exemple \n\n 75002  Paris ' })).toBe('Relais Exemple\n1 Rue Exemple\n75002 Paris');
    // An address without a name is not a pickup point.
    expect(pickup({ pudo_name: null })).toBeUndefined();
    expect(pickup({ pudo_name: '  ' })).toBeUndefined();
  });

  it('names no point before the parcel arrives there or once it is collected', () => {
    const at = (label: string) => parsePaackTrackingResponse(
      pudoRoute({}, { activeEvent: { id: 'PUDO9', label, timestamp: '2024-07-30T10:00:00.000Z' } }),
      PUDO_POSTCODE,
    );
    expect(at('pudoAssigned')).toMatchObject({ current_stage: 'in_transit' });
    expect(at('pudoAssigned').pickup_point).toBeUndefined();
    expect(at('collectedByCustomer')).toMatchObject({ status: 'delivered', current_stage: 'delivered', expected_delivery: null });
    expect(at('collectedByCustomer').pickup_point).toBeUndefined();
    expect(at('inPudoToReturnExpired')).toMatchObject({ current_stage: 'exception', last_status_text: 'Returning to sender (Expired at PaackGo Point)' });
    expect(at('inPudoToReturnExpired').pickup_point).toBeUndefined();
  });
});

describe('Paack tracker', () => {
  it('uses a bounded no-redirect request with both recipient inputs', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(trackingPage()));

    await expect(new PaackTracker({ timeoutMs: 1_000 }).fetch(
      OFFICIAL_EXAMPLE_NUMBER,
      OFFICIAL_EXAMPLE_POSTCODE,
    )).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher.mock.calls[0]?.[0]).toBe(paackTrackingUrl(
      OFFICIAL_EXAMPLE_NUMBER,
      OFFICIAL_EXAMPLE_POSTCODE,
    ));
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      cache: 'no-store',
      redirect: 'manual',
    });
  });

  it('maps the official wrong-number redirect and 404 to a clean not-found error', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    fetcher.mockResolvedValueOnce(new Response(null, {
      status: 302,
      headers: { Location: '/tracking?tracking_number=00000000&postal_code=75001&err=true' },
    }));
    await expect(new PaackTracker().fetch('00000000', '75001')).rejects.toMatchObject({
      name: 'NotFoundError',
      kind: 'not_found',
      provider: 'Paack',
      message: 'Paack could not locate the shipment',
      status: 404,
    });

    fetcher.mockResolvedValueOnce(new Response('Not found', { status: 404 }));
    await expect(new PaackTracker().fetch('00000000', '75001'))
      .rejects.toMatchObject({ status: 404 });
  });

  const redirect = (location: string | null) => new Response(null, {
    status: 302,
    headers: location === null ? {} : { Location: location },
  });
  const movedLookup = `https://paack.co/shipments/tracking/order?tracking_number=${LABEL_BARCODE}&postal_code=${LABEL_POSTCODE}`;

  it('follows the same lookup once to the host the page is moving to', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(redirect(movedLookup))
      .mockResolvedValueOnce(new Response(trackingPage(labelRoute())));

    await expect(new PaackTracker().fetch(LABEL_BARCODE, LABEL_POSTCODE))
      .resolves.toMatchObject({ current_stage: 'accepted', events: [{ stage: 'accepted' }, { stage: 'registered' }] });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1]?.[0]).toBe(movedLookup);
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({ redirect: 'manual' });
  });

  it('maps the wrong-pair redirect of the new host to not-found', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(redirect(movedLookup))
      .mockResolvedValueOnce(redirect(`/tracking?postal_code=${LABEL_POSTCODE}&tracking_number=${LABEL_BARCODE}&err=true`));
    await expect(new PaackTracker().fetch(LABEL_BARCODE, LABEL_POSTCODE))
      .rejects.toMatchObject({ name: 'NotFoundError', kind: 'not_found' });
  });

  it.each([
    ['no location', null],
    ['the form without err', `https://mydeliveries.paack.app/tracking?tracking_number=${LABEL_BARCODE}&postal_code=${LABEL_POSTCODE}`],
    ['another host', `https://example.test/tracking/order?tracking_number=${LABEL_BARCODE}&postal_code=${LABEL_POSTCODE}&err=true`],
    ['plain HTTP', movedLookup.replace('https:', 'http:')],
    ['another number', movedLookup.replace(LABEL_BARCODE, '100000000000000002')],
    ['another postcode', movedLookup.replace(`postal_code=${LABEL_POSTCODE}`, 'postal_code=75002')],
  ])('does not read a redirect to %s as a missing parcel', async (_, location) => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(redirect(location));
    await expect(new PaackTracker().fetch(LABEL_BARCODE, LABEL_POSTCODE))
      .rejects.toMatchObject({ name: 'IndeterminateError', kind: 'indeterminate' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('stops after one redirect', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(redirect(movedLookup))
      .mockResolvedValueOnce(redirect(movedLookup));
    await expect(new PaackTracker().fetch(LABEL_BARCODE, LABEL_POSTCODE))
      .rejects.toMatchObject({ kind: 'indeterminate' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe('Paack links', () => {
  it('reads the order number from a tracker link on either host and keeps neither the link nor its postcode', () => {
    for (const page of [
      'https://mydeliveries.paack.app/tracking',
      'https://paack.co/shipments/tracking',
      'https://www.paack.co/shipments/tracking/order',
    ]) {
      const match = parseTrackingInput(`${page}?tracking_number=${LABEL_BARCODE}&postal_code=${LABEL_POSTCODE}`);
      expect(match, page).toMatchObject({ trackingNumber: LABEL_BARCODE, carrier: 'paack', source: 'link' });
      expect(JSON.stringify(match), page).not.toContain(LABEL_POSTCODE);
    }
  });

  it('only suggests Paack, beside SEUR, for El Corte Inglés’s dated twenty-nine-digit numbers', () => {
    // Synthetic: El Corte Inglés's prefix, eleven digits, whose first four are not always 0909, and an order time.
    for (const eci of ['00100909000000120261120101010', '00100001999999920261120101010']) {
      expect(detectCarrierMatch(eci), eci).toMatchObject({ carrier: 'unknown', confidence: 'low' });
      expect([...detectCarrierMatch(eci).candidates].sort(), eci).toEqual(['paack', 'seur']);
    }
    for (const other of ['00100909000000120261320101010', '00100909000000120261120246010', '00110909000000120261120101010',
      '0010090900000012026112010101', '001009090000001202611201010100', '2692310000001']) {
      expect(detectCarrierMatch(other).candidates, other).not.toContain('paack');
      expect(detectCarrierMatch(other).candidates, other).not.toContain('seur');
    }
  });

  it('only suggests Paack for Nike\'s sixteen-digit Spanish numbers', () => {
    // Synthetic: Nike's prefix and six digits.
    const nike = '9451162004000001';
    expect(detectCarrierMatch(nike)).toMatchObject({ carrier: 'unknown', confidence: 'low' });
    expect(detectCarrierMatch(nike).candidates).toContain('paack');
    for (const other of ['9451162005000001', nike.slice(1), `${nike}0`, '8451162004000001']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('paack');
    }
  });

  it('leaves the rest of paack.co, the company site, alone', () => {
    for (const page of ['https://paack.co/contact', 'https://paack.co/shipments/trackings']) {
      expect(parseTrackingInput(`${page}?tracking_number=${LABEL_BARCODE}`).carrier, page).not.toBe('paack');
    }
  });
});

// Synthetic: a number Paack gives a parcel from Evri International, and its Evri barcode.
const EVRI_PARTNER_NUMBER = 'PK000000000000000001';
const EVRI_BARCODE = 'H000000000000001';
const evriReply = readFileSync(fileURLToPath(new URL('./fixtures/evri-international.html', import.meta.url)), 'utf8');
const evriNotFound = '<main><div class="card"><h2>Search by tracking number</h2><form method="POST" action="/track">'
  + '<input name="tracking_number" value=""></form></div><div class="card"><h2>Parcel not found</h2></div></main>';

function recordingEnvironment(fetcher: typeof fetch) {
  const steps: Array<{ step: string; outcome: string }> = [];
  return {
    steps,
    environment: { fetcher, env: {}, trawl: null, browserExecutablePath: null,
      recorder: { step: (event: { step: string; outcome: string }) => { steps.push({ step: event.step, outcome: event.outcome }); }, lookup() {} } },
  };
}

describe('Paack numbers on parcels from Evri International', () => {
  it('reads the rule detection uses', () => {
    const rules = (json('./carrier.json') as { detection: Array<{ id: string; pattern: string }> }).detection;
    expect(rules.find((rule) => rule.id === 'paack-1')?.pattern).toBe(PAACK_EVRI_NUMBER.source);
  });

  it('binds the reply to the whole Carrier Tracking value and a Paack carrier label', () => {
    const result = parsePaackEvriReply(evriReply, EVRI_PARTNER_NUMBER);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', weight_kg: 0.8 });
    expect(result.events?.map((event) => event.stage)).toEqual([
      'out_for_delivery', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'accepted', 'registered',
    ]);
    expect(result.events?.[4]?.location).toBe('Example Crossdock, NL');
    expect(result).toMatchObject({ receiver_address: 'Example Town, ES', destination_country: 'ES', sender_name: 'Example Shop' });
    // The Evri barcode, links and the comment of a scan away from the door stay out.
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|H000000000000001|mydeliveries|delivery_carrier/);
    // A courier's comment on a delivery follows its words.
    const left = parsePaackEvriReply(evriReply.replace('<td>Out for delivery</td><td></td><td>PRIVATE DELIVERY COMMENT</td>',
      '<td>Delivered</td><td></td><td>Left with the concierge</td>'), EVRI_PARTNER_NUMBER);
    expect(left.events?.[0]).toMatchObject({ stage: 'delivered', description: 'Delivered (Left with the concierge)' });

    for (const value of [
      evriReply.replace(`Carrier Tracking:</strong> ${EVRI_PARTNER_NUMBER}`, 'Carrier Tracking:</strong> PK000000000000000002'),
      evriReply.replace('Paack 48H', 'Example Delivery Partner'),
    ]) expect(() => parsePaackEvriReply(value, EVRI_PARTNER_NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    // A reply to the Evri barcode is not a reply to the Paack number.
    expect(() => parsePaackEvriReply(evriReply, EVRI_BARCODE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parsePaackEvriReply(evriNotFound, EVRI_PARTNER_NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('reads a new delivery day Evri International relays as transit, not a courier run', () => {
    const rescheduled = evriReply
      .replace('<strong>Current Status:</strong> Out for delivery', '<strong>Current Status:</strong> Scheduled For Delivery')
      .replace('<td>Out for delivery</td><td></td><td>PRIVATE DELIVERY COMMENT</td>',
        '<td>Scheduled For Delivery</td><td></td><td>APPOINTMENT RESCHEDULED - OTHER | The delivery timeslot or day has been changed</td>');
    const result = parsePaackEvriReply(rescheduled, EVRI_PARTNER_NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Scheduled For Delivery' });
    expect(result.events?.[0]).toMatchObject({ time: '2026-03-12T07:31:05.000Z', stage: 'in_transit' });
    // The app's review reads the stored wording through Evri's labels.
    expect(statusMap.stage(null, 'scheduled for delivery')).toBe('in_transit');
  });

  it('reads Paack\'s scans as UTC instants from its arrival in the country, and keeps Evri\'s wall clocks', () => {
    // Live shape: Evri International writes Paack's scans with the digits of Paack's own UTC instants, to the second.
    const result = parsePaackEvriReply(evriReply, EVRI_PARTNER_NUMBER);
    expect(result.events?.map(({ time, local_time, description }) => [time ?? local_time, description])).toEqual([
      ['2026-03-12T07:31:05.000Z', 'Out for delivery'], ['2026-03-12T05:02:44.000Z', 'In transit'],
      ['2026-03-11T16:20:13.000Z', 'Arrived In Country'], ['2026-03-10T11:47:30', 'Customs cleared'],
      ['2026-03-10T09:15:52', 'Cross Docked'], ['2026-03-09T08:40:19', 'Accepted'], ['2026-03-08T13:05:27', 'Created'],
    ]);
    expect(result.events?.slice(0, 3).every((event) => !event.local_time)).toBe(true);
    expect(result.last_update).toBe('2026-03-12T07:31:05.000Z');
    expect(result).not.toHaveProperty('last_update_local');
    // Before the hand-over, every scan is Evri's.
    const before = parsePaackEvriReply(evriReply.replace(/<tr><td>2026-03-1[12][^\n]*\n/g, ''), EVRI_PARTNER_NUMBER);
    expect(before.events?.map((event) => event.description)).toEqual(['Customs cleared', 'Cross Docked', 'Accepted', 'Created']);
    expect(before).toMatchObject({ last_update: null, last_update_local: '2026-03-10T11:47:30' });
    expect(before.events?.every((event) => event.local_time && !event.time)).toBe(true);
  });

  it('asks Evri International alone without a postcode, in one bounded form POST', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(evriReply));
    const { steps, environment } = recordingEnvironment(fetcher);
    await expect(adapter(environment).track({ number: EVRI_PARTNER_NUMBER }, { budgetMs: 5_000 }))
      .resolves.toMatchObject({ status: 'out_for_delivery' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith('https://globaleco.app/track', expect.objectContaining({
      method: 'POST', body: `tracking_number=${EVRI_PARTNER_NUMBER}`, redirect: 'error', signal: expect.any(AbortSignal),
    }));
    expect(steps).toEqual([{ step: 'evri', outcome: 'ok' }]);
  });

  it('keeps the postcode route first and asks Evri International when Paack does not know the pair', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: '/tracking?err=true' } }))
      .mockResolvedValueOnce(new Response(evriReply));
    const { steps, environment } = recordingEnvironment(fetcher);
    await expect(adapter(environment).track({ number: EVRI_PARTNER_NUMBER, postcode: '75001' }))
      .resolves.toMatchObject({ status: 'out_for_delivery' });
    expect(String(fetcher.mock.calls[0]?.[0])).toMatch(/^https:\/\/mydeliveries\.paack\.app\/tracking\/order\?/);
    expect(fetcher.mock.calls[1]?.[0]).toBe('https://globaleco.app/track');
    expect(steps).toEqual([{ step: 'direct', outcome: 'not_found' }, { step: 'evri', outcome: 'ok' }]);

    // Paack's own answer stands.
    const direct = vi.fn<typeof fetch>().mockResolvedValue(new Response(trackingPage()));
    await expect(adapter(recordingEnvironment(direct).environment).track({ number: EVRI_PARTNER_NUMBER, postcode: OFFICIAL_EXAMPLE_POSTCODE }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(direct).toHaveBeenCalledTimes(1);
  });

  it('reports a number Evri International does not know as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(evriNotFound));
    await expect(adapter(recordingEnvironment(fetcher).environment).track({ number: EVRI_PARTNER_NUMBER }))
      .rejects.toMatchObject({ kind: 'not_found' });
  });

  it('still needs the postcode for every other number, before any request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const { steps, environment } = recordingEnvironment(fetcher);
    for (const number of [OFFICIAL_EXAMPLE_NUMBER, 'PK00000000000000001', 'PK0000000000000000001']) {
      await expect(adapter(environment).track({ number })).rejects.toMatchObject({ kind: 'input_required' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(steps.every((step) => step.step === 'direct')).toBe(true);
    // With one, they go to Paack's page only.
    fetcher.mockResolvedValue(new Response(trackingPage()));
    await expect(adapter(environment).track({ number: OFFICIAL_EXAMPLE_NUMBER, postcode: OFFICIAL_EXAMPLE_POSTCODE }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
