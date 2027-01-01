import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { IndeterminateError, InvalidInputError, NotFoundError } from '../../core/errors/index.js';
import { resolveResult } from '../../core/result/resolve.js';
import { readLateRegistrations } from '../../core/result/registration.js';
import type { StepRecorder } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { STATUS_HOLD_MS, UPSStatusHeldError, UPSTracker, parseUPSTrackingHtml, parseUPSTrackingResponse, upsTrackingUrl } from './adapter.js';
import { upsWorded } from './language.js';
import statuses from './statuses.json' with { type: 'json' };
import { isUpsReturnStart, UPS_PROGRESS_STATUS, upsActivityStage, upsRecipientAction, upsStatus } from './status.js';

// 1Z999AA10123456784 is a made-up number in UPS's published format; it is the
// same value numbers.json records as synthetic. No real shipment, recipient or
// session cookie appears in this file.
const TRACKING_NUMBER = '1Z999AA10123456784';
// The same number with a check digit that does not match.
const BAD_CHECK_DIGIT = '1Z999AA10123456785';
// A made-up number of a delivery notice, which has no check digit.
const NOTICE = '990000000017';
// A made-up 26-digit USPS package number with a valid check digit.
const POSTAL_PIC = '92612900000000000000123454';
const STATUS_API = 'https://webapis.ups.com/track/api/Track/GetStatus?loc=en_US';
const TRAWL_URL = 'http://trawl.internal:8191';
const OUT_FOR_DELIVERY = JSON.parse(
  readFileSync(new URL('./fixtures/out-for-delivery.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;
const CAPABILITIES = (JSON.parse(
  readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'),
) as { capabilities: string[] }).capabilities;
// The day the fixture's scans happen on, so the year-less scheduled delivery
// date resolves without rolling into the next year.
const TODAY = new Date('2026-08-04T06:00:00Z');
/** UPS's successful reply for a number it has no record of: expired, or not active yet. */
const UNKNOWN_NUMBER = JSON.stringify({
  statusCode: '200', statusText: 'Successful',
  trackDetails: [{
    errorCode: '504', errorText: 'Tracking number not found in database',
    requestedTrackingNumber: TRACKING_NUMBER, trackingNumber: TRACKING_NUMBER,
  }],
});
/** A successful reply whose parcel carries one of the error codes UPS's page reads as an outage. */
function outage(errorCode: string, trackingNumber?: string): string {
  return JSON.stringify({
    statusCode: '200', statusText: 'Successful',
    trackDetails: [{ errorCode, errorText: 'Example outage text', ...(trackingNumber ? { trackingNumber } : {}) }],
  });
}
const RENDERED_PAGE = `
  <html><head><meta name="stapp-tracknum" content="${TRACKING_NUMBER}"></head>
  <body>
    <span id="stApp_nameKey">Delivered <span>check_circle</span></span>
    <p id="stApp_deliveredToAddress">ZUERICH CH</p>
  </body></html>
`;

function fixture(): Record<string, unknown> {
  return structuredClone(OUT_FOR_DELIVERY);
}

/** A synthetic page that establishes the direct session's test cookie. */
function directPage(url: string): Response {
  const page = new Response(RENDERED_PAGE, { headers: { 'Set-Cookie': 'X-XSRF-TOKEN-ST=token; Domain=ups.com; Path=/' } });
  Object.defineProperty(page, 'url', { value: url });
  return page;
}

/** One synthetic scan; `utc` is the UTC pair UPS sends as `gmtDate` / `gmtTime`. */
function scan(actCode: string, activityScan: string, utc: string | null, location = 'EXAMPLE CITY, DE'): Record<string, unknown> {
  return {
    actCode, activityScan, location,
    ...(utc ? { gmtDate: utc.slice(0, 8), gmtTime: utc.slice(9), gmtOffset: '+02:00' } : {}),
  };
}

/** The fixture's parcel with other scans and package fields. */
function withScans(activities: Record<string, unknown>[], detail: Record<string, unknown> = {}): Record<string, unknown> {
  const payload = fixture();
  const [first] = payload.trackDetails as Record<string, unknown>[];
  Object.assign(first!, { scheduledDeliveryDateDetail: null, shipmentProgressActivities: activities }, detail);
  return payload;
}

const ACCESS_POINT = {
  locationType: 'Retail store',
  location: {
    companyName: 'EXAMPLE KIOSK',
    attentionName: 'PRIVATE ATTENTION NAME',
    streetAddress1: 'EXAMPLESTR. 1',
    streetAddress2: '',
    streetAddress3: '',
    city: 'EXAMPLE CITY',
    state: '',
    province: '',
    zipCode: '00000',
    country: 'DE',
  },
  dailyHoursOfOperations: { Monday: 'PRIVATE HOURS' },
  geoLatitude: '1.2345',
  geoLongitude: '2.3456',
};
const KIOSK = 'EXAMPLE KIOSK\nEXAMPLESTR. 1\n00000 EXAMPLE CITY';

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

afterEach(() => vi.restoreAllMocks());

describe('UPS status vocabulary', () => {
  it('maps every activity code statuses.json records, and nothing else', () => {
    const codes = statuses.entries.flatMap((entry) => 'code' in entry && /^[0-9A-Z]{2}$/.test(entry.code ?? '')
      ? [{ code: entry.code!, stage: entry.stage, wording: 'wording' in entry ? entry.wording ?? '' : '' }] : []);
    expect(codes.length).toBeGreaterThan(30);
    for (const { code, stage, wording } of codes) expect(upsActivityStage(code, wording), code).toBe(stage);
    for (const code of ['', 'XX', 'constructor', 'toString', '__proto__']) expect(upsActivityStage(code)).toBeUndefined();
    // An access point closed when UPS came to leave the parcel there.
    expect(statusMapAnswer({ carrier: 'ups', providerCode: '3J', description: 'UPS Access Point™ location closed and package not delivered. Another attempt will be made to UPS Access Point™ location.' }))
      .toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    // The transfer to the export processing site, and the notice that the package is on its way after it.
    expect(statusMapAnswer({ carrier: 'ups', providerCode: 'JY', description: 'Transferred to Export Process Site' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'ups', providerCode: '4F', description: 'Your package is in transit.' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it("reads UPS's published exception codes by their meaning, not by the words alone", () => {
    const published: [string, string, string][] = [
      // Taken back from the access point to be delivered: none yet.
      ['6I', 'Pkg will be retrieved from UPS Access Point and re-delivered to original address', 'in_transit'],
      ['25', 'Merchandise missing, balance delivered. UPS will notify sender with details', 'exception'],
      ['5E', 'Package delivered to UPS Access Point; awaiting customer pickup.', 'ready_for_pickup'],
      // Announced returns: the sender does not have the parcel yet.
      ['KP', 'Returned to the sender, the package was not picked up as arranged', 'exception'],
      ['YK', 'Package returned to sender by local post office, undeliverable as addressed', 'exception'],
      ['HQ', 'Notice left', 'failed_attempt'],
      ['FE', 'The receiver disputes or refuses to pay duty or taxes for the package.', 'exception'],
      ['AA', "The suite number is incorrect. This may delay delivery. We're attempting to update the address.", 'exception'],
      ['AA', "We've corrected the suite number, and the package is on its way to the updated address.", 'in_transit'],
      ['XW', "The customer's unique customs number is required before shipment is released", 'customs'],
      ['XW', 'A hold on your package has been resolved.', 'in_transit'],
      // A code UPS's scans reuse for an arrival.
      ['AR', 'The receiver stated the order was too expensive and refused this delivery', 'exception'],
      ['AR', 'Arrived at Facility', 'in_transit'],
    ];
    expect(published.map(([code, words]) => [code, words, upsActivityStage(code, words)])).toEqual(published);
    expect(upsRecipientAction('XW', "The customer's unique customs number is required")).toBe('tax_id');
    expect(statusMapAnswer({ carrier: 'ups', providerCode: 'K5', description: 'The freight charges have been refunded' })).toMatchObject({ kind: 'intentional_gap' });
  });

  it('maps the progress token, the prose, and nothing else', () => {
    expect(UPS_PROGRESS_STATUS.outfordelivery).toBe('out_for_delivery');
    expect(UPS_PROGRESS_STATUS.manifestupload).toBe('pending');
    expect(upsStatus('Returned to Sender')).toBe('exception');
    expect(upsStatus('Your package was left at the front door')).toBe('delivered');
    // A delivery still to come is none.
    expect(upsStatus('Your package will be delivered one business day later than expected.', true)).toBe('in_transit');
    expect(upsStatus('Label Created')).toBe('pending');
    // Unrecognized wording only means "moving" once the shipment has scans.
    expect(upsStatus('Wording UPS has not used before')).toBe('unknown');
    expect(upsStatus('Wording UPS has not used before', true)).toBe('in_transit');
  });
});

describe('UPS structured response', () => {
  it('accepts scalar success codes and rejects structured codes', () => {
    expect(parseUPSTrackingResponse({ ...fixture(), statusCode: 200 }, TRACKING_NUMBER, TODAY).status).toBe('out_for_delivery');
    for (const statusCode of [[200], { value: 200 }]) {
      expect(() => parseUPSTrackingResponse({ ...fixture(), statusCode }, TRACKING_NUMBER, TODAY)).toThrow(IndeterminateError);
    }
  });

  it('gives the scheduled day the year UPS leaves out, this year\'s for a parcel that is late', () => {
    const read = (month: string, dayNum: string, today: string) => {
      const payload = fixture();
      (payload.trackDetails as Record<string, unknown>[])[0]!.scheduledDeliveryDateDetail = { monthCMSKey: `cms.stapp.${month}`, dayNum };
      return parseUPSTrackingResponse(payload, TRACKING_NUMBER, new Date(today)).expected_delivery;
    };
    expect(read('jan', '4', '2026-12-30T12:00:00Z')).toBe('2027-01-04');
    expect(read('dec', '30', '2026-12-31T12:00:00Z')).toBe('2026-12-30');
    expect(read('dec', '30', '2027-01-02T12:00:00Z')).toBe('2026-12-30');
    expect(read('dec', '15', '2026-12-24T12:00:00Z')).toBe('2026-12-15');
    expect(read('feb', '30', '2026-12-24T12:00:00Z')).toBeNull();
  });

  it('projects the scan history, each scan on its place\'s clock to the second', () => {
    const result = parseUPSTrackingResponse(fixture(), TRACKING_NUMBER, TODAY);
    expect(result).toMatchObject({
      status: 'out_for_delivery',
      current_stage: 'out_for_delivery',
      current_stage_source: 'carrier_map',
      last_status_text: 'Out For Delivery Today',
      last_update: '2026-08-04T09:12:04+02:00',
      expected_delivery: '2026-08-04',
      destination_country: 'CH',
    });
    const mapped = { stage_source: 'carrier_map' };
    expect(result.events).toEqual([
      {
        time: '2026-08-04T09:12:04+02:00', location: 'Zuerich, Switzerland', description: 'Out For Delivery Today',
        provider_code: 'OT', stage: 'out_for_delivery', ...mapped,
      },
      {
        time: '2026-08-04T05:03:51+02:00', location: 'Zuerich, Switzerland', description: 'Arrived at Facility',
        provider_code: 'AR', stage: 'in_transit', ...mapped,
      },
      {
        time: '2026-08-03T23:41:10+02:00',
        location: 'Koeln, Germany',
        description: 'Departed from Facility — Your package is on the way',
        provider_code: 'DP', stage: 'in_transit', ...mapped,
      },
    ]);
  });

  it('keeps a scan in UTC unless its local reading agrees with the stated offset', () => {
    const clocked = (date: string, time: string, gmtTime: string, gmtOffset: string) => ({
      actCode: 'AR', activityScan: 'Arrived at Facility', location: 'EXAMPLE CITY, US',
      date, time, gmtDate: '20260804', gmtTime, gmtOffset,
    });
    const times = parseUPSTrackingResponse(withScans([
      clocked('08/03/2026', '11:05 P.M.', '04:05:09', '-05:00'),
      // The local reading is another minute than the UTC pair on the offset.
      clocked('08/04/2026', '9:00 A.M.', '04:05:09', '+02:00'),
      clocked('08/04/2026', '4:05 A.M.', '04:05:09', '+00:00'),
      clocked('08/04/2026', '9:35 A.M.', '04:05:09', '+05:30'),
    ]), TRACKING_NUMBER, TODAY).events?.map((event) => event.time);
    // UTC is written Z, and a zero offset the local reading agrees with +00:00, the place's own clock.
    expect(times).toEqual(['2026-08-03T23:05:09-05:00', '2026-08-04T04:05:09Z', '2026-08-04T04:05:09+00:00',
      '2026-08-04T09:35:09+05:30']);
    // The instant is the UTC pair's, so a scan stored in UTC is the same scan.
    expect(new Set(times!.map((time) => Date.parse(time!)))).toEqual(new Set([Date.parse('2026-08-04T04:05:09Z')]));
  });

  it("dates a scan on its place's clock when UPS states the offset the place keeps in the other season", () => {
    const delivered = (location: string, date: string, time: string, gmtDate: string, gmtTime: string, gmtOffset: string) => ({
      actCode: 'KB', activityScan: 'DELIVERED', location, date, time, gmtDate, gmtTime, gmtOffset,
    });
    const events = parseUPSTrackingResponse(withScans([
      // France keeps +01:00 after the clocks go back, and the United Kingdom +00:00.
      delivered('DIJON, FR', '10/27/2026', '5:39 P.M.', '20261027', '15:39:50', '+02:00'),
      delivered('EXAMPLE CITY, GB', '10/27/2026', '5:39 P.M.', '20261027', '16:39:50', '+01:00'),
      // The United Kingdom keeps +01:00 after the clocks go forward.
      delivered('EXAMPLE CITY, GB', '03/30/2026', '5:39 P.M.', '20260330', '17:39:50', '+00:00'),
      // Offsets the place keeps then.
      delivered('DIJON, FR', '08/04/2026', '5:39 P.M.', '20260804', '15:39:50', '+02:00'),
      delivered('DIJON, FR', '10/27/2026', '5:39 P.M.', '20261027', '16:39:50', '+01:00'),
      // The Canary Islands keep Madrid's winter offset in summer, so Spain's clock is not deduced.
      delivered('LAS PALMAS, ES', '08/04/2026', '5:39 P.M.', '20260804', '16:39:50', '+01:00'),
      // A country spanning several zones names none.
      delivered('EXAMPLE CITY, US', '10/27/2026', '5:39 P.M.', '20261027', '22:39:50', '-05:00'),
    ]), TRACKING_NUMBER, new Date('2026-10-28T00:00:00Z')).events;
    expect(events?.map(({ time, local_time, time_zone, time_zone_basis }) => ({ time, local_time, time_zone, time_zone_basis }))).toEqual([
      { time: '2026-10-27T17:39:50+01:00', local_time: '2026-10-27T17:39:50', time_zone: 'Europe/Paris', time_zone_basis: 'place' },
      { time: '2026-10-27T17:39:50+00:00', local_time: '2026-10-27T17:39:50', time_zone: 'Europe/London', time_zone_basis: 'place' },
      { time: '2026-03-30T17:39:50+01:00', local_time: '2026-03-30T17:39:50', time_zone: 'Europe/London', time_zone_basis: 'place' },
      { time: '2026-08-04T17:39:50+02:00', local_time: undefined, time_zone: undefined, time_zone_basis: undefined },
      { time: '2026-10-27T17:39:50+01:00', local_time: undefined, time_zone: undefined, time_zone_basis: undefined },
      { time: '2026-08-04T17:39:50+01:00', local_time: undefined, time_zone: undefined, time_zone_basis: undefined },
      { time: '2026-10-27T17:39:50-05:00', local_time: undefined, time_zone: undefined, time_zone_basis: undefined },
    ]);
  });

  it('dates such a scan on the clock of a state or province that keeps one zone', () => {
    const delivered = (location: string, gmtTime: string, gmtOffset: string) => ({
      actCode: 'KB', activityScan: 'DELIVERED', location, date: '11/04/2026', time: '12:54 P.M.', gmtDate: '20261104', gmtTime, gmtOffset,
    });
    const events = parseUPSTrackingResponse(withScans([
      // California keeps -08:00 after the clocks go back.
      delivered('EXAMPLE CITY, CA, US', '19:54:27', '-07:00'),
      delivered('EXAMPLE CITY, CA, US', '20:54:27', '-08:00'),
      // Part of Texas keeps Mountain time, so its clock is not deduced; nor is one without a state.
      delivered('EXAMPLE CITY, TX, US', '17:54:27', '-05:00'),
      delivered('EXAMPLE CITY, US', '19:54:27', '-07:00'),
    ]), TRACKING_NUMBER, new Date('2026-11-05T00:00:00Z')).events;
    expect(events?.map(({ time, local_time, time_zone, time_zone_basis }) => ({ time, local_time, time_zone, time_zone_basis }))).toEqual([
      { time: '2026-11-04T12:54:27-08:00', local_time: '2026-11-04T12:54:27', time_zone: 'America/Los_Angeles', time_zone_basis: 'place' },
      { time: '2026-11-04T12:54:27-08:00', local_time: undefined, time_zone: undefined, time_zone_basis: undefined },
      { time: '2026-11-04T12:54:27-05:00', local_time: undefined, time_zone: undefined, time_zone_basis: undefined },
      { time: '2026-11-04T12:54:27-07:00', local_time: undefined, time_zone: undefined, time_zone_basis: undefined },
    ]);
  });

  it('keeps the day alone of a delivery UPS stamps under F4 at the whole hour that ends the delivery day', () => {
    const f4 = (date: string, time: string, gmtDate: string, gmtTime: string) => ({
      actCode: 'F4', activityScan: 'DELIVERED', location: 'SAMPLE CITY, KY, US', date, time, gmtDate, gmtTime, gmtOffset: '-05:00',
    });
    const transit = { actCode: 'SX', activityScan: "Your package is in transit. We're updating plans to schedule your delivery.",
      location: 'SAMPLE CITY, KY, US', date: '12/15/2026', time: '9:00 A.M.', gmtDate: '20261215', gmtTime: '14:00:00', gmtOffset: '-05:00' };
    // UPS lists the delivery hours before 7 P.M.
    const delivered = parseUPSTrackingResponse(withScans([f4('12/15/2026', '7:00 P.M.', '20261216', '00:00:00'), transit],
      { progressBarType: 'Delivered' }), TRACKING_NUMBER, new Date('2026-12-15T19:30:00Z'));
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'DELIVERED' });
    expect(delivered.delivered_at).toBeUndefined();
    expect(delivered.events?.map(({ time, local_time, stage }) => ({ time, local_time, stage }))).toEqual([
      { time: undefined, local_time: '2026-12-15', stage: 'delivered' },
      { time: '2026-12-15T09:00:00-05:00', local_time: undefined, stage: 'in_transit' },
    ]);
    // At another time the scan keeps it, and so does a delivery under another code at a whole hour.
    const timed = parseUPSTrackingResponse(withScans([f4('12/15/2026', '2:59 P.M.', '20261215', '19:59:00'), transit]), TRACKING_NUMBER, TODAY);
    expect(timed).toMatchObject({ delivered_at: '2026-12-15T14:59:00-05:00', events: [{ time: '2026-12-15T14:59:00-05:00' }, {}] });
    const driver = parseUPSTrackingResponse(withScans([{ ...f4('12/15/2026', '7:00 P.M.', '20261216', '00:00:00'), actCode: 'FS' }, transit]),
      TRACKING_NUMBER, TODAY);
    expect(driver).toMatchObject({ delivered_at: '2026-12-15T19:00:00-05:00' });
  });

  it('lets the newest scan code outrank the progress token', () => {
    // A Ground Saver delay: UPS's token reads Exception, the parcel is moving.
    const delayed = parseUPSTrackingResponse(withScans([
      scan('ZW', 'Package moving to local post office', '20260806 15:50:00'),
      scan('Q5', 'We&#39;re sorry this package may experience a temporary delay.', '20260805 19:22:00'),
      scan('MP', 'Shipper created a label, UPS has not received the package yet. ', null, 'United States'),
    ], { progressBarType: 'Exception', packageStatus: 'Update' }), TRACKING_NUMBER, TODAY);
    expect(delayed).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', expected_delivery: null });
    expect(delayed.events?.map((event) => [event.provider_code, event.stage])).toEqual([
      ['ZW', 'in_transit'], ['Q5', 'in_transit'], ['MP', 'registered'],
    ]);
    expect(delayed.events?.[1]?.description).toBe("We're sorry this package may experience a temporary delay.");
    expect(delayed.delivered_at).toBeUndefined();

    // A failed attempt is not a delivery, whatever the token says.
    expect(parseUPSTrackingResponse(withScans([
      scan('G3', 'We tried to deliver to the business, but it was closed.', '20260903 16:21:12'),
      scan('OT', 'Out For Delivery Today', '20260903 07:26:42'),
    ], { progressBarType: 'OutForDelivery' }), TRACKING_NUMBER, TODAY))
      .toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    // The final attempt failed too; a hold, an access point or a return comes as its own scan.
    expect(parseUPSTrackingResponse(withScans([
      scan('49', 'The receiver was not available at the time of the final delivery attempt.', '20260905 15:02:10'),
      scan('OT', 'Out For Delivery Today', '20260905 07:31:02'),
      scan('48', 'The receiver was not available for delivery. We&#39;ll make a second attempt the next business day.', '20260904 14:40:51'),
    ], { progressBarType: 'Exception' }), TRACKING_NUMBER, TODAY))
      .toMatchObject({ status: 'exception', current_stage: 'failed_attempt', current_stage_source: 'carrier_map' });

    // A wrong receiver or company name holds the delivery until UPS has the right one.
    expect(parseUPSTrackingResponse(withScans([
      scan('AD', 'The company or receiver name is incorrect. This will delay delivery. We&#39;re attempting to update this information.', '20260905 14:25:10'),
      scan('OT', 'Out For Delivery Today', '20260905 06:53:02'),
    ], { progressBarType: 'Exception' }), TRACKING_NUMBER, TODAY))
      .toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map' });

    // UPS searching for a package after its delivered scan puts the delivery in doubt.
    expect(parseUPSTrackingResponse(withScans([
      scan('UP', 'We&#39;ve begun an investigation to locate the package.', '20260906 18:43:00'),
      scan('KB', 'DELIVERED', '20260905 11:07:00'),
    ], { progressBarType: 'Delivered' }), TRACKING_NUMBER, TODAY))
      .toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map' });

    // A damage reported after the delivery or the return leaves the parcel delivered or returned, as it leaves a failed attempt.
    for (const [end, words, stage] of [['KB', 'DELIVERED', 'delivered'], ['UA', 'Package was returned to the sender', 'returned'],
      ['48', 'The receiver was not available for delivery. We&#39;ll make a second attempt the next business day.', 'failed_attempt']] as const) {
      const damaged = parseUPSTrackingResponse(withScans([
        scan('HE', 'Your package was reported as damaged and has been left with the receiver.', '20260917 13:50:00'),
        scan(end, words, '20260905 11:07:00'),
      ], { progressBarType: 'Exception' }), TRACKING_NUMBER, TODAY);
      expect(damaged).toMatchObject({ current_stage: stage, events: [{ provider_code: 'HE', stage, stage_source: 'none' }, { stage }] });
    }
    expect(upsActivityStage('HE', 'Your package was reported as damaged and has been left with the receiver.')).toBe('exception');

    // The label UPS makes for a parcel's way back, whose goods nobody described: every scan after it is the return's.
    expect(parseUPSTrackingResponse(withScans([
      scan('OT', 'Out For Delivery Today', '20260908 09:49:00'),
      scan('OR', 'Arrived at Facility', '20260907 01:20:00'),
      scan('TI', 'The package will be returned to the sender.', '20260906 09:05:00'),
      scan('BA', 'The description of goods on the invoice is inadequate. Awaiting information from the sender or receiver.', '20260904 11:03:00'),
    ], { progressBarType: 'Exception' }), TRACKING_NUMBER, TODAY))
      .toMatchObject({ current_stage: 'exception', events: [{ stage: 'exception', provider_leg: 'return' }, { stage: 'exception', provider_leg: 'return' },
        { stage: 'exception', provider_code: 'TI' }, { stage: 'customs', provider_code: 'BA' }] });

    // The return the receiver asked for, after the round out for delivery: the parcel goes back to the sender.
    expect(parseUPSTrackingResponse(withScans([
      scan('UA', 'Package was returned to the sender', '20260907 15:20:00'),
      scan('OF', 'Out For Delivery', '20260907 11:02:00'),
      scan('ZC', 'As requested, the UPS My Choice&#174; delivery change was completed. / The package will be returned to the sender.', '20260906 14:31:00'),
    ], { progressBarType: 'OutForDelivery' }), TRACKING_NUMBER, TODAY))
      .toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map',
        events: [{ stage: 'returned', provider_leg: 'return' }, { stage: 'exception', provider_leg: 'return' }, { stage: 'exception', provider_code: 'ZC' }] });
    // The final attempt that sends the parcel back starts the return; the rounds and the delivery after it are the return's.
    const back = parseUPSTrackingResponse(withScans([
      scan('KB', 'DELIVERED', '20260912 12:00:00'),
      scan('OT', 'Out For Delivery Today', '20260912 08:00:00'),
      scan('DP', 'Departed from Facility', '20260909 10:06:00'),
      scan('OT', 'Out For Delivery Today', '20260908 14:05:52'),
      scan('49', 'We were unable to deliver the package on our final attempt. We are returning this package to the sender.', '20260908 08:28:00'),
      scan('49', 'The receiver was not available at the time of the final delivery attempt.', '20260905 15:02:10'),
    ], { progressBarType: 'Delivered' }), TRACKING_NUMBER, TODAY);
    expect(back).toMatchObject({ current_stage: 'returned' });
    expect(back.events?.map((event) => [event.stage, event.provider_leg])).toEqual([
      ['returned', 'return'], ['exception', 'return'], ['exception', 'return'], ['exception', 'return'], ['exception', undefined], ['failed_attempt', undefined]]);
    // A clearance that waited for the receiver's documents, then the return UPS says is under way.
    const uncleared = parseUPSTrackingResponse(withScans([
      scan('UF', 'UPS is in the process of returning this package to the sender. / The package will be returned to the sender.', '20260909 20:45:00'),
      scan('DL', 'The package will be returned to the sender.', '20260908 20:12:00'),
      scan('UF', 'UPS is in the process of returning this package to the sender.', '20260907 15:34:00'),
      scan('R4', 'A Government Agency requires additional information or documents. Awaiting information from the customer.', '20260906 15:34:00'),
      scan('SN', 'Documentation for personal belongings is required from the receiver. Once received, UPS will submit for clearance.', '20260905 15:09:00'),
    ], { progressBarType: 'Exception' }), TRACKING_NUMBER, TODAY);
    expect(uncleared).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map' });
    expect(uncleared.events?.map((event) => [event.provider_code, event.stage, event.provider_leg ?? null, event.recipient_action ?? null])).toEqual([
      ['UF', 'exception', 'return', null], ['DL', 'exception', 'return', null], ['UF', 'exception', null, null],
      ['R4', 'customs', null, 'documents'], ['SN', 'customs', null, 'documents']]);
    // The sender's request to have the parcel back, and its hold, after the round out for delivery: a return set up,
    // which UPS starts five hours later under JA.
    expect(parseUPSTrackingResponse(withScans([
      scan('JA', 'We&#39;re returning this package to the sender.', '20260907 16:53:00'),
      scan('T3', 'The sender requested that we hold this package.', '20260907 11:44:00'),
      scan('78', 'We&#39;ve received a request from the sender to return the package.', '20260907 11:44:00'),
      scan('OT', 'Out For Delivery Today', '20260907 07:37:00'),
    ], { progressBarType: 'OutForDelivery' }), TRACKING_NUMBER, TODAY))
      .toMatchObject({ current_stage: 'exception', current_stage_source: 'carrier_map',
        events: [{ stage: 'exception', provider_code: 'JA', provider_leg: 'return' }, { stage: 'exception', provider_code: 'T3', provider_leg: 'return' },
          { stage: 'exception', provider_code: '78' }, { stage: 'out_for_delivery' }] });
    expect(isUpsReturnStart('78', "We've received a request from the sender to return the package.")).toBe(true);
    expect(isUpsReturnStart('JA', "We're returning this package to the sender.")).toBe(true);
    // The same request code for another change keeps the parcel going.
    expect(statusMapAnswer({ carrier: 'ups', providerCode: 'ZC', description: 'As requested, the UPS My Choice® delivery change was completed. / The package will be returned to the sender.' }))
      .toEqual({ kind: 'mapped', stage: 'exception' });
    expect(upsActivityStage('ZC', 'The package will be delivered to the UPS Access Point™ location requested by the receiver.')).toBe('in_transit');

    // A code the map does not know leaves the stage to the shared classifier.
    const unmapped = parseUPSTrackingResponse(withScans([
      scan('X9', 'Wording UPS has not used before', '20260806 15:50:00'),
      scan('AR', 'Arrived at Facility', '20260806 10:00:00'),
    ], { progressBarType: 'InTransit' }), TRACKING_NUMBER, TODAY);
    expect(unmapped).toMatchObject({ status: 'in_transit' });
    expect(unmapped.current_stage).toBeUndefined();
    expect(unmapped.events?.[0]).toEqual({
      time: '2026-08-06T15:50:00Z', location: 'Example City, Germany',
      description: 'Wording UPS has not used before', provider_code: 'X9',
    });
  });

  it('reads the label a UPS retail location or UPS prints for a dropped-off parcel as its acceptance, and an incomplete address as an exception', () => {
    const labelled = parseUPSTrackingResponse(withScans([
      scan('PU', 'Pickup Scan', '20261111 14:46:00'),
      scan('9K', 'A UPS retail location printed and applied the shipping label.', '20261110 10:00:02'),
      scan('ZO', 'The UPS Access Point™ location has prepared the package for return to UPS or pickup by UPS.', '20261110 10:00:01'),
      scan('XD', 'Drop-Off', '20261110 10:00:00'),
      scan('MP', 'Shipper created a label, UPS has not received the package yet. ', '20261110 08:00:00', 'United States'),
    ], { progressBarType: 'InTransit' }), TRACKING_NUMBER, TODAY);
    expect(labelled.events?.map((event) => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['PU', 'accepted', 'carrier_map'], ['9K', 'accepted', 'carrier_map'], ['ZO', 'accepted', 'carrier_map'],
      ['XD', 'accepted', 'carrier_map'], ['MP', 'registered', 'carrier_map']]);
    expect(statusMapAnswer({ carrier: 'ups', providerCode: '9D', description: 'ups printed and applied the shipping label.' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'ups', providerCode: 'H5',
      description: 'incomplete address information may delay delivery. we are attempting to update this information.' }))
      .toEqual({ kind: 'mapped', stage: 'exception' });
  });

  it("reads a UPS Mobile shipment's record after the drop-off as a notice, and a refusal of a product not ordered as KR's refusal", () => {
    const dropped = parseUPSTrackingResponse(withScans([
      scan('ZO', 'The UPS Access Point™ location has prepared the package for return to UPS or pickup by UPS.', '20261110 10:00:01'),
      scan('9C', 'A UPS Mobile shipment was created and is linked to this tracking number.', '20261110 10:00:01'),
      scan('XD', 'Drop-Off', '20261110 10:00:00'),
      scan('MP', 'Shipper created a label, UPS has not received the package yet. ', '20261110 08:00:00', 'United States'),
    ], { progressBarType: 'InTransit' }), TRACKING_NUMBER, TODAY);
    expect(dropped.events?.map((event) => [event.provider_code, event.stage, event.stage_source]))
      .toEqual([['ZO', 'accepted', 'carrier_map'], ['9C', 'accepted', 'none'], ['XD', 'accepted', 'carrier_map'], ['MP', 'registered', 'carrier_map']]);
    expect(statusMapAnswer({ carrier: 'ups', providerCode: '9C', description: 'a ups mobile shipment was created and is linked to this tracking number.' }))
      .toMatchObject({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
    for (const description of ['The receiver states the product was not ordered and has refused the delivery.',
      'The package was refused and will be returned to the sender.']) {
      expect(statusMapAnswer({ carrier: 'ups', providerCode: 'KS', description }), description).toEqual({ kind: 'mapped', stage: 'exception' });
    }
    const refused = parseUPSTrackingResponse(withScans([
      scan('KS', 'The package was refused and will be returned to the sender.', '20261110 17:00:00'),
      scan('KS', 'The receiver states the product was not ordered and has refused the delivery.', '20261110 15:00:00'),
      scan('OT', 'Out For Delivery Today', '20261110 08:00:00'),
    ], { progressBarType: 'Exception' }), TRACKING_NUMBER, TODAY);
    expect(refused).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map' });
  });

  it("reads the receiver's delivery instructions as a notice, so the newest other scan decides", () => {
    // Seen weeks after the label, while UPS had only the label: the progress token still read in transit.
    const instructed = parseUPSTrackingResponse(withScans([
      scan('L0', 'Delivery instructions have been provided by the receiver.', '20260930 23:14:02'),
      scan('MP', 'Shipper created a label, UPS has not received the package yet. ', '20260909 10:33:09', 'United States'),
    ], { progressBarType: 'InTransit' }), TRACKING_NUMBER, TODAY);
    expect(instructed).toMatchObject({ status: 'pending', current_stage: 'registered',
      last_status_text: 'Shipper created a label, UPS has not received the package yet.', last_update: instructed.events?.[0]?.time });
    // The notice keeps the label's stage, so the app does not read it as news that the parcel moves.
    expect(instructed.events?.map((event) => [event.provider_code, event.stage, event.stage_source]))
      .toEqual([['L0', 'registered', 'none'], ['MP', 'registered', 'carrier_map']]);
    expect(statusMapAnswer({ carrier: 'ups', providerCode: 'L0', description: 'delivery instructions have been provided by the receiver.' }))
      .toMatchObject({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
    // A request while UPS has only the label keeps the label's stage, so the origin scan after it is no step back.
    const upgraded = (scans: Record<string, unknown>[]) => parseUPSTrackingResponse(withScans(scans, { progressBarType: 'InTransit' }), TRACKING_NUMBER, TODAY);
    const request = scan('ZA', 'We have upgraded the package as requested.', '20261114 16:31:58');
    const label = scan('MP', 'Shipper created a label, UPS has not received the package yet. ', '20261114 15:53:44', 'United States');
    expect(upgraded([request, label])).toMatchObject({ status: 'pending', current_stage: 'registered' });
    expect(upgraded([request, label]).events?.[0]).toMatchObject({ provider_code: 'ZA', stage: 'registered', stage_source: 'carrier_map' });
    expect(upgraded([scan('OR', 'Arrived at Facility', '20261116 12:56:52'), request, label]).events?.map((event) => event.stage))
      .toEqual(['accepted', 'registered', 'registered']);
    // So does the notice that the package is on its way, a minute after the label and days before the first scan.
    const onTheWay = scan('DA', 'Your package is on the way.', '20261114 15:54:44');
    expect(upgraded([onTheWay, label])).toMatchObject({ status: 'pending', current_stage: 'registered' });
    expect(upgraded([scan('OR', 'Arrived at Facility', '20261116 12:56:52'), onTheWay, label]).events?.map((event) => event.stage))
      .toEqual(['accepted', 'registered', 'registered']);
    expect(upgraded([onTheWay, scan('AR', 'Arrived at Facility', '20261114 10:00:00')]).events?.[0]).toMatchObject({ stage: 'in_transit' });
    // The label UPS writes hours after the pickup is the label told late: a notice on the pickup, so the origin scan
    // after it is no step back.
    const late = upgraded([scan('OR', 'Arrived at Facility', '20261114 21:00:00'),
      scan('MP', 'Shipper created a label, UPS has not received the package yet. ', '20261114 17:30:00', 'United States'),
      scan('PU', 'Pickup Scan', '20261114 14:00:00')]);
    expect(late.events?.map((event) => [event.provider_code, event.stage, event.stage_source]))
      .toEqual([['OR', 'accepted', 'carrier_map'], ['MP', 'accepted', 'none'], ['PU', 'accepted', 'carrier_map']]);
    expect(readLateRegistrations(late).events?.[1]).toMatchObject({ stage: 'accepted', stage_source: 'none' });
    // Its words no longer say that UPS has not received the parcel, in any language it is read in.
    expect(late.events?.[1]?.description).toBe('Shipper created a label.');
    expect(upsWorded(late, 'de').events?.[1]?.description).toBe('Versender hat einen Aufkleber erstellt.');
    expect(upgraded([request, label]).events?.[1]?.description).toBe('Shipper created a label, UPS has not received the package yet.');
    expect(upgraded([scan('MP', 'Shipper created a label, UPS has not received the package yet. ', '20261114 17:30:00', 'United States'),
      scan('PU', 'Pickup Scan', '20261114 14:00:00')])).toMatchObject({ current_stage: 'accepted', last_status_text: 'Pickup Scan' });
    expect(upgraded([scan('PT', 'RFID Confirmed Pickup', '20261114 18:00:00'), label]).events?.[0])
      .toMatchObject({ provider_code: 'PT', stage: 'accepted', stage_source: 'carrier_map' });
    // Once UPS has the parcel, the request keeps it in transit.
    expect(upgraded([request, scan('AR', 'Arrived at Facility', '20261114 10:00:00')]).events?.[0])
      .toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
    // A government agency's hold and release share VK: the map leaves each wording to the shared rules.
    for (const description of ["Your package is pending release from a Government Agency. We'll notify the receiver or sender if information is needed.",
      'Your package has been released by a government agency.']) {
      expect(statusMapAnswer({ carrier: 'ups', providerCode: 'VK', description })).toMatchObject({ kind: 'intentional_gap' });
      expect(parseUPSTrackingResponse(withScans([scan('VK', description, '20260905 10:55:00'), scan('EP', 'Export Scan', '20260905 06:47:00')],
        { progressBarType: 'InTransit' }), TRACKING_NUMBER, TODAY).events?.[0], description).not.toHaveProperty('stage');
    }
    // XZ and X9 carry several customs steps, so their wording decides: a release, or a clearance after the booked
    // transport left, moves the parcel on; the customer's request to be contacted first holds it until the hold is
    // resolved; other notes stay open.
    for (const [code, description, stage] of [
      ['XZ', 'Your package has been released by a government agency.', 'in_transit'],
      ['XZ', 'Your package was cleared after the scheduled transport departure. We will reschedule for the next available departure.', 'in_transit'],
      ['X9', 'The customer requested UPS contact them before submitting to Customs. Once contact is made, processing will continue.', 'customs'],
      // That hold resolved once UPS reached the customer: the parcel goes on.
      ['X9', 'A hold on your package has been resolved.', 'in_transit'],
      // A parcel at import whose shipment data did not come ahead of it, held there until UPS has it.
      ['C2', 'Your package arrived at Import without prior notification. UPS is working to resolve the issue.', 'customs'],
      // The agency's release and a hold resolved, under codes that otherwise hold the parcel at customs.
      ['ER', 'Your package has been released by a government agency.', 'in_transit'],
      ['Z1', 'A hold on your package has been resolved.', 'in_transit'],
      ['RP', 'Your package is pending release from a Government Agency. Once they release it, your package will be on its way.', 'customs'],
      ['05', 'Your package is pending release from a Government Agency. Once they release it, your package will be on its way.', 'customs'],
      // A facility's arrival scan during that hold, and a round the weather ended, with another the next business day.
      ['F0', 'Arrival Scan', 'in_transit'],
      ['7W', 'We’re sorry, severe weather has delayed your package. Your delivery has been rescheduled for the next business day.', 'in_transit'],
      ['PZ', 'Severe weather conditions have delayed delivery / Delivery will be delayed by one business day.', 'in_transit'],
      // The receiver's request done: the parcel waits at a UPS location.
      ['VM', 'The package is being held for pickup as the receiver requested. Pickup must be made within 5 business days.', 'ready_for_pickup'],
      // UPS's own P.O. box correction and its own processing delay: the parcel goes on.
      ['A6', 'UPS cannot deliver to P.O. boxes. We&#39;ll deliver the package to the updated address.', 'in_transit'],
      ['04', 'A UPS processing error has delayed delivery. We&#39;re adjusting plans as quickly as possible. / Your delivery will be rescheduled.', 'in_transit'],
    ] as const) {
      expect(statusMapAnswer({ carrier: 'ups', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage });
      expect(parseUPSTrackingResponse(withScans([scan(code, description, '20260905 10:55:00'), scan('IP', 'Import Scan', '20260905 06:47:00')],
        { progressBarType: 'InTransit' }), TRACKING_NUMBER, TODAY).events?.[0], description).toMatchObject({ stage, stage_source: 'carrier_map' });
    }
    expect(statusMapAnswer({ carrier: 'ups', providerCode: 'XZ', description: 'Wording UPS has not used before' })).toEqual({ kind: 'unknown' });
    expect(statusMapAnswer({ carrier: 'ups', providerCode: 'C2', description: 'Wording UPS has not used before' })).toEqual({ kind: 'unknown' });
    for (const code of ['A6', '04']) expect(statusMapAnswer({ carrier: 'ups', providerCode: code, description: 'Wording UPS has not used before' }), code).toEqual({ kind: 'unknown' });
    expect(statusMapAnswer({ carrier: 'ups', providerCode: '45', description: 'The package has been damaged.' })).toEqual({ kind: 'mapped', stage: 'exception' });
    expect(statusMapAnswer({ carrier: 'ups', providerCode: 'OC', description: 'Arrived at Facility' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // A location scan the same minute as that arrival, and the forwarding to the destination city's facility after one.
    for (const [code, description] of [['LM', 'Location Scan'], ['77', 'The package will be forwarded to a UPS facility in the destination city.']]) {
      expect(statusMapAnswer({ carrier: 'ups', providerCode: code!, description: description! }), code).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // A receiver's Saturday delivery, and a delivery home rather than to the access point, are new plans, as is the
    // access point dropped for another attempt at the address after a failed one.
    for (const [code, description] of [['RF', 'Saturday Delivery has been requested. / Delivery will be rescheduled for Saturday.'],
      ['VM', "We will deliver the package to the original receiver's address as the receiver requested."],
      ['7L', 'We’re sorry, we couldn’t complete your delivery. Your package will no longer be sent to a UPS Access Point location. We’ll make another delivery attempt at your address.']]) {
      expect(statusMapAnswer({ carrier: 'ups', providerCode: code!, description: description! })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // On a moving parcel the scan before it keeps the parcel in transit.
    const moving = parseUPSTrackingResponse(withScans([
      scan('L0', 'Delivery instructions have been provided by the receiver.', '20260806 18:00:00'),
      scan('AR', 'Arrived at Facility', '20260806 10:00:00'),
    ], { progressBarType: 'InTransit' }), TRACKING_NUMBER, TODAY);
    expect(moving).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(moving.events?.[0]).toMatchObject({ stage: 'in_transit', stage_source: 'none' });
    // A notice with no scan before it has no stage to keep.
    expect(parseUPSTrackingResponse(withScans([
      scan('L0', 'Delivery instructions have been provided by the receiver.', '20260806 18:00:00'),
    ]), TRACKING_NUMBER, TODAY).events?.[0]?.stage).toBeUndefined();
    // L8 and R3 word the same notice, here between the round out for delivery and the delivery.
    for (const code of ['L8', 'R3']) {
      const outForDelivery = parseUPSTrackingResponse(withScans([
        scan(code, 'Delivery instructions have been provided by the receiver.', '20260807 15:28:00'),
        scan('OF', 'Out For Delivery', '20260807 05:34:00'),
      ], { progressBarType: 'OutForDelivery' }), TRACKING_NUMBER, TODAY);
      expect(outForDelivery, code).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
      expect(outForDelivery.events?.[0], code).toMatchObject({ provider_code: code, stage: 'out_for_delivery', stage_source: 'none' });
      expect(statusMapAnswer({ carrier: 'ups', providerCode: code, description: 'delivery instructions have been provided by the receiver.' }), code)
        .toMatchObject({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
    }
    // A labor dispute outside UPS delays the parcel by a day, as the weather does.
    expect(statusMapAnswer({ carrier: 'ups', providerCode: 'RY', description: 'a non-ups labor dispute has delayed delivery by one business day.' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // And a day's delay UPS gives no reason for, under each of its codes.
    for (const code of ['08', 'C6', '3T']) {
      expect(statusMapAnswer({ carrier: 'ups', providerCode: code, description: 'delivery will be delayed by one business day.' }), code)
        .toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // And a late UPS trailer, minutes after an arrival scan.
    expect(statusMapAnswer({ carrier: 'ups', providerCode: '17', description: "a late ups trailer arrival has delayed delivery. we're adjusting plans to deliver your package as quickly as possible." }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // And a trailer that left late, under each code that adds a day's delay to it.
    for (const code of ['2Z', '9S']) {
      expect(statusMapAnswer({ carrier: 'ups', providerCode: code, description: 'we were unable to dispatch the trailer on time. this may cause a delay. / delivery will be delayed by one business day.' }), code)
        .toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // So do events outside UPS's control, between facility scans.
    expect(statusMapAnswer({ carrier: 'ups', providerCode: 'C5', description: 'uncontrollable events have delayed delivery. we are adjusting delivery plans as quickly as possible. please check back on the next business day for updates.' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // A missort UPS has rerouted: the parcel goes on, not back.
    expect(statusMapAnswer({ carrier: 'ups', providerCode: '34', description: 'we’re sorry, your package was sent in the wrong direction. we’ve rerouted it to the correct location and are working to keep your delivery moving.' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it('reads a pickup after the delivery leg, from an access point, as transit', () => {
    const collected = parseUPSTrackingResponse(withScans([
      scan('VM', "We will deliver the package to the original receiver's address as the receiver requested.", '20261029 18:56:50'),
      scan('PU', 'Pickup Scan', '20261029 15:22:13'),
      scan('2Q', 'Delivered to UPS Access Point™', '20261028 13:55:07'),
      scan('5R', "We were unable to deliver your package. It's on the way to a secure UPS Access Point™ location.", '20261028 11:53:33'),
      scan('OT', 'Out For Delivery Today', '20261028 07:52:33'),
      scan('AR', 'Arrived at Facility', '20261027 10:23:00'),
      scan('PU', 'Pickup Scan', '20261026 13:03:27'),
    ]), TRACKING_NUMBER, TODAY);
    expect(collected).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(collected.events?.map((event) => [event.provider_code, event.stage]))
      .toEqual([['VM', 'in_transit'], ['PU', 'in_transit'], ['2Q', 'ready_for_pickup'], ['5R', 'failed_attempt'],
        ['OT', 'out_for_delivery'], ['AR', 'in_transit'], ['PU', 'accepted']]);
  });

  it('reads what follows an uncollected parcel sent back as its return, and a refund after a delivery as a notice', () => {
    const back = parseUPSTrackingResponse(withScans([
      scan('KB', 'DELIVERED', '20261021 15:00:00'),
      scan('AR', 'Arrived at Facility', '20261020 08:00:00'),
      scan('3N', 'Package not picked up at UPS Access Point. Returned to shipper.', '20261019 08:00:00'),
      scan('2Q', 'Delivered to UPS Access Point™', '20261010 08:00:00'),
    ]), TRACKING_NUMBER, TODAY);
    expect(back.events?.map((event) => event.stage)).toEqual(['returned', 'exception', 'exception', 'ready_for_pickup']);
    const refunded = parseUPSTrackingResponse(withScans([
      scan('K5', 'The freight charges have been refunded', '20261022 09:00:00'), scan('KB', 'DELIVERED', '20261021 15:00:00'),
    ]), TRACKING_NUMBER, TODAY);
    expect(refunded).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
  });

  it('reads the parcel on its way to UPS, under DP, as UPS having it, so its origin scans are no step back', () => {
    const toUps = parseUPSTrackingResponse(withScans([
      scan('OR', 'Arrived at Facility', '20261020 21:07:00'),
      scan('AG', 'Package is in transit to a UPS facility', '20261016 09:57:00'),
      scan('DP', 'Order Processed: In Transit to UPS', '20261016 02:01:00'),
    ]), TRACKING_NUMBER, TODAY);
    expect(toUps.events?.map((event) => [event.provider_code, event.stage])).toEqual([['OR', 'accepted'], ['AG', 'accepted'], ['DP', 'accepted']]);
    expect(upsActivityStage('DP', 'Departed from Facility')).toBe('in_transit');
  });

  it('reads an incomplete address, which UPS writes under AG after a round, as holding the delivery', () => {
    for (const wording of [
      'The delivery address is incomplete. We are working to correct this issue and your delivery will be rescheduled.',
      'Delivery may be delayed due to an incomplete address. We are working to update the address.',
      "The address is incomplete. This may delay delivery. We're attempting to update the address. / We'll contact the sender or receiver about this delivery.",
    ]) {
      const held = parseUPSTrackingResponse(withScans([scan('AG', wording, '20261021 09:57:00'), scan('OT', 'Out For Delivery Today', '20261021 08:07:00')]), TRACKING_NUMBER, TODAY);
      expect(held, wording).toMatchObject({ current_stage: 'exception' });
      expect(statusMapAnswer({ carrier: 'ups', providerCode: 'AG', description: wording }), wording).toEqual({ kind: 'mapped', stage: 'exception' });
    }
  });

  it('holds the delivery while UPS looks for a moved receiver, and goes on once it has the new address', () => {
    const moved = parseUPSTrackingResponse(withScans([
      scan('A7', 'The receiver has moved. We will deliver the package to the receiver&#39;s new address.', null),
      scan('DS', 'Processing at UPS Facility', null),
      scan('A7', 'The receiver has moved. We&#39;re attempting to obtain a new delivery address for this receiver.', null),
      scan('OT', 'Out For Delivery Today', null),
    ]), TRACKING_NUMBER, TODAY);
    expect(moved.events?.map((event) => [event.provider_code, event.stage]))
      .toEqual([['A7', 'in_transit'], ['DS', 'in_transit'], ['A7', 'exception'], ['OT', 'out_for_delivery']]);
    expect(moved.current_stage).toBe('in_transit');
  });

  it('reads the origin scan at a hub the parcel flew to after its export scan as transit', () => {
    const hub = parseUPSTrackingResponse(withScans([
      scan('DP', 'Departed from Facility', null),
      scan('OR', 'Arrived at Facility', null),
      scan('AR', 'Arrived at Facility', null),
      scan('DP', 'Departed from Facility', null),
      scan('EP', 'Export Scan', null),
      scan('MP', 'Shipper created a label, UPS has not received the package yet.', null),
    ]), TRACKING_NUMBER, TODAY);
    expect(hub.events?.map((event) => [event.provider_code, event.stage]))
      .toEqual([['DP', 'in_transit'], ['OR', 'in_transit'], ['AR', 'in_transit'], ['DP', 'in_transit'], ['EP', 'in_transit'], ['MP', 'registered']]);
  });

  it("reads a cross-border feed's milestones: UPS's receipt at the origin, then its departure, clearance and arrival", () => {
    const feed = parseUPSTrackingResponse(withScans([
      scan('OR', 'Origin Scan', null),
      scan('007', 'Confirmed Arrival', null),
      scan('009', 'Cleared Customs', null),
      scan('005', 'Departure', null),
      scan('002', 'Received into UPS possession', null),
      scan('MP', 'Shipper created a label, UPS has not received the package yet.', null),
    ]), TRACKING_NUMBER, TODAY);
    expect(feed.events?.map((event) => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['OR', 'in_transit', 'carrier_map'], ['007', 'in_transit', 'carrier_map'], ['009', 'in_transit', 'carrier_map'],
      ['005', 'in_transit', 'carrier_map'], ['002', 'accepted', 'carrier_map'], ['MP', 'registered', 'carrier_map']]);
  });

  it("writes a delivery's place in capitals and codes as the page writes its other scans'", () => {
    const places = (...locations: string[]) => parseUPSTrackingResponse(withScans(locations.map((location, index) =>
      scan(index ? 'AR' : 'KB', index ? 'Arrived at Facility' : 'Delivered', `2026080${6 - index} 15:50:00`, location))), TRACKING_NUMBER, TODAY)
      .events?.map((event) => event.location);
    expect(places('EXAMPLE CITY (NORTH), DE', 'Example City, Germany')).toEqual(['Example City (North), Germany', 'Example City, Germany']);
    expect(places('SAMPLE-TOWN, NY, US', 'Sample-Town, NY, United States')).toEqual(['Sample-Town, NY, United States', 'Sample-Town, NY, United States']);
    // Nothing else is rewritten: a place with no country code, or one already in lower case.
    expect(places('FRONT DOOR', 'Example City, DE')).toEqual(['FRONT DOOR', 'Example City, DE']);
  });

  it('reads the preparation for clearance, duties to pay, and the hold until they are paid, as customs', () => {
    const held = parseUPSTrackingResponse(withScans([
      scan('OQ', 'Your package is being held until duties and taxes are paid. Awaiting customer action.', '20260807 09:33:49'),
      scan('7F', 'Duties or taxes are due on this package.', '20260807 09:12:07'),
      scan('Z1', 'Your package is prepared for clearance.', '20260806 18:20:00'),
      scan('AR', 'Arrived at Facility', '20260806 10:00:00'),
    ], { progressBarType: 'Exception' }), TRACKING_NUMBER, TODAY);
    expect(held).toMatchObject({ status: 'in_transit', current_stage: 'customs', current_stage_source: 'carrier_map' });
    expect(held.events?.map((event) => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['OQ', 'customs', 'carrier_map'], ['7F', 'customs', 'carrier_map'], ['Z1', 'customs', 'carrier_map'],
      ['AR', 'in_transit', 'carrier_map'],
    ]);
    // Duties to pay ask the receiver to act, whatever words UPS adds to the code.
    expect(held.events?.map((event) => event.recipient_action ?? null)).toEqual(['duties', 'duties', null, null]);
    const worded = parseUPSTrackingResponse(withScans([
      { ...scan('7F', 'Des droits ou taxes sont dus', '20260807 09:12:07'), activityAdditionalDescription: 'Payez en ligne' },
    ]), TRACKING_NUMBER, TODAY);
    expect(worded.events?.[0]).toMatchObject({ provider_code: '7F', recipient_action: 'duties' });
    // Live shape: seconds after 7F, UPS says the charges are collected at the door, and the parcel goes on.
    const atDoor = parseUPSTrackingResponse(withScans([
      scan('1C', 'Import charges are due and payable at delivery.', '20260807 09:12:11'),
      scan('7F', 'Duties or taxes are due on this package.', '20260807 09:12:07'),
      scan('DP', 'Departed from Facility', '20260807 07:00:00'),
    ]), TRACKING_NUMBER, TODAY);
    expect(atDoor).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(atDoor.events?.map((event) => [event.provider_code, event.stage, event.recipient_action ?? null])).toEqual([
      ['1C', 'in_transit', null], ['7F', 'customs', 'duties'], ['DP', 'in_transit', null],
    ]);
    // Live wording: clearance waits for the importer's identification number, which the receiver gives.
    const taxId = parseUPSTrackingResponse(withScans([
      scan('B5', "Importer's consumer or business Identification number is required for clearance. Awaiting information from the customer.", '20260807 13:02:12'),
      scan('Z1', 'Your package is prepared for clearance.', '20260806 18:20:00'),
    ]), TRACKING_NUMBER, TODAY);
    expect(taxId).toMatchObject({ current_stage: 'customs', current_stage_source: 'carrier_map' });
    expect(taxId.events?.map((event) => [event.provider_code, event.stage_source, event.recipient_action ?? null])).toEqual([
      ['B5', 'carrier_map', 'tax_id'], ['Z1', 'carrier_map', null],
    ]);
    // Live wording: clearance waits for an import licence, which the receiver supplies.
    const licence = parseUPSTrackingResponse(withScans([
      scan('BJ', 'An import license is required for clearance. Awaiting information from the customer.', '20260807 13:02:12'),
      scan('Z1', 'Your package is prepared for clearance.', '20260806 18:20:00'),
    ]), TRACKING_NUMBER, TODAY);
    expect(licence).toMatchObject({ current_stage: 'customs', current_stage_source: 'carrier_map' });
    expect(licence.events?.map((event) => [event.provider_code, event.stage_source, event.recipient_action ?? null])).toEqual([
      ['BJ', 'carrier_map', 'documents'], ['Z1', 'carrier_map', null],
    ]);
    // Live order: the warehouse scan minutes after the hold puts the held parcel away; the hold still decides.
    const stored = parseUPSTrackingResponse(withScans([
      scan('WH', 'Warehouse Scan', '20260807 13:07:40'),
      scan('B5', "Importer's consumer or business Identification number is required for clearance. Awaiting information from the customer.", '20260807 13:02:12'),
      scan('IP', 'Import Scan', '20260807 10:30:00'),
    ], { progressBarType: 'InTransit' }), TRACKING_NUMBER, TODAY);
    expect(stored).toMatchObject({ status: 'in_transit', current_stage: 'customs', current_stage_source: 'carrier_map' });
    expect(stored.events?.map((event) => [event.provider_code, event.stage, event.stage_source, event.recipient_action ?? null])).toEqual([
      ['WH', 'customs', 'none', null], ['B5', 'customs', 'carrier_map', 'tax_id'], ['IP', 'in_transit', 'carrier_map', null],
    ]);
    expect(statusMapAnswer({ carrier: 'ups', providerCode: 'WH', description: 'warehouse scan' }))
      .toMatchObject({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
  });

  it('asks nothing more of the receiver once UPS adds the end of the hold to its own sentence', () => {
    const request = "Importer's consumer or business Identification number is required for clearance. Awaiting information from the customer.";
    const read = (description: string, code = 'B5') => parseUPSTrackingResponse(withScans([
      scan(code, description, '20260807 13:02:12'), scan('IP', 'Import Scan', '20260807 10:30:00'),
    ], { progressBarType: 'InTransit' }), TRACKING_NUMBER, TODAY).events?.[0];
    expect(read(request)).toMatchObject({ stage: 'customs', recipient_action: 'tax_id' });
    const resolved = read(`${request} / A hold on your package has been resolved.`);
    expect(resolved).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
    expect(resolved).not.toHaveProperty('recipient_action');
    const documents = 'Customs requires additional information or documents for clearance. Awaiting information from the customer.';
    expect(read(documents, 'EU')).not.toHaveProperty('stage');
    expect(read(`${documents} / Resolved`, 'EU')).toMatchObject({ stage: 'in_transit' });
    expect(read(`${documents} / Resolved`, 'EU')).not.toHaveProperty('recipient_action');
  });

  it('stops for an apartment number UPS is still trying to get, and at customs while it has yet to reach the customer', () => {
    const read = (code: string, description: string) => parseUPSTrackingResponse(withScans([
      scan('WH', 'Warehouse Scan', '20260808 04:20:00'), scan(code, description, '20260807 13:10:00'), scan('IP', 'Import Scan', '20260807 10:30:00'),
    ], { progressBarType: 'InTransit' }), TRACKING_NUMBER, TODAY);
    expect(read('A8', "The apartment number is either missing or incorrect. This may delay delivery. We're attempting to update the address."))
      .toMatchObject({ current_stage: 'exception', current_stage_source: 'carrier_map' });
    expect(read('A8', "We've corrected the apartment number, and the package is on its way to the updated address.")).toMatchObject({ current_stage: 'in_transit' });
    const waiting = read('EU', "We'll contact the sender or receiver about this delivery.");
    expect(waiting).toMatchObject({ current_stage: 'customs', current_stage_source: 'carrier_map' });
    expect(waiting.events?.map((event) => event.stage)).toEqual(['customs', 'customs', 'in_transit']);
  });

  it("reads the sender's request to have the parcel back, which UPS first lists without a code, as its return", () => {
    const result = parseUPSTrackingResponse(withScans([
      scan('AR', 'Arrived at Facility', '20260808 10:00:00'),
      scan('', "We've received a request from the sender to return the package.", '20260807 11:43:00', ''),
      scan('OF', 'Out For Delivery', '20260807 07:28:59'),
    ], { progressBarType: 'InTransit' }), TRACKING_NUMBER, TODAY);
    expect(result.events?.map((event) => [event.stage, event.provider_leg ?? null])).toEqual([
      ['exception', 'return'], ['exception', null], ['out_for_delivery', null]]);
  });

  it('reads the clearing agency\'s scan, which UPS sends without a code, as customs by its whole wording', () => {
    // Live shape: the customs broker's note has an empty actCode and no location.
    const broker = scan('', 'The package is at the clearing agency awaiting final release.', '20260807 11:41:00', '');
    const held = parseUPSTrackingResponse(withScans([broker, scan('AR', 'Arrived at Facility', '20260806 10:00:00')],
      { progressBarType: 'InTransit' }), TRACKING_NUMBER, TODAY);
    expect(held).toMatchObject({ status: 'in_transit', current_stage: 'customs', current_stage_source: 'carrier_map' });
    expect(held.events?.[0]).toEqual({
      time: '2026-08-07T11:41:00Z', location: '', description: 'The package is at the clearing agency awaiting final release.',
      stage: 'customs', stage_source: 'carrier_map',
    });
    // The parcel app asks the map about the scan it stored without a code.
    expect(statusMapAnswer({ carrier: 'ups', providerCode: null, description: 'the package is at the clearing agency awaiting final release.' }))
      .toEqual({ kind: 'mapped', stage: 'customs' });
    // Other wording without a code stays with the shared classifier, and a code is still read by itself.
    expect(statusMapAnswer({ carrier: 'ups', providerCode: null, description: 'Your package is being held by the clearing agency.' }))
      .toEqual({ kind: 'unknown' });
    expect(statusMapAnswer({ carrier: 'ups', providerCode: 'X9', description: 'The package is at the clearing agency awaiting final release.' }))
      .toEqual({ kind: 'unknown' });
  });

  it('expects no delivery on the scheduled day once the parcel waits to be collected or goes back', () => {
    const round = scan('OT', 'Out For Delivery Today', '20260804 09:12:04');
    const expected = (...later: Record<string, unknown>[]) => parseUPSTrackingResponse(withScans([...later, round],
      { scheduledDeliveryDateDetail: { monthCMSKey: 'cms.stapp.aug', dayNum: '4' } }), TRACKING_NUMBER, TODAY).expected_delivery;
    expect(expected()).toBe('2026-08-04');
    expect(expected(scan('2Q', 'Delivered to UPS Access Point&#8482; ', '20260804 12:22:39'))).toBeNull();
    const back = scan('JA', 'We&#39;re returning this package to the sender.', '20260804 16:53:00');
    expect(expected(back)).toBeNull();
    expect(expected(scan('DP', 'Departed from Facility', '20260805 10:06:00'), back)).toBeNull();
  });

  it('names the access point and its address only while the parcel waits there', () => {
    const waiting = parseUPSTrackingResponse(withScans([
      scan('ZP', 'UPS Access Point&#8482; possession ', '20260811 09:22:52'),
      scan('2Q', 'Delivered to UPS Access Point&#8482; ', '20260811 09:22:39'),
      scan('ZC', 'The package will be delivered to the UPS Access Point&#8482; location requested by the receiver.', '20260810 16:22:20'),
    ], { progressBarType: 'Delivered', upsAccessPoint: ACCESS_POINT }), TRACKING_NUMBER, TODAY);
    expect(waiting).toMatchObject({
      status: 'out_for_delivery',
      current_stage: 'ready_for_pickup',
      pickup_point: KIOSK,
      last_status_text: 'UPS Access Point™ possession',
    });
    expect(waiting.delivered_at).toBeUndefined();
    expect(waiting.events?.map((event) => event.stage)).toEqual(['ready_for_pickup', 'ready_for_pickup', 'in_transit']);

    const collected = parseUPSTrackingResponse(withScans([
      scan('2W', 'DELIVERED ', '20260811 10:14:47'),
      scan('ZP', 'UPS Access Point™ possession ', '20260811 09:22:52'),
    ], { progressBarType: 'Delivered', upsAccessPoint: ACCESS_POINT }), TRACKING_NUMBER, TODAY);
    expect(collected).toMatchObject({
      status: 'delivered', current_stage: 'delivered', delivered_at: '2026-08-11T10:14:47Z', expected_delivery: null,
    });
    // On a delivered parcel, the point it was collected from.
    expect(collected.pickup_point).toBe(KIOSK);
    // One UPS took back from the access point and brought to the door was not collected there.
    const toDoor = parseUPSTrackingResponse(withScans([
      scan('KB', 'DELIVERED ', '20260813 10:14:47'),
      scan('OF', 'Out For Delivery ', '20260813 07:14:47'),
      scan('ZP', 'UPS Access Point™ possession ', '20260811 09:22:52'),
    ], { progressBarType: 'Delivered', upsAccessPoint: ACCESS_POINT }), TRACKING_NUMBER, TODAY);
    expect(toDoor).toMatchObject({ current_stage: 'delivered' });
    expect(toDoor.pickup_point).toBeUndefined();

    // A suggested access point on a parcel still on its way is not a pickup point.
    const suggested = parseUPSTrackingResponse(withScans([scan('AR', 'Arrived at Facility', '20260806 10:00:00')],
      { upsAccessPoint: ACCESS_POINT }), TRACKING_NUMBER, TODAY);
    expect(suggested.pickup_point).toBeUndefined();
    // Without a business name the point stays unnamed: the attention name can be a person's.
    const unnamed = parseUPSTrackingResponse(withScans([scan('ZP', 'UPS Access Point™ possession ', '20260811 09:22:52')],
      { upsAccessPoint: { ...ACCESS_POINT, location: { ...ACCESS_POINT.location, companyName: '' } } }), TRACKING_NUMBER, TODAY);
    expect(unnamed).toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(unnamed.pickup_point).toBeUndefined();
    for (const result of [waiting, collected, toDoor, suggested, unnamed]) {
      const serialized = JSON.stringify({ ...result, receiver_address: null, signed_by: null });
      for (const value of ['PRIVATE', '1.2345', '2.3456']) expect(serialized).not.toContain(value);
    }
  });

  it("reads UPS's reminder to collect a held parcel as waiting for pickup, not as its return", () => {
    const reminded = parseUPSTrackingResponse(withScans([
      scan('5G', 'Pick up your package soon as it is nearing the maximum hold limit and may be returned to the sender.', '20260813 11:16:56'),
      scan('48', "The receiver was not available for delivery. We'll make a second attempt the next business day.", '20260812 12:39:00'),
    ], { upsAccessPoint: ACCESS_POINT }), TRACKING_NUMBER, TODAY);
    expect(reminded).toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(reminded.events?.map((event) => [event.stage, event.stage_source])).toEqual([
      ['ready_for_pickup', 'carrier_map'], ['failed_attempt', 'carrier_map']]);
    // The reminder alone does not say where the parcel is held; the access point's own scans before it do.
    expect(reminded.pickup_point).toBeUndefined();
    expect(parseUPSTrackingResponse(withScans([
      scan('5G', 'Pick up your package soon as it is nearing the maximum hold limit and may be returned to the sender.', '20260813 11:16:56'),
      scan('ZP', 'UPS Access Point™ possession ', '20260811 09:22:52'),
      scan('2Q', 'Delivered to UPS Access Point™ ', '20260811 09:22:39'),
    ], { upsAccessPoint: ACCESS_POINT }), TRACKING_NUMBER, TODAY)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: KIOSK });
  });

  it('reads a parcel UPS holds at its facility at the receiver\'s request as waiting for pickup', () => {
    const held = parseUPSTrackingResponse(withScans([
      scan('S7', 'The receiver requested this package to be held for pickup at the UPS facility.', '20260813 08:45:00'),
      scan('DS', 'Processing at UPS Facility', '20260810 07:29:54'),
    ]), TRACKING_NUMBER, TODAY);
    expect(held).toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(held.events?.[0]).toMatchObject({ stage: 'ready_for_pickup', stage_source: 'carrier_map' });
  });

  it('lays out the access point address as UPS gives it, and keeps the name alone without a street or town', () => {
    const point = (location: Record<string, string>) => parseUPSTrackingResponse(withScans(
      [scan('ZP', 'UPS Access Point™ possession ', '20260811 09:22:52')],
      { upsAccessPoint: { ...ACCESS_POINT, location: { ...ACCESS_POINT.location, ...location } } }), TRACKING_NUMBER, TODAY).pickup_point;
    expect(point({ streetAddress2: 'EXAMPLE MALL', streetAddress3: 'UNIT 2' }))
      .toBe('EXAMPLE KIOSK\nEXAMPLESTR. 1\nEXAMPLE MALL, UNIT 2\n00000 EXAMPLE CITY');
    expect(point({ streetAddress1: '1 EXAMPLE ST', city: 'EXAMPLETOWN', state: 'GA', zipCode: '00000', country: 'US' }))
      .toBe('EXAMPLE KIOSK\n1 EXAMPLE ST\nEXAMPLETOWN, GA 00000');
    expect(point({ streetAddress1: '&#49; EXAMPLE ST', zipCode: '' })).toBe('EXAMPLE KIOSK\n1 EXAMPLE ST\nEXAMPLE CITY');
    expect(point({ streetAddress1: '' })).toBe('EXAMPLE KIOSK');
    expect(point({ city: '' })).toBe('EXAMPLE KIOSK');
  });

  it('keeps scans without a UTC pair on the clock UPS gives, and none when it gives none', () => {
    const result = parseUPSTrackingResponse(withScans([
      { actCode: 'AR', activityScan: 'Arrived at Facility', date: '08/04/2026', time: '12:05 P.M.', gmtOffset: '+02:00' },
      { actCode: 'DP', activityScan: 'Departed from Facility', date: '08/04/2026', time: '12:41 A.M.' },
      { actCode: 'XD', activityScan: 'Drop-Off', date: '08/03/2026' },
      { actCode: 'XD', activityScan: 'Drop-Off', date: '02/30/2026' },
      { actCode: 'MP', activityScan: 'Shipper created a label, UPS has not received the package yet. ' },
    ]), TRACKING_NUMBER, TODAY);
    expect(result.events?.map(({ time, local_time, provider_time_text }) => ({ time, local_time, provider_time_text }))).toEqual([
      { time: '2026-08-04T12:05:00+02:00', local_time: undefined, provider_time_text: undefined },
      { time: undefined, local_time: '2026-08-04T00:41:00', provider_time_text: undefined },
      { time: undefined, local_time: '2026-08-03', provider_time_text: undefined },
      { time: undefined, local_time: undefined, provider_time_text: '02/30/2026' },
      { time: undefined, local_time: undefined, provider_time_text: undefined },
    ]);
    expect(result.events?.every((event) => !('time' in event) || event.time)).toBe(true);
    expect(resolveResult(result).events.map((event) => event.instant)).toEqual(['2026-08-04T12:05:00+02:00', null, null, null, null]);

    const labelOnly = parseUPSTrackingResponse(withScans([
      { actCode: 'MP', activityScan: 'Shipper created a label, UPS has not received the package yet. ' },
    ], { progressBarType: 'ManifestUpload' }), TRACKING_NUMBER, TODAY);
    expect(labelOnly).toMatchObject({ status: 'pending', current_stage: 'registered', last_update: null });
  });

  it('reads a delivery notice’s twelve digits as the parcel UPS names for them, and no other reply', () => {
    const answer = (change: Record<string, unknown> = {}) => {
      const payload = fixture();
      payload.trackDetails = [{ ...(payload.trackDetails as Record<string, unknown>[])[0], requestedTrackingNumber: NOTICE, bcdnNumber: NOTICE, ...change }];
      return parseUPSTrackingResponse(payload, NOTICE, TODAY);
    };
    expect(answer()).toMatchObject({ current_stage: 'out_for_delivery', canonical_tracking_number: TRACKING_NUMBER });
    expect(parseUPSTrackingResponse(fixture(), TRACKING_NUMBER, TODAY)).not.toHaveProperty('canonical_tracking_number');
    // Another notice's answer, one that names no notice, and one without the parcel's own number.
    for (const change of [{ requestedTrackingNumber: '990000000025' }, { requestedTrackingNumber: undefined }, { trackingNumber: NOTICE }, { trackingNumber: BAD_CHECK_DIGIT }]) {
      expect(() => answer(change)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    // UPS names an unknown notice twice, as it does an unknown parcel.
    const unknown = JSON.parse(UNKNOWN_NUMBER.replaceAll(TRACKING_NUMBER, NOTICE)) as unknown;
    expect(() => parseUPSTrackingResponse(unknown, NOTICE)).toThrow(NotFoundError);
    // A refusal says nothing about a check digit, which a notice has none of.
    expect(() => parseUPSTrackingResponse({ statusCode: '402', statusText: 'Invalid Request' }, NOTICE)).toThrow(IndeterminateError);
  });

  it('asks only the page about a delivery notice, never the official API', async () => {
    const asked: string[] = [];
    const payload = JSON.stringify(fixture()).replace(`"requestedTrackingNumber":"${TRACKING_NUMBER}"`, `"requestedTrackingNumber":"${NOTICE}"`);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      asked.push(new URL(String(url)).host);
      return Response.json({
        tier: 2,
        statusCode: 200,
        url: upsTrackingUrl(NOTICE),
        html: '<html></html>',
        cookies: [],
        userAgent: 'Mozilla/5.0 (test browser)',
        capturedResponses: [{ url: STATUS_API, status: 200, headers: {}, body: payload, truncated: false, base64Encoded: false, error: null }],
      });
    });
    const tracker = new UPSTracker({ trawl: new TrawlClient(TRAWL_URL, fetcher), fetcher, api: { id: 'client', secret: 'secret', url: 'https://onlinetools.ups.com' } });
    await expect(tracker.fetch(NOTICE)).resolves.toMatchObject({ canonical_tracking_number: TRACKING_NUMBER, tracking_url: upsTrackingUrl(NOTICE) });
    expect(asked).toEqual(['trawl.internal:8191']);
  });

  it('takes the parcel from the page of a delivery notice whose compressed reply the browser service does not hand over', async () => {
    const TRACK_API = 'https://onlinetools.ups.com';
    const official = readFileSync(new URL('./fixtures/api-out-for-delivery.json', import.meta.url), 'utf8');
    const head = (notice: string, parcel: string) => `<meta name="APPVARS.TRK_tracknum" content="${notice}"><meta name="stapp-tracknum" content="${parcel}">`;
    const shown = `<html><head>${head(NOTICE, TRACKING_NUMBER)}</head><body><span id="stApp_nameKey">Delivered</span></body></html>`;
    const ask = async (html: string, { parcel, page = NOTICE, api = true }: { parcel: () => Response; page?: string; api?: boolean }) => {
      const asked: string[] = [];
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
        const { host, pathname } = new URL(String(url));
        if (pathname.endsWith('/token')) return Response.json({ access_token: 'test-access-token', expires_in: '14399', status: 'approved' });
        const scraped = host === 'trawl.internal:8191' ? (JSON.parse(String(init?.body)) as { url: string }).url : null;
        asked.push(scraped === upsTrackingUrl(NOTICE) ? 'notice page' : scraped ? 'parcel page' : 'api');
        if (scraped !== upsTrackingUrl(NOTICE)) return parcel();
        return Response.json({
          tier: 2, statusCode: 200, url: upsTrackingUrl(page), html, cookies: [],
          capturedResponses: [{ url: STATUS_API, status: 200, headers: { 'content-encoding': 'gzip' }, body: null, truncated: false, base64Encoded: false, error: 'compressed gzip body was not read safely' }],
        });
      });
      const tracker = new UPSTracker({ trawl: new TrawlClient(TRAWL_URL, fetcher), fetcher, ...(api ? { api: { id: 'client', secret: 'secret', url: TRACK_API } } : {}) });
      const answer = await tracker.fetch(NOTICE).catch((error: unknown) => error);
      return { answer, asked };
    };
    const named = { canonical_tracking_number: TRACKING_NUMBER, tracking_url: upsTrackingUrl(NOTICE) };
    // The official API knows the parcel by its own number.
    await expect(ask(shown, { parcel: () => new Response(official) })).resolves.toMatchObject({
      answer: { ...named, status: 'out_for_delivery', tracking_source: 'official-api-response' }, asked: ['notice page', 'api'],
    });
    // Without the API, the parcel's own page is read.
    const reply = { tier: 2, statusCode: 200, url: upsTrackingUrl(TRACKING_NUMBER), html: '<html></html>', cookies: [],
      capturedResponses: [{ url: STATUS_API, status: 200, headers: {}, body: JSON.stringify(fixture()), truncated: false, base64Encoded: false, error: null }] };
    await expect(ask(shown, { parcel: () => Response.json(reply), api: false })).resolves.toMatchObject({
      answer: { ...named, status: 'out_for_delivery', tracking_source: 'structured-web-response' }, asked: ['notice page', 'parcel page'],
    });
    // When that fails, the notice's page gives the status it shows.
    await expect(ask(shown, { parcel: () => new Response('{}', { status: 503 }) })).resolves.toMatchObject({
      answer: { ...named, status: 'delivered', tracking_source: 'rendered-page', summary_only: true },
    });
    // UPS brings its form back under an error for a notice it has no record of.
    const unknown = '<html><head><meta name="stapp-tracknum" content="null"></head><body><div id="stApp_error_tittle0">Invalid tracking number This tracking number may be invalid or not active yet.</div></body></html>';
    const never = () => { throw new Error('no parcel to ask for'); };
    await expect(ask(unknown, { parcel: never })).resolves.toMatchObject({ answer: { kind: 'not_found' }, asked: ['notice page'] });
    // Nothing else is an answer: another number's error, another notice's page, no parcel number, a blocked page.
    await expect(ask(unknown, { parcel: never, page: '990000000025' })).resolves.toMatchObject({ answer: { kind: 'schema' } });
    for (const [notice, parcel] of [['990000000025', TRACKING_NUMBER], [NOTICE, BAD_CHECK_DIGIT], [NOTICE, 'null']] as const) {
      await expect(ask(shown.replace(head(NOTICE, TRACKING_NUMBER), head(notice, parcel)), { parcel: never })).resolves.toMatchObject({ answer: { kind: 'schema' } });
    }
    await expect(ask('<html><body>Access Denied</body></html>', { parcel: never })).resolves.toMatchObject({ answer: { kind: 'schema' } });
  });

  it('reports a number UPS refuses for its check digit as invalid input', () => {
    const refused = { statusCode: '402', statusText: 'Invalid Request', trackDetails: null };
    expect(() => parseUPSTrackingResponse(refused, BAD_CHECK_DIGIT)).toThrow(InvalidInputError);
    expect(() => parseUPSTrackingResponse(refused, BAD_CHECK_DIGIT)).toThrow(expect.objectContaining({ reason: 'wrong_number' }));
    // A number that passes the check proves nothing by a refusal.
    expect(() => parseUPSTrackingResponse(refused, TRACKING_NUMBER)).toThrow(IndeterminateError);
  });

  it('reports a number UPS has no record of as not found, and only that error', () => {
    const unknown = JSON.parse(UNKNOWN_NUMBER) as { trackDetails: Record<string, unknown>[] };
    expect(() => parseUPSTrackingResponse(unknown, TRACKING_NUMBER)).toThrow(NotFoundError);
    // An error that does not name the number, or another code, keeps the old reading.
    const unnamed = structuredClone(unknown);
    unnamed.trackDetails = [{ errorCode: '504', errorText: 'Tracking number not found in database' }];
    expect(parseUPSTrackingResponse(unnamed, TRACKING_NUMBER)).toMatchObject({ status: 'unknown', events: [] });
    const other = structuredClone(unknown);
    Object.assign(other.trackDetails[0]!, { errorCode: '505', errorText: 'Example error text' });
    expect(parseUPSTrackingResponse(other, TRACKING_NUMBER)).toMatchObject({ status: 'unknown', last_status_text: 'Example error text' });
  });

  it('reports the codes UPS reads as an outage as inconclusive, whichever number the reply names', () => {
    const thrown = (payload: unknown): unknown => {
      try {
        parseUPSTrackingResponse(payload, TRACKING_NUMBER, TODAY);
      } catch (error) {
        return error;
      }
      return undefined;
    };
    for (const code of ['298', '299']) {
      const unavailable = { name: 'UPSUnavailableError', kind: 'indeterminate', message: `UPS tracking is temporarily unavailable (error ${code})` };
      expect(thrown({ statusCode: code, statusText: 'Example outage text' })).toMatchObject(unavailable);
      for (const payload of [outage(code, TRACKING_NUMBER), outage(code), outage(code, '1Z999AA10123456793')]) {
        const error = thrown(JSON.parse(payload));
        expect(error).toBeInstanceOf(IndeterminateError);
        expect(error).toMatchObject(unavailable);
      }
    }
  });

  it('reads the ship-to address, and who took the parcel once it is delivered', () => {
    const result = parseUPSTrackingResponse(fixture(), TRACKING_NUMBER, TODAY);
    expect(result.receiver_address).toBe('10 PRIVATE STREET\nPRIVATE POSTCODE PRIVATE CITY');
    // The parcel is still on its way, so nobody has taken it.
    expect(result.signed_by).toBeUndefined();
    const serialized = JSON.stringify(result);
    for (const value of ['PRIVATE RECIPIENT', 'PRIVATE-SIGNATURE-LINK', 'PRIVATE-PHOTO-LINK', 'receivedBy', 'signatureLink']) {
      expect(serialized).not.toContain(value);
    }
    const delivered = parseUPSTrackingResponse(withScans([scan('KB', 'DELIVERED', '20260804 15:10:00')]), TRACKING_NUMBER, TODAY);
    expect(delivered).toMatchObject({ current_stage: 'delivered', signed_by: 'PRIVATE RECIPIENT', last_status_text: 'DELIVERED' });
    // Where the courier left it closes the delivery's words, and only the delivery's.
    const left = parseUPSTrackingResponse(withScans([scan('KB', 'DELIVERED', '20260804 15:10:00'), scan('OT', 'Out For Delivery Today', '20260804 09:12:04')],
      { leftAt: 'Front Door' }), TRACKING_NUMBER, TODAY);
    expect(left).toMatchObject({ current_stage: 'delivered', last_status_text: 'DELIVERED (Front Door)', delivery_note: 'Front Door',
      events: [{ description: 'DELIVERED (Front Door)', stage: 'delivered', provider_code: 'KB' }, { description: 'Out For Delivery Today' }] });
    expect(viewerText(left)).not.toContain('Front Door');
    // "Other" tells no place.
    expect(parseUPSTrackingResponse(withScans([scan('KB', 'DELIVERED', '20260804 15:10:00')], { leftAt: 'Other' }), TRACKING_NUMBER, TODAY)).not.toHaveProperty('delivery_note');
    const onRound = parseUPSTrackingResponse(withScans([scan('OT', 'Out For Delivery Today', '20260804 09:12:04')], { leftAt: 'Front Door' }), TRACKING_NUMBER, TODAY);
    expect(onRound.events?.[0]?.description).toBe('Out For Delivery Today');
    expect(onRound).not.toHaveProperty('delivery_note');
    // A flat address with a US state, written as the page writes one.
    const flat = parseUPSTrackingResponse(withScans([scan('KB', 'DELIVERED', '20260804 15:10:00')], {
      shipToAddress: null, deliveryAddress: { streetAddress1: '1 Example Ave', streetAddress2: 'Suite 2', city: 'Example Town', state: 'NY', zipCode: '00000', country: 'US' },
    }), TRACKING_NUMBER, TODAY);
    expect(flat).toMatchObject({ destination_country: 'US', receiver_address: '1 Example Ave\nSuite 2\nExample Town, NY 00000' });
  });

  it('names the shipping service without its trademark signs', () => {
    const payload = fixture();
    const [detail] = payload.trackDetails as Record<string, unknown>[];
    expect(parseUPSTrackingResponse(payload, TRACKING_NUMBER, TODAY)).not.toHaveProperty('service_name');
    for (const [serviceName, name] of [['UPS Standard&#174;', 'UPS Standard'], ['UPS Express™ 12:00', 'UPS Express 12:00'],
      ['UPS Ground', 'UPS Ground']]) {
      detail!.additionalInformation = { serviceInformation: { serviceName, serviceLink: null, serviceAttribute: null } };
      expect(parseUPSTrackingResponse(payload, TRACKING_NUMBER, TODAY).service_name).toBe(name);
    }
    for (const serviceInformation of [null, { serviceName: '&#174;' }, { serviceName: 7 }]) {
      detail!.additionalInformation = { serviceInformation };
      expect(parseUPSTrackingResponse(payload, TRACKING_NUMBER, TODAY)).not.toHaveProperty('service_name');
    }
  });

  it('names the USPS number of a parcel handed to the post office, and nothing that is not one', () => {
    const handedOver = (postalServiceTrackingID: unknown) => withScans([
      scan('YC', 'Package delivered by local post office ', '20260804 15:10:00', 'EXAMPLE TOWN, NY, US'),
      scan('YH', 'Received by the local post office', '20260804 07:30:00', 'EXAMPLE TOWN, NY, US'),
      scan('YN', 'Package received into postal network', '20260804 07:10:00'),
      scan('LX', 'Package transferred to post office', '20260803 22:05:00', 'EXAMPLE CITY, NY, US'),
    ], { additionalInformation: { serviceInformation: { serviceName: 'UPS Ground Saver&#174;' }, postalServiceTrackingID } });
    const result = parseUPSTrackingResponse(handedOver(POSTAL_PIC), TRACKING_NUMBER, TODAY);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', delivered_at: '2026-08-04T15:10:00Z',
      service_name: 'UPS Ground Saver', delivery_carrier: 'usps', delivery_tracking_number: POSTAL_PIC,
    });
    expect(result.events?.map((event) => [event.provider_code, event.stage])).toEqual([['YC', 'delivered'], ['YH', 'in_transit'], ['YN', 'in_transit'], ['LX', 'in_transit']]);
    expect(deliveryHandoff('ups', TRACKING_NUMBER, resolveResult(result))).toEqual({ carrier: 'usps', number: POSTAL_PIC, basis: 'partner' });
    // A routing barcode keeps only the package number after its ZIP code.
    expect(parseUPSTrackingResponse(handedOver(`42000000${POSTAL_PIC}`), TRACKING_NUMBER, TODAY).delivery_tracking_number).toBe(POSTAL_PIC);
    for (const id of [null, undefined, '', `${POSTAL_PIC.slice(0, -1)}5`, TRACKING_NUMBER, 'NOT AVAILABLE', { id: POSTAL_PIC }]) {
      const dropped = parseUPSTrackingResponse(handedOver(id), TRACKING_NUMBER, TODAY);
      expect(dropped).not.toHaveProperty('delivery_carrier');
      expect(dropped).not.toHaveProperty('delivery_tracking_number');
    }
    // A parcel upgraded at the receiver's request goes on with UPS, which still names the USPS number.
    const upgraded = withScans([
      scan('DP', 'Departed from Facility', '20260805 09:07:00', 'EXAMPLE CITY, MD, US'),
      scan('ZC', 'We have upgraded the package as requested by the receiver.', '20260805 06:27:00', 'EXAMPLE CITY, MD, US'),
      scan('OR', 'Arrived at Facility', '20260804 17:56:00', 'EXAMPLE CITY, MD, US'),
    ], { additionalInformation: { serviceInformation: { serviceName: 'UPS Ground Saver&#174;' }, postalServiceTrackingID: POSTAL_PIC } });
    const kept = parseUPSTrackingResponse(upgraded, TRACKING_NUMBER, TODAY);
    expect(kept).toMatchObject({ current_stage: 'in_transit', service_name: 'UPS Ground Saver' });
    expect(kept).not.toHaveProperty('delivery_tracking_number');
  });

  it('names no USPS leg for a parcel UPS takes to the door itself', () => {
    const named = (...scans: [code: string, words: string][]) => parseUPSTrackingResponse(withScans(
      scans.map(([code, words], index) => scan(code, words, `2026080${6 - index} 09:00:00`, 'EXAMPLE CITY, MD, US')),
      { additionalInformation: { serviceInformation: { serviceName: 'UPS Ground Saver&#174;' }, postalServiceTrackingID: POSTAL_PIC } },
    ), TRACKING_NUMBER, TODAY).delivery_carrier;
    const early: [string, string] = ['2U', 'UPS will be in your area and will deliver your package a day early.'];
    const arrived: [string, string] = ['AR', 'Arrived at Facility'];
    expect(named(early, arrived)).toBeUndefined();
    expect(named(['OT', 'Out For Delivery Today'], arrived)).toBeUndefined();
    expect(named(['KB', 'DELIVERED'], ['OF', 'Out For Delivery'], arrived)).toBeUndefined();
    // Until UPS shows who brings it, and once the post office has it, USPS is named.
    expect(named(arrived)).toBe('usps');
    expect(named(['OF', 'Out For Delivery'], arrived)).toBe('usps');
    expect(named(['LX', 'Package transferred to post office'], early, arrived)).toBe('usps');
    expect(named(['YC', 'Package delivered by local post office'], ['OF', 'Out For Delivery'], arrived)).toBe('usps');
  });

  it('produces every capability carrier.json declares', () => {
    const result = parseUPSTrackingResponse(fixture(), TRACKING_NUMBER, TODAY);
    // `import_charges` comes with the Track API's answer (api.test.ts).
    expect(CAPABILITIES).toEqual(['history', 'location', 'eta', 'delivered_at', 'pickup_point', 'pickup_deadline', 'provider_code',
      'service_name', 'import_charges', 'delivery_partner', 'delivery_tracking_number', 'delivery_note']);
    expect(result.events?.length).toBeGreaterThan(0);
    expect(result.events?.some((event) => event.location)).toBe(true);
    expect(result.events?.every((event) => event.provider_code)).toBe(true);
    expect(result.expected_delivery).toBeTruthy();
    expect(parseUPSTrackingResponse(withScans([scan('KB', 'DELIVERED ', '20260804 10:28:15')]), TRACKING_NUMBER, TODAY)
      .delivered_at).toBe('2026-08-04T10:28:15Z');
    expect(parseUPSTrackingResponse(withScans([scan('2Q', 'Delivered to UPS Access Point™ ', '20260804 10:28:15')],
      { upsAccessPoint: ACCESS_POINT }), TRACKING_NUMBER, TODAY).pickup_point).toBe(KIOSK);
    expect(parseUPSTrackingResponse(withScans([scan('KB', 'DELIVERED ', '20260804 10:28:15')], { leftAt: 'Front Door' }), TRACKING_NUMBER, TODAY)
      .delivery_note).toBe('Front Door');
    const served = fixture();
    Object.assign((served.trackDetails as Record<string, unknown>[])[0]!, { additionalInformation: { serviceInformation: { serviceName: 'UPS Ground' } } });
    expect(parseUPSTrackingResponse(served, TRACKING_NUMBER, TODAY).service_name).toBe('UPS Ground');
    const handed = withScans([scan('LX', 'Package transferred to post office', '20260803 22:05:00')], { additionalInformation: { postalServiceTrackingID: POSTAL_PIC } });
    expect(parseUPSTrackingResponse(handed, TRACKING_NUMBER, TODAY))
      .toMatchObject({ delivery_carrier: 'usps', delivery_tracking_number: POSTAL_PIC });
  });

  it('fails closed on another parcel and reports an unavailable API as inconclusive', () => {
    const other = fixture();
    (other.trackDetails as Record<string, unknown>[])[0]!.trackingNumber = '1Z999AA10123456793';
    expect(() => parseUPSTrackingResponse(other, TRACKING_NUMBER, TODAY))
      .toThrow('UPS did not return the requested parcel');
    // Of several details, only the one that names the number answers.
    const [detail] = fixture().trackDetails as Record<string, unknown>[];
    const unnamed = { ...detail, trackingNumber: undefined, requestedTrackingNumber: undefined };
    expect(() => parseUPSTrackingResponse({ ...fixture(), trackDetails: [unnamed, unnamed] }, TRACKING_NUMBER, TODAY))
      .toThrow('UPS did not return the requested parcel');
    expect(() => parseUPSTrackingResponse({ ...fixture(), trackDetails: [detail, detail] }, TRACKING_NUMBER, TODAY))
      .toThrow('UPS did not return the requested parcel');
    expect(parseUPSTrackingResponse({ ...fixture(), trackDetails: [unnamed, detail] }, TRACKING_NUMBER, TODAY))
      .toEqual(parseUPSTrackingResponse(fixture(), TRACKING_NUMBER, TODAY));
    expect(() => parseUPSTrackingResponse({ statusCode: '500', statusText: 'Unavailable' }, TRACKING_NUMBER))
      .toThrow('Unavailable');
    expect(() => parseUPSTrackingResponse('not an object', TRACKING_NUMBER))
      .toThrow('UPS returned an invalid tracking response');
  });
});

describe('UPS lookup steps', () => {
  it('reports the missing browser service when the direct session is challenged', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('<html>challenge</html>', { status: 403 }));
    const { recorder, records } = stepRecorder();

    await expect(new UPSTracker({
      timeoutMs: 2_000,
      directTimeoutMs: 1_000,
      trawl: null,
      recorder,
    }).fetch(TRACKING_NUMBER)).rejects.toMatchObject({
      name: 'ChallengeError',
      status: 403,
      message: 'UPS challenged direct tracking; configure FLARESOLVERR_URL for browser fallback',
    });

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]?.[0])).toContain('ups.com/track');
    expect(records).toEqual(['direct:challenge', 'lookup:direct:challenge']);
  });

  it('leaves the browser 45 seconds by default, so a lookup ends within a minute', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    await expect(new UPSTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(TRACKING_NUMBER)).rejects.toThrow();
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({ maxTimeout: 45_000 });
  });

  it('reads the status reply the browser captured instead of replaying its cookies', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
      tier: 2,
      statusCode: 200,
      url: upsTrackingUrl(TRACKING_NUMBER),
      html: RENDERED_PAGE,
      cookies: [{ name: 'X-XSRF-TOKEN-ST', value: 'token', domain: '.ups.com', path: '/' }],
      userAgent: 'Mozilla/5.0 (test browser)',
      capturedResponses: [
        { url: STATUS_API, status: 200, headers: {}, body: null, truncated: false, base64Encoded: false, error: 'unreadable' },
        { url: STATUS_API, status: 200, headers: {}, body: JSON.stringify(fixture()), truncated: false, base64Encoded: false, error: null },
      ],
    }));
    const { recorder, records } = stepRecorder();

    const result = await new UPSTracker({ timeoutMs: 2_000, trawl: new TrawlClient(TRAWL_URL), recorder }).fetch(TRACKING_NUMBER);

    expect(result).toMatchObject({
      status: 'out_for_delivery',
      tracking_source: 'structured-web-response',
      tracking_url: upsTrackingUrl(TRACKING_NUMBER),
    });
    expect(result.events?.length ?? 0).toBeGreaterThan(1);
    // One browser call and nothing else: no direct session, no cookie replay.
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]?.[0])).toBe(`${TRAWL_URL}/scrape`);
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({
      url: upsTrackingUrl(TRACKING_NUMBER),
      skipHttp: true,
      maxTier: 3,
      captureResponses: [STATUS_API],
    });
    expect(records).toEqual(['trawl:ok', 'lookup:trawl:ok']);
  });

  it('looks up the 18-digit sequence numbers UPS Mail Innovations assigns', async () => {
    const sequence = '809999999999990001';
    const reply = JSON.stringify(fixture()).replaceAll(TRACKING_NUMBER, sequence);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
      tier: 2, statusCode: 200, url: upsTrackingUrl(sequence), html: RENDERED_PAGE, cookies: [],
      capturedResponses: [{ url: STATUS_API, status: 200, headers: {}, body: reply, truncated: false, base64Encoded: false, error: null }],
    }));
    await expect(new UPSTracker({ timeoutMs: 2_000, trawl: new TrawlClient(TRAWL_URL) }).fetch(sequence)).resolves.toMatchObject({
      status: 'out_for_delivery', tracking_source: 'structured-web-response', tracking_url: upsTrackingUrl(sequence),
    });
  });

  it('falls back to the page the browser rendered when no status reply was captured', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({
        tier: 3,
        statusCode: 200,
        url: upsTrackingUrl(TRACKING_NUMBER),
        html: RENDERED_PAGE,
        cookies: [],
        userAgent: 'Mozilla/5.0 (test browser)',
        capturedResponses: [],
      }), { headers: { 'Content-Type': 'application/json' } }));
    const { recorder, records } = stepRecorder();

    const result = await new UPSTracker({
      timeoutMs: 2_000,
      directTimeoutMs: 1_000,
      trawl: new TrawlClient('http://trawl.internal:8191/v1'),
      recorder,
    }).fetch(TRACKING_NUMBER);

    expect(result).toMatchObject({
      status: 'delivered',
      last_status_text: 'Delivered',
      tracking_source: 'rendered-page',
      tracking_url: upsTrackingUrl(TRACKING_NUMBER),
      events: [{ location: 'ZUERICH CH' }],
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]?.[0])).toBe('http://trawl.internal:8191/scrape');
    expect(records).toEqual(['trawl:ok', 'lookup:trawl:ok']);
  });

  it('reports a refused check digit from either tier instead of a challenge', async () => {
    const refused = JSON.stringify({ statusCode: '402', statusText: 'Invalid Request', trackDetails: null });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
      tier: 2, statusCode: 200, url: upsTrackingUrl(BAD_CHECK_DIGIT), html: RENDERED_PAGE, cookies: [],
      capturedResponses: [{ url: STATUS_API, status: 200, headers: {}, body: refused, truncated: false, base64Encoded: false, error: null }],
    }));
    await expect(new UPSTracker({ timeoutMs: 2_000, trawl: new TrawlClient(TRAWL_URL) }).fetch(BAD_CHECK_DIGIT))
      .rejects.toMatchObject({ name: 'InvalidInputError', kind: 'invalid_input' });

    const fetcher = vi.fn<typeof fetch>(async (url) => {
      if (String(url) === STATUS_API) return new Response(refused, { headers: { 'Content-Type': 'application/json' } });
      const page = new Response(RENDERED_PAGE, { headers: { 'Set-Cookie': 'X-XSRF-TOKEN-ST=token; Domain=ups.com; Path=/' } });
      Object.defineProperty(page, 'url', { value: String(url) });
      return page;
    });
    const { recorder, records } = stepRecorder();
    await expect(new UPSTracker({ trawl: null, fetcher, recorder }).fetch(BAD_CHECK_DIGIT))
      .rejects.toMatchObject({ name: 'InvalidInputError', kind: 'invalid_input' });
    expect(records).toEqual(['direct:invalid_input', 'lookup:direct:invalid_input']);
  });

  it('reports a number UPS has no record of from either tier, without reading the page', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
      tier: 2, statusCode: 200, url: upsTrackingUrl(TRACKING_NUMBER), html: RENDERED_PAGE, cookies: [],
      capturedResponses: [{ url: STATUS_API, status: 200, headers: {}, body: UNKNOWN_NUMBER, truncated: false, base64Encoded: false, error: null }],
    }));
    await expect(new UPSTracker({ timeoutMs: 2_000, trawl: new TrawlClient(TRAWL_URL) }).fetch(TRACKING_NUMBER))
      .rejects.toMatchObject({ name: 'NotFoundError', kind: 'not_found' });

    const fetcher = vi.fn<typeof fetch>(async (url) => {
      if (String(url) === STATUS_API) return new Response(UNKNOWN_NUMBER, { headers: { 'Content-Type': 'application/json' } });
      const page = new Response(RENDERED_PAGE, { headers: { 'Set-Cookie': 'X-XSRF-TOKEN-ST=token; Domain=ups.com; Path=/' } });
      Object.defineProperty(page, 'url', { value: String(url) });
      return page;
    });
    const { recorder, records } = stepRecorder();
    await expect(new UPSTracker({ trawl: null, fetcher, recorder }).fetch(TRACKING_NUMBER))
      .rejects.toMatchObject({ name: 'NotFoundError', kind: 'not_found' });
    expect(records).toEqual(['direct:not_found', 'lookup:direct:not_found']);
  });

  it('reports an outage from either tier instead of the rendered page or a challenge', async () => {
    const unavailable = { name: 'UPSUnavailableError', kind: 'indeterminate' };
    // The page the browser rendered reads "Delivered"; it must not hide the outage.
    for (const captured of [
      { url: STATUS_API, status: 200, headers: {}, body: outage('299', TRACKING_NUMBER), truncated: false, base64Encoded: false, error: null },
      { url: STATUS_API, status: 200, headers: {}, body: JSON.stringify({ statusCode: '298' }), truncated: false, base64Encoded: false, error: null },
    ]) {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
        tier: 2, statusCode: 200, url: upsTrackingUrl(TRACKING_NUMBER), html: RENDERED_PAGE, cookies: [], capturedResponses: [captured],
      }));
      await expect(new UPSTracker({ timeoutMs: 2_000, trawl: new TrawlClient(TRAWL_URL) }).fetch(TRACKING_NUMBER)).rejects.toMatchObject(unavailable);
    }
    // An HTTP 428 is the firewall's challenge, not an outage: the rendered page still answers.
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
      tier: 2, statusCode: 200, url: upsTrackingUrl(TRACKING_NUMBER), html: RENDERED_PAGE, cookies: [], capturedResponses: [
        { url: STATUS_API, status: 428, headers: {}, body: '', truncated: false, base64Encoded: false, error: null },
      ],
    }));
    await expect(new UPSTracker({ timeoutMs: 2_000, trawl: new TrawlClient(TRAWL_URL) }).fetch(TRACKING_NUMBER)).resolves.toMatchObject({ tracking_source: 'rendered-page' });

    const fetcher = vi.fn<typeof fetch>(async (url) => {
      if (String(url) === STATUS_API) return new Response(outage('299', TRACKING_NUMBER), { headers: { 'Content-Type': 'application/json' } });
      const page = new Response(RENDERED_PAGE, { headers: { 'Set-Cookie': 'X-XSRF-TOKEN-ST=token; Domain=ups.com; Path=/' } });
      Object.defineProperty(page, 'url', { value: String(url) });
      return page;
    });
    const { recorder, records } = stepRecorder();
    await expect(new UPSTracker({ trawl: null, fetcher, recorder }).fetch(TRACKING_NUMBER)).rejects.toMatchObject(unavailable);
    expect(records).toEqual(['direct:indeterminate', 'lookup:direct:indeterminate']);
  });

  it('rejects a number that is not a UPS number before any request', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('must not fetch'));
    const lookup = new UPSTracker({ trawl: null }).fetch('1Z999');
    await expect(lookup).rejects.toThrow('UPS tracking numbers start with 1Z');
    await expect(lookup).rejects.toMatchObject({ kind: 'invalid_input' });
    // Before the lookup waits for its turn, so an ended signal does not hide it.
    await expect(new UPSTracker({ trawl: null }).fetch('H9000000000', { signal: AbortSignal.abort() }))
      .rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(new UPSTracker({ trawl: null }).fetch('80999999999999000')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('UPS rate limits', () => {
  const now = Date.parse('2026-08-04T06:00:00Z');
  const retryCases = [
    ['seconds', '60', 60_000],
    ['HTTP date', 'Tue, 04 Aug 2026 06:01:00 GMT', 60_000],
    ['past HTTP date', 'Tue, 04 Aug 2026 05:59:00 GMT', 0],
    ['absent hint', undefined, undefined],
    ['invalid hint', 'not a retry window', undefined],
  ] as const;

  it.each(retryCases)('preserves a direct page rate limit with %s', async (_name, hint, retryAfterMs) => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>throttled</html>', {
      status: 429, headers: hint === undefined ? {} : { 'Retry-After': hint },
    }));
    const { recorder, records } = stepRecorder();
    await expect(new UPSTracker({ trawl: null, fetcher, recorder }).fetch(TRACKING_NUMBER))
      .rejects.toMatchObject({ kind: 'rate_limited', status: 429, retryAfterMs });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(records).toEqual(['direct:rate_limited', 'lookup:direct:rate_limited']);
  });

  it.each(retryCases)('preserves a direct API rate limit with %s instead of reading the page', async (_name, hint, retryAfterMs) => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const fetcher = vi.fn<typeof fetch>(async (url) => String(url) === STATUS_API
      ? new Response('', { status: 429, headers: hint === undefined ? {} : { 'Retry-After': hint } })
      : directPage(String(url)));
    const { recorder, records } = stepRecorder();
    await expect(new UPSTracker({ trawl: null, fetcher, recorder }).fetch(TRACKING_NUMBER))
      .rejects.toMatchObject({ kind: 'rate_limited', status: 429, retryAfterMs });
    expect(fetcher.mock.calls.map(([url]) => String(url) === STATUS_API)).toEqual([false, true]);
    expect(records).toEqual(['direct:rate_limited', 'lookup:direct:rate_limited']);
  });

  it.each(['cached API', 'refresh page', 'refreshed API'] as const)('does not retry or discard a throttled %s session', async (phase) => {
    let lookup = 'warm';
    let apiCalls = 0;
    const fetcher = vi.fn<typeof fetch>(async (url) => {
      if (String(url) !== STATUS_API) {
        return lookup === 'throttle' && phase === 'refresh page'
          ? new Response('', { status: 429, headers: { 'Retry-After': '60' } })
          : directPage(String(url));
      }
      apiCalls += 1;
      if (lookup === 'throttle') {
        if (phase !== 'cached API' && apiCalls === 2) return new Response('', { status: 401 });
        return new Response('', { status: 429, headers: { 'Retry-After': '60' } });
      }
      return Response.json(fixture());
    });
    const { recorder, records } = stepRecorder();
    const tracker = new UPSTracker({ trawl: null, fetcher, recorder });
    await expect(tracker.fetch(TRACKING_NUMBER)).resolves.toMatchObject({ tracking_source: 'structured-web-response' });
    lookup = 'throttle';
    await expect(tracker.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', status: 429, retryAfterMs: 60_000 });
    const expected = phase === 'cached API' ? [false, true, true]
      : phase === 'refresh page' ? [false, true, true, false] : [false, true, true, false, true];
    expect(fetcher.mock.calls.map(([url]) => String(url) === STATUS_API)).toEqual(expected);
    // The caller decides when to check again. A throttle does not reject the jar.
    lookup = 'recovered';
    await expect(tracker.fetch(TRACKING_NUMBER)).resolves.toMatchObject({ tracking_source: 'structured-web-response' });
    expect(fetcher.mock.calls.map(([url]) => String(url) === STATUS_API)).toEqual([...expected, true]);
    expect(records).toEqual([
      'direct:ok', 'lookup:direct:ok', 'direct:rate_limited', 'lookup:direct:rate_limited', 'direct:ok', 'lookup:direct:ok',
    ]);
  });
});

describe('UPS captured response sequence', () => {
  function capture(status = 200, body: string | null = JSON.stringify(fixture()), overrides = {}) {
    return { url: STATUS_API, status, headers: {}, body, truncated: false, base64Encoded: false, error: null, ...overrides };
  }

  // A 500 holds the browser service it came through, so each case gets its own.
  let services = 0;
  function browser(capturedResponses: unknown[], extra = {}, endpoint = `${TRAWL_URL}/sequence-${services += 1}`) {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      tier: 3, statusCode: 200, html: RENDERED_PAGE, cookies: [], capturedResponses, ...extra,
    }));
    const { recorder, records } = stepRecorder();
    return { fetcher, records, tracker: new UPSTracker({ trawl: new TrawlClient(endpoint, fetcher), fetcher, recorder }) };
  }

  it('rests the browser service for five minutes after the status call answers HTTP 500', async () => {
    let now = Date.parse('2026-08-04T06:00:00Z');
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const endpoint = `${TRAWL_URL}/held`;
    const failed = browser([capture(), capture(500, '')], {}, endpoint);
    await expect(failed.tracker.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'indeterminate', status: 500 });
    // Another tracker on the same service, as another registry in the process, asks nothing meanwhile.
    now += STATUS_HOLD_MS - 1_000;
    const held = browser([capture()], {}, endpoint);
    const error = await held.tracker.fetch(TRACKING_NUMBER).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(UPSStatusHeldError);
    expect(error).toMatchObject({ kind: 'indeterminate', name: 'UPSStatusHeldError', heldMs: 1_000 });
    expect(held.fetcher).not.toHaveBeenCalled();
    expect(held.records).toEqual(['trawl:indeterminate', 'lookup:trawl:indeterminate']);
    // Another browser service is not held.
    await expect(browser([capture()]).tracker.fetch(TRACKING_NUMBER)).resolves.toMatchObject({ tracking_source: 'structured-web-response' });
    // Once the hold ends the browser is asked again.
    now += 1_000;
    await expect(held.tracker.fetch(TRACKING_NUMBER)).resolves.toMatchObject({ tracking_source: 'structured-web-response' });
    expect(held.fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['blocks the page until the tiers run out', { error: 'Max tier reached without success', timings: [{ tier: 2, status: 'blocked' }, { tier: 3, status: 'blocked' }] }],
    ['blocks the page until the deadline runs out', { error: 'Scrape deadline exceeded', timings: [{ tier: 2, status: 'blocked' }] }],
    ['fails the last tier otherwise', { error: 'Max tier reached without success', timings: [{ tier: 2, status: 'blocked' }, { tier: 3, status: 'error' }] }],
    ['fails every tier', { error: 'Max tier reached without success', timings: [{ tier: 2, status: 'error' }, { tier: 3, status: 'error' }] }],
  ])('rests the browser service after the page %s', async (name, reply) => {
    const endpoint = `${TRAWL_URL}/failed-${name.replaceAll(' ', '-')}`;
    const blocked = vi.fn<typeof fetch>().mockResolvedValue(Response.json(reply, { status: 500 }));
    const failed = new UPSTracker({ trawl: new TrawlClient(endpoint, blocked), fetcher: blocked });
    await expect(failed.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'indeterminate', status: 500 });
    const held = browser([capture()], {}, endpoint);
    await expect(held.tracker.fetch(TRACKING_NUMBER)).rejects.toBeInstanceOf(UPSStatusHeldError);
    expect(held.fetcher).not.toHaveBeenCalled();
  });

  it.each([
    ['another failure', { error: 'Browser pool exhausted' }],
    ['a failure before the browser', { error: 'Max tier reached without success', timings: [{ tier: 1, status: 'error' }] }],
  ])('does not rest the browser service after %s', async (name, reply) => {
    const endpoint = `${TRAWL_URL}/unblocked-${name.replaceAll(' ', '-')}`;
    const failing = vi.fn<typeof fetch>().mockResolvedValue(Response.json(reply, { status: 500 }));
    await expect(new UPSTracker({ trawl: new TrawlClient(endpoint, failing), fetcher: failing }).fetch(TRACKING_NUMBER))
      .rejects.toMatchObject({ status: 500 });
    const next = browser([capture()], {}, endpoint);
    await expect(next.tracker.fetch(TRACKING_NUMBER)).resolves.toMatchObject({ tracking_source: 'structured-web-response' });
  });

  it.each([429, 502, 503])('does not rest the browser service after HTTP %i', async (status) => {
    const endpoint = `${TRAWL_URL}/not-held-${status}`;
    await expect(browser([capture(status, '')], {}, endpoint).tracker.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ status });
    const next = browser([capture()], {}, endpoint);
    await expect(next.tracker.fetch(TRACKING_NUMBER)).resolves.toMatchObject({ tracking_source: 'structured-web-response' });
    expect(next.fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, 'challenge'], [403, 'challenge'], [419, 'challenge'], [429, 'rate_limited'],
    [404, 'indeterminate'], [410, 'indeterminate'], [500, 'indeterminate'], [503, 'maintenance'],
  ] as const)('keeps a newer HTTP %i refusal ahead of older JSON and rendered success', async (status, kind) => {
    const { tracker, fetcher, records } = browser([
      capture(), capture(status, null, { truncated: true, headers: { 'Retry-After': '60' } }),
    ]);
    await expect(tracker.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(records).toEqual([`trawl:${kind}`, `lookup:trawl:${kind}`]);
  });

  it.each([
    ['seconds', '60', 60_000],
    ['HTTP date', 'Tue, 04 Aug 2026 06:01:00 GMT', 60_000],
    ['invalid hint', 'not a retry window', undefined],
  ] as const)('retains a captured rate-limit retry hint from %s', async (_name, hint, retryAfterMs) => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-08-04T06:00:00Z'));
    const { tracker } = browser([capture(), capture(429, null, { headers: { 'rEtRy-AfTeR': hint } })]);
    await expect(tracker.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', status: 429, retryAfterMs });
  });

  it('reads the latest sequence past the earlier capture bound', async () => {
    const { tracker } = browser([
      capture(), ...Array.from({ length: 20 }, () => capture(428, '')),
      capture(429, '', { headers: { 'retry-after': '120' } }),
    ]);
    await expect(tracker.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 120_000 });
  });

  it('retains the newest refusal through the browser client capture bound', async () => {
    const { tracker, fetcher } = browser([
      ...Array.from({ length: 50 }, () => capture()),
      capture(429, '', { headers: { 'retry-after': '60' } }),
    ]);
    await expect(tracker.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', status: 429, retryAfterMs: 60_000 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('accepts a successful verification retry after an earlier refusal', async () => {
    const { tracker } = browser([capture(429, ''), capture()]);
    await expect(tracker.fetch(TRACKING_NUMBER)).resolves.toMatchObject({ tracking_source: 'structured-web-response' });
  });

  it('ignores refusals outside the exact status endpoint', async () => {
    const { tracker } = browser([capture(), capture(429, '', { url: `${STATUS_API}&unrelated=true` })]);
    await expect(tracker.fetch(TRACKING_NUMBER)).resolves.toMatchObject({ tracking_source: 'structured-web-response' });
  });

  it('uses the rendered page for a latest 428 instead of an older history', async () => {
    const { tracker } = browser([capture(), capture(428, '')]);
    await expect(tracker.fetch(TRACKING_NUMBER)).resolves.toMatchObject({ status: 'delivered', tracking_source: 'rendered-page' });
  });

  it.each([
    ['malformed JSON', capture(200, 'PRIVATE MALFORMED BODY')],
    ['invalid schema', capture(200, '[]')],
    ['wrong identity', capture(200, JSON.stringify(withScans([], { trackingNumber: BAD_CHECK_DIGIT })))],
    ['truncated body', capture(200, JSON.stringify(fixture()), { truncated: true })],
    ['missing body', capture(200, null)],
    ['encoded body', capture(200, JSON.stringify(fixture()), { base64Encoded: true })],
    ['body read failure', capture(200, null, { error: 'PRIVATE READ FAILURE' })],
  ])('retains the latest %s as schema failure instead of using old JSON or HTML', async (_name, latest) => {
    const { tracker, records } = browser([capture(), latest]);
    const error: unknown = await tracker.fetch(TRACKING_NUMBER).catch((failure: unknown) => failure);
    expect(error).toMatchObject({ kind: 'schema' });
    expect(String(error)).not.toContain('PRIVATE');
    expect(records).toEqual(['trawl:schema', 'lookup:trawl:schema']);
  });

  it.each(['60', 'Tue, 04 Aug 2026 06:01:00 GMT'])('preserves an outer-page 429 with Retry-After %s', async (hint) => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-08-04T06:00:00Z'));
    const { tracker, records } = browser([capture()], { statusCode: 429, responseHeaders: { 'Retry-After': hint } });
    await expect(tracker.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', status: 429, retryAfterMs: 60_000 });
    expect(records).toEqual(['trawl:rate_limited', 'lookup:trawl:rate_limited']);
  });

  it.each([401, 403])('preserves an outer-page HTTP %i challenge', async (statusCode) => {
    const { tracker } = browser([capture()], { statusCode });
    await expect(tracker.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'challenge', status: statusCode });
  });
});

describe('UPS lookup context', () => {
  /** A request that ends only when its signal aborts. */
  const held = (init?: RequestInit) => new Promise<Response>((_, reject) => {
    init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason as Error), { once: true });
  });

  it('answers a caller cancelled in the queue at once and leaves the next caller its turn', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementationOnce((_url, init) => held(init))
      .mockImplementation(async () => Response.json({ tier: 3, statusCode: 200, html: RENDERED_PAGE, cookies: [] }));
    const tracker = new UPSTracker({ trawl: new TrawlClient(TRAWL_URL, fetcher), fetcher });
    const first = new AbortController();
    const second = new AbortController();
    const running = tracker.fetch(TRACKING_NUMBER, { signal: first.signal });
    const queued = tracker.fetch(TRACKING_NUMBER, { signal: second.signal });
    const next = tracker.fetch(TRACKING_NUMBER);
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));

    second.abort(new Error('second caller left'));
    await expect(queued).rejects.toThrow('second caller left');

    first.abort(new Error('first caller left'));
    await expect(running).rejects.toThrow('first caller left');
    await expect(next).resolves.toMatchObject({ status: 'delivered' });
    // The cancelled turn passed without a request of its own.
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('ends a queued lookup when the budget its caller set is spent', async () => {
    const fetcher = vi.fn<typeof fetch>((_url, init) => held(init));
    const tracker = new UPSTracker({ trawl: new TrawlClient(TRAWL_URL, fetcher), fetcher });
    const first = new AbortController();
    const running = tracker.fetch(TRACKING_NUMBER, { signal: first.signal });

    await expect(tracker.fetch(TRACKING_NUMBER, { budgetMs: 40 }))
      .rejects.toMatchObject({ name: 'BudgetExceededError', kind: 'budget' });
    expect(fetcher).toHaveBeenCalledTimes(1);

    first.abort(new Error('first caller left'));
    await expect(running).rejects.toThrow('first caller left');
  });

  it('reports a browser service that outlasts the budget as a transport failure', async () => {
    const fetcher = vi.fn<typeof fetch>((_url, init) => held(init));
    const { recorder, records } = stepRecorder();

    await expect(new UPSTracker({ trawl: new TrawlClient(TRAWL_URL, fetcher), fetcher, recorder }).fetch(TRACKING_NUMBER, { budgetMs: 50 }))
      .rejects.toMatchObject({ name: 'UpstreamNetworkError', kind: 'transport' });
    expect(records).toEqual(['trawl:transport', 'lookup:trawl:transport']);
  });

  // The conformance test always configures a browser service, so it never runs this tier.
  it('bounds the plain HTTP tier by the budget and the signal without spoiling the next lookup', async () => {
    let answering = false;
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url) === STATUS_API) return answering ? Response.json(fixture()) : held(init);
      const page = new Response(RENDERED_PAGE, { headers: { 'Set-Cookie': 'X-XSRF-TOKEN-ST=token; Domain=ups.com; Path=/' } });
      Object.defineProperty(page, 'url', { value: String(url) });
      return page;
    });
    const tracker = new UPSTracker({ trawl: null, fetcher });

    // A spent budget ends the held status call; the page already fetched still answers.
    await expect(tracker.fetch(TRACKING_NUMBER, { budgetMs: 50 }))
      .resolves.toMatchObject({ tracking_source: 'rendered-page' });

    const controller = new AbortController();
    const cancelled = tracker.fetch(TRACKING_NUMBER, { signal: controller.signal });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4));
    controller.abort(new Error('caller left'));
    await expect(cancelled).rejects.toThrow('caller left');

    answering = true;
    await expect(tracker.fetch(TRACKING_NUMBER)).resolves.toMatchObject({ tracking_source: 'structured-web-response' });
    await expect(tracker.fetch(TRACKING_NUMBER)).resolves.toMatchObject({ tracking_source: 'structured-web-response' });
    // Neither unfinished session was kept; the one that answered serves the last lookup alone.
    expect(fetcher.mock.calls.map(([url]) => String(url) === STATUS_API))
      .toEqual([false, true, false, true, false, true, true]);
  });
});

describe('UPS rendered page', () => {
  it('verifies the requested number before reading the status banner', () => {
    expect(parseUPSTrackingHtml(RENDERED_PAGE, TRACKING_NUMBER)).toMatchObject({
      status: 'delivered',
      last_status_text: 'Delivered',
      events: [{ location: 'ZUERICH CH' }],
    });
    expect(() => parseUPSTrackingHtml('<body>another parcel</body>', TRACKING_NUMBER))
      .toThrow('UPS did not return the requested parcel');
  });

  it('marks the banner as a summary, so a provider may still supply the history', () => {
    const result = parseUPSTrackingHtml(RENDERED_PAGE, TRACKING_NUMBER);
    expect(result).toMatchObject({ status: 'delivered', last_update: null, summary_only: true });
    expect(result.events).toEqual([{ location: 'ZUERICH CH', description: 'Delivered', stage: 'delivered' }]);
  });

  it('writes the banner\'s place as the scans\' places, and keeps one without commas', () => {
    const place = (text: string) => parseUPSTrackingHtml(RENDERED_PAGE.replace('ZUERICH CH', text), TRACKING_NUMBER).events?.[0]?.location;
    expect(place('ZUERICH, CH')).toBe('Zuerich, Switzerland');
    expect(place('DES MOINES, IA, US')).toBe('Des Moines, IA, United States');
    expect(place('LOS ANGELES CA')).toBe('LOS ANGELES CA');
  });

  it('reads the ship-to town as the recipient\'s, never as the banner\'s place', () => {
    const result = parseUPSTrackingHtml(`
      <html><head><meta name="stapp-tracknum" content="${TRACKING_NUMBER}"></head>
      <body>
        <span id="stApp_nameKey">On the Way</span>
        <p id="stApp_txtAddress">EXAMPLE TOWN</p><p id="stApp_txtCountry">DE</p>
      </body></html>`, TRACKING_NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', receiver_address: 'EXAMPLE TOWN', destination_country: 'DE',
      events: [{ description: 'On the Way' }] });
    expect(result.events?.[0]?.location).toBeUndefined();
  });

  it('stages the banner by the milestone it names, the one scan without an activity code', () => {
    const banner = (name: string) => parseUPSTrackingHtml(`
      <html><head><meta name="stapp-tracknum" content="${TRACKING_NUMBER}"></head>
      <body><span id="stApp_nameKey">${name}</span></body></html>`, TRACKING_NUMBER).events?.[0];
    expect(parseUPSTrackingHtml(RENDERED_PAGE, TRACKING_NUMBER).events?.[0]).toMatchObject({ description: 'Delivered', stage: 'delivered' });
    expect(banner('Label Created')).toMatchObject({ stage: 'registered' });
    expect(banner('On the Way')).toMatchObject({ stage: 'in_transit' });
    expect(banner('Out for Delivery')).toMatchObject({ stage: 'out_for_delivery' });
    // Other wording keeps no stage, and the banner never carries a code.
    expect(banner('Delivery Attempted')).toMatchObject({ description: 'Delivery Attempted' });
    expect(banner('Delivery Attempted')?.stage).toBeUndefined();
    expect(banner('Delivered')).not.toHaveProperty('provider_code');
  });
});

it('never opens a plain HTTP session while a browser service is configured', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => String(url).includes('/scrape')
    ? Response.json({ tier: 3, statusCode: 200, html: RENDERED_PAGE, cookies: [] })
    : new Response('challenge', { status: 403 }));
  const tracker = new UPSTracker({ trawl: new TrawlClient(TRAWL_URL) });
  await tracker.fetch(TRACKING_NUMBER);
  await tracker.fetch(TRACKING_NUMBER);
  expect(fetcher.mock.calls.filter(([url]) => String(url).includes('ups.com'))).toHaveLength(0);
  expect(fetcher.mock.calls.filter(([url]) => String(url).includes('/scrape'))).toHaveLength(2);
});

describe('UPS rendered progress bar', () => {
  const page = (nameKey: string) => `
    <html><head><meta name="stapp-tracknum" content="${TRACKING_NUMBER}"></head>
    <body>
      <span id="stApp_nameKey">${nameKey}</span>
      <ups-ac-progress-bar id="stApp_shpmtProgress">
        <ol><li class="progress-step active" aria-current="true"></li><li class="progress-step inactive"></li></ol>
        <ol>
          <li class="progress-step active" aria-current="true"><button class="step-label"><span>Label Created </span></button><span class="sr-only">active</span></li>
          <li class="progress-step inactive"><button class="step-label"><span>On the Way </span></button><span class="sr-only">inactive</span></li>
          <li class="progress-step inactive"><button class="step-label"><span>Out for Delivery </span></button><span class="sr-only">inactive</span></li>
        </ol>
      </ups-ac-progress-bar>
    </body></html>`;

  it('reads only the active milestone, not every milestone still ahead', () => {
    expect(parseUPSTrackingHtml(page('Label Created'), TRACKING_NUMBER)).toMatchObject({
      status: 'pending',
      last_status_text: 'Label Created',
    });
    expect(parseUPSTrackingHtml(page(''), TRACKING_NUMBER)).toMatchObject({
      status: 'pending',
      last_status_text: 'Label Created',
    });
  });
});
