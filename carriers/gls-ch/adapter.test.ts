import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { delayedFetcher } from '../../core/testing/hang.js';
import { fakeBudgetClock } from '../../testing/budgetClock.js';
import { viewerText } from '../../testing/viewerText.js';
import type { JsonObject } from '../../core/types.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import {
  adapter,
  GLSSwitzerlandTracker,
  GLSSwitzerlandTrackingError,
  glsDetailParcelNumber,
  glsSwitzerlandDetailApiUrl,
  glsSwitzerlandOverviewApiUrl,
  glsSwitzerlandTrackingUrl,
  normalizeGLSSwitzerlandPostcode,
  normalizeGLSSwitzerlandTrackingNumber,
  parseGLSParcel,
  parseGLSSwitzerlandTrackingResponse,
} from './adapter.js';
import type { CarrierResult } from '../../core/result/index.js';
import { statusGapNote } from '../../core/status/statusMap.js';
import { glsSwitzerlandStatus, statusMap } from './status.js';

// Intentional test identifiers from official documentation. Swiss Post's GLS
// guide publishes parcel 999999999916 alongside fictional “Test Entreprise”
// data, while GLS ShipIT publishes YZ8YO11K as a Track ID example:
// https://www.post.ch/-/media/post/gk/dokumente/anleitung-pakete-gls.pdf
// https://gls-shipit.gls-group.eu/webservices/5_0_15/doxygen/WS-REST-API/rest_tracking.html
// The delivered payload in fixtures/ is fully synthetic and exercises only the
// public provider shape; neither official example has retained live history.
const OFFICIAL_TEST_TRACK_ID = 'YZ8YO11K';
const OFFICIAL_TEST_PARCEL_NUMBER = '999999999916';
const WRONG_PARCEL_NUMBER = '88888888888';
const FIXED_MILLIS = 1_788_120_000_000;

const fixture = (name: string): JsonObject => JSON.parse(
  readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'),
) as JsonObject;
const deliveredOverviewFixture = () => fixture('overview-delivered');
const detailedFixture = (parcelNumber = OFFICIAL_TEST_PARCEL_NUMBER): JsonObject => ({
  ...fixture('detail-delivered'), tuNo: parcelNumber,
});
const parcelShopFixture = () => fixture('detail-parcelshop');
const movingFixture = (arrival: string): JsonObject => ({
  tuNo: OFFICIAL_TEST_PARCEL_NUMBER, progressBar: { statusInfo: 'INTRANSIT' },
  arrivalTime: { name: 'Expected delivery:', value: arrival },
  history: [{ date: '19-Jun-2026', time: '19:40', evtDscr: 'The parcel has reached the parcel center.', evtNo: '1.0' }],
});
const capabilities = (JSON.parse(
  readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'),
) as { capabilities: string[] }).capabilities;

afterEach(() => vi.restoreAllMocks());

describe('GLS Switzerland tracking input', () => {
  it('accepts official parcel and Track ID forms and builds public URLs', () => {
    expect(normalizeGLSSwitzerlandTrackingNumber('yz8y-o1.1k')).toBe(OFFICIAL_TEST_TRACK_ID);
    // A notification card's Track ID can be six letters, and an eight-character Track ID letters alone.
    expect(normalizeGLSSwitzerlandTrackingNumber('abcdef')).toBe('ABCDEF');
    expect(normalizeGLSSwitzerlandTrackingNumber('abcd efgh')).toBe('ABCDEFGH');
    expect(normalizeGLSSwitzerlandTrackingNumber('99 999 999 9916'))
      .toBe(OFFICIAL_TEST_PARCEL_NUMBER);
    expect(normalizeGLSSwitzerlandPostcode(' 8000 ')).toBe('8000');
    expect(normalizeGLSSwitzerlandPostcode(' 0800 ')).toBe('0800');
    expect(glsSwitzerlandTrackingUrl(OFFICIAL_TEST_TRACK_ID)).toBe(
      `https://gls-group.eu/EU/en/parcel-tracking?match=${OFFICIAL_TEST_TRACK_ID}`,
    );

    const overview = new URL(glsSwitzerlandOverviewApiUrl(
      OFFICIAL_TEST_PARCEL_NUMBER,
      FIXED_MILLIS,
    ));
    expect(overview.pathname).toBe('/app/service/open/rest/GROUP/en/rstt029');
    expect(Object.fromEntries(overview.searchParams)).toEqual({
      match: OFFICIAL_TEST_PARCEL_NUMBER,
      type: '',
      caller: 'witt002',
      millis: String(FIXED_MILLIS),
    });

    const detail = new URL(glsSwitzerlandDetailApiUrl(
      OFFICIAL_TEST_PARCEL_NUMBER,
      '8000',
      FIXED_MILLIS,
      'CH01',
    ));
    expect(detail.pathname).toBe(
      `/app/service/open/rest/GROUP/en/rstt028/${OFFICIAL_TEST_PARCEL_NUMBER}`,
    );
    expect(Object.fromEntries(detail.searchParams)).toEqual({
      caller: 'witt002',
      millis: String(FIXED_MILLIS),
      postalCode: '8000',
      tuOwnerCode: 'CH01',
    });
  });

  it('rejects unsafe identifiers and non-Swiss postcodes', () => {
    for (const value of [
      'ABC1234',
      '12345678',
      'ABC123456',
      '1234567890',
      'YZ8YO1/1K',
      'YZ8YO11K?x=1',
    ]) {
      expect(() => normalizeGLSSwitzerlandTrackingNumber(value)).toThrow(
        'Track ID of 8 characters or 6 letters, or an 11-to-14-digit parcel number',
      );
      expect(() => normalizeGLSSwitzerlandTrackingNumber(value)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    for (const value of ['800', '80000', '80A0', '8000?x=1']) {
      expect(() => normalizeGLSSwitzerlandPostcode(value)).toThrow('4-digit recipient postcode');
      // The postcode is the credential the lookup still needs.
      expect(() => normalizeGLSSwitzerlandPostcode(value)).toThrow(expect.objectContaining({ kind: 'input_required' }));
    }
  });
});

describe('GLS Switzerland response normalization', () => {
  it('tells a row at midnight to the second by its day alone', () => {
    const customs = { date: '02-Feb-2026', time: '00:00:00', evtDscr: 'The customs documents are being prepared.', evtNo: '13.0' };
    const parsed = (...history: JsonObject[]) => parseGLSParcel({ ...movingFixture(''), history });
    const handedOver = { date: '03-Feb-2026', time: '11:22:33', evtDscr: 'The parcel was handed over to GLS.', evtNo: '0.0' };
    const { events } = parsed(handedOver, customs);
    expect(events![0]).toMatchObject({ time: '2026-02-03T11:22:33+01:00' });
    expect(events![1]).toMatchObject({ local_time: '2026-02-02', stage: 'customs' });
    expect(events![1]).not.toHaveProperty('time');
    expect(parsed(customs)).toMatchObject({ last_update: null, last_update_local: '2026-02-02' });
  });

  it('parses a privacy-safe provider-shaped response for official test identifiers', () => {
    for (const identifier of [OFFICIAL_TEST_PARCEL_NUMBER, OFFICIAL_TEST_TRACK_ID]) {
      expect(parseGLSSwitzerlandTrackingResponse(deliveredOverviewFixture(), identifier)).toEqual({
        status: 'delivered',
        canonical_tracking_number: OFFICIAL_TEST_PARCEL_NUMBER,
        current_stage: 'delivered',
        last_status_text: 'The parcel has been delivered.',
        last_update: null,
        expected_delivery: null,
        delivered_at: '2026-06-19T10:59:00+02:00',
        timezone: 'Europe/Zurich',
        events: [],
      });
    }
  });

  it('takes a lone overview row for a Track ID unless it names another Track ID of the same kind', () => {
    const overview = (references: JsonObject[]): JsonObject => {
      const payload = deliveredOverviewFixture();
      return { tuStatus: [{ ...(payload.tuStatus as JsonObject[])[0], references }] };
    };
    const card = 'ABCDEF';
    // Only the numeric parcel number, or a Track ID of the other kind: the translation stands.
    for (const [query, references] of [
      [OFFICIAL_TEST_TRACK_ID, []],
      [OFFICIAL_TEST_TRACK_ID, [{ type: 'PARCELNUMBER', name: '', value: OFFICIAL_TEST_PARCEL_NUMBER }]],
      [card, [{ type: 'TRACKID', name: '', value: OFFICIAL_TEST_TRACK_ID }]],
    ] as const) {
      expect(parseGLSSwitzerlandTrackingResponse(overview([...references]), query))
        .toMatchObject({ canonical_tracking_number: OFFICIAL_TEST_PARCEL_NUMBER });
    }
    for (const [query, other] of [[OFFICIAL_TEST_TRACK_ID, 'ZZ9ZZ99Z'], [card, 'ZYXWVU']] as const) {
      expect(() => parseGLSSwitzerlandTrackingResponse(overview([{ type: 'TRACKID', name: '', value: other }]), query))
        .toThrow('different shipment');
    }
  });

  it('normalizes detailed history with the recipient, their address and who signed, without the references', () => {
    const result = parseGLSSwitzerlandTrackingResponse(
      detailedFixture(),
      OFFICIAL_TEST_PARCEL_NUMBER,
    );
    expect(result).toMatchObject({
      status: 'delivered',
      last_status_text: 'The parcel has been delivered.',
      last_update: '2026-06-19T10:59:00+02:00',
      expected_delivery: null,
      timezone: 'Europe/Zurich',
      receiver_name: 'Jane Example',
      receiver_address: 'Example Street 1\n8000 Example Town',
      signed_by: 'Jane Example',
    });
    for (const detail of ['Jane Example', 'Example Street']) expect(viewerText(result)).not.toContain(detail);
    expect(result.events).toEqual([{
      time: '2026-06-19T10:59:00+02:00',
      location: '8000 Zurich, Switzerland',
      description: 'The parcel has been delivered.',
      stage: 'delivered',
      provider_code: '0.100',
    }, {
      time: '2026-06-18T08:14:00+02:00',
      location: 'Zurich, Switzerland',
      description: 'The parcel has reached the final parcel center.',
      stage: 'in_transit',
      provider_code: '2.0',
    }]);
    const serialized = JSON.stringify(result);
    for (const left of ['private-order-reference', '+41000000000']) expect(serialized).not.toContain(left);

    // A signature that only says there is one names nobody, and an address can give less.
    for (const value of ['true', true, 'Signature', '-', '']) {
      const unsigned = parseGLSSwitzerlandTrackingResponse({ ...detailedFixture(), signature: { name: 'Signature', value } }, OFFICIAL_TEST_PARCEL_NUMBER);
      expect(unsigned.signed_by, String(value)).toBeUndefined();
    }
    const town = parseGLSSwitzerlandTrackingResponse({ ...detailedFixture(),
      addresses: [{ type: 'DELIVERY', value: { postalArea: { postalCodeDisplay: '8000', city: 'Example Town' } } }] }, OFFICIAL_TEST_PARCEL_NUMBER);
    expect(town).toMatchObject({ receiver_name: 'Jane Example', receiver_address: '8000 Example Town' });
  });

  it('covers every capability declared in carrier.json', () => {
    expect(capabilities).toEqual([
      'history', 'location', 'eta', 'pickup_point', 'weight', 'service_name', 'delivered_at', 'provider_code',
      'destination_country', 'receiver_name', 'receiver_address', 'signed_by', 'opening_hours',
    ]);
    const delivered = parseGLSSwitzerlandTrackingResponse(detailedFixture(), OFFICIAL_TEST_PARCEL_NUMBER);
    expect(delivered.events?.length).toBeGreaterThan(0);
    expect(delivered.events?.some((event) => event.location)).toBe(true);
    expect(delivered.events?.some((event) => event.provider_code)).toBe(true);
    expect(delivered.delivered_at).toBe('2026-06-19T10:59:00+02:00');

    const waiting = parseGLSSwitzerlandTrackingResponse(parcelShopFixture(), OFFICIAL_TEST_PARCEL_NUMBER);
    expect(waiting).toMatchObject({
      status: 'out_for_delivery',
      current_stage: 'ready_for_pickup',
      pickup_point: 'Kiosk Altstetten\nBadenerstrasse 100\n8048 Zurich',
      weight_kg: 2.4,
      service_name: 'BusinessParcel',
      expected_delivery: null,
    });
    // At the shop, the arrival field holds the day the parcel came there; on its way, the day it is expected.
    expect(parseGLSSwitzerlandTrackingResponse(movingFixture('20-Jun-2026'), OFFICIAL_TEST_PARCEL_NUMBER))
      .toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-06-20' });
    const owned = { ...movingFixture('20-Jun-2026'), owners: [{ type: 'DELIVERY', code: 'CHNU' }] };
    expect(parseGLSSwitzerlandTrackingResponse(owned, OFFICIAL_TEST_PARCEL_NUMBER).destination_country).toBe('CH');
    expect(waiting).toMatchObject({ receiver_name: 'Jane Example', receiver_address: 'Example Street 1' });
    expect(waiting.signed_by).toBeUndefined();
    expect(JSON.stringify(waiting)).not.toMatch(/2760000000|07:00/);

    // A driver who could not deliver left the parcel at a ParcelShop. The heading still reads "Not delivered", but the
    // newest scan says the parcel is waiting at the shop.
    const left = parcelShopFixture();
    const notDelivered = { statusInfo: 'NOTDELIVERED', statusText: 'Not delivered', statusBar: [{ status: 'NOTDELIVERED', imageStatus: 'CURRENT',
      imageText: 'Not delivered', statusText: 'The parcel could not be delivered.\nFor more information, please see the detailed shipment tracking below.' }] };
    const history = left.history as JsonObject[];
    const dropped = { ...left, progressBar: notDelivered,
      history: [{ ...history[0]!, time: '09:13', evtDscr: 'The parcel has been delivered at the Parcelshop (see Parcelshop information).' }, ...history] };
    expect(parseGLSSwitzerlandTrackingResponse(dropped, OFFICIAL_TEST_PARCEL_NUMBER)).toMatchObject({
      status: 'out_for_delivery', current_stage: 'ready_for_pickup', pickup_point: 'Kiosk Altstetten\nBadenerstrasse 100\n8048 Zurich',
      last_status_text: 'The parcel has been delivered at the Parcelshop (see Parcelshop information).' });
    // Without a scan at the shop, the heading's missed delivery stands, in its own words while no scan tells it.
    const arrived = { date: '20-Jun-2026', time: '06:10', evtDscr: 'The parcel has reached the parcel center.' };
    const absent = { date: '20-Jun-2026', time: '09:13', evtDscr: 'The parcel could not be delivered as the consignee was absent.' };
    const missed = (progressBar: JsonObject, rows: JsonObject[]) =>
      parseGLSSwitzerlandTrackingResponse({ ...left, progressBar, history: rows }, OFFICIAL_TEST_PARCEL_NUMBER);
    expect(missed(notDelivered, [arrived])).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_status_text: 'The parcel could not be delivered.' });
    expect(missed(notDelivered, [absent, arrived])).toMatchObject({ current_stage: 'failed_attempt', last_status_text: absent.evtDscr });
    expect(missed({ statusInfo: 'NOTDELIVERED' }, [arrived])).toMatchObject({ current_stage: 'failed_attempt', last_status_text: arrived.evtDscr });
  });

  it('reads the arrival text as a day, its slot or a range of days, and names a date it cannot read', () => {
    const parse = (payload: JsonObject) => parseGLSSwitzerlandTrackingResponse(payload, OFFICIAL_TEST_PARCEL_NUMBER);
    for (const payload of [deliveredOverviewFixture(), detailedFixture(), parcelShopFixture(), movingFixture('20-Jun-2026 - 22-Jun-2026')]) {
      expect(parse(payload)).not.toHaveProperty('unread_estimates');
    }
    expect(parse(movingFixture('20-Jun-2026, 09:30 - 11:45'))).toMatchObject({ expected_delivery: '2026-06-20 09:30–11:45' });
    expect(parse(movingFixture('20-Jun-2026, 9:30 - 11:45'))).toMatchObject({ expected_delivery: '2026-06-20 09:30–11:45' });
    expect(parse(movingFixture('20-Jun-2026 - 22-Jun-2026'))).toMatchObject({ expected_delivery_from: '2026-06-20', expected_delivery: '2026-06-22' });
    const unread = '20-Jun-2026 - 32-Jun-2026';
    expect(parse(movingFixture(unread))).toMatchObject({ expected_delivery: '2026-06-20', unread_estimates: ['arrivalTime'] });
    // A delivered parcel still shows the text's shape.
    expect(parse({ ...detailedFixture(), arrivalTime: { value: unread } })).toMatchObject({ expected_delivery: null, unread_estimates: ['arrivalTime'] });
  });

  it("reads a scan in Finland on Finland's clock, and one in Portugal or Romania on the network's", () => {
    const handedOver = (countryName: string) => parseGLSSwitzerlandTrackingResponse({
      tuNo: OFFICIAL_TEST_PARCEL_NUMBER,
      progressBar: { statusInfo: 'INTRANSIT', statusBar: [{ status: 'INTRANSIT', imageStatus: 'CURRENT', statusText: 'The parcel is on its way to the final parcel center.' }] },
      history: [{ date: '2030-01-15', time: '08:52:38', evtDscr: 'The parcel was handed over to GLS.', evtNo: '1.0', address: { countryName } }],
    }, OFFICIAL_TEST_PARCEL_NUMBER).events?.[0]?.time;
    expect(['Finland', 'Portugal', 'Romania'].map(handedOver))
      .toEqual(['2030-01-15T08:52:38+02:00', '2030-01-15T08:52:38+01:00', '2030-01-15T08:52:38+01:00']);
  });

  // GLS keeps showing a slot it missed: here the parcel reaches a parcel centre hours after the slot ends.
  it('withdraws an arrival slot a later scan shows GLS missed, and keeps one the scans leave open', () => {
    const parse = (payload: JsonObject) => parseGLSSwitzerlandTrackingResponse(payload, OFFICIAL_TEST_PARCEL_NUMBER);
    const parcel = (time: string, status = 'INTRANSIT', evtDscr = 'The parcel has reached the parcel center.'): JsonObject => ({
      tuNo: OFFICIAL_TEST_PARCEL_NUMBER,
      progressBar: { statusInfo: status, statusBar: [{ status, imageStatus: 'CURRENT', statusText: 'The parcel is on its way to the final parcel center.' }] },
      arrivalTime: { name: 'Expected delivery:', value: '20-Jun-2026, 11:00 - 12:00' },
      history: [{ date: '20-Jun-2026', time, evtDscr, evtNo: '1.0', status, address: { countryName: 'Switzerland', city: 'Zurich' } }],
    });
    const early = parse(parcel('09:30'));
    expect(early).toMatchObject({ expected_delivery: '2026-06-20 11:00–12:00' });
    expect(early).not.toHaveProperty('expected_delivery_withdrawn');
    expect(parse(parcel('17:11'))).toMatchObject({ status: 'in_transit', expected_delivery: null, expected_delivery_withdrawn: true });
    // Out for delivery after the slot, the round can still come that day, so the day stands alone; a scan the next day ends it.
    const late = parse({ ...parcel('13:05', 'INDELIVERY', 'The parcel is expected to be delivered during the day.') });
    expect(late).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-06-20' });
    const nextDay = parcel('08:10', 'INDELIVERY', 'The parcel is expected to be delivered during the day.');
    (nextDay.history as JsonObject[])[0]!.date = '21-Jun-2026';
    expect(parse(nextDay)).toMatchObject({ expected_delivery: null, expected_delivery_withdrawn: true });
    const range: JsonObject = { ...parcel('09:30'), arrivalTime: { value: '20-Jun-2026 - 22-Jun-2026' } };
    (range.history as JsonObject[])[0]!.date = '21-Jun-2026';
    expect(parse(range)).not.toHaveProperty('expected_delivery_withdrawn');
    (range.history as JsonObject[])[0]!.date = '23-Jun-2026';
    expect(parse(range).expected_delivery_withdrawn).toBe(true);
    expect(parse({ ...range, arrivalTime: { value: '20-Jun-2026 - 32-Jun-2026' } })).not.toHaveProperty('expected_delivery_withdrawn');
    // A date without a slot holds through its day.
    expect(parse({ ...parcel('17:11'), arrivalTime: { name: 'Expected delivery:', value: '20-Jun-2026' } })).toMatchObject({ expected_delivery: '2026-06-20' });
  });

  it("withdraws the slot of a day GLS puts off to a new delivery date, and keeps a later day's or a new round's", () => {
    const rows = [
      { date: '20-Jun-2026', time: '16:35:51', evtDscr: 'The parcel has left the parcel center.' },
      { date: '20-Jun-2026', time: '07:22:53', evtDscr: 'The parcel is stored in the parcel center to be delivered at a new delivery date.' },
      { date: '20-Jun-2026', time: '07:06:08', evtDscr: 'The parcel has reached the parcel center.' },
    ];
    const read = (value: string, history: JsonObject[] = rows, statusInfo = 'INTRANSIT') => parseGLSSwitzerlandTrackingResponse({
      tuNo: OFFICIAL_TEST_PARCEL_NUMBER, progressBar: { statusInfo }, arrivalTime: { name: 'Expected delivery:', value }, history }, OFFICIAL_TEST_PARCEL_NUMBER);
    expect(read('20-Jun-2026, 14:45 - 18:30')).toMatchObject({ current_stage: 'in_transit', expected_delivery: null, expected_delivery_withdrawn: true });
    expect(read('20-Jun-2026')).toMatchObject({ expected_delivery: null, expected_delivery_withdrawn: true });
    for (const [value, day] of [['21-Jun-2026, 14:45 - 18:30', '2026-06-21 14:45–18:30'], ['20-Jun-2026 - 22-Jun-2026', '2026-06-22']] as const) {
      expect(read(value)).toMatchObject({ expected_delivery: day });
    }
    const round = { date: '20-Jun-2026', time: '09:02:00', evtDscr: 'The parcel is expected to be delivered during the day.' };
    expect(read('20-Jun-2026, 14:45 - 18:30', [round, ...rows.slice(1)], 'INDELIVERY')).toMatchObject({ expected_delivery: '2026-06-20 14:45–18:30' });
  });

  it('names the ParcelShop alone without its street and town, and from the history without the shop', () => {
    const shop = parcelShopFixture();
    const address = (shop.parcelShop as { address: JsonObject }).address;
    const pickup = (payload: JsonObject) => parseGLSSwitzerlandTrackingResponse(payload, OFFICIAL_TEST_PARCEL_NUMBER).pickup_point;
    expect(pickup({ ...shop, parcelShop: { address: { ...address, street1: '' } } })).toBe('Kiosk Altstetten');
    expect(pickup({ ...shop, parcelShop: { address: { ...address, postalArea: null } } })).toBe('Kiosk Altstetten');
    expect(pickup({ ...shop, parcelShop: { address: { ...address, name1: '' } } }))
      .toBe('GLS ParcelShop Zurich Altstetten, Zurich, Switzerland');
    expect(pickup({ ...shop, parcelShop: undefined })).toBe('GLS ParcelShop Zurich Altstetten, Zurich, Switzerland');
    // The shop where the sender handed the parcel in is not the one it waits at.
    const [waits, round] = shop.history as JsonObject[];
    const handedIn = { ...round, status: undefined, date: '2026-01-02', evtDscr: 'The parcel has reached the Parcelshop.', address: { city: 'Bern', countryName: 'Switzerland', parcelShopName: 'GLS ParcelShop Musterladen' } };
    const collected = { ...round, status: undefined, date: '2026-01-03', evtDscr: 'The parcel was handed over to GLS.' };
    expect(pickup({ ...shop, parcelShop: undefined, history: [{ ...waits, address: { city: 'Zurich', countryName: 'Switzerland' } }, round, collected, handedIn] })).toBeUndefined();
    // Collected or not yet there: no pickup point.
    expect(pickup({ ...shop, progressBar: { statusInfo: 'DELIVERED' }, history: [] })).toBeUndefined();
  });

  it('rejects malformed, empty, and mismatched responses', () => {
    expect(() => parseGLSSwitzerlandTrackingResponse({}, OFFICIAL_TEST_PARCEL_NUMBER))
      .toThrow('did not return tracking details');
    expect(() => parseGLSSwitzerlandTrackingResponse(
      { tuStatus: [] },
      OFFICIAL_TEST_PARCEL_NUMBER,
    ))
      .toThrow(GLSSwitzerlandTrackingError);
    expect(() => parseGLSSwitzerlandTrackingResponse(
      detailedFixture('993990103199'),
      OFFICIAL_TEST_PARCEL_NUMBER,
    )).toThrow('different shipment');
  });

  it('classifies each cross-border scan independently of the current shipment status', () => {
    const history = [
      ['The parcel has left the parcel center.', 'in_transit'],
      ['The parcel was released by customs.', 'in_transit'],
      ['Customs Consignment via Customs Portal', 'customs'],
      ['The parcel was handed over to GLS.', 'accepted'],
      ['The parcel data was entered into the GLS IT system; the parcel was not yet handed over to GLS.', 'registered'],
    ];
    const result = parseGLSSwitzerlandTrackingResponse({
      tuNo: OFFICIAL_TEST_PARCEL_NUMBER,
      progressBar: { statusInfo: 'INTRANSIT', statusText: 'In transit' },
      history: history.map(([evtDscr], index) => ({
        date: `2026-06-${19 - index}`, time: '05:47:36', evtDscr,
      })),
    }, OFFICIAL_TEST_PARCEL_NUMBER);
    expect(result.current_stage).toBe('in_transit');
    expect(result.events?.map((event) => event.stage)).toEqual(history.map(([, stage]) => stage));
  });

  it('keeps the hand-over the newest scan names while the progress bar already reads in transit', () => {
    const history = [
      { date: '2026-06-19', time: '19:31:24', evtDscr: 'The parcel was handed over to GLS.' },
      { date: '2026-06-19', time: '03:55:49', evtDscr: 'The parcel data was entered into the GLS IT system; the parcel was not yet handed over to GLS.' },
    ];
    const read = (statusInfo: string, rows = history) => parseGLSSwitzerlandTrackingResponse({
      tuNo: OFFICIAL_TEST_PARCEL_NUMBER, progressBar: { statusInfo }, history: rows,
    }, OFFICIAL_TEST_PARCEL_NUMBER);
    expect(read('INTRANSIT')).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_status_text: 'The parcel was handed over to GLS.' });
    // A heading past transit still leads, and so does transit once a scan has moved the parcel on.
    expect(read('INDELIVERY').current_stage).toBe('out_for_delivery');
    expect(read('INTRANSIT', [{ date: '2026-06-20', time: '13:14:20', evtDscr: 'The parcel has left the parcel center.' }, ...history]).current_stage)
      .toBe('in_transit');
    // After the sender's ParcelShop drop-off, GLS collecting the parcel from the shop moves it on, as the heading says.
    const [handedOver, entered] = history;
    const dropped = [handedOver!, { date: '2026-06-19', time: '09:40:00', evtDscr: 'The parcel has reached the Parcelshop.' }, entered!];
    expect(read('INTRANSIT', dropped)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'The parcel was handed over to GLS.' });
    // That collection reads as transit, so the result never runs ahead of its newest scan.
    expect(read('INTRANSIT', dropped).events?.map((event) => event.stage)).toEqual(['in_transit', 'accepted', 'registered']);
    expect(read('', dropped)).toMatchObject({ current_stage: 'in_transit' });
    // GLS picking the parcel up at the sender's before the hand-over has not moved it past acceptance either.
    const picked = [handedOver!, { date: '2026-06-19', time: '12:26:47', evtDscr: 'The parcel has been picked up by GLS.' }, entered!];
    expect(read('INTRANSIT', picked)).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_status_text: 'The parcel was handed over to GLS.' });
    expect(read('INTRANSIT', picked).events?.map((event) => event.stage)).toEqual(['accepted', 'accepted', 'registered']);
    // So has an earlier collection that failed, the sender being away.
    const retried = [...picked.slice(0, 2), { date: '2026-06-19', time: '10:05:12', evtDscr: 'The parcel could not be picked up as the customer is on holidays.' }, entered!];
    expect(read('INTRANSIT', retried)).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
    expect(read('INTRANSIT', retried).events?.map((event) => event.stage)).toEqual(['accepted', 'accepted', 'exception', 'registered']);
  });

  it('reads the newest scan of the day\'s round while the progress bar still reads in transit', () => {
    const history = [
      { date: '2026-06-20', time: '07:48:55', evtDscr: 'The parcel is expected to be delivered during the day.' },
      { date: '2026-06-20', time: '07:44:30', evtDscr: 'The parcel has reached the parcel center.' },
      { date: '2026-06-19', time: '19:40:54', evtDscr: 'The parcel has reached the parcel center.' },
      { date: '2026-06-18', time: '21:34:33', evtDscr: 'The parcel was handed over to GLS.' },
    ];
    const read = (statusInfo: string, rows = history) => parseGLSSwitzerlandTrackingResponse({
      tuNo: OFFICIAL_TEST_PARCEL_NUMBER, progressBar: { statusInfo }, arrivalTime: { value: '09:15 - 11:30' }, history: rows,
    }, OFFICIAL_TEST_PARCEL_NUMBER);
    expect(read('INTRANSIT')).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery',
      last_status_text: 'The parcel is expected to be delivered during the day.' });
    expect(read('INDELIVERY')).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    // A parcel-centre scan after the round is in transit again, as the heading says.
    expect(read('INTRANSIT', [{ date: '2026-06-20', time: '19:02:00', evtDscr: 'The parcel has reached the parcel center.' }, ...history]))
      .toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    // The final parcel center's heading lags the same way; a heading past the round still leads.
    expect(read('INWAREHOUSE').current_stage).toBe('out_for_delivery');
    expect(read('DELIVERED').current_stage).toBe('delivered');
  });

  it('reads a step GLS records in a short sentence and in a fuller one once, in the fuller words', () => {
    const arrived = 'The parcel has reached the parcel center.';
    const sorted = 'The parcel has reached the parcel center and was sorted manually.';
    const row = (time: string, evtDscr: string, city = 'Sampleville') => ({ date: '2030-01-20', time, evtDscr, address: { city, countryName: 'Germany' } });
    const read = (history: JsonObject[]) => parseGLSSwitzerlandTrackingResponse({ tuNo: OFFICIAL_TEST_PARCEL_NUMBER, progressBar: { statusInfo: 'INTRANSIT' }, history },
      OFFICIAL_TEST_PARCEL_NUMBER).events!.map(({ time, description }) => `${time!.slice(11, 19)} ${description}`);
    const rest = [row('08:30:10', 'The parcel was handed over to GLS.'), row('07:00:00', 'The parcel has reached the Parcelshop.')];
    const kept = ['08:30:10 The parcel was handed over to GLS.', '07:00:00 The parcel has reached the Parcelshop.'];
    // At one second, in either order, or a few seconds apart.
    expect(read([row('10:13:05', arrived), row('10:13:05', sorted), ...rest])).toEqual([`10:13:05 ${sorted}`, ...kept]);
    expect(read([row('10:13:05', sorted), row('10:13:05', arrived), ...rest])).toEqual([`10:13:05 ${sorted}`, ...kept]);
    expect(read([row('10:13:08', sorted), row('10:13:05', arrived), ...rest])).toEqual([`10:13:08 ${sorted}`, ...kept]);
    expect(read([row('08:20:14', 'The parcel has been picked up from the ParcelShop.'), row('08:20:00', 'The parcel has been picked up.'), ...rest]))
      .toEqual([kept[0], '08:20:14 The parcel has been picked up from the ParcelShop.', kept[1]]);
    // Another centre, another step or a later arrival keeps both rows.
    for (const [first, second] of [
      [row('10:13:05', sorted), row('10:13:05', arrived, 'Example Town')],
      [row('10:13:05', 'The parcel has left the parcel center.'), row('10:13:05', arrived)],
      [row('10:15:05', sorted), row('10:13:05', arrived)],
    ] as [JsonObject, JsonObject][]) expect(read([first, second, ...rest]), JSON.stringify([first, second])).toHaveLength(4);
  });

  it('reads a parcel the parcel centre keeps for its address details as that hold, through its daily rows', () => {
    const stored = 'The parcel is stored in the parcel center.';
    const history = [
      { date: '2026-06-22', time: '03:16:03', evtDscr: stored },
      { date: '2026-06-21', time: '07:05:52', evtDscr: stored },
      { date: '2026-06-21', time: '05:59:46', evtDscr: `${stored} It cannot be delivered as further address information is needed.` },
      { date: '2026-06-21', time: '05:49:35', evtDscr: 'The parcel has reached the parcel center.' },
      { date: '2026-06-20', time: '20:09:13', evtDscr: 'The parcel was handed over to GLS.' },
    ];
    const read = (rows: JsonObject[], statusInfo = '') => parseGLSSwitzerlandTrackingResponse({ tuNo: OFFICIAL_TEST_PARCEL_NUMBER,
      progressBar: { statusInfo }, arrivalTime: { value: '22-Jun-2026' }, history: rows }, OFFICIAL_TEST_PARCEL_NUMBER);
    // No round went out: the parcel waits for the details, an exception rather than an attempt.
    expect(read(history).events?.map((event) => event.stage)).toEqual(['exception', 'exception', 'exception', 'in_transit', 'accepted']);
    expect(read(history)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    // The progress bar has no step for the hold and reads the final parcel center: the newest scan says the parcel is kept.
    for (const rows of [history, history.slice(2)]) {
      expect(read(rows, 'INWAREHOUSE')).toMatchObject({ status: 'exception', current_stage: 'exception', expected_delivery: null });
    }
    const missed = { date: '2026-06-22', time: '11:16:03', evtDscr: 'The parcel could not be delivered as the consignee was absent.' };
    expect(read([missed, ...history.slice(3)], 'INWAREHOUSE')).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    // A scan that carries the parcel on ends it, and a collection called off stops no parcel GLS carries.
    for (const evtDscr of ['The parcel has reached the parcel center.', 'The pickup request has been cancelled as there were no goods to be picked up.']) {
      expect(read([{ date: '2026-06-23', time: '04:08:21', evtDscr }, ...history], 'INWAREHOUSE')).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    }
    // Without the hold, the parcel centre's row is transit.
    expect(read([history[0]!, ...history.slice(3)]).events?.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'accepted']);
  });

  it.each([
    ['The parcel has been released by customs.', 'in_transit'],
    ['The parcel has been handed over to GLS.', 'accepted'],
    // The shipper's handover, worded with the shipper.
    ['The parcel was handed over by the shipper to GLS.', 'accepted'],
    ['The parcel has not been handed over to GLS.', 'registered'],
    ['The parcel has not been released by customs.', 'customs'],
    ['The parcel is in delivery.', 'out_for_delivery'],
    // INDELIVERY's wording: on today's round, though worded as an expectation.
    ['The parcel is expected to be delivered during the day.', 'out_for_delivery'],
    ['The parcel has reached the parcel center.', 'in_transit'],
    // The ParcelShop hands the parcel to its recipient: the delivery, though the wording names the shop.
    ['Handing over the parcel to the recipient at the GLS ParcelShop.', 'delivered'],
    // A delivery notice, not a delivery and not pre-advice.
    ['The parcel will be delivered on 20.06.2026.', 'in_transit'],
  ])('maps the history scan %s to %s', (evtDscr, stage) => {
    const result = parseGLSSwitzerlandTrackingResponse({
      tuNo: OFFICIAL_TEST_PARCEL_NUMBER,
      progressBar: { statusInfo: 'INTRANSIT' },
      history: [{ date: '2026-06-19', time: '08:00', evtDscr }],
    }, OFFICIAL_TEST_PARCEL_NUMBER);
    expect(result.events?.[0]!.stage).toBe(stage);
  });

  it("reads the ParcelShop arrival as the sender's drop-off before any scan of GLS's own, and as waiting for the recipient after", () => {
    const read = (history: JsonObject[]) => parseGLSSwitzerlandTrackingResponse({ tuNo: OFFICIAL_TEST_PARCEL_NUMBER, progressBar: {}, history },
      OFFICIAL_TEST_PARCEL_NUMBER);
    const entered = { date: '2026-06-18', time: '12:40:57', evtDscr: 'The parcel data was entered into the GLS IT system; the parcel was not yet handed over to GLS.' };
    const provided = { date: '2026-06-18', time: '20:23:21', evtDscr: 'The parcel was provided by the sender for collection by GLS.' };
    const shop = { date: '2026-06-19', time: '06:48:54', evtDscr: 'The parcel has reached the Parcelshop.' };
    expect(read([shop, { ...entered, evtDscr: 'The parcel will be delivered tomorrow.' }]).current_stage).toBe('accepted');
    const dropped = read([shop, provided, entered]);
    expect(dropped).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
    expect(dropped.events?.map((event) => event.stage)).toEqual(['accepted', 'registered', 'registered']);
    const collected = read([{ date: '2026-06-19', time: '12:26:47', evtDscr: 'The parcel has been picked up by GLS.' }, shop, provided, entered]);
    expect(collected).toMatchObject({ current_stage: 'in_transit' });
    expect(collected.events?.map((event) => event.stage)).toEqual(['in_transit', 'accepted', 'registered', 'registered']);
    const waiting = read([shop, { date: '2026-06-18', time: '21:00:00', evtDscr: 'The parcel has left the parcel center.' }, entered]);
    expect(waiting).toMatchObject({ current_stage: 'ready_for_pickup' });
    // The app's review leaves the arrival to the scans before it.
    expect(statusMap.stage(null, 'The parcel has reached the Parcelshop.')).toBeUndefined();
    expect(statusMap.stage(null, 'The parcel was provided by the sender for collection by GLS.')).toBe('registered');
  });

  it("keeps the stage of the scan before GLS's note on the vehicle that made a ParcelShop drop", () => {
    const shop = { date: '2026-06-19', time: '15:58:34', evtDscr: 'The parcel has reached the Parcelshop.' };
    const note = { date: '2026-06-19', time: '15:58:41', evtDscr: 'Your parcel was delivered with an electric vehicle.' };
    const dropped = { date: '2026-06-19', time: '15:58:42', evtDscr: 'The parcel has been delivered at the Parcelshop (see Parcelshop information).' };
    const round = { date: '2026-06-19', time: '06:40:54', evtDscr: 'The parcel is expected to be delivered during the day.' };
    const read = (history: JsonObject[], statusInfo?: string) => parseGLSSwitzerlandTrackingResponse({ tuNo: OFFICIAL_TEST_PARCEL_NUMBER,
      progressBar: statusInfo ? { statusInfo } : {}, history }, OFFICIAL_TEST_PARCEL_NUMBER);
    const waiting = read([dropped, note, shop, round]);
    expect(waiting).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup' });
    expect(waiting.events?.map((event) => [event.stage, event.stage_source])).toEqual([
      ['ready_for_pickup', undefined], ['ready_for_pickup', 'none'], ['ready_for_pickup', undefined], ['out_for_delivery', undefined]]);
    // The recipient's collection, half an hour later, is the delivery.
    const collected = read([{ date: '2026-06-19', time: '16:27:51', evtDscr: 'The parcel has been delivered.' }, dropped, note, shop, round], 'DELIVERED');
    expect(collected.events?.map((event) => event.stage)).toEqual(['delivered', 'ready_for_pickup', 'ready_for_pickup', 'ready_for_pickup', 'out_for_delivery']);
    expect(collected.delivered_at).toBe(collected.events?.[0]!.time);
    // A drop into a parcel locker waits for its recipient like the shop's, under GLS's ParcelShop heading.
    const locker = read([{ ...dropped, evtDscr: 'The parcel has been delivered into the Parcellocker.' }, round], 'DELIVEREDPS');
    expect(locker).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup' });
    expect(locker.events?.map((event) => event.stage)).toEqual(['ready_for_pickup', 'out_for_delivery']);
    expect(statusMap.stage(null, 'the parcel has been delivered into the parcellocker.')).toBe('ready_for_pickup');
    // At the door, the note keeps the round's stage beside the delivery's own row.
    const door = read([{ ...dropped, evtDscr: 'The parcel has been delivered.' }, note, round], 'DELIVERED');
    expect(door.events?.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'out_for_delivery']);
    // The app's review keeps the stage the note had.
    expect(statusMap.stage(null, 'your parcel was delivered with an electric vehicle.')).toBeUndefined();
    expect(statusGapNote(statusMap, null, 'your parcel was delivered with an electric vehicle.')).toMatch(/keeps the stage/);
  });

  it("keeps the stage of the scan before GLS's email to the recipient about a missed delivery", () => {
    const round = { date: '2026-06-19', time: '07:00:00', evtDscr: 'The parcel is expected to be delivered during the day.' };
    const absent = { date: '2026-06-19', time: '12:30:10', evtDscr: 'The parcel could not be delivered as the consignee was absent.' };
    const mail = { date: '2026-06-19', time: '12:30:10', evtDscr: 'The consignee was informed by mail about the delivery/pickup attempt.' };
    const read = (history: JsonObject[]) => parseGLSSwitzerlandTrackingResponse({ tuNo: OFFICIAL_TEST_PARCEL_NUMBER,
      progressBar: { statusInfo: 'NOTDELIVERED' }, history }, OFFICIAL_TEST_PARCEL_NUMBER);
    // In the same second, listed after the attempt or before it, or a second before it.
    for (const history of [[absent, mail, round], [mail, absent, round], [absent, { ...mail, time: '12:30:09' }, round]]) {
      const missed = read(history);
      expect(missed).toMatchObject({ current_stage: 'failed_attempt' });
      const noted = missed.events?.find((event) => event.description === mail.evtDscr);
      expect(noted).toMatchObject({ stage_source: 'none' });
      expect(['failed_attempt', 'out_for_delivery']).toContain(noted?.stage);
      expect(missed.events?.some((event) => event.stage === 'in_transit')).toBe(false);
    }
    expect(read([absent, { ...mail, time: '12:30:09' }, round]).events?.map((event) => event.stage))
      .toEqual(['failed_attempt', 'out_for_delivery', 'out_for_delivery']);
    expect(statusMap.stage(null, 'the consignee was informed by mail about the delivery/pickup attempt.')).toBeUndefined();
    expect(statusGapNote(statusMap, null, 'the consignee was informed by mail about the delivery/pickup attempt.')).toMatch(/keeps the stage/);
  });

  it('reads a collection order GLS called off for want of goods as cancelled, in its heading and its newest row alike', () => {
    const history = [
      { date: '2026-06-19', time: '19:41:13', evtDscr: 'The pickup request has been cancelled as there were no goods to be picked up.' },
      { date: '2026-06-19', time: '09:14:16', evtDscr: 'The driver has received the order to pick up the parcel during the day' },
      { date: '2026-06-19', time: '05:08:54', evtDscr: 'The parcel label for the pickup has been produced.' },
    ];
    const result = parseGLSSwitzerlandTrackingResponse({ tuNo: OFFICIAL_TEST_PARCEL_NUMBER, progressBar: { statusInfo: 'CANCELED' }, history },
      OFFICIAL_TEST_PARCEL_NUMBER);
    // GLS never had the parcel: nothing went back to the sender, and the order before it is a registration.
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(result.events?.map((event) => event.stage)).toEqual(['exception', 'registered', 'registered']);
  });

  it('reads a collection whose driver could not take the parcel as an exception, not a return', () => {
    const history = [
      { date: '2026-06-19', time: '12:38:58', evtDscr: 'The parcel could not be picked up as the customer is on holidays.' },
      { date: '2026-06-19', time: '06:33:14', evtDscr: 'The driver has received the order to pick up the parcel during the day.' },
      { date: '2026-06-19', time: '06:02:47', evtDscr: 'The parcel label for the pickup has been produced.' },
    ];
    for (const parcel of [{ progressBar: { statusInfo: 'NOTPICKEDUP', statusText: 'Not picked up' }, history }, { progressBar: { statusInfo: 'NOTPICKEDUP' } }]) {
      const result = parseGLSSwitzerlandTrackingResponse({ tuNo: OFFICIAL_TEST_PARCEL_NUMBER, ...parcel }, OFFICIAL_TEST_PARCEL_NUMBER);
      // GLS never had the parcel: nothing went back to its sender.
      expect(result).toMatchObject({ status: 'exception', current_stage: 'exception' });
    }
    const read = parseGLSSwitzerlandTrackingResponse({ tuNo: OFFICIAL_TEST_PARCEL_NUMBER, progressBar: { statusInfo: 'NOTPICKEDUP' }, history },
      OFFICIAL_TEST_PARCEL_NUMBER);
    expect(read.events?.map((event) => event.stage)).toEqual(['exception', 'registered', 'registered']);
  });

  it("reads the sentences of GLS's published list that no parcel has shown", () => {
    for (const [wording, stage] of [
      // A locker by its other names, and a post office, keep the parcel for its recipient.
      ['The parcel has been delivered to the GLS parcel station.', 'ready_for_pickup'],
      ['The parcel has been delivered to the parcel box.', 'ready_for_pickup'],
      ['The parcel has been delivered at a post office.', 'ready_for_pickup'],
      ['The parcel has been delivered to a post office box.', 'delivered'],
      ['The parcel is stored in the final parcel center to be picked up by the consignee.', 'ready_for_pickup'],
      ['The parcel has been forwarded to a GLS partner for delivery.', 'in_transit'],
      // Kept before a round, or after one.
      ['The parcel is stored in the parcel center. It cannot be delivered due to missing documents.', 'exception'],
      ['The parcel is stored in the parcel center. It cannot be delivered as the authorised consignee was absent.', 'failed_attempt'],
      ['The parcel is stored in the final parcel center as it was too big to be placed in the parcel box.', 'failed_attempt'],
      // A collection GLS never made.
      ['The pickup request has been cancelled upon shipper´s request.', 'exception'],
      ['The parcel could not be picked up as the customer was absent.', 'exception'],
      ['The parcel was disposed upon custom´s request.', 'exception'],
    ] as const) expect(statusMap.stage(null, wording), wording).toBe(stage);
    // Paperwork keeps the stage of the scan before it.
    const result = parseGLSSwitzerlandTrackingResponse({ tuNo: OFFICIAL_TEST_PARCEL_NUMBER, progressBar: {}, history: [
      { date: '2026-06-19', time: '12:01:00', evtDscr: 'A signature was obtained for the parcel.' },
      { date: '2026-06-19', time: '12:00:00', evtDscr: 'A claim has been opened for this parcel.' },
      { date: '2026-06-19', time: '09:14:16', evtDscr: 'The changed delivery option has been saved in the GLS system and will be implemented as requested.' },
      { date: '2026-06-19', time: '06:14:16', evtDscr: 'The parcel is expected to be delivered during the day.' },
    ] }, OFFICIAL_TEST_PARCEL_NUMBER);
    expect(result.events?.map((event) => event.stage)).toEqual(['out_for_delivery', 'out_for_delivery', 'out_for_delivery', 'out_for_delivery']);
  });

  it('carries a flagged return back to its sender in its scans too', () => {
    const read = (history: JsonObject[], bar: JsonObject = { statusInfo: 'DELIVERED', retourFlag: true }) => parseGLSSwitzerlandTrackingResponse(
      { tuNo: OFFICIAL_TEST_PARCEL_NUMBER, progressBar: bar, history }, OFFICIAL_TEST_PARCEL_NUMBER);
    const delivered = { date: '2026-06-19', time: '09:40:11', evtDscr: 'The parcel has been delivered.' };
    const round = { date: '2026-06-19', time: '05:59:01', evtDscr: 'The parcel is expected to be delivered during the day.' };
    const back = { date: '2026-06-16', time: '04:10:39', evtDscr: 'The parcel has been returned to sender.' };
    const out = [{ date: '2026-06-09', time: '16:52:29', evtDscr: 'The parcel could not be delivered as the consignee was absent.' },
      { date: '2026-06-09', time: '06:21:50', evtDscr: 'The parcel is expected to be delivered during the day.' }];
    const result = read([delivered, round, back, ...out]);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(result.events?.map((event) => event.stage)).toEqual(['returned', 'exception', 'exception', 'failed_attempt', 'out_for_delivery']);
    expect(result.events?.[1]).toMatchObject({ return_state: 'under_way' });
    // Until that delivery it is on its way back, which no estimate or destination of the recipient's describes.
    const underWay = read([round, back, ...out], { statusInfo: 'INDELIVERY', retourFlag: true });
    expect(underWay).toMatchObject({ status: 'exception', current_stage: 'exception', expected_delivery: null,
      events: [{ stage: 'exception', return_state: 'under_way' }, { stage: 'exception' }, { stage: 'failed_attempt' }, { stage: 'out_for_delivery' }] });
    // Without scans the heading says it.
    expect(read([]).current_stage).toBe('returned');
    expect(read([], { statusInfo: 'INTRANSIT', retourFlag: true }).current_stage).toBe('exception');
    expect(read([], { statusInfo: 'RETURNED' }).current_stage).toBe('exception');
    // Sent back twice, it goes back from the first.
    expect(read([delivered, { ...back, date: '2026-06-18' }, { ...round, date: '2026-06-17' }, back, ...out]).events?.map((event) => event.stage))
      .toEqual(['returned', 'exception', 'exception', 'exception', 'failed_attempt', 'out_for_delivery']);
    // Without the row that sends it back, its delivery is still the sender's.
    expect(read([delivered, ...out]).events?.map((event) => event.stage)).toEqual(['returned', 'failed_attempt', 'out_for_delivery']);
    // A parcel GLS does not flag was delivered.
    expect(read([delivered, ...out], { statusInfo: 'DELIVERED' }).events?.[0]?.stage).toBe('delivered');
  });

  it('reads a parcel GLS has not been handed as registered when no code names the stage', () => {
    const result = parseGLSSwitzerlandTrackingResponse({
      tuNo: OFFICIAL_TEST_PARCEL_NUMBER,
      progressBar: {},
      history: [{ date: '2026-06-19', time: '08:00', evtDscr: 'The parcel has not been handed over to GLS.' }],
    }, OFFICIAL_TEST_PARCEL_NUMBER);
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered' });
  });

  it.each([
    ['PREADVICE', 'pending'],
    ['INTRANSIT', 'in_transit'],
    ['INDELIVERY', 'out_for_delivery'],
    ['DELIVERED', 'delivered'],
    ['NOTDELIVERED', 'exception'],
    ['NEW', 'unknown'],
  ] as const)('maps %s to %s', (providerStatus, expected) => {
    expect(glsSwitzerlandStatus(providerStatus)).toBe(expected);
  });
});

describe('GLS Switzerland tracker', () => {
  it('recognizes a number from the overview alone and keeps a challenge a failure', async () => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json(deliveredOverviewFixture()))
      .mockResolvedValueOnce(json({ lastError: 'E000' }, 404))
      .mockResolvedValueOnce(json({ lastError: 'E206' }, 404))
      .mockResolvedValueOnce(new Response('<html>blocked</html>', { status: 403 }))
      .mockResolvedValueOnce(new Response('<html>Not Found</html>', { status: 404 }));
    const tracker = new GLSSwitzerlandTracker({ timeoutMs: 1_000, now: () => FIXED_MILLIS });
    await expect(tracker.recognizes(OFFICIAL_TEST_PARCEL_NUMBER)).resolves.toBe(true);
    expect(String(fetcher.mock.calls[0]?.[0])).toBe(glsSwitzerlandOverviewApiUrl(OFFICIAL_TEST_PARCEL_NUMBER, FIXED_MILLIS));
    await expect(tracker.recognizes(OFFICIAL_TEST_PARCEL_NUMBER)).resolves.toBe(false);
    await expect(tracker.recognizes(WRONG_PARCEL_NUMBER)).resolves.toBe(false);
    await expect(tracker.recognizes(OFFICIAL_TEST_PARCEL_NUMBER)).rejects.toMatchObject({ name: 'UpstreamHttpError', status: 403 });
    await expect(tracker.recognizes(OFFICIAL_TEST_PARCEL_NUMBER)).rejects.toMatchObject({ kind: 'indeterminate', status: 404 });
    // Never the postcode-gated detail request.
    expect(fetcher).toHaveBeenCalledTimes(5);
  });

  it('uses the anonymous overview and postcode-gated detail requests', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(deliveredOverviewFixture()), {
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify(detailedFixture()), {
        headers: { 'Content-Type': 'application/json' },
      }));

    await expect(new GLSSwitzerlandTracker({ timeoutMs: 1_000, now: () => FIXED_MILLIS })
      .fetch(OFFICIAL_TEST_PARCEL_NUMBER, '8000')).resolves.toMatchObject({
      status: 'delivered',
      events: [{ stage: 'delivered' }, { stage: 'in_transit' }],
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(String(fetcher.mock.calls[0]?.[0])).toBe(
      glsSwitzerlandOverviewApiUrl(OFFICIAL_TEST_PARCEL_NUMBER, FIXED_MILLIS),
    );
    expect(String(fetcher.mock.calls[1]?.[0])).toBe(
      glsSwitzerlandDetailApiUrl(OFFICIAL_TEST_PARCEL_NUMBER, '8000', FIXED_MILLIS),
    );
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      cache: 'no-store',
      redirect: 'error',
      headers: expect.objectContaining({ Accept: 'application/json' }),
    });
  });

  it('words the scans for a reader of German, French, Italian, Spanish, Portuguese or Polish, asking in English', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => Response.json(
      String(url).includes('/rstt029') ? deliveredOverviewFixture() : detailedFixture()));
    const carrier = adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    for (const [language, wording] of [['fr-CH', 'Le colis est livré.'], ['de_CH', 'Das Paket wurde erfolgreich zugestellt.'],
      ['it', 'Spedizione consegnata'], ['rm-CH', 'The parcel has been delivered.']] as const) {
      const result = await carrier.track({ number: OFFICIAL_TEST_PARCEL_NUMBER, postcode: '8000', language });
      expect(result.last_status_text, language).toBe(wording);
      // GLS's English for the final parcel centre's arrival came in no other language.
      expect(result.events!.map((event) => event.description), language).toEqual([wording, 'The parcel has reached the final parcel center.']);
    }
    // The overview's status, without its pointer to the scans, for a summary without the postcode.
    await expect(carrier.track({ number: OFFICIAL_TEST_PARCEL_NUMBER, language: 'pl-PL' }))
      .resolves.toMatchObject({ summary_only: true, last_status_text: 'Paczka doręczona' });
    expect(fetcher.mock.calls.every(([url]) => String(url).includes('/GROUP/en/'))).toBe(true);
  });

  it('asks the details for the Track ID itself when GLS keeps it as the parcel number', async () => {
    // GLS keeps some parcels, such as GLS Denmark's, under their Track ID and lists their own numbers as references.
    const row = (deliveredOverviewFixture().tuStatus as JsonObject[])[0]!;
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ tuStatus: [{ ...row, tuNo: OFFICIAL_TEST_TRACK_ID, owners: [] }] }))
      .mockResolvedValueOnce(Response.json(detailedFixture(OFFICIAL_TEST_TRACK_ID)));
    await expect(new GLSSwitzerlandTracker({ timeoutMs: 1_000, now: () => FIXED_MILLIS, fetcher })
      .fetch(OFFICIAL_TEST_TRACK_ID, '8000')).resolves.toMatchObject({ status: 'delivered' });
    expect(String(fetcher.mock.calls[1]?.[0])).toBe(glsSwitzerlandDetailApiUrl(OFFICIAL_TEST_TRACK_ID, '8000', FIXED_MILLIS));
    // Another Track ID, or a notification card's letters, is no parcel number to ask for.
    expect(glsDetailParcelNumber({ tuNo: OFFICIAL_TEST_PARCEL_NUMBER }, OFFICIAL_TEST_TRACK_ID)).toBe(OFFICIAL_TEST_PARCEL_NUMBER);
    expect(glsDetailParcelNumber({ tuNo: OFFICIAL_TEST_TRACK_ID.toLowerCase() }, OFFICIAL_TEST_TRACK_ID)).toBe(OFFICIAL_TEST_TRACK_ID);
    expect(glsDetailParcelNumber({ tuNo: 'ZZ9ZZ99Z' }, OFFICIAL_TEST_TRACK_ID)).toBeNull();
    expect(glsDetailParcelNumber({ tuNo: 'ABCDEF' }, 'ABCDEF')).toBeNull();
    expect(() => glsSwitzerlandDetailApiUrl('ABCDEF', '8000')).toThrow('numeric parcel number');
  });

  it('takes a parcel number GLS files under its Track ID alone, once the details by that Track ID name it', async () => {
    const row = (deliveredOverviewFixture().tuStatus as JsonObject[])[0]!;
    const filed = () => Response.json({ tuStatus: [{ ...row, tuNo: OFFICIAL_TEST_TRACK_ID, owners: [] }] });
    // Without the postcode the overview's status is the answer.
    expect(parseGLSSwitzerlandTrackingResponse({ tuStatus: [{ ...row, tuNo: OFFICIAL_TEST_TRACK_ID }] }, OFFICIAL_TEST_PARCEL_NUMBER))
      .toMatchObject({ status: 'delivered' });
    // A row that names another number, or two rows, stay another shipment.
    for (const rows of [
      [{ ...row, tuNo: OFFICIAL_TEST_TRACK_ID, references: [{ type: 'PARCELNUMBER', name: '', value: '993990103199' }] }],
      [{ ...row, tuNo: OFFICIAL_TEST_TRACK_ID }, { ...row, tuNo: 'ZZ9ZZ99Z' }],
    ]) {
      expect(() => parseGLSSwitzerlandTrackingResponse({ tuStatus: rows }, OFFICIAL_TEST_PARCEL_NUMBER)).toThrow('different shipment');
    }
    expect(glsDetailParcelNumber({ tuNo: OFFICIAL_TEST_TRACK_ID }, OFFICIAL_TEST_PARCEL_NUMBER)).toBe(OFFICIAL_TEST_TRACK_ID);
    // With the postcode, the details asked by the Track ID have to name the number, or its first 11 digits.
    const named = { ...detailedFixture(OFFICIAL_TEST_TRACK_ID), references: [{ type: 'PARCELNUMBER', name: '', value: OFFICIAL_TEST_PARCEL_NUMBER.slice(0, 11) }] };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(filed()).mockResolvedValueOnce(Response.json(named))
      .mockResolvedValueOnce(filed()).mockResolvedValueOnce(Response.json(detailedFixture(OFFICIAL_TEST_TRACK_ID)));
    const tracker = new GLSSwitzerlandTracker({ timeoutMs: 1_000, now: () => FIXED_MILLIS, fetcher });
    await expect(tracker.fetch(OFFICIAL_TEST_PARCEL_NUMBER, '8000')).resolves.toMatchObject({ status: 'delivered' });
    expect(String(fetcher.mock.calls[1]?.[0])).toBe(glsSwitzerlandDetailApiUrl(OFFICIAL_TEST_TRACK_ID, '8000', FIXED_MILLIS));
    await expect(tracker.fetch(OFFICIAL_TEST_PARCEL_NUMBER, '8000')).rejects.toThrow('different shipment');
  });

  it.each(['E609', 'E800'])('answers with the overview\'s status when GLS has the parcel but not for that postcode (%s), and says so', async (lastError) => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(deliveredOverviewFixture()))
      .mockResolvedValueOnce(Response.json({ lastError }, { status: 404 }));
    await expect(new GLSSwitzerlandTracker({ fetcher, now: () => FIXED_MILLIS }).fetch(OFFICIAL_TEST_PARCEL_NUMBER, '8000'))
      .resolves.toMatchObject({ status: 'delivered', events: [], summary_only: true, dpd_postcode_verified: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('asks for the postcode again when GLS refuses it and the overview has no status', async () => {
    const statusless = deliveredOverviewFixture();
    for (const parcel of statusless.tuStatus as JsonObject[]) parcel.progressBar = { level: 0, statusBar: [] };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(statusless))
      .mockResolvedValueOnce(Response.json({ lastError: 'E609' }, { status: 404 }));
    await expect(new GLSSwitzerlandTracker({ fetcher, now: () => FIXED_MILLIS }).fetch(OFFICIAL_TEST_PARCEL_NUMBER, '8000'))
      .rejects.toMatchObject({ kind: 'input_required', field: 'postcode', reason: 'postcode_mismatch' });
  });

  it('reads an expired parcel on the detail request as not found', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(deliveredOverviewFixture()))
      .mockResolvedValueOnce(Response.json({ lastError: 'E000' }, { status: 404 }));
    await expect(new GLSSwitzerlandTracker({ fetcher, now: () => FIXED_MILLIS }).fetch(OFFICIAL_TEST_PARCEL_NUMBER, '8000'))
      .rejects.toMatchObject({ name: 'GLSSwitzerlandTrackingError', kind: 'not_found' });
  });

  it("answers without the postcode with the overview's status as a summary, and asks for the postcode when it has none", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(deliveredOverviewFixture()));
    const tracker = new GLSSwitzerlandTracker({ timeoutMs: 1_000, now: () => FIXED_MILLIS, fetcher });
    await expect(tracker.fetch(OFFICIAL_TEST_PARCEL_NUMBER)).resolves.toMatchObject({ status: 'delivered', events: [], summary_only: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const statusless = deliveredOverviewFixture();
    for (const parcel of statusless.tuStatus as JsonObject[]) parcel.progressBar = { level: 0, statusBar: [] };
    fetcher.mockResolvedValueOnce(Response.json(statusless));
    await expect(tracker.fetch(OFFICIAL_TEST_PARCEL_NUMBER)).rejects.toMatchObject({ kind: 'input_required', field: 'postcode' });
  });

  it("dates a delivery the overview tells without a scan by GLS's own words, and leaves other wordings undated", () => {
    const told = (value: string, statusInfo = 'DELIVERED'): CarrierResult => parseGLSParcel({ tuNo: OFFICIAL_TEST_PARCEL_NUMBER,
      progressBar: { statusInfo }, arrivalTime: { name: 'Delivered on:', value } });
    expect(told('15-Dec-2026 at 15:23 o`clock')).toMatchObject({ status: 'delivered', delivered_at: '2026-12-15T15:23:00+01:00', expected_delivery: null, events: [] });
    expect(told('07-Oct-2026 at 09:49 o`clock')).toMatchObject({ delivered_at: '2026-10-07T09:49:00+02:00' });
    for (const value of ['', '15-Dec-2026', '32-Dec-2026 at 15:23 o`clock']) expect(told(value)).not.toHaveProperty('delivered_at');
    expect(told('15-Dec-2026 at 15:23 o`clock', 'DELIVEREDPS')).not.toHaveProperty('delivered_at');
  });

  it('sends a request that hangs once more, inside the budget', async () => {
    fakeBudgetClock();
    const { fetcher, ended } = delayedFetcher([{ afterMs: Infinity }, { afterMs: 300, reply: () => Response.json(deliveredOverviewFixture()) }]);
    const lookup = new GLSSwitzerlandTracker({ fetcher, now: () => FIXED_MILLIS }).fetch(OFFICIAL_TEST_PARCEL_NUMBER);
    await vi.advanceTimersByTimeAsync(15_300);
    await expect(lookup).resolves.toMatchObject({ status: 'delivered' });
    // Half of the 30-second default budget, then the retry within the rest.
    expect(ended).toEqual([15_000, 15_300]);
  });

  it.each([
    ['a 403 page', new Response('<html>blocked</html>', { status: 403 }), { kind: 'challenge', status: 403 }],
    ['a 400', new Response('Bad Request', { status: 400 }), { kind: 'transport', status: 400 }],
    ['a 404 page instead of GLS\'s reply', new Response('<html>Not Found</html>', { status: 404 }), { kind: 'indeterminate', status: 404 }],
  ])('keeps %s from the overview from reading as a missing parcel', async (_case, response, failure) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
    await expect(new GLSSwitzerlandTracker({ timeoutMs: 1_000, now: () => FIXED_MILLIS }).fetch(WRONG_PARCEL_NUMBER)).rejects.toMatchObject(failure);
  });

  it('maps the provider wrong-number response to a clean not-found error', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      lastError: 'E206',
      exceptionText: 'Unfortunately there are no results.<br>Please check your entry.',
    }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    }));

    await expect(new GLSSwitzerlandTracker({ timeoutMs: 1_000, now: () => FIXED_MILLIS })
      .fetch(WRONG_PARCEL_NUMBER)).rejects.toMatchObject({
      name: 'GLSSwitzerlandTrackingError',
      message: 'GLS Switzerland could not locate the shipment',
      status: 404,
    });
    // An answer is never sent again.
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
