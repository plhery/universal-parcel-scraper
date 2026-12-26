import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { finishAdapterAnswer } from '../../core/adapter/run.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import type { CarrierEvent } from '../../core/result/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/index.js';
import { adapter, parseUPSApiResponse, parseUPSTrackingResponse, upsTrackingUrl, UPSTracker } from './adapter.js';
import { UPS_API_URL, UPSApiClient, upsApiCredentials, type UPSApiCredentials } from './api.js';

// 1Z999AA10123456784 is a made-up number in UPS's published format, and the
// credentials and tokens below are placeholders. The fixtures carry PRIVATE …
// values where UPS returns recipient, shipper, payment and signature details.
const TRACKING_NUMBER = '1Z999AA10123456784';
// The same number with a check digit that does not match.
const BAD_CHECK_DIGIT = '1Z999AA10123456785';
// A made-up 26-digit USPS package number with a valid check digit.
const POSTAL_PIC = '92612900000000000000123454';
// A made-up Mail Innovations barcode: the USPS 9261 family, with a valid check digit.
const MAIL_INNOVATIONS = '92612999999999999999999996';
// The same for its other family, 92419.
const MAIL_INNOVATIONS_419 = '92419999999999599999999993';
const CREDENTIALS: UPSApiCredentials = { id: 'test-client-id', secret: 'test-client-secret', url: UPS_API_URL };
const TOKEN_URL = `${UPS_API_URL}/security/v1/oauth/token`;
const TRACK_URL = `${UPS_API_URL}/api/track/v1/details/${TRACKING_NUMBER}`;
const STATUS_API = 'https://webapis.ups.com/track/api/Track/GetStatus?loc=en_US';
const TRAWL_URL = 'http://trawl.internal:8191';
const API_REPLY = JSON.parse(
  readFileSync(new URL('./fixtures/api-out-for-delivery.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;
const PAGE_REPLY = JSON.parse(
  readFileSync(new URL('./fixtures/out-for-delivery.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;
const TODAY = new Date('2026-08-04T06:00:00Z');

type Item = Record<string, unknown>;

/** The fixture's only package, changed by `edit` first. */
function apiFixture(edit: (item: Item) => void = () => {}): Record<string, unknown> {
  const payload = structuredClone(API_REPLY);
  edit((payload.trackResponse as { shipment: { package: Item[] }[] }).shipment[0]!.package[0]!);
  return payload;
}

/** One synthetic scan in the API's shape. */
function activity(code: string, description: string, clock: Item = {}, type = 'I'): Item {
  return {
    location: { address: { city: 'EXAMPLE CITY', stateProvince: 'XX', countryCode: 'US' } },
    status: { type, description, code },
    date: '20260804', time: '100000', gmtDate: '20260804', gmtTime: '14:00:00', gmtOffset: '-04:00',
    ...clock,
  };
}

/** UPS's reply for a number it has no tracking for. */
const NOT_FOUND = { trackResponse: { shipment: [{ inquiryNumber: TRACKING_NUMBER, userRelation: [], warnings: [{ code: 'TW0001', message: 'Tracking Information Not Found' }] }] } };
const NOT_FOUND_ERROR = { response: { errors: [{ code: 'TW0001', message: 'Tracking Information Not Found' }] } };

function tokenReply(token = 'test-access-token', expiresIn = '14399'): Response {
  return Response.json({ token_type: 'Bearer', issued_at: '1', client_id: 'test-client-id', access_token: token, expires_in: expiresIn, status: 'approved' });
}

function trawlReply(payload: unknown): Response {
  return Response.json({
    tier: 2, statusCode: 200, url: upsTrackingUrl(TRACKING_NUMBER), html: '<html><body>tracking</body></html>',
    cookies: [], userAgent: 'Mozilla/5.0 (test browser)',
    capturedResponses: [{ url: STATUS_API, status: 200, headers: {}, body: JSON.stringify(payload), truncated: false, base64Encoded: false, error: null }],
  });
}

/** Answers each request with the next reply, and keeps what was asked. */
function fetchSequence(...replies: (Response | Error)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    const reply = replies.shift();
    if (!reply) throw new Error(`unexpected request to ${String(url)}`);
    if (reply instanceof Error) throw reply;
    return reply;
  });
  return { calls, fetcher: fetcher as unknown as typeof fetch };
}

function stepRecorder(): { recorder: StepRecorder; records: string[] } {
  const records: string[] = [];
  return {
    records,
    recorder: {
      step: (record) => records.push(`${record.step}:${record.outcome}`),
      lookup: (record) => records.push(`lookup:${record.finalStep}:${record.outcome}`),
    },
  };
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a failure');
}

/** Everything an error carries, causes included, as text. */
function errorText(error: unknown): string {
  const parts: string[] = [];
  for (let current = error, depth = 0; current instanceof Error && depth < 8; current = current.cause, depth += 1) {
    parts.push(current.message, JSON.stringify(current), JSON.stringify(Object.entries(current)));
  }
  return parts.join('\n');
}

describe('UPS API credentials', () => {
  it('needs both credentials, and an https URL to point them elsewhere', () => {
    expect(upsApiCredentials({})).toBeNull();
    expect(upsApiCredentials({ UPS_CLIENT_ID: 'id', UPS_CLIENT_SECRET: ' ' })).toBeNull();
    expect(upsApiCredentials({ UPS_CLIENT_ID: ' id ', UPS_CLIENT_SECRET: 'secret' })).toEqual({ id: 'id', secret: 'secret', url: UPS_API_URL });
    expect(upsApiCredentials({ UPS_CLIENT_ID: 'id', UPS_CLIENT_SECRET: 'secret', UPS_API_URL: 'https://wwwcie.ups.com/api' }))
      .toMatchObject({ url: 'https://wwwcie.ups.com' });
    expect(upsApiCredentials({ UPS_CLIENT_ID: 'id', UPS_CLIENT_SECRET: 'secret', UPS_API_URL: 'http://wwwcie.ups.com' }))
      .toMatchObject({ url: '' });
  });

  it('adds the api step only for a deployment with credentials', () => {
    const environment = { recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null };
    expect(adapter({ ...environment, env: {} }).steps).toEqual(['direct', 'trawl']);
    expect(adapter({ ...environment, env: { UPS_CLIENT_ID: 'id', UPS_CLIENT_SECRET: 'secret' } }).steps).toEqual(['api', 'direct', 'trawl']);
  });
});

/** UPS's reply for a Mail Innovations parcel: its scans, newest first, under the barcode asked. */
function mailInnovationsReply(scans: Item[]): Record<string, unknown> {
  const payload = apiFixture((item) => {
    item.trackingNumber = MAIL_INNOVATIONS;
    item.activity = scans;
    item.service = { description: 'UPS Mail Innovations' };
    delete item.alternateTrackingNumber;
    delete item.currentStatus;
  });
  (payload.trackResponse as { shipment: Item[] }).shipment[0]!.inquiryNumber = MAIL_INNOVATIONS;
  return payload;
}

const MAIL_INNOVATIONS_SCANS = [
  activity('YC', 'Delivered', {}, 'D'),
  activity('1A', 'Out for Delivery'),
  activity('ZZ', 'Arrived at USPS Facility'),
  activity('DQ', 'Accepted at USPS Destination Sort Facility'),
  activity('2O', 'Shipment Received, Package Acceptance Pending'),
  activity('MY', 'In Transit'),
  activity('ZU', 'Departed UPS Facility'),
  activity('ZV', 'Arrived at UPS Facility'),
  activity('ZT', 'Package processed'),
  activity('MU', 'In Transit to UPS Mail Innovations'),
  activity('MQ', 'Order Shipped'),
  activity('MP', 'Order information received', {}, 'M'),
];

describe('UPS Mail Innovations barcodes', () => {
  const api = (fetcher: typeof fetch, recorder: StepRecorder = NOOP_RECORDER) =>
    new UPSTracker({ timeoutMs: 5_000, trawl: new TrawlClient(TRAWL_URL), fetcher, recorder, api: CREDENTIALS });

  it('reads each scan Mail Innovations writes by its code', () => {
    const result = parseUPSApiResponse(mailInnovationsReply(MAIL_INNOVATIONS_SCANS), MAIL_INNOVATIONS);
    expect(result.events?.map((event) => [event.provider_code, event.stage])).toEqual([
      ['YC', 'delivered'], ['1A', 'out_for_delivery'], ['ZZ', 'in_transit'], ['DQ', 'in_transit'], ['2O', 'in_transit'], ['MY', 'in_transit'],
      ['ZU', 'in_transit'],
      ['ZV', 'in_transit'], ['ZT', 'in_transit'], ['MU', 'accepted'], ['MQ', 'accepted'], ['MP', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', service_name: 'UPS Mail Innovations' });
    expect(result).not.toHaveProperty('delivery_tracking_number');
  });

  it('reads the scans of a parcel handed to an international carrier by their codes', () => {
    const result = parseUPSApiResponse(mailInnovationsReply([
      activity('Q2', 'Package arrived at international carrier'),
      activity('Q4', 'Package departed international carrier facility'),
      activity('Q3', 'Package processed by international carrier'),
      activity('ZT', 'Package processed'),
      activity('ZS', 'Package received for processing'),
      activity('Q0', 'Electronic Shipment Information Received for Package by International Carrier'),
      activity('MP', 'Order information received', {}, 'M'),
    ]), MAIL_INNOVATIONS);
    expect(result.events?.map((event) => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['Q2', 'in_transit', 'carrier_map'], ['Q4', 'in_transit', 'carrier_map'], ['Q3', 'in_transit', 'carrier_map'],
      ['ZT', 'in_transit', 'carrier_map'], ['ZS', 'accepted', 'carrier_map'], ['Q0', 'registered', 'carrier_map'],
      ['MP', 'registered', 'carrier_map'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });

  it('looks the barcode up through the API', async () => {
    const { calls, fetcher } = fetchSequence(tokenReply(), Response.json(mailInnovationsReply(MAIL_INNOVATIONS_SCANS.slice(5))));
    const { recorder, records } = stepRecorder();
    await expect(api(fetcher, recorder).fetch(MAIL_INNOVATIONS)).resolves.toMatchObject({
      status: 'in_transit', tracking_source: 'official-api-response', tracking_url: upsTrackingUrl(MAIL_INNOVATIONS),
    });
    expect(calls[1]?.url).toContain(`${UPS_API_URL}/api/track/v1/details/${MAIL_INNOVATIONS}?`);
    expect(records).toEqual(['api:ok', 'lookup:api:ok']);
  });

  it('looks up and recognizes a barcode of the 92419 family the same way', async () => {
    const reply = () => JSON.parse(JSON.stringify(mailInnovationsReply(MAIL_INNOVATIONS_SCANS)).replaceAll(MAIL_INNOVATIONS, MAIL_INNOVATIONS_419)) as unknown;
    await expect(api(fetchSequence(tokenReply(), Response.json(reply())).fetcher).fetch(MAIL_INNOVATIONS_419))
      .resolves.toMatchObject({ status: 'delivered', tracking_url: upsTrackingUrl(MAIL_INNOVATIONS_419) });
    await expect(api(fetchSequence(tokenReply(), Response.json(reply())).fetcher).recognize(MAIL_INNOVATIONS_419)).resolves.toMatchObject({ known: true });
  });

  it('recognizes the barcode from the API alone, never the browser', async () => {
    const known = fetchSequence(tokenReply(), Response.json(mailInnovationsReply(MAIL_INNOVATIONS_SCANS.slice(5))));
    await expect(api(known.fetcher).recognize(MAIL_INNOVATIONS)).resolves.toMatchObject({ known: true });
    const notFound = structuredClone(NOT_FOUND);
    notFound.trackResponse.shipment[0]!.inquiryNumber = MAIL_INNOVATIONS;
    const unknown = fetchSequence(tokenReply(), Response.json(notFound));
    await expect(api(unknown.fetcher).recognize(MAIL_INNOVATIONS)).resolves.toEqual({ known: false });
    // A failed API call fails recognition instead of opening the browser.
    const down = fetchSequence(tokenReply(), new Response('{}', { status: 503 }));
    const { recorder, records } = stepRecorder();
    await expect(api(down.fetcher, recorder).recognize(MAIL_INNOVATIONS)).rejects.toMatchObject({ kind: 'maintenance' });
    expect(records).toEqual(['api:maintenance', 'lookup:api:maintenance']);
    for (const { calls } of [known, unknown, down]) expect(calls.map((call) => call.url)).toEqual([TOKEN_URL, expect.stringContaining('/api/track/v1/details/')]);
  });

  it('recognizes nothing without the API, and no number UPS does not issue', async () => {
    const { calls, fetcher } = fetchSequence();
    const browserOnly = new UPSTracker({ timeoutMs: 5_000, trawl: new TrawlClient(TRAWL_URL), fetcher });
    await expect(browserOnly.recognize(MAIL_INNOVATIONS)).rejects.toMatchObject({ kind: 'indeterminate' });
    // Check digits that fail, the 22-digit family DHL eCommerce tracks, 92419 at 22 digits and without UPS's 5, and another 26-digit USPS family.
    for (const number of [`${MAIL_INNOVATIONS.slice(0, -1)}7`, `${MAIL_INNOVATIONS_419.slice(0, -1)}2`, '9261290000000012345677', '9241990000000123456786', '92419900000000000012345672',
      '92055900000000000123456786']) {
      await expect(api(fetcher).recognize(number)).resolves.toEqual({ known: false });
      await expect(api(fetcher).fetch(number)).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(calls).toEqual([]);
    const environment = { recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null, env: {} };
    expect(adapter(environment).recognize).toBeTypeOf('function');
  });
});

describe('UPS API reply', () => {
  it('reads the same shipment as the page, each scan at the same instant', () => {
    const result = parseUPSApiResponse(API_REPLY, TRACKING_NUMBER);
    expect(result).toMatchObject({
      status: 'out_for_delivery',
      current_stage: 'out_for_delivery',
      current_stage_source: 'carrier_map',
      last_status_text: 'Out For Delivery Today',
      last_update: '2026-08-04T09:12:04+02:00',
      expected_delivery: '2026-08-04',
      destination_country: 'CH',
      service_name: 'UPS Standard',
    });
    const mapped = { stage_source: 'carrier_map' };
    expect(result.events).toEqual([
      { time: '2026-08-04T09:12:04+02:00', location: 'Zuerich, Switzerland', description: 'Out For Delivery Today', provider_code: 'OT', stage: 'out_for_delivery', ...mapped },
      { time: '2026-08-04T05:03:51+02:00', location: 'Zuerich, Switzerland', description: 'Arrived at Facility', provider_code: 'AR', stage: 'in_transit', ...mapped },
      { time: '2026-08-03T23:41:10+02:00', location: 'Koeln, Germany', description: 'Departed from Facility', provider_code: 'DP', stage: 'in_transit', ...mapped },
      { time: '2026-08-02T18:00:00+02:00', location: 'Germany', description: 'Shipper created a label, UPS has not received the package yet.', provider_code: 'MP', stage: 'registered', ...mapped },
    ]);
    const page = parseUPSTrackingResponse(PAGE_REPLY, TRACKING_NUMBER, TODAY);
    expect(result.events?.slice(0, 3).map((event) => event.time)).toEqual(page.events?.map((event) => event.time));
  });

  it('lets a scan read from the API and the page take over the row the other stored at its instant', () => {
    const policy = sameInstantIdentityPolicy('ups', { supportsScanMatching: true });
    const evidence = (event: CarrierEvent) => ({
      stage: event.stage ?? '', description: event.description ?? '', location: event.location ?? '', providerCode: event.provider_code ?? '',
    });
    const api = parseUPSApiResponse(API_REPLY, TRACKING_NUMBER).events!.slice(0, 3).map(evidence);
    // The page's reply as it is stored now, with US places and its country names.
    const page = parseUPSTrackingResponse(PAGE_REPLY, TRACKING_NUMBER, TODAY).events!
      .map(evidence).map((scan) => ({ ...scan, location: scan.location.replace(', CH', ', Switzerland').replace(', DE', ', Germany') }));
    api.forEach((scan, index) => {
      expect(policy?.matches?.(scan, page[index]!)).toBe(true);
      expect(policy?.matches?.(page[index]!, scan)).toBe(true);
    });
    expect(policy?.matches?.(api[0]!, { ...page[0]!, providerCode: 'AR' })).toBe(false);
    expect(policy?.matches?.(api[0]!, { ...page[0]!, location: 'Basel, Switzerland' })).toBe(false);
    expect(policy?.matches?.({ ...api[0]!, location: 'DES MOINES, IA, United States' }, { ...page[0]!, location: 'Des Moines, IA, United States' })).toBe(true);
  });

  it('lets the processing scan UPS turns a round into take over its row, and keeps a round that comes of one as a scan of its own', () => {
    const matches = sameInstantIdentityPolicy('ups', { supportsScanMatching: true })!.matches!;
    const scan = (providerCode: string, stage: string, description: string, location = 'Example City, NY, United States') => ({ providerCode, stage, description, location });
    const round = scan('OF', 'out_for_delivery', 'Out For Delivery');
    const started = scan('OT', 'out_for_delivery', 'Out For Delivery Today');
    const loading = scan('DS', 'in_transit', 'Processing at UPS Facility');
    const loaded = scan('YP', 'in_transit', 'Loaded on Delivery Vehicle');
    for (const incoming of [loading, loaded, started]) expect(matches(incoming, round)).toBe(true);
    expect(matches(loading, started)).toBe(true);
    expect(matches(round, loading)).toBe(false);
    expect(matches(round, loaded)).toBe(false);
    expect(matches(scan('DS', 'in_transit', 'Processing at UPS Facility', 'Other Town, NY, United States'), round)).toBe(false);
    expect(matches(scan('AR', 'in_transit', 'Arrived at Facility'), round)).toBe(false);
  });

  it("dates a scan on its place's clock when UPS states the offset the place keeps in the other season", () => {
    const place = { location: { address: { city: 'DIJON', stateProvince: '', countryCode: 'FR' } }, date: '20261027' };
    const events = parseUPSApiResponse(apiFixture((item) => {
      item.activity = [
        activity('KB', 'DELIVERED', { ...place, time: '173950', gmtDate: '20261027', gmtTime: '15:39:50', gmtOffset: '+02:00' }),
        activity('KB', 'DELIVERED', { ...place, time: '173950', gmtDate: undefined, gmtTime: undefined, gmtOffset: '+02:00' }),
        activity('KB', 'DELIVERED', {
          location: { address: { city: 'EXAMPLE CITY', stateProvince: 'CA', countryCode: 'US' } },
          date: '20261027', time: '173950', gmtDate: '20261028', gmtTime: '00:39:50', gmtOffset: '-07:00',
        }),
        activity('KB', 'DELIVERED', {
          location: { address: { city: 'EXAMPLE CITY', stateProvince: 'CA', countryCode: 'US' } },
          date: '20261104', time: '125427', gmtDate: '20261104', gmtTime: '19:54:27', gmtOffset: '-07:00',
        }),
      ];
    }), TRACKING_NUMBER).events;
    expect(events?.map(({ time, local_time, time_zone }) => ({ time, local_time, time_zone }))).toEqual([
      { time: '2026-10-27T17:39:50+01:00', local_time: '2026-10-27T17:39:50', time_zone: 'Europe/Paris' },
      { time: '2026-10-27T17:39:50+01:00', local_time: '2026-10-27T17:39:50', time_zone: 'Europe/Paris' },
      { time: '2026-10-27T17:39:50-07:00', local_time: undefined, time_zone: undefined },
      { time: '2026-11-04T12:54:27-08:00', local_time: '2026-11-04T12:54:27', time_zone: 'America/Los_Angeles' },
    ]);
  });

  it('keeps a scan in UTC unless its local reading agrees with the stated offset, and the clock UPS gives without a UTC pair', () => {
    const times = parseUPSApiResponse(apiFixture((item) => {
      item.activity = [
        activity('AR', 'Arrived at Facility'),
        // The local reading is another minute than the UTC pair on the offset.
        activity('AR', 'Arrived at Facility', { time: '110000' }),
        // The API's schema shows the UTC time without colons.
        activity('AR', 'Arrived at Facility', { gmtTime: '74700', time: '034700' }),
        activity('DP', 'Departed from Facility', { gmtDate: undefined, gmtTime: undefined }),
        activity('DP', 'Departed from Facility', { gmtDate: undefined, gmtTime: undefined, gmtOffset: undefined }),
        activity('XD', 'Drop-Off', { time: '', gmtDate: undefined, gmtTime: undefined, gmtOffset: undefined }),
        activity('XD', 'Drop-Off', { date: '20260230', time: '', gmtDate: undefined, gmtTime: undefined, gmtOffset: undefined }),
      ];
    }), TRACKING_NUMBER).events?.map(({ time, local_time, provider_time_text }) => ({ time, local_time, provider_time_text }));
    expect(times).toEqual([
      { time: '2026-08-04T10:00:00-04:00', local_time: undefined, provider_time_text: undefined },
      { time: '2026-08-04T14:00:00Z', local_time: undefined, provider_time_text: undefined },
      { time: '2026-08-04T03:47:00-04:00', local_time: undefined, provider_time_text: undefined },
      { time: '2026-08-04T10:00:00-04:00', local_time: undefined, provider_time_text: undefined },
      { time: undefined, local_time: '2026-08-04T10:00:00', provider_time_text: undefined },
      { time: undefined, local_time: '2026-08-04', provider_time_text: undefined },
      { time: undefined, local_time: undefined, provider_time_text: '20260230' },
    ]);
  });

  it('reads a delivery UPS stamps under F4 at the whole hour that ends the delivery day as delivered that day, not held until that hour', () => {
    const place = { location: { address: { city: 'SAMPLE CITY', stateProvince: 'KY', countryCode: 'US' } }, date: '20261215' };
    const reply = parseUPSApiResponse(apiFixture((item) => {
      item.activity = [
        activity('F4', 'DELIVERED ', { ...place, time: '190000', gmtDate: '20261216', gmtTime: '00:00:00', gmtOffset: '-05:00' }, 'D'),
        activity('SX', "Your package is in transit. We're updating plans to schedule your delivery.",
          { ...place, time: '090000', gmtDate: '20261215', gmtTime: '14:00:00', gmtOffset: '-05:00' }),
      ];
      item.deliveryInformation = { receivedBy: 'SAMPLE NAME' };
    }), TRACKING_NUMBER);
    // UPS lists the delivery hours before 7 P.M.
    vi.useFakeTimers({ now: new Date('2026-12-15T19:30:00Z'), toFake: ['Date'] });
    try {
      const answer = finishAdapterAnswer('ups', reply, true);
      expect(answer).toMatchObject({ status: 'delivered', current_stage: 'delivered', signed_by: 'SAMPLE NAME',
        events: [{ local_time: '2026-12-15', provider_code: 'F4', stage: 'delivered' }, { time: '2026-12-15T09:00:00-05:00' }] });
      expect(answer.delivered_at).toBeUndefined();
      expect(answer.events?.[0]?.time).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes US places with their state, and a town UPS capitalises as its page does', () => {
    const places = parseUPSApiResponse(apiFixture((item) => {
      item.activity = [
        activity('AR', 'Arrived at Facility', { location: { address: { city: 'WINSTON-SALEM', stateProvince: 'NC', countryCode: 'US' } } }),
        activity('AR', 'Arrived at Facility', { location: { address: { city: 'Des Moines', stateProvince: 'IA', countryCode: 'US' } } }),
        activity('AR', 'Arrived at Facility', { location: { address: { city: 'EXAMPLE CITY', country: 'Example Country' } } }),
        activity('AR', 'Arrived at Facility', { location: {} }),
      ];
    }), TRACKING_NUMBER).events?.map((event) => event.location);
    expect(places).toEqual(['Winston-Salem, NC, United States', 'Des Moines, IA, United States', 'Example City, Example Country', '']);
  });

  it('lets the newest scan code outrank the status type, which decides only for an unmapped code', () => {
    const delayed = parseUPSApiResponse(apiFixture((item) => {
      item.activity = [activity('Q5', 'We&#39;re sorry this package may experience a temporary delay.', {}, 'X')];
      item.currentStatus = { type: 'X', description: 'Delay', code: 'Q5' };
    }), TRACKING_NUMBER);
    expect(delayed).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(delayed.events?.[0]?.description).toBe("We're sorry this package may experience a temporary delay.");
    for (const [type, status] of [['D', 'delivered'], ['X', 'exception'], ['M', 'pending'], ['I', 'in_transit']] as const) {
      const unmapped = parseUPSApiResponse(apiFixture((item) => {
        item.activity = [activity('X9', 'Wording UPS has not used before', {}, type)];
        item.currentStatus = { type, description: 'Wording UPS has not used before', code: 'X9' };
      }), TRACKING_NUMBER);
      expect(unmapped.status).toBe(status);
      expect(unmapped.current_stage).toBeUndefined();
    }
    // The receiver's delivery instructions are a notice: the label before them decides.
    const instructed = parseUPSApiResponse(apiFixture((item) => {
      item.activity = [activity('L0', 'Delivery instructions have been provided by the receiver.', { gmtDate: '20260805' }, 'I'),
        activity('MP', 'Shipper created a label, UPS has not received the package yet.', {}, 'M')];
      item.currentStatus = { type: 'I', description: 'Delivery instructions have been provided by the receiver.', code: 'L0' };
    }), TRACKING_NUMBER);
    expect(instructed).toMatchObject({ status: 'pending', current_stage: 'registered',
      last_status_text: 'Shipper created a label, UPS has not received the package yet.' });
    expect(instructed.events?.[0]).toMatchObject({ provider_code: 'L0', stage: 'registered', stage_source: 'none' });
    const delivered = parseUPSApiResponse(apiFixture((item) => {
      item.activity = [activity('FS', 'DELIVERED ', {}, 'D')];
      item.deliveryDate = [{ type: 'DEL', date: '20260804' }];
    }), TRACKING_NUMBER);
    expect(delivered).toMatchObject({ status: 'delivered', delivered_at: '2026-08-04T10:00:00-04:00', expected_delivery: null });
    const rescheduled = parseUPSApiResponse(apiFixture((item) => {
      item.deliveryDate = [{ type: 'SDD', date: '20260804' }, { type: 'RDD', date: '20260806' }];
    }), TRACKING_NUMBER);
    expect(rescheduled.expected_delivery).toBe('2026-08-06');
  });

  it('takes the next business day a failed or put-off round promises when UPS names no day, until a later scan ends it', () => {
    const MISSED = activity('48', "The receiver was not available for delivery. We'll make a second attempt the next business day.", {}, 'X');
    const expected = (scans: Item[], deliveryDate: Item[] = []) => parseUPSApiResponse(apiFixture((item) => {
      item.activity = scans;
      item.deliveryDate = deliveryDate;
      delete item.deliveryTime;
    }), TRACKING_NUMBER).expected_delivery;
    const next = { date: '20260805', gmtDate: '20260805' };
    // 4 August 2026 is a Tuesday, 7 August a Friday.
    expect(expected([MISSED])).toBe('2026-08-05');
    expect(expected([{ ...MISSED, date: '20260807', gmtDate: '20260807' }])).toBe('2026-08-10');
    expect(expected([activity('95', 'We are trying to get the security access our driver needs for this delivery. / Your delivery has been rescheduled for the next business day.', {}, 'X')])).toBe('2026-08-05');
    expect(expected([activity('OT', 'Out For Delivery Today', next), activity('DS', 'Processing at UPS Facility', next), MISSED])).toBe('2026-08-05');
    expect(expected([MISSED], [{ type: 'RDD', date: '20260806' }])).toBe('2026-08-06');
    // A day named for a parcel that waits to be collected or goes back is no delivery's.
    for (const code of ['2Q', 'JA']) {
      const words = code === 'JA' ? "We're returning this package to the sender." : 'Delivered to UPS Access Point™ ';
      expect(expected([activity(code, words, next), MISSED], [{ type: 'SDD', date: '20260804' }])).toBeNull();
    }
    for (const later of [activity('49', 'The receiver was not available at the time of the final delivery attempt.', next, 'X'),
      activity('HM', 'The package has been redirected and forwarded to the delivery center.'),
      activity('ZA', 'Delivery to a UPS Access Point™ location is pending.'),
      activity('DS', 'Processing at UPS Facility', { date: '20260806', gmtDate: '20260806' })]) expect(expected([later, MISSED])).toBeNull();
    // Uncontrollable events: UPS says when to look again, not when it delivers.
    expect(expected([activity('C5', 'Uncontrollable events have delayed delivery. Please check back on the next business day for updates.')])).toBeNull();
  });

  it('gives the delivery window on the scheduled day as a slot, and keeps the day otherwise', () => {
    const estimate = (deliveryTime: Item | undefined, deliveryDate: Item[] = [{ type: 'SDD', date: '20260804' }]) =>
      parseUPSApiResponse(apiFixture((item) => { item.deliveryDate = deliveryDate; item.deliveryTime = deliveryTime; }), TRACKING_NUMBER).expected_delivery;
    expect(estimate({ type: 'EDW', startTime: '140000', endTime: '180000' })).toBe('2026-08-04 14:00–18:00');
    expect(estimate({ type: 'CDW', startTime: '0930', endTime: '1130' },
      [{ type: 'SDD', date: '20260804' }, { type: 'RDD', date: '20260806' }])).toBe('2026-08-06 09:30–11:30');
    // End of day and a commit time are no window; neither is one running backwards.
    expect(estimate({ type: 'EOD', endTime: '235900' })).toBe('2026-08-04');
    expect(estimate({ type: 'CMT', endTime: '103000' })).toBe('2026-08-04');
    expect(estimate({ type: 'EDW', startTime: '180000', endTime: '140000' })).toBe('2026-08-04');
    expect(estimate(undefined)).toBe('2026-08-04');
    // Without a scheduled day, a window has no day to fall on.
    expect(estimate({ type: 'EDW', startTime: '140000', endTime: '180000' }, [])).toBeNull();
  });

  it('asks the receiver to pay the duties at the codes that say they are due', () => {
    const held = parseUPSApiResponse(apiFixture((item) => {
      item.activity = [activity('OQ', 'Your package is being held until duties and taxes are paid.'),
        activity('Z1', 'Your package is prepared for clearance.')];
    }), TRACKING_NUMBER);
    expect(held.events?.map((event) => [event.provider_code, event.recipient_action ?? null])).toEqual([['OQ', 'duties'], ['Z1', null]]);
  });

  it('gives the import charges still owed, never the price of the goods', () => {
    const charged = (paymentInformation: unknown, code = 'OT') => parseUPSApiResponse(apiFixture((item) => {
      item.activity = [activity(code, code === 'KB' ? 'DELIVERED' : 'Out For Delivery Today'), activity('7F', 'Duties or taxes are due on this package.')];
      item.paymentInformation = paymentInformation;
    }), TRACKING_NUMBER).import_charges;
    const owed = { type: 'ICOD', amount: '43.5', currency: 'CHF', id: 'PRIVATE-PAYMENT-ID', paid: false };
    expect(charged([owed])).toEqual({ currency: 'CHF', customs: 43.5, paid: false });
    expect(charged([{ ...owed, type: 'COD' }, owed])).toEqual({ currency: 'CHF', customs: 43.5, paid: false });
    for (const none of [undefined, [], [{ ...owed, type: 'COD' }], [{ ...owed, amount: '0.00' }], [{ ...owed, amount: 'n/a' }], [{ ...owed, currency: '' }]]) {
      expect(charged(none)).toBeUndefined();
    }
    expect(charged([owed], 'KB')).toBeUndefined();
    expect(charged([owed], 'A1')).toBeUndefined();
  });

  it('names the access point a parcel waits at or was collected from, and no point it only passed', () => {
    const accessPointInformation = {
      companyName: 'EXAMPLE KIOSK', upsAccessPointLocationID: 'U00000000', pickupByDate: '20260811',
      address: { addressLine1: '1 EXAMPLE STREET ', addressLine2: '', city: 'EXAMPLE CITY', stateProvince: '', postalCode: '00000', countryCode: 'DE', country: 'DE' },
    };
    const read = (codes: string[], point: Item = accessPointInformation) => parseUPSApiResponse(apiFixture((item) => {
      item.accessPointInformation = point;
      item.activity = codes.map((code) => activity(code, code));
    }), TRACKING_NUMBER).pickup_point;
    const deadline = (...codes: string[]) => parseUPSApiResponse(apiFixture((item) => {
      item.accessPointInformation = accessPointInformation;
      item.activity = codes.map((code) => activity(code, code));
    }), TRACKING_NUMBER).pickup_deadline;
    // The day is the point's: a reminder after a missed round, or a parcel held elsewhere, has none.
    expect([deadline('ZP'), deadline('OT'), deadline('5G', '48'), deadline('S7')]).toEqual(['2026-08-11', undefined, undefined, undefined]);
    const kiosk = 'EXAMPLE KIOSK\n1 EXAMPLE STREET\n00000 EXAMPLE CITY';
    expect(read(['ZP', '2Q', 'OT'])).toBe(kiosk);
    expect(read(['5G', 'ZP', '2Q'])).toBe(kiosk);
    expect(read(['2W', 'ZP', '2Q'])).toBe(kiosk);
    expect(read(['5G', '48'])).toBeUndefined();
    expect(read(['KB', 'OF', 'ZP', '2Q'])).toBeUndefined();
    expect(read(['OT'])).toBeUndefined();
    expect(read(['ZP'], { ...accessPointInformation, address: {} })).toBe('EXAMPLE KIOSK');
    expect(read(['ZP'], { ...accessPointInformation, companyName: '' })).toBeUndefined();
  });

  it('reads the weight and size in the units the reply names', () => {
    const read = (weight: Item, dimension: Item) => {
      const { weight_kg, dimensions_text } = parseUPSApiResponse(apiFixture((item) => Object.assign(item, { weight, dimension })), TRACKING_NUMBER);
      return [weight_kg, dimensions_text];
    };
    const size = { length: '40.00', width: '30.50', height: '9.00', unitOfDimension: 'CM' };
    expect(read({ unitOfMeasurement: 'KGS', weight: '1.20' }, size)).toEqual([1.2, '40 × 30.5 × 9 cm']);
    expect(read({ unitOfMeasurement: 'LBS', weight: '2.00' }, { ...size, unitOfDimension: 'IN' })).toEqual([0.907, '40 × 30.5 × 9 in']);
    expect(read({ unitOfMeasurement: 'KGS', weight: '0.00' }, { unitOfDimension: 'CM' })).toEqual([undefined, undefined]);
    expect(read({ unitOfMeasurement: 'STN', weight: '1.00' }, { ...size, height: '0.00' })).toEqual([undefined, undefined]);
  });

  it('names the USPS number of a parcel handed to the post office, and nothing that is not one', () => {
    const handed = (alternate: Item[], code = 'LX') => parseUPSApiResponse(apiFixture((item) => {
      item.alternateTrackingNumber = alternate;
      (item.activity as Item[]).push(activity(code, 'Package transferred to post office'));
    }), TRACKING_NUMBER);
    expect(handed([{ type: 'USPS_PIC', number: POSTAL_PIC }])).toMatchObject({ delivery_carrier: 'usps', delivery_tracking_number: POSTAL_PIC });
    expect(handed([{ type: 'USPS_PIC', number: 'PRIVATE-NOT-A-PIC' }]).delivery_tracking_number).toBeUndefined();
    expect(handed([{ number: '1Z999AA10123456793' }]).delivery_carrier).toBeUndefined();
    // Nor on UPS's own round, without a hand-over to the post office, or once UPS upgraded the parcel.
    expect(handed([{ type: 'USPS_PIC', number: POSTAL_PIC }], 'DS').delivery_carrier).toBeUndefined();
    const upgraded = parseUPSApiResponse(apiFixture((item) => {
      item.alternateTrackingNumber = [{ type: 'USPS_PIC', number: POSTAL_PIC }];
      (item.activity as Item[]).push(activity('ZC', 'We have upgraded the package as requested by the receiver.'));
    }), TRACKING_NUMBER);
    expect(upgraded.delivery_tracking_number).toBeUndefined();
  });

  it('reads the recipient, their address and where the parcel was left, and keeps the origin, signature, payments and references out of the result', () => {
    const result = parseUPSApiResponse(API_REPLY, TRACKING_NUMBER);
    expect(result).toMatchObject({ receiver_name: 'PRIVATE RECIPIENT', receiver_address: '10 PRIVATE STREET\nPRIVATE POSTCODE PRIVATE CITY' });
    // The parcel is still on its way, so nobody has taken it.
    expect(result.signed_by).toBeUndefined();
    const serialized = JSON.stringify({ ...result, receiver_name: null, receiver_address: null });
    for (const value of [
      'PRIVATE RECIPIENT', 'PRIVATE DOOR', 'PRIVATE-SIGNATURE-IMAGE', 'PRIVATE-PROOF-OF-DELIVERY', 'PRIVATE SHIPPER',
      '1 PRIVATE ORIGIN STREET', 'PRIVATE ORIGIN CITY', 'PRIVATE ORIGIN POSTCODE', 'PRIVATE ATTENTION NAME',
      'PRIVATE-REFERENCE', 'PRIVATE-PAYMENT-ID', 'receivedBy', 'unitOfMeasurement',
    ]) {
      expect(serialized).not.toContain(value);
    }
    const delivered = parseUPSApiResponse(apiFixture((item) => { item.activity = [activity('FS', 'DELIVERED ', {}, 'D')]; }), TRACKING_NUMBER);
    // The delivery's own location is where the parcel was left.
    expect(delivered).toMatchObject({ current_stage: 'delivered', signed_by: 'PRIVATE RECIPIENT', last_status_text: 'DELIVERED (PRIVATE DOOR)',
      events: [{ description: 'DELIVERED (PRIVATE DOOR)', stage: 'delivered' }] });
  });

  it("names a scan's postcode when the scan gives one", () => {
    const result = parseUPSApiResponse(apiFixture((item) => {
      item.activity = [activity('FS', 'DELIVERED ', { location: { address: { city: 'EXAMPLE CITY', stateProvince: 'NY', postalCode: '00000', countryCode: 'US' } } }, 'D')];
    }), TRACKING_NUMBER);
    expect(result.events?.[0]?.location).toBe('Example City, NY, 00000, United States');
  });

  it('reports a number UPS has no tracking for as not found, and fails closed on other answers', () => {
    expect(() => parseUPSApiResponse(NOT_FOUND, TRACKING_NUMBER)).toThrow(expect.objectContaining({ name: 'NotFoundError' }));
    const warned = structuredClone(NOT_FOUND);
    warned.trackResponse.shipment[0]!.warnings = [{ code: 'TW9999', message: 'Example warning' }];
    expect(() => parseUPSApiResponse(warned, TRACKING_NUMBER)).toThrow(expect.objectContaining({ name: 'SchemaError' }));
    expect(() => parseUPSApiResponse({ response: {} }, TRACKING_NUMBER)).toThrow(expect.objectContaining({ name: 'SchemaError' }));
    expect(() => parseUPSApiResponse(apiFixture((item) => { item.trackingNumber = '1Z999AA10123456793'; }), TRACKING_NUMBER))
      .toThrow('UPS did not return the requested parcel');
    const several = apiFixture();
    const packages = (several.trackResponse as { shipment: { package: Item[] }[] }).shipment[0]!.package;
    packages.push({ ...structuredClone(packages[0]!), trackingNumber: '1Z999AA10123456793', activity: [] });
    expect(parseUPSApiResponse(several, TRACKING_NUMBER).events).toHaveLength(4);
  });
});

describe('UPS API client', () => {
  it('buys a token with the credentials over Basic auth and reads the number with it, once per token', async () => {
    const { calls, fetcher } = fetchSequence(tokenReply(), Response.json(API_REPLY), Response.json(API_REPLY));
    const client = new UPSApiClient(CREDENTIALS, fetcher);
    await client.track(TRACKING_NUMBER, AbortSignal.timeout(5_000), 5_000);
    await client.track(TRACKING_NUMBER, AbortSignal.timeout(5_000), 5_000);
    expect(calls.map((call) => call.url.split('?')[0])).toEqual([TOKEN_URL, TRACK_URL, TRACK_URL]);
    const tokenRequest = calls[0]!.init;
    expect(tokenRequest.method).toBe('POST');
    expect(new Headers(tokenRequest.headers).get('authorization'))
      .toBe(`Basic ${Buffer.from('test-client-id:test-client-secret').toString('base64')}`);
    expect(tokenRequest.body).toBe('grant_type=client_credentials');
    const trackRequest = new Headers(calls[1]!.init.headers);
    expect(trackRequest.get('authorization')).toBe('Bearer test-access-token');
    expect(trackRequest.get('transid')).toMatch(/^[0-9a-f]{32}$/);
    expect(trackRequest.get('transactionsrc')).toBe('universal-parcel-scraper');
    expect(trackRequest.get('transid')).not.toBe(new Headers(calls[2]!.init.headers).get('transid'));
    expect(new URL(calls[1]!.url).searchParams.get('returnSignature')).toBe('false');
    expect(new URL(calls[1]!.url).searchParams.get('returnPOD')).toBe('false');
  });

  it('replaces a token UPS stops accepting once, then remembers credentials it refuses', async () => {
    const { calls, fetcher } = fetchSequence(
      tokenReply('first-token'), new Response('{}', { status: 401 }),
      tokenReply('second-token'), new Response('{}', { status: 401 }),
    );
    const client = new UPSApiClient(CREDENTIALS, fetcher);
    const refused = await failure(client.track(TRACKING_NUMBER, AbortSignal.timeout(5_000), 5_000));
    expect(refused).toMatchObject({ name: 'TransportError', reason: 'credentials_rejected', status: 401 });
    expect(new Headers(calls[3]!.init.headers).get('authorization')).toBe('Bearer second-token');
    // Refused credentials are not offered again for a while.
    await expect(client.track(TRACKING_NUMBER, AbortSignal.timeout(5_000), 5_000)).rejects.toBe(refused);
    expect(calls).toHaveLength(4);
  });

  it('remembers credentials refused for a token, without their secret or a token in any failure', async () => {
    for (const status of [400, 401, 403]) {
      const { calls, fetcher } = fetchSequence(Response.json({ response: { errors: [{ code: '250002', message: 'Invalid Authentication Information.' }] } }, { status }));
      const client = new UPSApiClient(CREDENTIALS, fetcher);
      const error = await failure(client.track(TRACKING_NUMBER, AbortSignal.timeout(5_000), 5_000));
      expect(error).toMatchObject({ name: 'TransportError', reason: 'credentials_rejected' });
      await expect(client.track(TRACKING_NUMBER, AbortSignal.timeout(5_000), 5_000)).rejects.toBe(error);
      expect(calls).toHaveLength(1);
    }
    const offline = fetchSequence(new Error('offline'));
    const error = await failure(new UPSApiClient(CREDENTIALS, offline.fetcher).track(TRACKING_NUMBER, AbortSignal.timeout(5_000), 5_000));
    expect(error).toMatchObject({ name: 'UpstreamNetworkError' });
    expect((error as { request?: unknown }).request).toBeUndefined();
    const throttled = fetchSequence(tokenReply(), new Response('{}', { status: 503 }));
    const outage = await failure(new UPSApiClient(CREDENTIALS, throttled.fetcher).track(TRACKING_NUMBER, AbortSignal.timeout(5_000), 5_000));
    expect(errorText(outage)).not.toMatch(/test-client-secret|test-access-token|dGVzdC1jbGllbnQ/);
  });

  it('reads not found, a refused check digit and a throttle from their HTTP replies', async () => {
    const answer = async (number: string, reply: Response) => failure(
      new UPSApiClient(CREDENTIALS, fetchSequence(tokenReply(), reply).fetcher).track(number, AbortSignal.timeout(5_000), 5_000));
    expect(await answer(TRACKING_NUMBER, Response.json(NOT_FOUND_ERROR, { status: 404 }))).toMatchObject({ name: 'NotFoundError' });
    // A 404 that is not UPS's answer about the number says nothing about the parcel.
    expect(await answer(TRACKING_NUMBER, new Response('<html>Not Found</html>', { status: 404 }))).toMatchObject({ name: 'TransportError', kind: 'transport' });
    expect(await answer(TRACKING_NUMBER, Response.json({ response: { errors: [{ code: '404', message: 'Resource not found' }] } }, { status: 404 })))
      .toMatchObject({ kind: 'transport', message: 'UPS API returned HTTP 404 (404)' });
    const invalid = Response.json({ response: { errors: [{ code: 'TV0001', message: 'Invalid tracking number' }] } }, { status: 400 });
    expect(await answer(BAD_CHECK_DIGIT, invalid.clone())).toMatchObject({ name: 'InvalidInputError', reason: 'wrong_number' });
    expect(await answer(TRACKING_NUMBER, invalid)).toMatchObject({ kind: 'transport', message: 'UPS API returned HTTP 400 (TV0001)' });
    expect(await answer(TRACKING_NUMBER, new Response('{}', { status: 429, headers: { 'Retry-After': '30' } })))
      .toMatchObject({ kind: 'rate_limited', retryAfterMs: 30_000 });
  });

  it('shares one token request between concurrent lookups', async () => {
    const { calls, fetcher } = fetchSequence(tokenReply(), Response.json(API_REPLY), Response.json(API_REPLY));
    const client = new UPSApiClient(CREDENTIALS, fetcher);
    await Promise.all([1, 2].map(() => client.track(TRACKING_NUMBER, AbortSignal.timeout(5_000), 5_000)));
    expect(calls.map((call) => call.url.split('?')[0])).toEqual([TOKEN_URL, TRACK_URL, TRACK_URL]);
  });

  it("ends the token request with the lookup that started it, which another lookup then asks again, with the host's User-Agent", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    let issue!: (reply: Response) => void;
    const fetcher = vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
      calls.push({ url: String(url), init });
      if (!String(url).startsWith(TOKEN_URL)) return Response.json(API_REPLY);
      return await new Promise<Response>((resolve, reject) => {
        issue = resolve;
        init.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      });
    });
    const client = new UPSApiClient(CREDENTIALS, fetcher, 'host-agent/1.0');
    const cancelled = new AbortController();
    const first = client.track(TRACKING_NUMBER, cancelled.signal, 5_000);
    const second = client.track(TRACKING_NUMBER, AbortSignal.timeout(5_000), 5_000);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    cancelled.abort(new Error('caller cancelled'));
    await expect(first).rejects.toThrow();
    expect(calls[0]!.init.signal?.aborted).toBe(true);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    issue(tokenReply());
    await expect(second).resolves.toBeDefined();
    expect(calls.map((call) => call.url.split('?')[0])).toEqual([TOKEN_URL, TOKEN_URL, TRACK_URL]);
    expect(calls.map((call) => new Headers(call.init.headers).get('user-agent'))).toEqual(Array(3).fill('host-agent/1.0'));
  });
});

describe('UPS lookup with the official API', () => {
  const tracker = (fetcher: typeof fetch, recorder: StepRecorder, trawl: TrawlClient | null = new TrawlClient(TRAWL_URL)) =>
    new UPSTracker({ timeoutMs: 5_000, trawl, fetcher, recorder, api: CREDENTIALS });

  it('answers from the API first, without the browser', async () => {
    const { calls, fetcher } = fetchSequence(tokenReply(), Response.json(API_REPLY));
    const { recorder, records } = stepRecorder();
    const result = await tracker(fetcher, recorder).fetch(TRACKING_NUMBER.toLowerCase());
    expect(result).toMatchObject({ status: 'out_for_delivery', tracking_source: 'official-api-response', tracking_url: upsTrackingUrl(TRACKING_NUMBER) });
    expect(calls).toHaveLength(2);
    expect(records).toEqual(['api:ok', 'lookup:api:ok']);
  });

  it('takes the number not found from the API as the answer', async () => {
    const { calls, fetcher } = fetchSequence(tokenReply(), Response.json(NOT_FOUND));
    const { recorder, records } = stepRecorder();
    await expect(tracker(fetcher, recorder).fetch(TRACKING_NUMBER)).rejects.toMatchObject({ name: 'NotFoundError' });
    expect(calls).toHaveLength(2);
    expect(records).toEqual(['api:not_found', 'lookup:api:not_found']);
  });

  it('lets the browser answer after the API refused the credentials, throttled or failed', async () => {
    for (const [replies, outcome] of [
      [[new Response('{}', { status: 401 })], 'transport'],
      [[tokenReply(), new Response('{}', { status: 429 })], 'rate_limited'],
      [[tokenReply(), new Response('{}', { status: 503 })], 'maintenance'],
      [[tokenReply(), Response.json({ trackResponse: {} })], 'schema'],
    ] as const) {
      const { calls, fetcher } = fetchSequence(...replies, trawlReply(PAGE_REPLY));
      const { recorder, records } = stepRecorder();
      const result = await tracker(fetcher, recorder).fetch(TRACKING_NUMBER);
      expect(result).toMatchObject({ tracking_source: 'structured-web-response' });
      expect(calls.at(-1)?.url).toBe(`${TRAWL_URL}/scrape`);
      expect(records).toEqual([`api:${outcome}`, 'trawl:ok', 'lookup:trawl:ok']);
    }
  });

  it('leaves the plain HTTP tier to a deployment without a browser after the API failed', async () => {
    const { calls, fetcher } = fetchSequence(new Response('{}', { status: 403 }), new Response('<html>challenge</html>', { status: 403 }));
    const { recorder, records } = stepRecorder();
    await expect(tracker(fetcher, recorder, null).fetch(TRACKING_NUMBER)).rejects.toMatchObject({ name: 'ChallengeError' });
    expect(calls[1]?.url).toContain('ups.com/track');
    expect(records).toEqual(['api:transport', 'direct:challenge', 'lookup:direct:challenge']);
  });
});
