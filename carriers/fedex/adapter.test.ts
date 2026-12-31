import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { recognizeFromBrowserLookup, recognizeFromLookup } from '../../core/adapter/index.js';
import { TrawlClient } from '../../core/transport/index.js';
import { memoryRetryRouteTrialStore } from '../../core/transport/retryRouteTrial.js';
import {
  FedExTracker,
  fedexRetryTrial,
  adapter,
  fedexTrackingUrl,
  parseFedExTrackingHtml,
  parseFedExTrackingResponse,
} from './adapter.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { withReturnStates } from '../../core/status/returnState.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { FEDEX_CODE_STAGE, fedexScanStage, fedexStage, fedexStatus, statusMap } from './status.js';
import { readInBrowser } from './browser.js';
import { viewerText } from '../../testing/viewerText.js';

vi.mock('./browser.js', () => ({ readInBrowser: vi.fn() }));

// 999999999999 and 999999999998 are made-up numbers in FedEx's published
// format. No real shipment, recipient, signatory or session value appears in
// this file; the fixtures carry PRIVATE … placeholders instead.
const DELIVERED_NUMBER = '999999999999';
const IN_TRANSIT_NUMBER = '999999999998';
const HELD_NUMBER = '999999999996';
// Made-up Ground Economy numbers: a service type code, a Mailer ID of nines and
// a serial, closed by the check digit computed with 92 in front.
const GROUND_ECONOMY_NUMBER = '61299999999900000010';
const OTHER_GROUND_ECONOMY_NUMBER = '61299999999900000034';
const TRACK_API = 'https://api.fedex.com/track/v2/shipments';
const TRAWL_URL = 'http://trawl.internal:8191';
const BROWSER = 'ws://browser.test/synthetic';
const DELIVERED = JSON.parse(
  readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;
const IN_TRANSIT = JSON.parse(
  readFileSync(new URL('./fixtures/in-transit.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;
const HELD = JSON.parse(
  readFileSync(new URL('./fixtures/held.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;
const CAPABILITIES = (JSON.parse(
  readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'),
) as { capabilities: string[] }).capabilities;

function deliveredFixture(): Record<string, unknown> {
  return structuredClone(DELIVERED);
}

function inTransitFixture(): Record<string, unknown> {
  return structuredClone(IN_TRANSIT);
}

/** The held fixture's package, changed by `edit` first. */
function heldFixture(edit: (shipment: Record<string, unknown>) => void = () => {}): Record<string, unknown> {
  const payload = structuredClone(HELD);
  edit((payload.output as { packages: Record<string, unknown>[] }).packages[0]!);
  return payload;
}

/** A Ground Economy parcel with these scans, newest first: [date, code, status, details]. */
function groundEconomyFixture(scans: readonly (readonly [string, string, string, string])[], number = GROUND_ECONOMY_NUMBER): Record<string, unknown> {
  const payload = deliveredFixture();
  const shipment = (payload.output as { packages: Record<string, unknown>[] }).packages[0]!;
  shipment.trackingNbr = number;
  shipment.displayTrackingNbr = number;
  // The package status follows the newest scan.
  shipment.keyStatusCD = scans[0]?.[1] ?? '';
  shipment.keyStatus = scans[0]?.[2] ?? '';
  shipment.statusWithDetails = '';
  shipment.scanEventList = scans.map(([date, statusCD, status, scanDetails]) => ({
    date, time: '10:00:00', gmtOffset: '-05:00', scanLocation: 'EXAMPLE CITY, TN', status, statusCD, scanDetails,
  }));
  return payload;
}

const USPS_SCANS = [
  ['2026-06-08', 'DL', 'Delivered', 'Package delivered by U.S. Postal Service to addressee'],
  ['2026-06-08', 'OD', 'Out for delivery', 'Out for delivery with the U.S. Postal Service'],
  ['2026-06-07', 'AR', 'At U.S. Postal Service facility', `Accepted by U.S. Postal Service - Tracking ID 92${GROUND_ECONOMY_NUMBER}`],
  ['2026-06-05', 'DP', 'Departed FedEx location', ''],
  ['2026-06-04', 'PU', 'Picked up', ''],
] as const;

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

describe('FedEx status vocabulary', () => {
  it('maps the package code, the wording, and nothing else', () => {
    expect(FEDEX_CODE_STAGE.DL).toBe('delivered');
    expect(FEDEX_CODE_STAGE.OD).toBe('out_for_delivery');
    expect(FEDEX_CODE_STAGE.DE).toBe('failed_attempt');
    expect(FEDEX_CODE_STAGE.OC).toBe('registered');
    expect(fedexStage('Customer not available or business closed')).toBe('failed_attempt');
    // The way back is an exception until the shipper has the parcel.
    expect(fedexStage('Returning to shipper')).toBe('exception');
    expect(fedexStage('Returning package to shipper')).toBe('exception');
    expect(fedexStage('Unable to deliver shipment - Returned to shipper')).toBe('returned');
    expect(fedexStage('Clearance in progress')).toBe('customs');
    expect(fedexStage('Cleared customs')).toBe('in_transit');
    expect(fedexStage('In FedEx possession — At FedEx location')).toBe('accepted');
    expect(fedexStage('In FedEx possession — Package available for clearance')).toBe('customs');
    expect(fedexScanStage('IT', 'On the way — Package available for clearance')).toBe('customs');
    expect(fedexScanStage('IT', 'On the way')).toBe('in_transit');
    expect(fedexStage('International shipment release - Import')).toBe('in_transit');
    expect(fedexStage('International shipment release - Export')).toBe('in_transit');
    expect(fedexStage('At FedEx origin facility')).toBe('in_transit');
    expect(fedexStage('Left FedEx origin facility')).toBe('in_transit');
    expect(fedexStage('Delivery option requested')).toBe('in_transit');
    // A later delivery day asked for is no failed delivery, under the delivery-exception code too.
    expect(fedexStage('Future Delivery Requested')).toBe('in_transit');
    expect(fedexStage('Delivery exception — A request was made to change this delivery date.')).toBe('in_transit');
    expect(fedexScanStage('DE', 'Delivery exception Future delivery requested')).toBe('in_transit');
    expect(fedexScanStage('DE', 'Delivery exception Customer not available or business closed')).toBe('failed_attempt');
    expect(fedexScanStage('PU', 'Picked up Future delivery requested')).toBe('accepted');
    expect(FEDEX_CODE_STAGE.AS).toBe('in_transit');
    expect(fedexStage('Address corrected')).toBe('in_transit');
    // A delivery left at the door stays a delivery.
    expect(fedexStage('Delivered — Left at front door. Package delivered to recipient address')).toBe('delivered');
    expect(fedexStatus('DL', 'On FedEx vehicle for delivery')).toBe('delivered');
    expect(fedexStatus('OD', 'Delivered')).toBe('out_for_delivery');
    // Unrecognized wording only means "moving" once the shipment has scans.
    expect(fedexStatus('XX', 'Wording FedEx has not used before')).toBe('unknown');
    expect(fedexStatus('XX', 'Wording FedEx has not used before', true)).toBe('in_transit');
    expect(fedexStage('Wording FedEx has not used before')).toBeNull();
    // The package summary stored as a row without a code: its code or the newest scan stages it, not its words.
    expect(fedexStage('We have your package')).toBeNull();
    expect(statusMapAnswer({ carrier: 'fedex', providerCode: null, description: 'We have your package' })).toMatchObject({ kind: 'intentional_gap' });
  });

  it("reads the scan codes of FedEx's developer guide, and the details that change what a code says", () => {
    // Appendix Q of the Web Services developer guide lists each scan code with its messages and exception details.
    const guide: [string, string, string][] = [
      ['RS', 'Returning package to shipper', 'exception'],
      ['RS', 'Returning package to shipper — Incorrect address or recipient moved', 'exception'],
      ['DL', 'Delivered — Package returned to shipper', 'returned'],
      ['DL', 'Delivered — Delivered to address other than recipient', 'delivered'],
      ['TR', 'Delivered to interline carrier — Airline', 'in_transit'],
      ['AF', 'At local facility — On trailer 1 Manifest Number 2', 'in_transit'],
      ['CD', 'Clearance delay — Ready for pickup by Mexico broker', 'customs'],
      ['CD', 'Clearance delay — A completed Tax Exception Form is Required', 'customs'],
      ['CD', 'Clearance delay — Shipment being returned to shipper', 'exception'],
      ['HP', 'Held at local facility for recipient pickup', 'ready_for_pickup'],
      ['DE', 'Delivery exception — Rerouted to revised delivery address', 'in_transit'],
      ['DE', 'Delivery exception — Unable to hold at FedEx facility for recipient pickup', 'exception'],
      ['DE', 'Delivery exception — Returned to facility for inspection', 'exception'],
      ['DE', 'Delivery exception — P.O. Box package available for pickup at local Post Office', 'ready_for_pickup'],
      ['DE', 'Delivery exception — Refused by recipient', 'failed_attempt'],
      ['DE', 'Delivery Delay — Destination weather', 'exception'],
      ['OX', 'Shipment information sent to U.S. Postal Service', 'registered'],
    ];
    expect(guide.map(([code, words]) => [code, words, fedexScanStage(code, words)])).toEqual(guide);
    // Stored or relayed without their code.
    expect(fedexStage('Delivered to interline carrier')).toBe('in_transit');
    expect(fedexStage('Held at local facility for recipient pickup')).toBe('ready_for_pickup');
    expect(fedexStage('Unable to hold at FedEx facility for recipient pickup')).toBe('exception');
    expect(fedexStage('Clearance delay — Ready for pickup by Mexico broker')).toBe('customs');
    expect(fedexStage('P.O. Box package available for pickup at local Post Office')).toBe('ready_for_pickup');
    expect(fedexStage('Shipment cancelled by sender')).toBe('exception');
  });

  it('reads the scans after "Returning package to shipper" as the way back, and its delivery as the return', () => {
    const payload = inTransitFixture();
    const shipment = (payload.output as { packages: { scanEventList: Record<string, string>[] }[] }).packages[0]!;
    const [last, ...earlier] = shipment.scanEventList;
    const scan = (hour: string, statusCD: string, status: string, scanDetails = '') => ({ ...last!, time: `${hour}:00:00`, statusCD, status, scanDetails });
    shipment.scanEventList = [scan('21', 'DP', 'Departed FedEx hub'), scan('20', 'RS', 'Returning package to shipper', 'Shipment refused by recipient'), ...earlier];
    const back = withReturnStates(parseFedExTrackingResponse(payload, IN_TRANSIT_NUMBER));
    // The day FedEx planned was the recipient's.
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception', expected_delivery: null });
    expect(back.events!.slice(0, 2).map(({ description, stage, return_state }) => [description, stage, return_state])).toEqual([
      ['Departed FedEx hub', 'exception', 'under_way'],
      ['Returning package to shipper — Shipment refused by recipient', 'exception', 'under_way'],
    ]);
    expect(back.events![2]!.return_state).toBeUndefined();
    // The label of a number the reply leaves out is no reason.
    const told = (details: string) => parseFedExTrackingResponse({ output: { packages: [{ ...shipment, scanEventList: [scan('20', 'RS', 'Returning package to shipper', details), ...earlier] }] } }, IN_TRANSIT_NUMBER).events![0]!.description;
    expect(told('Return tracking number')).toBe('Returning package to shipper');
    expect(told('Return tracking number 000000000000')).toBe('Returning package to shipper — Return tracking number 000000000000');
    shipment.scanEventList.unshift(scan('22', 'DL', 'Delivered'));
    Object.assign(shipment, { keyStatus: 'Delivered', keyStatusCD: 'DL' });
    const home = parseFedExTrackingResponse(payload, IN_TRANSIT_NUMBER);
    expect(home).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(home.events![0]).toMatchObject({ stage: 'returned' });
    expect(home).not.toHaveProperty('delivered_at');
  });

  it('reads a hold at location as ready for pickup only once the parcel waits there', () => {
    expect(FEDEX_CODE_STAGE.HL).toBe('ready_for_pickup');
    expect(FEDEX_CODE_STAGE.HP).toBe('ready_for_pickup');
    expect(FEDEX_CODE_STAGE.RR).toBe('in_transit');
    expect(FEDEX_CODE_STAGE.HA).toBe('in_transit');
    expect(fedexStatus('HL', 'Wording FedEx has not used before')).toBe('out_for_delivery');
    expect(fedexStage('Ready for pickup')).toBe('ready_for_pickup');
    // A hold for a problem keeps its exception reading.
    expect(fedexStatus('SE', 'Shipment exception — held at FedEx location')).toBe('exception');
    expect(fedexStage('Package held at FedEx location')).toBe('exception');
  });
});

describe('FedEx structured response', () => {
  it('projects the delivered scan history with per-scan offsets', () => {
    const result = parseFedExTrackingResponse(deliveredFixture(), DELIVERED_NUMBER);
    expect(result).toMatchObject({
      status: 'delivered',
      current_stage: 'delivered',
      last_status_text: 'Delivered',
      last_update: '2026-09-02T11:58:00+02:00',
      delivered_at: '2026-09-02T11:58:00+02:00',
      expected_delivery: null,
      receiver_address: 'ZUERICH',
      destination_country: 'CH',
      signed_by: 'PRIVATE RECIPIENT',
    });
    expect(result).not.toHaveProperty('receiver_name');
    expect(result.events).toEqual([
      { time: '2026-09-02T11:58:00+02:00', location: 'ZUERICH, CH', description: 'Delivered — Signed for by: PRIVATE RECIPIENT', provider_code: 'DL', stage: 'delivered' },
      { time: '2026-09-01T08:12:00+02:00', location: 'KOELN, DE', description: 'Departed FedEx location', provider_code: 'DP', stage: 'in_transit' },
      { local_time: '2026-08-31', location: 'SEOUL, KR', description: 'Picked up', provider_code: 'PU', stage: 'accepted' },
      { time: '2026-08-30T09:05:00+09:00', location: 'SEOUL, KR', description: 'Shipment information sent to FedEx', provider_code: 'OC', stage: 'registered' },
    ]);
    // The pickup, dated by its day alone, starts that day on its place's clock, not on the catalog's UTC.
    expect(result.timezone).toBe('Asia/Seoul');
  });

  it('projects an out-for-delivery parcel with its estimate', () => {
    const result = parseFedExTrackingResponse(inTransitFixture(), IN_TRANSIT_NUMBER);
    expect(result).toMatchObject({
      status: 'out_for_delivery',
      current_stage: 'out_for_delivery',
      last_status_text: 'On FedEx vehicle for delivery',
      last_update: '2026-09-25T09:04:00+02:00',
      expected_delivery: '2026-09-25',
    });
    expect(result.events).toHaveLength(4);
    expect(result.events?.[0]).toMatchObject({ stage: 'out_for_delivery' });
    expect(result).not.toHaveProperty('delivered_at');
  });

  it('reads the delivery window the page gives on the estimated day', () => {
    /** The in-transit parcel with this window, on the fixture's 25 September by default. */
    const estimate = (start: string, end: string, day = '2026-09-25T18:00:00+02:00') => {
      const payload = inTransitFixture() as { output: { packages: [Record<string, unknown>] } };
      const [shipment] = payload.output.packages;
      shipment.estDeliveryDt = day;
      shipment.estDelTimeWindow = { estDelTmWindowStart: start, estDelTmWindowEnd: end,
        displayEstDelTmWindowTmStart: '', displayEstDelTmWindowTmEnd: '', preDeliveryConfirmationAvailable: false };
      const result = parseFedExTrackingResponse(payload, IN_TRANSIT_NUMBER);
      return [result.expected_delivery_from ?? null, result.expected_delivery];
    };
    expect(estimate('2026-09-25T08:30:00+02:00', '2026-09-25T12:30:00+02:00'))
      .toEqual(['2026-09-25T08:30:00+02:00', '2026-09-25T12:30:00+02:00']);
    // No window, one end, a window on another day or one that ends before it starts: the day alone.
    expect(estimate('', '')).toEqual([null, '2026-09-25']);
    expect(estimate('', '2026-09-25T12:30:00+02:00')).toEqual([null, '2026-09-25']);
    expect(estimate('2026-09-26T08:30:00+02:00', '2026-09-26T12:30:00+02:00')).toEqual([null, '2026-09-25']);
    expect(estimate('2026-09-25T12:30:00+02:00', '2026-09-25T08:30:00+02:00')).toEqual([null, '2026-09-25']);
    // Without an estimated day, the window stands on its own.
    expect(estimate('2026-09-25T08:30:00+02:00', '2026-09-25T12:30:00+02:00', ''))
      .toEqual(['2026-09-25T08:30:00+02:00', '2026-09-25T12:30:00+02:00']);
  });

  it('reads a parcel scanned in after the day\'s cutoff as picked up, not as delayed', () => {
    /** A parcel whose newest scan is `newest`, with this package wording and code. */
    const cutoff = (newest: readonly [string, string, string, string], details = '', code = 'DY', keyStatus = 'We have your package') => {
      const payload = groundEconomyFixture([newest, ['2026-06-04', 'OC', 'Shipment information sent to FedEx', '']], DELIVERED_NUMBER);
      const shipment = (payload.output as { packages: Record<string, unknown>[] }).packages[0]!;
      shipment.keyStatusCD = code;
      shipment.keyStatus = keyStatus;
      shipment.statusWithDetails = details;
      return parseFedExTrackingResponse(payload, DELIVERED_NUMBER);
    };
    const pickup = ['2026-06-05', 'PU', 'Picked up', 'Package received after FedEx cutoff'] as const;
    const result = cutoff(pickup);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map',
      last_status_text: 'We have your package' });
    expect(result.events?.[0]).toMatchObject({ description: 'Picked up — Package received after FedEx cutoff', stage: 'accepted' });
    // The same wording under the in-transit code, staged by the code.
    expect(cutoff(['2026-06-05', 'AR', 'Arrived at FedEx location', ''], '', 'IT'))
      .toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    // Under a code the map does not know, the newest scan leads: FedEx has the parcel at one of its locations.
    expect(cutoff(['2026-06-05', 'IP', 'In FedEx possession', 'At FedEx location'], '', 'IP'))
      .toMatchObject({ status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map' });
    // A delay the wording names, or the flag on any other newest scan, stays an exception.
    expect(cutoff(pickup, 'Delay: weather')).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(cutoff(['2026-06-05', 'DP', 'Left FedEx origin facility', ''])).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(cutoff(['2026-06-05', 'PU', 'Picked up', ''])).toMatchObject({ status: 'exception', current_stage: 'exception' });
    // A drop-off after the location's last pickup of the day.
    const lateDropOff = ['2026-06-05', 'DO', 'Dropped off at FedEx Facility',
      'Package received after final location pickup has occurred. Scheduled for pickup next business day.'] as const;
    const dropOff = cutoff(lateDropOff);
    expect(dropOff).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
    expect(dropOff.events?.[0]).toMatchObject({ provider_code: 'DO', stage: 'accepted' });
    // FedEx can flag it as a shipment exception instead, under the status "At dropoff point".
    expect(cutoff(lateDropOff, 'At dropoff point: 6/05/2026 2:55 pm; MEMPHIS, TN', 'SE', 'At dropoff point'))
      .toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_status_text: 'At dropoff point' });
    expect(cutoff(['2026-06-05', 'DP', 'Left FedEx origin facility', ''], '', 'SE')).toMatchObject({ status: 'exception', current_stage: 'exception' });
    // A cancellation is not explained by a late drop-off.
    expect(cutoff(lateDropOff, '', 'CA', 'Shipment cancelled')).toMatchObject({ status: 'exception', current_stage: 'exception' });
  });

  it('reads a later delivery day asked for under the delivery-exception code as the newest scan, in transit at most', () => {
    const requested = (scans: readonly (readonly [string, string, string, string])[]) => {
      const payload = groundEconomyFixture(scans, DELIVERED_NUMBER);
      const shipment = (payload.output as { packages: Record<string, unknown>[] }).packages[0]!;
      Object.assign(shipment, { keyStatusCD: 'DE', keyStatus: 'Delivery exception', statusWithDetails: 'Future delivery requested' });
      return parseFedExTrackingResponse(payload, DELIVERED_NUMBER);
    };
    const picked = ['2026-06-04', 'PU', 'Picked up', ''] as const;
    const result = requested([['2026-06-05', 'DE', 'Delivery exception', 'Future delivery requested'], picked]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Delivery exception' });
    expect(result.events?.map((event) => [event.description, event.provider_code, event.stage])).toEqual([
      ['Delivery exception — Future delivery requested', 'DE', 'in_transit'],
      ['Picked up', 'PU', 'accepted'],
    ]);
    // A parcel on its way out for delivery goes back to transit; one only picked up stays so.
    expect(requested([['2026-06-05', 'OD', 'On FedEx vehicle for delivery', ''], picked])).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(requested([['2026-06-05', 'PU', 'Picked up', 'Future delivery requested']])).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
  });

  it('reads a pickup FedEx records after the parcel moved as transit, and the first one as the acceptance', () => {
    const read = (scans: readonly (readonly [string, string, string, string])[], code = 'IT', keyStatus = 'On the way') => {
      const payload = groundEconomyFixture(scans, DELIVERED_NUMBER);
      Object.assign((payload.output as { packages: Record<string, unknown>[] }).packages[0]!, { keyStatusCD: code, keyStatus, statusWithDetails: '' });
      const result = parseFedExTrackingResponse(payload, DELIVERED_NUMBER);
      return { stage: result.current_stage, scans: result.events?.map((event) => [event.provider_code, event.stage]) };
    };
    const picked = (day: string) => [day, 'PU', 'Picked up', ''] as const;
    const left = ['2026-06-05', 'DP', 'Left FedEx origin facility', ''] as const;
    const label = ['2026-06-03', 'OC', 'Shipment information sent to FedEx', ''] as const;
    expect(read([picked('2026-06-06'), left, picked('2026-06-04'), label], 'PU', 'Picked up')).toEqual({ stage: 'in_transit',
      scans: [['PU', 'in_transit'], ['DP', 'in_transit'], ['PU', 'accepted'], ['OC', 'registered']] });
    // An option asked for before the pickup moves nothing.
    expect(read([picked('2026-06-04'), ['2026-06-04', 'RR', 'Delivery option requested', ''], label], 'PU', 'Picked up').stage).toBe('accepted');
  });

  it('reads a parcel available for clearance after its import release as going on, and an address found incorrect before a round as a problem', () => {
    const read = (scans: readonly (readonly [string, string, string, string])[]) => {
      const payload = groundEconomyFixture(scans, DELIVERED_NUMBER);
      Object.assign((payload.output as { packages: Record<string, unknown>[] }).packages[0]!, { statusWithDetails: `${scans[0]![2]}; ${scans[0]![3]}` });
      const result = parseFedExTrackingResponse(payload, DELIVERED_NUMBER);
      return [result.current_stage, result.status, result.events?.map((event) => event.stage)];
    };
    const released = (day: string, way = 'Import') => [day, 'CC', `International shipment release - ${way}`, ''] as const;
    const available = ['2026-06-05', 'IT', 'On the way', 'Package available for clearance'] as const;
    const picked = ['2026-06-03', 'PU', 'Picked up', ''] as const;
    for (const day of ['2026-06-04', '2026-06-05']) {
      expect(read([available, released(day), picked])).toEqual(['in_transit', 'in_transit', ['in_transit', 'in_transit', 'accepted']]);
    }
    expect(read([available, released('2026-06-04', 'Export'), picked])).toEqual(['customs', 'in_transit', ['customs', 'in_transit', 'accepted']]);
    expect(read([released('2026-06-06'), available, picked])).toEqual(['in_transit', 'in_transit', ['in_transit', 'customs', 'accepted']]);
    const incorrect = ['2026-06-06', 'DE', 'Delivery exception', 'Incorrect address - Apartment/Suite number'] as const;
    const round = ['2026-06-06', 'OD', 'On FedEx vehicle for delivery', ''] as const;
    expect(read([incorrect, picked])).toEqual(['exception', 'exception', ['exception', 'accepted']]);
    expect(read([incorrect, round, picked])).toEqual(['failed_attempt', 'exception', ['failed_attempt', 'out_for_delivery', 'accepted']]);
  });

  it('reads an import held at customs, on each country\'s clock, until its release and its delivery', () => {
    const scan = (date: string, time: string, gmtOffset: string, scanLocation: string, statusCD: string, status: string, scanDetails = '') =>
      ({ date, time, gmtOffset, scanLocation, status, statusCD, scanDetails });
    const scans = [
      scan('2026-09-05', '10:26:00', '+02:00', 'ZUERICH CH', 'DL', 'Delivered', 'Left at front door. Signature Service not requested.'),
      scan('2026-09-05', '08:02:00', '+02:00', 'ZUERICH CH', 'OD', 'On FedEx vehicle for delivery'),
      scan('2026-09-04', '15:40:00', '+02:00', 'BASEL CH', 'CC', 'International shipment release - Import'),
      scan('2026-09-03', '11:17:00', '+02:00', 'BASEL CH', 'CD', 'Clearance delay - Import', 'In clearance process.'),
      scan('2026-09-02', '05:33:00', '+02:00', 'BASEL CH', 'CP', 'Clearance in progress'),
      scan('2026-09-01', '20:48:00', '-05:00', 'MEMPHIS, TN', 'DP', 'Departed FedEx location'),
      scan('2026-08-31', '16:05:00', '-05:00', 'EXAMPLE CITY, TN', 'PU', 'Picked up'),
    ];
    const read = (from: number) => {
      const payload = deliveredFixture(), newest = scans[from]!;
      Object.assign((payload.output as { packages: Record<string, unknown>[] }).packages[0]!, { keyStatusCD: newest.statusCD, keyStatus: newest.status,
        statusWithDetails: [newest.status, newest.scanDetails].filter(Boolean).join('; '), scanEventList: scans.slice(from) });
      return parseFedExTrackingResponse(payload, DELIVERED_NUMBER);
    };
    const held = read(3);
    expect(held).toMatchObject({ status: 'in_transit', current_stage: 'customs', last_update: '2026-09-03T11:17:00+02:00' });
    expect(held.events?.map((event) => [event.time, event.stage])).toEqual([
      ['2026-09-03T11:17:00+02:00', 'customs'], ['2026-09-02T05:33:00+02:00', 'customs'],
      ['2026-09-01T20:48:00-05:00', 'in_transit'], ['2026-08-31T16:05:00-05:00', 'accepted'],
    ]);
    expect(read(2)).toMatchObject({ current_stage: 'in_transit' });
    expect(read(0).events?.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'customs', 'customs', 'in_transit', 'accepted']);
    expect(read(0)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
  });

  it('reads a delivery date FedEx moved as the newest scan says, unless the details name a problem', () => {
    /** A parcel whose newest scan is `newest`, flagged delayed under the page's "Delivery updated". */
    const moved = (newest: readonly [string, string, string, string], details = '', code = 'DY') => {
      const payload = groundEconomyFixture([newest, ['2026-06-04', 'OC', 'Shipment information sent to FedEx', '']], DELIVERED_NUMBER);
      const shipment = (payload.output as { packages: Record<string, unknown>[] }).packages[0]!;
      Object.assign(shipment, { keyStatusCD: code, keyStatus: 'Delivery updated', statusWithDetails: details });
      return parseFedExTrackingResponse(payload, DELIVERED_NUMBER);
    };
    const local = moved(['2026-06-05', 'AR', 'At local FedEx facility', '']);
    expect(local).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Delivery updated' });
    expect(local.events?.[0]).toMatchObject({ provider_code: 'AR', stage: 'in_transit' });
    expect(moved(['2026-06-05', 'OD', 'On FedEx vehicle for delivery', ''])).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    // A scan of a problem stays one, and so does a delay the details name, or another code under the label.
    expect(moved(['2026-06-05', 'DE', 'Delivery exception', 'Customer not available or business closed'])).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    expect(moved(['2026-06-05', 'AR', 'At local FedEx facility', ''], 'Delay: weather')).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(moved(['2026-06-05', 'AR', 'At local FedEx facility', ''], '', 'SE')).toMatchObject({ status: 'exception', current_stage: 'exception' });
    // Under that code, a delivery FedEx arranges with the shipper is an appointment: the newest scan leads.
    expect(moved(['2026-06-05', 'AR', 'At FedEx origin facility', 'We are working with the shipper to schedule your delivery'],
      'Delivery updated; EXAMPLE CITY, TN; We have worked with the shipper to schedule your delivery', 'SE'))
      .toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Delivery updated' });
  });

  it('orders scans by their instant, not by their local date, and an undated scan last', () => {
    const payload = inTransitFixture();
    const shipment = (payload.output as { packages: Record<string, unknown>[] }).packages[0]!;
    const scan = (date: string, time: string, gmtOffset: string, scanLocation: string, status: string, statusCD: string) =>
      ({ date, time, gmtOffset, scanLocation, status, statusCD, scanDetails: '' });
    shipment.scanEventList = [
      scan('', '', '', 'EXAMPLE CITY, TN', 'Shipment information sent to FedEx', 'OC'),
      // 14:00 UTC, the older scan despite its later local date.
      scan('2026-09-11', '00:00:00', '+10:00', 'SYDNEY, AU', 'Departed FedEx location', 'DP'),
      // 15:00 UTC.
      scan('2026-09-10', '05:00:00', '-10:00', 'HONOLULU, HI', 'Arrived at FedEx location', 'AR'),
    ];
    const result = parseFedExTrackingResponse(payload, IN_TRANSIT_NUMBER);
    expect(result.events?.map((event) => event.time))
      .toEqual(['2026-09-10T05:00:00-10:00', '2026-09-11T00:00:00+10:00', undefined]);
    expect(result.last_update).toBe('2026-09-10T05:00:00-10:00');
  });

  it('puts a scan FedEx labels with the offset its place took after it back on that place\'s clock', () => {
    const payload = inTransitFixture();
    const shipment = (payload.output as { packages: Record<string, unknown>[] }).packages[0]!;
    const scan = (date: string, time: string, gmtOffset: string, scanLocation: string, status: string, statusCD: string) =>
      ({ date, time, gmtOffset, scanLocation, status, statusCD, scanDetails: '' });
    // Live shape: scans FedEx recorded after Paris went back to +01:00 came
    // labelled +01:00, those it had recorded before as +02:00.
    shipment.scanEventList = [
      // The repeated hour may be its second occurrence.
      scan('2026-10-25', '02:30:00', '+01:00', 'EXAMPLE CITY FR', 'On the way', 'IT'),
      scan('2026-10-25', '01:33:00', '+01:00', 'EXAMPLE CITY FR', 'On the way', 'IT'),
      scan('2026-10-24', '20:00:00', '+01:00', 'EXAMPLE CITY FR', 'Departed FedEx hub', 'DP'),
      scan('2026-10-24', '18:36:00', '+02:00', 'EXAMPLE CITY FR', 'On the way', 'IT'),
      // Spain's islands keep their own clock.
      scan('2026-10-23', '10:00:00', '+01:00', 'EXAMPLE CITY ES', 'On the way', 'IT'),
    ];
    const read = (at: string) => parseFedExTrackingResponse(payload, IN_TRANSIT_NUMBER, Date.parse(at)).events?.map((event) => event.time);
    expect(read('2026-10-25T18:32:00Z')).toEqual([
      '2026-10-25T02:30:00+01:00', '2026-10-25T01:33:00+02:00', '2026-10-24T20:00:00+02:00',
      '2026-10-24T18:36:00+02:00', '2026-10-23T10:00:00+01:00',
    ]);
    // Read before the change, no label is the place's offset since.
    expect(read('2026-10-24T12:00:00Z')).toEqual([
      '2026-10-25T02:30:00+01:00', '2026-10-25T01:33:00+01:00', '2026-10-24T20:00:00+01:00',
      '2026-10-24T18:36:00+02:00', '2026-10-23T10:00:00+01:00',
    ]);
  });

  it('reads a delivery kept with +00:00 for its offset on the clock of its place', () => {
    const read = (date: string, scanLocation: string, time = '13:37:00') => {
      const payload = inTransitFixture();
      const shipment = (payload.output as { packages: Record<string, unknown>[] }).packages[0]!;
      Object.assign(shipment, {
        keyStatus: 'Delivered', keyStatusCD: 'DL', actDeliveryDt: `${date}T${time}+00:00`,
        scanEventList: [{ date, time, gmtOffset: '+00:00', scanLocation, status: 'Delivered', statusCD: 'DL', scanDetails: '' }],
      });
      const result = parseFedExTrackingResponse(payload, IN_TRANSIT_NUMBER, Date.parse('2026-12-20T12:00:00Z'));
      const [scan] = result.events ?? [];
      return [scan?.time ?? null, scan?.local_time ?? null, result.last_update, result.delivered_at ?? null];
    };
    const at = (time: string) => [time, null, time, time];
    expect(read('2026-02-03', 'RALEIGH, NC')).toEqual(at('2026-02-03T13:37:00-05:00'));
    expect(read('2026-07-03', 'STOCKHOLM SE')).toEqual(at('2026-07-03T13:37:00+02:00'));
    // Both ends of Tennessee, which keeps two clocks.
    expect(read('2026-02-03', 'KNOXVILLE, TN')).toEqual(at('2026-02-03T13:37:00-05:00'));
    expect(read('2026-02-03', 'MEMPHIS, TN')).toEqual(at('2026-02-03T13:37:00-06:00'));
    // A town no list knows leaves the wall clock.
    expect(read('2026-02-03', 'QXZVILLE, TN')).toEqual([null, '2026-02-03T13:37:00', null, null]);
    // +00:00 is Britain's own offset in winter, and the Canaries'.
    expect(read('2026-02-03', 'LONDON GB')).toEqual(at('2026-02-03T13:37:00Z'));
    expect(read('2026-07-03', 'LONDON GB')).toEqual(at('2026-07-03T13:37:00+01:00'));
    expect(read('2026-02-03', 'LAS PALMAS ES')).toEqual(at('2026-02-03T13:37:00Z'));
  });

  it('keeps a parcel delivered when an option is asked for after its delivery', () => {
    const payload = inTransitFixture();
    const shipment = (payload.output as { packages: Record<string, unknown>[] }).packages[0]!;
    const scan = (time: string, status: string, statusCD: string) =>
      ({ date: '2026-10-28', time, gmtOffset: '+01:00', scanLocation: 'EXAMPLE CITY FR', status, statusCD, scanDetails: '' });
    shipment.scanEventList = [
      scan('13:04:00', 'Delivery option requested', 'RR'), scan('12:02:00', 'Delivered', 'DL'),
      scan('10:56:00', 'On FedEx vehicle for delivery', 'OD'), scan('09:00:00', 'Delivery option requested', 'RR'),
    ];
    const result = parseFedExTrackingResponse(payload, IN_TRANSIT_NUMBER);
    expect(result.events?.map((event) => [event.stage, event.stage_source])).toEqual([
      ['delivered', 'none'], ['delivered', undefined], ['out_for_delivery', undefined], ['in_transit', undefined],
    ]);
  });

  it('drops a generic "On the way" beside a specific scan at its instant and place', () => {
    const payload = inTransitFixture();
    const shipment = (payload.output as { packages: Record<string, unknown>[] }).packages[0]!;
    const scan = (time: string, scanLocation: string, status: string, statusCD: string) =>
      ({ date: '2026-10-28', time, gmtOffset: '+01:00', scanLocation, status, statusCD, scanDetails: '' });
    shipment.scanEventList = [
      scan('20:13:00', 'EXAMPLE CITY FR', 'On the way', 'IT'),
      scan('20:13:00', 'EXAMPLE CITY FR', 'Departed FedEx hub', 'DP'),
      scan('20:13:00', 'OTHER CITY FR', 'On the way', 'IT'),
      scan('09:00:00', 'EXAMPLE CITY FR', 'On the way', 'IT'),
    ];
    const result = parseFedExTrackingResponse(payload, IN_TRANSIT_NUMBER);
    expect(result.events?.map((event) => [event.description, event.location])).toEqual([
      ['Departed FedEx hub', 'EXAMPLE CITY FR'],
      ['On the way', 'OTHER CITY FR'],
      ['On the way', 'EXAMPLE CITY FR'],
    ]);
  });

  it('keeps a scan in its detailed words when FedEx lists it bare too at its instant and place', () => {
    const payload = inTransitFixture();
    const shipment = (payload.output as { packages: Record<string, unknown>[] }).packages[0]!;
    const scan = (time: string, scanLocation: string, scanDetails: string, statusCD = 'AR') =>
      ({ date: '2026-10-28', time, gmtOffset: '+01:00', scanLocation, status: 'At local FedEx facility', statusCD, scanDetails });
    const detail = 'Your package is expected to arrive on the scheduled delivery date';
    shipment.scanEventList = [
      scan('10:26:00', 'EXAMPLE CITY FR', ''),
      scan('10:26:00', 'EXAMPLE CITY FR', detail),
      scan('10:26:00', 'OTHER CITY FR', ''),
      scan('09:00:00', 'EXAMPLE CITY FR', ''),
    ];
    const result = parseFedExTrackingResponse(payload, IN_TRANSIT_NUMBER);
    expect(result.events?.map((event) => [event.description, event.location])).toEqual([
      [`At local FedEx facility — ${detail}`, 'EXAMPLE CITY FR'],
      ['At local FedEx facility', 'OTHER CITY FR'],
      ['At local FedEx facility', 'EXAMPLE CITY FR'],
    ]);
  });

  it('keeps the day of a scan FedEx dates without a time, in its place, instead of a midnight', () => {
    const payload = inTransitFixture();
    const shipment = (payload.output as { packages: Record<string, unknown>[] }).packages[0]!;
    const scan = (date: string, time: string, gmtOffset: string | undefined, status: string, statusCD: string) =>
      ({ date, time, ...(gmtOffset === undefined ? {} : { gmtOffset }), scanLocation: 'EXAMPLE CITY, KR', status, statusCD, scanDetails: '' });
    const read = (scans: Record<string, unknown>[]) => {
      shipment.keyStatusCD = scans[0]!.statusCD;
      shipment.keyStatus = scans[0]!.status;
      shipment.scanEventList = scans;
      return parseFedExTrackingResponse(payload, IN_TRANSIT_NUMBER);
    };
    // Live shape: the pickup comes with its date, a 00:00:00 time and no
    // offset, every other scan with its offset. Across the date line the
    // departure's local day is later than the arrival's, and the pickup still
    // keeps its place in FedEx's list.
    const picked = read([
      scan('2026-09-10', '21:00:00', '-08:00', 'Arrived at FedEx location', 'AR'),
      scan('2026-09-11', '06:00:00', '+09:00', 'Departed FedEx location', 'DP'),
      scan('2026-09-11', '00:00:00', '', 'Picked up', 'PU'),
      scan('2026-09-09', '17:30:00', '+09:00', 'Shipment information sent to FedEx', 'OC'),
    ]);
    expect(picked.events?.map(({ time, local_time, stage }) => ({ time, local_time, stage }))).toEqual([
      { time: '2026-09-10T21:00:00-08:00', local_time: undefined, stage: 'in_transit' },
      { time: '2026-09-11T06:00:00+09:00', local_time: undefined, stage: 'in_transit' },
      { time: undefined, local_time: '2026-09-11', stage: 'accepted' },
      { time: '2026-09-09T17:30:00+09:00', local_time: undefined, stage: 'registered' },
    ]);
    expect(picked).toMatchObject({ last_update: '2026-09-10T21:00:00-08:00' });
    expect(picked).not.toHaveProperty('last_update_local');
    // A day scan in a state of one clock gives the result its zone; one of several clocks, or days in two zones, none.
    const located = (...places: string[]) => read([
      { ...scan('2026-09-11', '00:00:00', '', 'Picked up', 'PU'), scanLocation: places[0] },
      ...places.slice(1).map((place) => ({ ...scan('2026-09-10', '00:00:00', '', 'Picked up', 'PU'), scanLocation: place })),
      scan('2026-09-09', '17:30:00', '-07:00', 'Shipment information sent to FedEx', 'OC'),
    ]);
    expect(located('PACOIMA, CA').timezone).toBe('America/Los_Angeles');
    expect(located('EXAMPLE CITY, TX')).not.toHaveProperty('timezone');
    expect(located('PACOIMA, CA', 'FORT MILL, SC')).not.toHaveProperty('timezone');
    expect(located('PACOIMA, CA', 'EXAMPLE CITY, CA').timezone).toBe('America/Los_Angeles');

    // The newest scan has no instant: the result keeps its day, never a midnight.
    const fresh = read([
      scan('2026-09-11', '00:00', undefined, 'Picked up', 'PU'),
      scan('2026-09-11', '09:15:00', '+09:00', 'Shipment information sent to FedEx', 'OC'),
      scan('2026-09-10', '20:00:00', '+09:00', 'Shipment information sent to FedEx', 'OC'),
    ]);
    expect(fresh.events?.map(({ time, local_time }) => time ?? local_time))
      .toEqual(['2026-09-11', '2026-09-11T09:15:00+09:00', '2026-09-10T20:00:00+09:00']);
    expect(fresh).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_update: null, last_update_local: '2026-09-11' });

    // FedEx lists the pickup at its day's midnight, below the shipper's data
    // sent that day; the pickup goes above that data.
    expect(read([
      scan('2026-09-10', '19:33:00', '-07:00', 'Arrived at FedEx location', 'AR'),
      scan('2026-09-10', '12:12:00', '-07:00', 'Shipment information sent to FedEx', 'OC'),
      scan('2026-09-10', '00:00:00', '', 'Picked up', 'PU'),
    ]).events?.map(({ provider_code }) => provider_code)).toEqual(['AR', 'PU', 'OC']);

    // A day ahead of every timed scan goes on top, one behind them goes below.
    expect(read([
      scan('2026-09-10', '08:00:00', '+09:00', 'Departed FedEx location', 'DP'),
      scan('2026-09-12', '00:00:00', '', 'Picked up', 'PU'),
    ]).events?.map(({ local_time }) => local_time)).toEqual(['2026-09-12', undefined]);
    expect(read([
      scan('2026-09-07', '00:00:00', '', 'Picked up', 'PU'),
      scan('2026-09-10', '08:00:00', '+09:00', 'Departed FedEx location', 'DP'),
    ]).events?.map(({ local_time }) => local_time)).toEqual([undefined, '2026-09-07']);

    // A real midnight with its offset keeps its instant; a time without an
    // offset, or an impossible day, still keeps no clock.
    expect(read([
      scan('2026-09-11', '00:00:00', '+09:00', 'Picked up', 'PU'),
      scan('2026-09-11', '13:20:00', '', 'Departed FedEx location', 'DP'),
      scan('2026-02-30', '00:00:00', '', 'Shipment information sent to FedEx', 'OC'),
    ]).events?.map(({ time, local_time }) => [time, local_time]))
      .toEqual([['2026-09-11T00:00:00+09:00', undefined], [undefined, undefined], [undefined, undefined]]);
  });

  it('gives a scan whose code the map does not know the stage its status map gives the scan\'s wording', () => {
    const scans = [
      ['2026-06-08', 'XX', 'Delivered', 'Left at front door'],
      ['2026-06-07', 'XX', 'In FedEx possession', 'At FedEx location'],
      ['2026-06-06', 'XX', 'Arrived at FedEx location', ''],
      ['2026-06-05', 'XX', 'Wording FedEx has not used before', ''],
      ['2026-06-04', 'XX', 'Shipment information sent to FedEx', ''],
    ] as const;
    const events = parseFedExTrackingResponse(groundEconomyFixture(scans, DELIVERED_NUMBER), DELIVERED_NUMBER).events!;
    expect(events.map((event) => event.stage)).toEqual(['delivered', 'accepted', 'in_transit', undefined, 'registered']);
    for (const event of events) {
      expect(event.provider_code).toBe('XX');
      expect(statusMap.stage(event.provider_code ?? null, normalizeStatusWording(event.description ?? '')), event.description).toBe(event.stage);
    }
  });

  it('tells the sending company, the service, and the weight and size of the parcel', () => {
    const read = (change: (shipment: Record<string, unknown>) => void = () => {}) => {
      const fixture = deliveredFixture() as { output: { packages: Record<string, unknown>[] } };
      change(fixture.output.packages[0]!);
      return parseFedExTrackingResponse(fixture, DELIVERED_NUMBER);
    };
    expect(read()).toMatchObject({
      sender_name: 'PRIVATE SHIPPER', service_name: 'FedEx International Priority', weight_kg: 3.5, dimensions_text: '20 × 14 × 14 in',
    });
    // The shipment's total is not one parcel's weight, and a shipper can have its name hidden.
    const piece = read((shipment) => Object.assign(shipment, { totalPieces: '3', dimensions: '0x0x0 in.', maskShipper: true }));
    for (const field of ['weight_kg', 'dimensions_text', 'sender_name']) expect(piece).not.toHaveProperty(field);
    expect(read((shipment) => Object.assign(shipment, { totalPieces: '3', pkgKgsWgt: '1.17' })).weight_kg).toBe(1.17);
    expect(read((shipment) => Object.assign(shipment, { dimensions: '29x30x19 cms' })).dimensions_text).toBe('29 × 30 × 19 cm');
  });

  it('tells where a delivered parcel was handed over, and hides it from people it is shared with', () => {
    const read = (delToDesc: string, fixture = deliveredFixture(), number = DELIVERED_NUMBER) => {
      Object.assign((fixture as { output: { packages: Record<string, unknown>[] } }).output.packages[0]!, { delToDesc });
      return parseFedExTrackingResponse(fixture, number);
    };
    expect(read('Receptionist/Front Desk').delivery_note).toBe('Receptionist/Front Desk');
    expect(viewerText(read('Receptionist/Front Desk'))).not.toContain('Receptionist');
    expect(read('Other')).not.toHaveProperty('delivery_note');
    expect(read('Residence', inTransitFixture(), IN_TRANSIT_NUMBER)).not.toHaveProperty('delivery_note');
  });

  it('names the courier while the parcel is on its round, and hides them from people it is shared with', () => {
    const read = (fixture: unknown, number: string) => {
      Object.assign((fixture as { output: { packages: Record<string, unknown>[] } }).output.packages[0]!, { driverName: 'Robin' });
      return parseFedExTrackingResponse(fixture, number);
    };
    const round = read(inTransitFixture(), IN_TRANSIT_NUMBER);
    expect(round).toMatchObject({ current_stage: 'out_for_delivery', courier_name: 'Robin' });
    expect(viewerText(round)).not.toContain('Robin');
    expect(read(heldFixture(), HELD_NUMBER)).not.toHaveProperty('courier_name');
    expect(read(deliveredFixture(), DELIVERED_NUMBER)).not.toHaveProperty('courier_name');
  });

  it('tells what the shipper or importer has to do while the parcel waits, and only its owner', () => {
    const read = (fixture: unknown, number: string, exceptionReason = 'A confirmation of the value of goods is required.') => {
      Object.assign((fixture as { output: { packages: Record<string, unknown>[] } }).output.packages[0]!, {
        exceptionReason, exceptionAction: 'Shipper or Importer must confirm or verify value of goods.' });
      return parseFedExTrackingResponse(fixture, number);
    };
    const waits = inTransitFixture() as { output: { packages: Record<string, unknown>[] } };
    Object.assign(waits.output.packages[0]!, { keyStatus: 'Clearance delay', keyStatusCD: 'CD', statusWithDetails: 'Clearance delay - Import' });
    const held = read(waits, IN_TRANSIT_NUMBER);
    expect(held).toMatchObject({ current_stage: 'customs',
      waiting_reason: 'A confirmation of the value of goods is required. Shipper or Importer must confirm or verify value of goods.' });
    expect(viewerText(held)).not.toContain('Importer must');
    expect(read(waits, IN_TRANSIT_NUMBER, 'Value of goods missing').waiting_reason)
      .toBe('Value of goods missing. Shipper or Importer must confirm or verify value of goods.');
    expect(read(inTransitFixture(), IN_TRANSIT_NUMBER)).not.toHaveProperty('waiting_reason');
    expect(read(deliveredFixture(), DELIVERED_NUMBER)).not.toHaveProperty('waiting_reason');
  });

  it('tells that somebody at the address has to sign', () => {
    const read = (...services: string[]) => {
      const fixture = inTransitFixture() as { output: { packages: Record<string, unknown>[] } };
      Object.assign(fixture.output.packages[0]!, { specialHandlingServicesList: services });
      return parseFedExTrackingResponse(fixture, IN_TRANSIT_NUMBER).signature_required;
    };
    expect(read('Deliver Weekday', 'Direct Signature Required')).toBe(true);
    expect(read('Adult Signature Required')).toBe(true);
    for (const service of ['Indirect Signature Required', 'No Signature Required', 'Deliver Weekday']) expect(read(service), service).toBeUndefined();
  });

  it('keeps phone numbers and the service code out of the result', () => {
    const serialized = JSON.stringify(parseFedExTrackingResponse(deliveredFixture(), DELIVERED_NUMBER));
    for (const value of ['PRIVATE PHONE', 'receivedByNm', 'shipperCmpnyName', 'recipientPhoneNbr', 'INTERNATIONAL_PRIORITY']) {
      expect(serialized).not.toContain(value);
    }
  });

  it('produces every capability carrier.json declares', () => {
    const result = parseFedExTrackingResponse(deliveredFixture(), DELIVERED_NUMBER);
    expect(CAPABILITIES).toEqual(['history', 'location', 'eta', 'delivered_at', 'pickup_point', 'delivery_partner', 'delivery_tracking_number', 'destination_country',
      'sender_name', 'service_name', 'weight', 'dimensions', 'courier_name', 'delivery_note']);
    for (const field of ['sender_name', 'service_name', 'weight_kg', 'dimensions_text'] as const) expect(result[field]).toBeTruthy();
    expect(result.events?.length).toBeGreaterThan(0);
    expect(result.events?.some((event) => event.location)).toBe(true);
    expect(result.delivered_at).toBeTruthy();
    expect(result.destination_country).toBe('CH');
    expect(parseFedExTrackingResponse(inTransitFixture(), IN_TRANSIT_NUMBER).expected_delivery).toBeTruthy();
    expect(parseFedExTrackingResponse(heldFixture(), HELD_NUMBER).pickup_point).toBeTruthy();
    const round = inTransitFixture();
    Object.assign((round as unknown as { output: { packages: Record<string, unknown>[] } }).output.packages[0]!, { driverName: 'Robin' });
    expect(parseFedExTrackingResponse(round, IN_TRANSIT_NUMBER).courier_name).toBeTruthy();
    const received = deliveredFixture();
    Object.assign((received as { output: { packages: Record<string, unknown>[] } }).output.packages[0]!, { delToDesc: 'Receptionist/Front Desk' });
    expect(parseFedExTrackingResponse(received, DELIVERED_NUMBER).delivery_note).toBeTruthy();
    const handedOver = parseFedExTrackingResponse(groundEconomyFixture(USPS_SCANS), GROUND_ECONOMY_NUMBER);
    expect(handedOver.delivery_carrier).toBeTruthy();
    expect(handedOver.delivery_tracking_number).toBeTruthy();
  });

  it('names the hold location while the parcel is ready for pickup', () => {
    const result = parseFedExTrackingResponse(heldFixture(), HELD_NUMBER);
    expect(result).toMatchObject({
      status: 'out_for_delivery',
      current_stage: 'ready_for_pickup',
      last_status_text: 'Ready for pickup',
      last_update: '2026-10-06T14:20:00-05:00',
      expected_delivery: null,
      pickup_point: 'FEDEX OFFICE PRINT & SHIP CENTER\n100 EXAMPLE AVE\nSUITE 2\nMEMPHIS, TN 38118',
    });
    expect(result.events?.map((event) => [event.description, event.stage])).toEqual([
      ['Ready for pickup', 'ready_for_pickup'],
      ['Hold at location request accepted', 'in_transit'],
      ['Delivery option requested', 'in_transit'],
      ['Arrived at FedEx location', 'in_transit'],
      ['Picked up', 'accepted'],
    ]);
    // Each scan keeps its code, which the parcel app's review reads before the wording:
    // "Arrived at FedEx location" without its code reads as AR does.
    for (const event of result.events ?? []) {
      expect(statusMap.stage(event.provider_code ?? null, normalizeStatusWording(event.description ?? '')), event.description).toBe(event.stage);
    }
    expect(statusMap.stage(null, normalizeStatusWording('Arrived at FedEx location'))).toBe('in_transit');
    // An `HP` package is ready for pickup too.
    expect(parseFedExTrackingResponse(heldFixture((shipment) => { shipment.keyStatusCD = 'HP'; }), HELD_NUMBER))
      .toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: result.pickup_point });
  });

  it('names USPS and its package number once USPS has a Ground Economy parcel', () => {
    const result = parseFedExTrackingResponse(groundEconomyFixture(USPS_SCANS), GROUND_ECONOMY_NUMBER);
    expect(result).toMatchObject({
      status: 'delivered',
      current_stage: 'delivered',
      delivery_carrier: 'usps',
      delivery_tracking_number: `92${GROUND_ECONOMY_NUMBER}`,
    });
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'in_transit', 'accepted']);
    // Before USPS has it, FedEx alone tracks the parcel.
    expect(parseFedExTrackingResponse(groundEconomyFixture(USPS_SCANS.slice(3)), GROUND_ECONOMY_NUMBER))
      .not.toHaveProperty('delivery_carrier');
  });

  it('names the partner FedEx gives the last leg to, with its number', () => {
    const handedOver = (partner: Record<string, unknown>, apart = false) => {
      const payload = inTransitFixture();
      Object.assign((payload.output as { packages: Record<string, unknown>[] }).packages[0]!,
        apart ? { additionalInformation: { lastMileOptimizationInformation: partner } } : { lastMileOptimizationInformation: partner });
      return parseFedExTrackingResponse(payload, IN_TRANSIT_NUMBER);
    };
    // The page looks for the block in two places.
    expect(handedOver({ partnerName: 'InPost', partnerTrackingNumber: 'JJD0000000000000000' }, true)).toMatchObject({ delivery_carrier: 'inpost' });
    expect(handedOver({ partnerName: 'InPost', partnerTrackingNumber: 'JJD0000000000000000', partnerUrl: 'https://inpost.co.uk/tracking/result' }))
      .toMatchObject({ delivery_carrier: 'inpost', delivery_tracking_number: 'JJD0000000000000000' });
    // The page sends the block empty beside other parcels, and a name the catalog lacks gives no carrier to ask.
    for (const partner of [{ partnerName: '', partnerTrackingNumber: '' }, { partnerName: 'InPost', partnerTrackingNumber: '' },
      { partnerName: 'Example Local Courier', partnerTrackingNumber: 'JJD0000000000000000' }]) {
      expect(handedOver(partner)).not.toHaveProperty('delivery_carrier');
      expect(handedOver(partner)).not.toHaveProperty('delivery_tracking_number');
    }
  });

  it('names no partner while delivery stays with FedEx Ground', () => {
    const result = parseFedExTrackingResponse(groundEconomyFixture([
      ['2026-06-08', 'OD', 'On FedEx vehicle for delivery', ''],
      ['2026-06-07', 'AF', 'At local FedEx facility', 'Delivery scheduled via FedEx Ground, not US Postal Service'],
      ['2026-06-04', 'PU', 'Picked up', ''],
    ]), GROUND_ECONOMY_NUMBER);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    expect(result.events?.[1]).toMatchObject({ stage: 'in_transit' });
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(result).not.toHaveProperty('delivery_tracking_number');
    // Nor when a scan says USPS will not have the parcel.
    for (const details of [
      'Package will not be delivered by U.S. Postal Service',
      'This package is no longer with the U.S. Postal Service',
      'Never accepted by the US Postal Service',
    ]) {
      const negated = groundEconomyFixture([['2026-06-07', 'AF', 'At local FedEx facility', details]]);
      expect(parseFedExTrackingResponse(negated, GROUND_ECONOMY_NUMBER), details).not.toHaveProperty('delivery_carrier');
    }
  });

  it('takes the package number the USPS scan names, else the Ground Economy number with 92', () => {
    const named = groundEconomyFixture([
      ['2026-06-07', 'AR', 'At U.S. Postal Service facility', `Accepted by U.S. Postal Service - Tracking ID 92${OTHER_GROUND_ECONOMY_NUMBER}`],
    ]);
    expect(parseFedExTrackingResponse(named, GROUND_ECONOMY_NUMBER))
      .toMatchObject({ delivery_carrier: 'usps', delivery_tracking_number: `92${OTHER_GROUND_ECONOMY_NUMBER}` });
    const unnamed = [['2026-06-08', 'OD', 'Out for delivery', 'Out for delivery with the U.S. Postal Service']] as const;
    expect(parseFedExTrackingResponse(groundEconomyFixture(unnamed), GROUND_ECONOMY_NUMBER))
      .toMatchObject({ delivery_carrier: 'usps', delivery_tracking_number: `92${GROUND_ECONOMY_NUMBER}` });
    // A named number that is not a USPS package number, or a failing check
    // digit on the number asked, leaves no number to follow.
    const unusable = groundEconomyFixture([
      ['2026-06-07', 'AR', 'At U.S. Postal Service facility', 'Accepted by U.S. Postal Service - Tracking ID 9261299999999900000011'],
    ], '61299999999900000011');
    expect(parseFedExTrackingResponse(unusable, '61299999999900000011')).not.toHaveProperty('delivery_carrier');
    expect(parseFedExTrackingResponse(groundEconomyFixture(unnamed, DELIVERED_NUMBER), DELIVERED_NUMBER))
      .not.toHaveProperty('delivery_carrier');
  });

  it('writes a hold location without a state as postcode and town', () => {
    const result = parseFedExTrackingResponse(heldFixture((shipment) => {
      shipment.halCmpnyName = 'FEDEX STATION';
      shipment.halAddress = { streetLines: ['1 RUE EXEMPLE'], city: 'PARIS', stateOrProvinceCode: '', postalCode: '75001', countryCode: 'FR' };
    }), HELD_NUMBER);
    expect(result.pickup_point).toBe('FEDEX STATION\n1 RUE EXEMPLE\n75001 PARIS');
  });

  it('keeps the name alone without a street or town, and nothing without a name', () => {
    for (const address of [
      { streetLines: [], city: 'MEMPHIS', stateOrProvinceCode: 'TN', postalCode: '38118' },
      { streetLines: ['100 EXAMPLE AVE'], city: '', stateOrProvinceCode: 'TN', postalCode: '38118' },
      null,
    ]) {
      expect(parseFedExTrackingResponse(heldFixture((shipment) => { shipment.halAddress = address; }), HELD_NUMBER).pickup_point)
        .toBe('FEDEX OFFICE PRINT & SHIP CENTER');
    }
    const unnamed = parseFedExTrackingResponse(heldFixture((shipment) => { shipment.halCmpnyName = ''; }), HELD_NUMBER);
    expect(unnamed).toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(unnamed).not.toHaveProperty('pickup_point');
  });

  it('never names a residential hold address', () => {
    for (const edit of [
      (shipment: Record<string, unknown>) => { shipment.halresidential = true; },
      (shipment: Record<string, unknown>) => { (shipment.halAddress as Record<string, unknown>).residential = true; },
    ]) {
      expect(parseFedExTrackingResponse(heldFixture(edit), HELD_NUMBER)).not.toHaveProperty('pickup_point');
    }
  });

  it('reads no hold location before the parcel waits there', () => {
    const accepted = parseFedExTrackingResponse(heldFixture((shipment) => {
      shipment.keyStatus = 'Hold at location request accepted';
      shipment.keyStatusCD = 'HA';
      shipment.scanEventList = (shipment.scanEventList as unknown[]).slice(1);
    }), HELD_NUMBER);
    expect(accepted).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(accepted).not.toHaveProperty('pickup_point');
  });

  it('reads the recipient of a held parcel, their country and the sending company, and keeps the rest of its shipper and the address FedEx sends it to out', () => {
    const result = parseFedExTrackingResponse(heldFixture(), HELD_NUMBER);
    expect(result).toMatchObject({
      receiver_name: 'PRIVATE RECIPIENT',
      receiver_address: 'PRIVATE RECIPIENT STREET\nPRIVATE RECIPIENT CITY, TN PRIVATE POSTCODE',
      destination_country: 'US',
      sender_name: 'PRIVATE SHIPPER',
    });
    expect(result).not.toHaveProperty('signed_by');
    const serialized = JSON.stringify({ ...result, receiver_name: undefined, receiver_address: undefined, sender_name: undefined });
    expect(serialized).not.toContain('PRIVATE');
    expect(serialized).not.toContain('XMEMA');
  });

  it("reads a reused number's current shipment, and none while every one under it has ended", () => {
    const packageOf = (payload: Record<string, unknown>) => ((payload.output as Record<string, unknown>).packages as Record<string, unknown>[])[0]!;
    const reply = (...packages: Record<string, unknown>[]) => ({ output: { packages } });
    const aged = (shipment: Record<string, unknown>, from: string, to: string) =>
      packageOf(JSON.parse(JSON.stringify(reply(shipment)).replaceAll(from, to)) as Record<string, unknown>);
    const delivered = packageOf(deliveredFixture());
    const current: Record<string, unknown> = { ...packageOf(inTransitFixture()), trackingNbr: DELIVERED_NUMBER };
    const readAt = Date.parse('2026-10-01T00:00:00Z');
    // A delivery a year before, beside a shipment scanned this week: the one tracked now.
    const reused = parseFedExTrackingResponse(reply(aged(delivered, '2026-', '2025-'), current), DELIVERED_NUMBER, readAt);
    expect(reused).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    expect(reused.events?.length).toBe((current.scanEventList as unknown[]).length);
    // Only shipments that ended long ago: no current one yet, so the lookup is retried.
    expect(parseFedExTrackingResponse(reply(aged(delivered, '2026-', '2025-'), aged(current, '2026-', '2025-')), DELIVERED_NUMBER, readAt))
      .toMatchObject({ status: 'unknown', events: [] });
    // A delivery four months before is not old enough to set aside.
    expect(() => parseFedExTrackingResponse(reply(aged(delivered, '2026-09', '2026-06'), current), DELIVERED_NUMBER, readAt))
      .toThrow('several shipments');
    // Nor is a shipment without any date.
    const undated = { trackingNbr: DELIVERED_NUMBER, keyStatus: 'Label created', keyStatusCD: 'OC', scanEventList: [] };
    expect(() => parseFedExTrackingResponse(reply(undated, current), DELIVERED_NUMBER, readAt)).toThrow('several shipments');
  });

  it('fails closed on another parcel, duplicates and invalid envelopes', () => {
    const other = deliveredFixture();
    ((((other.output as Record<string, unknown>).packages as Record<string, unknown>[])[0]!)).trackingNbr = '999999999997';
    // The error gives the shape of what FedEx returned, never the number.
    expect(() => parseFedExTrackingResponse(other, DELIVERED_NUMBER))
      .toThrow('FedEx did not return the requested parcel (it returned 12 digits)');
    const longer = deliveredFixture();
    ((((longer.output as Record<string, unknown>).packages as Record<string, unknown>[])[0]!)).trackingNbr = `9622${DELIVERED_NUMBER}0000`;
    expect(() => parseFedExTrackingResponse(longer, DELIVERED_NUMBER)).toThrow(`(it returned ${DELIVERED_NUMBER.length + 8} digits holding it)`);
    const duplicated = deliveredFixture();
    ((duplicated.output as Record<string, unknown>).packages as unknown[]).push(
      ((deliveredFixture().output as Record<string, unknown>).packages as unknown[])[0],
    );
    expect(() => parseFedExTrackingResponse(duplicated, DELIVERED_NUMBER, Date.parse('2026-10-01T00:00:00Z')))
      .toThrow('several shipments');
    expect(() => parseFedExTrackingResponse({ output: {} }, DELIVERED_NUMBER))
      .toThrow('invalid tracking response');
    expect(() => parseFedExTrackingResponse('not an object', DELIVERED_NUMBER))
      .toThrow('invalid tracking response');
  });

  it('reports an empty answer as unlocated and a gated shipment as input-required', () => {
    expect(parseFedExTrackingResponse({ output: { packages: [] } }, DELIVERED_NUMBER)).toMatchObject({
      status: 'unknown',
      events: [],
      last_status_text: 'FedEx could not locate the shipment',
    });
    expect(() => parseFedExTrackingResponse({
      output: { packages: [], errorList: [{ code: 'TRACKING.AUTHORIZATION.ERROR', message: 'Verification required' }] },
    }, DELIVERED_NUMBER)).toThrow('recipient verification');
    expect(parseFedExTrackingResponse({
      output: {
        packages: [{
          trackingNbr: DELIVERED_NUMBER,
          errorList: [{ code: 'TRACKING.TRACKINGNUMBER.NOTFOUND', message: 'Not found' }],
        }],
      },
    }, DELIVERED_NUMBER)).toMatchObject({ status: 'unknown', events: [] });
  });

  it('never recognizes a not-found placeholder despite its default status and scan', async () => {
    const payload = { output: { packages: [{
      trackingNbr: IN_TRANSIT_NUMBER,
      keyStatus: 'In transit', keyStatusCD: '', scanEventList: [{}],
      errorList: [{ code: 'TRACKING.TRACKINGNUMBER.NOTFOUND' }],
    }] } };
    const result = parseFedExTrackingResponse(payload, IN_TRANSIT_NUMBER);
    expect(result).toMatchObject({ status: 'unknown', events: [], last_update: null });
    expect(result).not.toHaveProperty('current_stage');
    await expect(recognizeFromLookup(async () => result)).resolves.toEqual({ known: false, lastActivityAt: null });
  });

});

describe('FedEx lookup steps', () => {
  it('reports the missing browser service without any request', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('must not fetch'));
    const { recorder, records } = stepRecorder();

    await expect(new FedExTracker({ trawl: null, recorder }).fetch(DELIVERED_NUMBER))
      .rejects.toMatchObject({
        name: 'ChallengeError',
        status: 403,
        message: 'FedEx challenged direct tracking; configure FLARESOLVERR_URL for browser fallback',
      });

    expect(fetcher).not.toHaveBeenCalled();
    expect(records).toEqual([]);
  });

  it('marks a status with no usable scans as a partial summary', () => {
    const fixture = inTransitFixture();
    (fixture.output as { packages: Record<string, unknown>[] }).packages[0]!.scanEventList = [];
    expect(parseFedExTrackingResponse(fixture, IN_TRANSIT_NUMBER)).toMatchObject({
      summary_only: true, events: [], last_update: null,
    });
  });

  it('dates a delivered status FedEx gives without scans by its delivery, which browser recognition counts', async () => {
    const fixture = deliveredFixture();
    Object.assign((fixture.output as { packages: Record<string, unknown>[] }).packages[0]!,
      { scanEventList: [], lastScanDateTime: '2026-09-02T11:58:30+02:00' });
    const result = parseFedExTrackingResponse(fixture, DELIVERED_NUMBER);
    expect(result).toMatchObject({ status: 'delivered', summary_only: true, events: [], last_update: '2026-09-02T11:58:00+02:00' });
    expect(await recognizeFromBrowserLookup(async () => result)).toMatchObject({ known: true, lastActivityAt: '2026-09-02T09:58:00.000Z', finished: true });
    // Without the delivery's own clock, the newest scan's.
    delete (fixture.output as { packages: Record<string, unknown>[] }).packages[0]!.actDeliveryDt;
    expect(parseFedExTrackingResponse(fixture, DELIVERED_NUMBER).last_update).toBe('2026-09-02T11:58:30+02:00');
    // A clock without its offset names no instant.
    (fixture.output as { packages: Record<string, unknown>[] }).packages[0]!.lastScanDateTime = '2026-09-02T11:58:30';
    expect(parseFedExTrackingResponse(fixture, DELIVERED_NUMBER).last_update).toBeNull();
  });

  it('fills the latest scan-less status with compatible history captured earlier in this lookup', async () => {
    const full = inTransitFixture();
    (full.output as { packages: Record<string, unknown>[] }).packages[0]!.trackingQualifier = 'same-shipment';
    const summary = structuredClone(full);
    (summary.output as { packages: Record<string, unknown>[] }).packages[0]!.scanEventList = [];
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ tier: 3, statusCode: 200, html: '<body>Tracking</body>',
      capturedResponses: [full, summary].map(body => ({ url: TRACK_API, status: 200, body: JSON.stringify(body) })) }));
    const result = await new FedExTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(IN_TRANSIT_NUMBER);
    expect(result.events?.length).toBeGreaterThan(0);
    expect(result.summary_only).not.toBe(true);
  });

  it.each([
    [{ status: 0, body: null, error: 'fedex-tracking-request-failed' }, 'TransportError'],
    [{ status: 200, body: '{broken' }, 'SchemaError'],
    [{ status: 200, body: null, truncated: true }, 'SchemaError'],
  ])('preserves a final unreadable or failed response after an earlier success (%s)', async (last, name) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ tier: 3, statusCode: 200, html: '<body>Tracking</body>',
      capturedResponses: [{ url: TRACK_API, status: 200, body: JSON.stringify(deliveredFixture()) }, { url: TRACK_API, ...last }] }));
    await expect(new FedExTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ name });
  });

  it('refuses a status of movement no scan shows, and keeps a scan-less label status as a summary', async () => {
    const moving = inTransitFixture();
    (moving.output as { packages: Record<string, unknown>[] }).packages[0]!.scanEventList = [];
    const capture = (body: unknown) => vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ tier: 3, statusCode: 200,
      html: '<body>Tracking</body>', capturedResponses: [{ url: TRACK_API, status: 200, body: JSON.stringify(body) }] }));
    capture(moving);
    await expect(new FedExTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(IN_TRANSIT_NUMBER)).rejects.toMatchObject({ name: 'IndeterminateError' });
    const label = structuredClone(moving);
    Object.assign((label.output as { packages: Record<string, unknown>[] }).packages[0]!, { keyStatus: 'Label created', keyStatusCD: 'OC', statusWithDetails: '' });
    capture(label);
    expect(await new FedExTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(IN_TRANSIT_NUMBER)).toMatchObject({ summary_only: true, current_stage: 'registered', events: [] });
  });

  it('does not fill a summary with another qualified shipment using the same number', async () => {
    const full = inTransitFixture();
    const summary = structuredClone(full);
    (full.output as { packages: Record<string, unknown>[] }).packages[0]!.trackingQualifier = 'earlier';
    Object.assign((summary.output as { packages: Record<string, unknown>[] }).packages[0]!, { trackingQualifier: 'later', scanEventList: [] });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ tier: 3, statusCode: 200, html: '<body>Tracking</body>',
      capturedResponses: [full, summary].map(body => ({ url: TRACK_API, status: 200, body: JSON.stringify(body) })) }));
    // The summary alone shows no scan of the movement it states.
    await expect(new FedExTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(IN_TRANSIT_NUMBER)).rejects.toMatchObject({ name: 'IndeterminateError', kind: 'indeterminate' });
  });

  it.each([undefined, null, '', ' ', 1])('does not combine replies without a nonempty shipment qualifier (%s)', async qualifier => {
    const full = inTransitFixture(), summary = inTransitFixture();
    (full.output as { packages: Record<string, unknown>[] }).packages[0]!.trackingQualifier = qualifier;
    Object.assign((summary.output as { packages: Record<string, unknown>[] }).packages[0]!, { trackingQualifier: qualifier, scanEventList: [] });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ tier: 3, statusCode: 200, html: '<body>Tracking</body>',
      capturedResponses: [full, summary].map(body => ({ url: TRACK_API, status: 200, body: JSON.stringify(body) })) }));
    // The summary alone shows no scan of the movement it states.
    await expect(new FedExTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(IN_TRANSIT_NUMBER)).rejects.toMatchObject({ name: 'IndeterminateError', kind: 'indeterminate' });
  });

  it('reads the tracking reply the browser captured', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
      tier: 3,
      statusCode: 200,
      url: fedexTrackingUrl(DELIVERED_NUMBER),
      html: '<html><body>tracking app</body></html>',
      cookies: [],
      userAgent: 'Mozilla/5.0 (test browser)',
      capturedResponses: [
        { url: TRACK_API, status: 200, headers: {}, body: null, truncated: false, base64Encoded: false, error: 'unreadable' },
        { url: TRACK_API, status: 200, headers: {}, body: JSON.stringify(deliveredFixture()), truncated: false, base64Encoded: false, error: null },
      ],
    }));
    const { recorder, records } = stepRecorder();

    const result = await new FedExTracker({ timeoutMs: 2_000, trawl: new TrawlClient(TRAWL_URL), recorder }).fetch(DELIVERED_NUMBER);

    expect(result).toMatchObject({
      status: 'delivered',
      tracking_source: 'structured-web-response',
      tracking_url: fedexTrackingUrl(DELIVERED_NUMBER),
    });
    expect(result.events?.length ?? 0).toBeGreaterThan(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]?.[0])).toBe(`${TRAWL_URL}/scrape`);
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({
      url: fedexTrackingUrl(DELIVERED_NUMBER),
      skipHttp: true,
      maxTier: 3,
      captureResponses: [TRACK_API],
    });
    expect(records).toEqual(['trawl:ok', 'lookup:trawl:ok']);
  });

  it('names a challenged browser page instead of reporting an inconclusive load as not-found', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({
        tier: 3,
        statusCode: 200,
        url: fedexTrackingUrl(DELIVERED_NUMBER),
        html: '<html><body><h1>Access Denied</h1></body></html>',
        cookies: [],
        userAgent: 'Mozilla/5.0 (test browser)',
        capturedResponses: [],
      }), { headers: { 'Content-Type': 'application/json' } }));

    await expect(new FedExTracker({ timeoutMs: 2_000, trawl: new TrawlClient(TRAWL_URL) }).fetch(DELIVERED_NUMBER))
      .rejects.toMatchObject({ name: 'ChallengeError' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('preserves unreadable tracking JSON as a schema failure, never as not-found', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({
        tier: 3,
        statusCode: 200,
        url: fedexTrackingUrl(DELIVERED_NUMBER),
        html: '<html><body>We can’t find that tracking number.</body></html>',
        cookies: [],
        userAgent: 'Mozilla/5.0 (test browser)',
        capturedResponses: [
          { url: TRACK_API, status: 200, headers: {}, body: 'not json', truncated: false, base64Encoded: false, error: null },
        ],
      }), { headers: { 'Content-Type': 'application/json' } }));
    const { recorder, records } = stepRecorder();
    // The page renders this notice both for unknown numbers and for tracking
    // calls the edge refused, so only the structured reply decides not-found.
    await expect(new FedExTracker({ timeoutMs: 2_000, trawl: new TrawlClient(TRAWL_URL), recorder }).fetch(DELIVERED_NUMBER))
      .rejects.toMatchObject({ name: 'SchemaError', message: 'FedEx returned unreadable tracking JSON' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(records).toEqual(['trawl:schema', 'lookup:trawl:schema']);
  });

  it('keeps a page without a tracking reply inconclusive', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
      tier: 2, statusCode: 200, html: '<body>We cannot find that tracking number.</body>',
      capturedResponses: [],
    }));
    await expect(new FedExTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(DELIVERED_NUMBER))
      .rejects.toMatchObject({ name: 'TransportError', kind: 'transport' });
  });

  it.each([[401, 1], [403, 2]])('preserves an API HTTP %s rejection even when the page looks normal', async (status, reads) => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({
      tier: 2, statusCode: 200, html: '<body>Tracking app</body>',
      capturedResponses: [
        { url: TRACK_API, status: 200, body: JSON.stringify(deliveredFixture()) },
        { url: TRACK_API, status, body: null },
      ],
    }));
    const { recorder, records } = stepRecorder();
    await expect(new FedExTracker({ trawl: new TrawlClient(TRAWL_URL), recorder }).fetch(DELIVERED_NUMBER))
      .rejects.toMatchObject({ name: 'ChallengeError', kind: 'challenge', status, reason: 'api_denied' });
    expect(fetcher).toHaveBeenCalledTimes(reads);
    expect(records).toEqual([...Array<string>(reads).fill('trawl:challenge'), 'lookup:trawl:challenge']);
  });

  it('reads once more in a fresh context after the tracking API\'s 403', async () => {
    const reply = (capture: Record<string, unknown>) => Response.json({
      tier: 3, statusCode: 200, html: '<body>Tracking app</body>', capturedResponses: [capture],
    });
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply({ url: TRACK_API, status: 403, body: null }))
      .mockResolvedValueOnce(reply({ url: TRACK_API, status: 200, body: JSON.stringify(deliveredFixture()) }));
    const { recorder, records } = stepRecorder();
    await expect(new FedExTracker({ trawl: new TrawlClient(TRAWL_URL), recorder }).fetch(DELIVERED_NUMBER))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(records).toEqual(['trawl:challenge', 'trawl:ok', 'lookup:trawl:ok']);
    // Not when the budget left could not see a second read through: the refusal stands.
    fetcher.mockReset()
      .mockResolvedValueOnce(reply({ url: TRACK_API, status: 403, body: null }))
      .mockResolvedValueOnce(reply({ url: TRACK_API, status: 200, body: JSON.stringify(deliveredFixture()) }));
    await expect(new FedExTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(DELIVERED_NUMBER, { budgetMs: 14_000 }))
      .rejects.toMatchObject({ name: 'ChallengeError', reason: 'api_denied', status: 403 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    // A challenged page, unlike a refused tracking call, is not read again.
    fetcher.mockReset().mockResolvedValueOnce(Response.json({
      tier: 3, statusCode: 200, html: '<html><body><h1>Access Denied</h1></body></html>', capturedResponses: [],
    }));
    await expect(new FedExTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ name: 'ChallengeError' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('accepts a successful reply after an earlier browser rejection', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
      tier: 3, statusCode: 200, html: '<body>Tracking app</body>',
      capturedResponses: [
        { url: TRACK_API, status: 403, body: null },
        { url: TRACK_API, status: 200, body: JSON.stringify(deliveredFixture()) },
      ],
    }));
    await expect(new FedExTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(DELIVERED_NUMBER))
      .resolves.toMatchObject({ status: 'delivered' });
  });

  it('reads in the private Chrome what the browser service was refused or could not fetch', async () => {
    const page = (capturedResponses: unknown[], html = '<body>Tracking app</body>') => Response.json({ tier: 3, statusCode: 200, html, capturedResponses });
    const accepted = { replies: [{ url: TRACK_API, status: 200, headers: {}, body: JSON.stringify(deliveredFixture()), truncated: false, error: null }], html: '' };
    const fetcher = vi.spyOn(globalThis, 'fetch');
    const read = vi.mocked(readInBrowser).mockResolvedValue(accepted);
    const tracker = (recorder?: StepRecorder) => new FedExTracker({ trawl: new TrawlClient(TRAWL_URL), browserEndpoint: ` ${BROWSER} `, recorder });
    // Both of the service's reads refused: the Chrome reads the same page and its reply is parsed by the same rules.
    fetcher.mockImplementation(async () => page([{ url: TRACK_API, status: 403, body: null }]));
    const { recorder, records } = stepRecorder();
    await expect(tracker(recorder).fetch(DELIVERED_NUMBER)).resolves.toMatchObject({ status: 'delivered',
      tracking_source: 'structured-web-response', tracking_url: fedexTrackingUrl(DELIVERED_NUMBER) });
    expect(records).toEqual(['trawl:challenge', 'trawl:challenge', 'browser:ok', 'lookup:browser:ok']);
    expect(read).toHaveBeenCalledWith(BROWSER, fedexTrackingUrl(DELIVERED_NUMBER), TRACK_API, expect.any(AbortSignal), 45_000);
    // A challenged page gets no second read from the service, and the Chrome follows it too, as it does a
    // service that fails or a rate limit on the service's address.
    for (const reply of [() => page([], '<html><body><h1>Access Denied</h1></body>'), () => page([{ url: TRACK_API, status: 429, body: null }]),
      () => new Response('down', { status: 502 })]) {
      fetcher.mockReset().mockImplementation(async () => reply());
      read.mockClear();
      await expect(tracker().fetch(DELIVERED_NUMBER)).resolves.toMatchObject({ status: 'delivered' });
      expect(read).toHaveBeenCalledOnce();
    }
    // A page the service could not load, and a service that can't be reached: the Chrome is asked once and the service
    // not again, also when the page fails on the read after a refusal.
    const unloaded = () => Response.json({ tier: 3, status: 'error', reason: 'FedEx browser session could not complete tracking' });
    for (const [replies, steps] of [
      [[unloaded], ['trawl:transport']],
      [[() => Response.json({ error: 'The page did not load' })], ['trawl:transport']],
      [[() => { throw new TypeError('fetch failed'); }], ['trawl:transport']],
      [[() => page([{ url: TRACK_API, status: 403, body: null }]), unloaded], ['trawl:challenge', 'trawl:transport']],
    ] as const) {
      fetcher.mockReset();
      for (const reply of replies) fetcher.mockImplementationOnce(async () => reply());
      read.mockClear();
      const { recorder, records } = stepRecorder();
      await expect(tracker(recorder).fetch(DELIVERED_NUMBER)).resolves.toMatchObject({ status: 'delivered' });
      expect(records).toEqual([...steps, 'browser:ok', 'lookup:browser:ok']);
      expect(fetcher).toHaveBeenCalledTimes(replies.length);
      expect(read).toHaveBeenCalledOnce();
    }
    // A reply FedEx gave reads the same from anywhere, and a read needs its time: neither reaches the Chrome.
    read.mockClear();
    fetcher.mockReset().mockImplementation(async () => page([{ url: TRACK_API, status: 200, body: 'not json' }]));
    await expect(tracker().fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ name: 'SchemaError' });
    fetcher.mockReset().mockImplementation(async () => page([{ url: TRACK_API, status: 200,
      body: JSON.stringify({ output: { packages: [], errorList: [{ code: 'TRACKING.AUTHORIZATION.ERROR' }] } }) }]));
    await expect(tracker().fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ name: 'InputRequiredError' });
    fetcher.mockReset().mockImplementation(async () => page([{ url: TRACK_API, status: 200, body: JSON.stringify({ output: {
      packages: [{ trackingNbr: DELIVERED_NUMBER, errorList: [{ code: 'TRACKING.TRACKINGNUMBER.NOTFOUND' }] }] } }) }]));
    await expect(tracker().fetch(DELIVERED_NUMBER)).resolves.toMatchObject({ status: 'unknown', events: [] });
    expect(fetcher).toHaveBeenCalledOnce();
    fetcher.mockReset().mockImplementation(async () => page([], '<html><body><h1>Access Denied</h1></body>'));
    await expect(tracker().fetch(DELIVERED_NUMBER, { budgetMs: 14_000 })).rejects.toMatchObject({ name: 'ChallengeError' });
    expect(read).not.toHaveBeenCalled();
  });

  it('reads through the private Chrome alone, and keeps what its page was refused a challenge', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not fetch'));
    const read = vi.mocked(readInBrowser);
    const reply = (status: number, extra: Record<string, unknown> = {}) => ({ url: TRACK_API, status, headers: {}, body: null, truncated: false, error: null, ...extra });
    const { recorder, records } = stepRecorder();
    const tracker = new FedExTracker({ trawl: null, browserEndpoint: BROWSER, recorder });
    read.mockResolvedValueOnce({ replies: [reply(200, { body: JSON.stringify(inTransitFixture()) })], html: '' });
    await expect(tracker.fetch(IN_TRANSIT_NUMBER)).resolves.toMatchObject({ status: 'out_for_delivery' });
    expect(records).toEqual(['browser:ok', 'lookup:browser:ok']);
    for (const [given, expected] of [
      [{ replies: [reply(200, { body: JSON.stringify(deliveredFixture()) }), reply(403)], html: '' }, { name: 'ChallengeError', reason: 'api_denied', status: 403 }],
      [{ replies: [reply(429, { headers: { 'retry-after': '7' } })], html: '' }, { name: 'RateLimitedError', retryAfterMs: 7_000 }],
      [{ replies: [reply(0, { error: 'fedex-tracking-request-failed' })], html: '' }, { name: 'TransportError', message: 'FedEx tracking request did not complete' }],
      [{ replies: [reply(200, { truncated: true, error: 'tracking response could not be read' })], html: '' }, { name: 'SchemaError' }],
      [{ replies: [], html: '<body><h1>System Down</h1></body>' }, { name: 'ChallengeError', message: 'FedEx challenged the browser tracking session' }],
      [{ replies: [], html: '<body>Tracking app</body>' }, { name: 'TransportError', message: 'The browser did not capture the FedEx tracking response' }],
    ] as const) {
      read.mockResolvedValueOnce(given as never);
      await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject(expected);
    }
    expect(fetcher).not.toHaveBeenCalled();
    // The deployment's endpoint adds the step after the service's.
    const environment = { trawl: new TrawlClient(TRAWL_URL), browserExecutablePath: null, fetcher: globalThis.fetch, recorder: NOOP_RECORDER, userAgent: 'synthetic' };
    expect(adapter({ ...environment, env: { FEDEX_BROWSER_WS_ENDPOINT: BROWSER } }).steps).toEqual(['trawl', 'browser']);
    expect(adapter({ ...environment, env: { FEDEX_BROWSER_WS_ENDPOINT: ' ' } }).steps).toEqual(['trawl']);
  });

  it('uses a residential service only for the eligible retry, preserving proof and byte telemetry', async () => {
    const records: Parameters<StepRecorder['step']>[0][] = [];
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ tier: 3, statusCode: 200, html: '', capturedResponses: [{ url: TRACK_API, status: 403, body: null }] }))
      .mockResolvedValueOnce(Response.json({ tier: 3, statusCode: 200, html: '',
        fedexEgress: { route: 'residential', family: 'unknown', pageConnections: 1, apiConnections: 1, bytes: 1234 },
        capturedResponses: [{ url: TRACK_API, status: 200, body: JSON.stringify(deliveredFixture()) }] }));
    const tracker = adapter({ trawl: new TrawlClient(TRAWL_URL), browserExecutablePath: null,
      trawlRoutes: { 'fedex-residential': new TrawlClient('http://residential.test') },
      env: { FEDEX_RESIDENTIAL_RETRY_PERCENT: '100' }, recorder: { step: r => records.push(r), lookup() {} } });
    await expect(tracker.track({ number: DELIVERED_NUMBER })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher.mock.calls.map(c => String(c[0]))).toEqual([`${TRAWL_URL}/scrape`, 'http://residential.test/scrape']);
    expect(records[1]).toMatchObject({ networkRoute: 'residential', networkAttempt: 'retry', networkFamily: 'unknown', networkBytes: 1234, historyAvailable: true });
  });

  it('reads a residential retry share that is no percentage as half, with one warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const denied = () => Response.json({ tier: 3, statusCode: 200, html: '', capturedResponses: [{ url: TRACK_API, status: 403, body: null }] });
    const delivered = (route: string) => Response.json({ tier: 3, statusCode: 200, html: '',
      ...(route === 'residential' ? { fedexEgress: { route, family: 'unknown', pageConnections: 1, apiConnections: 1, bytes: 1 } } : {}),
      capturedResponses: [{ url: TRACK_API, status: 200, body: JSON.stringify(deliveredFixture()) }] });
    const routes: string[][] = [];
    for (const [value, draw] of [['150', 0.49], ['50%', 0.51]] as const) {
      vi.spyOn(Math, 'random').mockReturnValue(draw);
      const fetcher = vi.spyOn(globalThis, 'fetch').mockReset()
        .mockResolvedValueOnce(denied()).mockImplementationOnce(async input => delivered(String(input).startsWith('http://residential.test') ? 'residential' : 'default'));
      const tracker = adapter({ trawl: new TrawlClient(TRAWL_URL), browserExecutablePath: null,
        trawlRoutes: { 'fedex-residential': new TrawlClient('http://residential.test') }, env: { FEDEX_RESIDENTIAL_RETRY_PERCENT: value },
        recorder: { step() {}, lookup() {} } });
      await expect(tracker.track({ number: DELIVERED_NUMBER })).resolves.toMatchObject({ status: 'delivered' });
      routes.push(fetcher.mock.calls.map(c => String(c[0])));
    }
    expect(routes).toEqual([[`${TRAWL_URL}/scrape`, 'http://residential.test/scrape'], [`${TRAWL_URL}/scrape`, `${TRAWL_URL}/scrape`]]);
    expect(warn.mock.calls).toEqual([['FEDEX_RESIDENTIAL_RETRY_PERCENT must be a number from 0 to 100; using 50']]);
  });

  it('rejects a residential result without proxy proof and does not add an attempt', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ tier: 3, statusCode: 200, html: '', capturedResponses: [{ url: TRACK_API, status: 403, body: null }] }))
      .mockResolvedValueOnce(Response.json({ tier: 3, statusCode: 200, html: '', capturedResponses: [{ url: TRACK_API, status: 200, body: JSON.stringify(deliveredFixture()) }] }));
    await expect(new FedExTracker({ trawl: new TrawlClient(TRAWL_URL), residentialTrawl: new TrawlClient('http://residential.test'), residentialRetryShare: 1 })
      .fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ reason: 'residential_unverified' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('sends the eligible retry to the datacenter service once it is configured, never back to the original route', async () => {
    const records: Parameters<StepRecorder['step']>[0][] = [];
    const denied = () => Response.json({ tier: 3, statusCode: 200, html: '', capturedResponses: [{ url: TRACK_API, status: 403, body: null }] });
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(denied())
      .mockResolvedValueOnce(Response.json({ tier: 3, statusCode: 200, html: '',
        fedexEgress: { route: 'datacenter', family: 'unknown', pageConnections: 1, apiConnections: 2, bytes: 900, idleBytes: 100 },
        capturedResponses: [{ url: TRACK_API, status: 200, body: JSON.stringify(deliveredFixture()) }] }));
    const tracker = adapter({ trawl: new TrawlClient(TRAWL_URL), browserExecutablePath: null,
      trawlRoutes: { 'fedex-residential': new TrawlClient('http://residential.test'), 'fedex-datacenter': new TrawlClient('http://datacenter.test') },
      env: { FEDEX_RESIDENTIAL_RETRY_PERCENT: '0' }, recorder: { step: r => records.push(r), lookup() {} } });
    await expect(tracker.track({ number: DELIVERED_NUMBER })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher.mock.calls.map(c => String(c[0]))).toEqual([`${TRAWL_URL}/scrape`, 'http://datacenter.test/scrape']);
    expect(records[0]).toMatchObject({ networkRoute: 'default', networkAttempt: 'initial' });
    expect(records[1]).toMatchObject({ networkRoute: 'datacenter', networkAttempt: 'retry', networkBytes: 900, historyAvailable: true });
    // A reply that names another route, or proves no API tunnel, is a transport failure with its reason.
    for (const egress of [{ route: 'residential', pageConnections: 1, apiConnections: 1 }, { route: 'datacenter', pageConnections: 1, apiConnections: 0 }]) {
      fetcher.mockReset().mockResolvedValueOnce(denied()).mockResolvedValueOnce(Response.json({ tier: 3, statusCode: 200, html: '',
        fedexEgress: { family: 'unknown', bytes: 1, ...egress }, capturedResponses: [{ url: TRACK_API, status: 200, body: JSON.stringify(deliveredFixture()) }] }));
      await expect(tracker.track({ number: DELIVERED_NUMBER })).rejects.toMatchObject({ kind: 'transport', reason: 'datacenter_unverified' });
      expect(fetcher).toHaveBeenCalledTimes(2);
    }
    // A failure that does not qualify for the retry still makes no second attempt.
    fetcher.mockReset().mockResolvedValueOnce(Response.json({ tier: 3, statusCode: 200, html: '<body>Access Denied</body>', capturedResponses: [] }));
    await expect(tracker.track({ number: DELIVERED_NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('sends the first attempt and the retry to the datacenter service when the deployment asks for it', async () => {
    const records: Parameters<StepRecorder['step']>[0][] = [];
    const egress = { route: 'datacenter', family: 'unknown', pageConnections: 1, apiConnections: 1, bytes: 700 };
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ tier: 3, statusCode: 200, html: '', fedexEgress: egress, capturedResponses: [{ url: TRACK_API, status: 403, body: null }] }))
      .mockResolvedValueOnce(Response.json({ tier: 3, statusCode: 200, html: '', fedexEgress: egress,
        capturedResponses: [{ url: TRACK_API, status: 200, body: JSON.stringify(deliveredFixture()) }] }));
    const environment = { trawl: new TrawlClient(TRAWL_URL), browserExecutablePath: null,
      trawlRoutes: { 'fedex-datacenter': new TrawlClient('http://datacenter.test') },
      env: { FEDEX_FIRST_ROUTE: 'datacenter' }, recorder: { step: (r: Parameters<StepRecorder['step']>[0]) => records.push(r), lookup() {} } };
    await expect(adapter(environment).track({ number: DELIVERED_NUMBER })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher.mock.calls.map(c => String(c[0]))).toEqual(['http://datacenter.test/scrape', 'http://datacenter.test/scrape']);
    expect(records[0]).toMatchObject({ networkRoute: 'datacenter', networkAttempt: 'initial', networkBytes: 700 });
    expect(records[1]).toMatchObject({ networkRoute: 'datacenter', networkAttempt: 'retry', historyAvailable: true });
    // Without a datacenter service the setting changes nothing; any other value is the original
    // route, with one warning however many trackers read it.
    const delivered = () => Response.json({ tier: 3, statusCode: 200, html: '',
      capturedResponses: [{ url: TRACK_API, status: 200, body: JSON.stringify(deliveredFixture()) }] });
    fetcher.mockReset().mockImplementation(async () => delivered());
    await expect(adapter({ ...environment, trawlRoutes: undefined }).track({ number: DELIVERED_NUMBER })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher.mock.calls.map(c => String(c[0]))).toEqual([`${TRAWL_URL}/scrape`]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetcher.mockClear();
    for (const value of ['residential', 'Datacenter']) {
      await expect(adapter({ ...environment, env: { FEDEX_FIRST_ROUTE: value } }).track({ number: DELIVERED_NUMBER })).resolves.toMatchObject({ status: 'delivered' });
    }
    expect(fetcher.mock.calls.map(c => String(c[0]))).toEqual([`${TRAWL_URL}/scrape`, `${TRAWL_URL}/scrape`]);
    expect(warn.mock.calls).toEqual([['FEDEX_FIRST_ROUTE must be default, datacenter; using default']]);
    warn.mockRestore();
  });

  it('waits for a busy route worker within the budget, and not for one that is stopping', async () => {
    const busy = (retryAfter?: string) => new Response(null, { status: 503, headers: retryAfter === undefined ? {} : { 'Retry-After': retryAfter } });
    const delivered = () => Response.json({ tier: 3, statusCode: 200, html: '',
      fedexEgress: { route: 'datacenter', family: 'unknown', pageConnections: 1, apiConnections: 1, bytes: 1 },
      capturedResponses: [{ url: TRACK_API, status: 200, body: JSON.stringify(deliveredFixture()) }] });
    const tracker = new FedExTracker({ trawl: new TrawlClient(TRAWL_URL), datacenterTrawl: new TrawlClient('http://datacenter.test'), firstRoute: 'datacenter' });
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(busy('0')).mockResolvedValueOnce(delivered());
    await expect(tracker.fetch(DELIVERED_NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher.mock.calls.map(c => String(c[0]))).toEqual(['http://datacenter.test/scrape', 'http://datacenter.test/scrape']);
    // A stopping worker gives no Retry-After, and a short budget leaves no time to wait: the reply stands.
    fetcher.mockReset().mockResolvedValueOnce(busy()).mockResolvedValueOnce(delivered());
    await expect(tracker.fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ name: 'UpstreamHttpError', status: 503 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockReset().mockResolvedValueOnce(busy('0')).mockResolvedValueOnce(delivered());
    await expect(tracker.fetch(DELIVERED_NUMBER, { budgetMs: 10_000 })).rejects.toMatchObject({ name: 'UpstreamHttpError', status: 503 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('lets the persisted trial assign the retry, gives the worker its lease and charges what the worker vouches for', async () => {
    const store = memoryRetryRouteTrialStore();
    const environment = { trawl: new TrawlClient(TRAWL_URL), browserExecutablePath: null,
      trawlRoutes: { 'fedex-residential': new TrawlClient('http://residential.test'), 'fedex-datacenter': new TrawlClient('http://datacenter.test') },
      retryTrialStores: { 'fedex-retry': store }, env: { FEDEX_RETRY_TRIAL: 'adapter-test', FEDEX_RETRY_TRIAL_ATTEMPTS: '2' }, recorder: { step() {}, lookup() {} } };
    const trial = fedexRetryTrial(environment.env, store)!;
    expect(fedexRetryTrial(environment.env, store)).toBe(trial);
    const tracker = adapter(environment);
    const bodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    let residentialReplies = 0;
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith(TRAWL_URL)) return Response.json({ tier: 3, statusCode: 200, html: '', capturedResponses: [{ url: TRACK_API, status: 403, body: null }] });
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push({ url, body });
      const route = url.includes('residential') ? 'residential' : 'datacenter';
      // The first residential reply names its lease; the second names another, so it vouches for nothing.
      const lease = route === 'residential' && residentialReplies++ > 0 ? 'another-lease' : body.lease;
      return Response.json({ tier: 3, statusCode: 200, html: '<body>Access Denied</body>',
        fedexEgress: { route, family: 'unknown', pageConnections: 1, apiConnections: 1, bytes: 1_000, idleBytes: 24, lease, allowance: body.byteAllowance, limited: false },
        capturedResponses: [{ url: TRACK_API, status: 403, body: null }] });
    });
    for (let i = 0; i < 16; i++) await expect(tracker.track({ number: DELIVERED_NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    await trial.flush();
    const retries = fetcher.mock.calls.map(c => String(c[0])).filter(url => !url.startsWith(TRAWL_URL));
    expect(retries.length).toBe(16);
    expect(retries.filter(url => url.includes('residential')).length).toBe(2);
    // Every trial attempt carries its lease and allowance; once the trial is over the worker applies its own.
    const leased = bodies.filter(({ body }) => body.lease !== undefined);
    expect(leased.every(({ body }) => body.byteAllowance === 10_000_000 && store.rows.has(String(body.lease)))).toBe(true);
    expect(bodies.at(-1)!.body).not.toHaveProperty('lease');
    const saved = [...store.rows.values()].filter(row => row.route === 'residential');
    // Its own bytes plus the margin when vouched for, never the other lookup's idle bytes; the reservation otherwise.
    expect(saved.map(row => row.chargedBytes)).toEqual([1_001_000, 11_000_000]);
    expect(saved).toEqual([expect.objectContaining({ outcome: 'challenge', history: false, bytes: 1_000 }), expect.objectContaining({ bytes: 1_000 })]);
    expect(trial.snapshot()).toMatchObject({ phase: 'complete', endReason: 'samples', chargedResidentialBytes: 12_001_000 });
  });

  it('takes the datacenter route at once when the trial store does not save the reservation', async () => {
    const memory = memoryRetryRouteTrialStore();
    const store = { ...memory, reserve: () => new Promise<never>(() => {}) };
    const environment = { trawl: new TrawlClient(TRAWL_URL), browserExecutablePath: null,
      trawlRoutes: { 'fedex-residential': new TrawlClient('http://residential.test'), 'fedex-datacenter': new TrawlClient('http://datacenter.test') },
      retryTrialStores: { 'fedex-retry': store }, env: { FEDEX_RETRY_TRIAL: 'adapter-pending' }, recorder: { step() {}, lookup() {} } };
    const tracker = adapter(environment);
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url = String(input);
      if (url.startsWith(TRAWL_URL)) return Response.json({ tier: 3, statusCode: 200, html: '', capturedResponses: [{ url: TRACK_API, status: 403, body: null }] });
      return Response.json({ tier: 3, statusCode: 200, html: '<body>Access Denied</body>',
        fedexEgress: { route: 'datacenter', family: 'unknown', pageConnections: 1, apiConnections: 1, bytes: 1 }, capturedResponses: [] });
    });
    for (let i = 0; i < 6; i++) await expect(tracker.track({ number: DELIVERED_NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    expect(fetcher.mock.calls.map(c => String(c[0])).filter(url => url.includes('residential'))).toEqual([]);
  });

  it('keeps the control cohort on the original retry service', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ tier: 3, statusCode: 200, html: '<body>Tracking</body>',
      capturedResponses: [{ url: TRACK_API, status: 403, body: null }] }));
    await expect(new FedExTracker({ trawl: new TrawlClient(TRAWL_URL), residentialTrawl: new TrawlClient('http://residential.test'),
      residentialRetryShare: 0 }).fetch(DELIVERED_NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    expect(fetcher.mock.calls.map(call => String(call[0]))).toEqual([`${TRAWL_URL}/scrape`, `${TRAWL_URL}/scrape`]);
  });

  it.each([
    [429, { 'retry-after': '120' }, { name: 'RateLimitedError', retryAfterMs: 120_000 }],
    [503, {}, { name: 'UpstreamHttpError', kind: 'maintenance' }],
    [404, {}, { name: 'TransportError', kind: 'transport' }],
  ])('keeps HTTP %s distinct from an unknown shipment', async (status, headers, expected) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
      tier: 2, statusCode: 200, html: '<body>Tracking app</body>',
      capturedResponses: [{ url: TRACK_API, status, headers, body: null }],
    }));
    await expect(new FedExTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(DELIVERED_NUMBER))
      .rejects.toMatchObject({ ...expected, status });
  });

  it('preserves recipient-verification and identity errors from a captured reply', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    for (const [body, expected] of [
      [{ output: { packages: [], errorList: [{ code: 'TRACKING.AUTHORIZATION.ERROR' }] } },
        { name: 'InputRequiredError', field: 'recipient verification' }],
      [{ output: { packages: [{ trackingNbr: IN_TRANSIT_NUMBER, keyStatus: 'Delivered' }] } },
        { name: 'SchemaError', message: 'FedEx did not return the requested parcel (it returned 12 digits)' }],
    ] as const) {
      fetcher.mockResolvedValueOnce(Response.json({
        tier: 2, statusCode: 200, html: '<body>Tracking app</body>',
        capturedResponses: [{ url: TRACK_API, status: 200, body: JSON.stringify(body) }],
      }));
      await expect(new FedExTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(DELIVERED_NUMBER))
        .rejects.toMatchObject(expected);
    }
  });

  it('rejects a number that is not a FedEx number before any request', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('must not fetch'));
    const lookup = new FedExTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch('1Z999AA10123456784');
    await expect(lookup).rejects.toThrow('FedEx tracking numbers must contain 12, 15 or 20 digits');
    await expect(lookup).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  // FedEx's published label examples: a 22-digit Ground `96` barcode and a
  // 34-digit barcode, each carrying its tracking number at the end.
  it.each([
    ['9611020987654312345672', '987654312345672'],
    ['9622 0015 6000 1234 5671 0079 4808 3905 94', '794808390594'],
  ])('tracks label barcode %s by the number it carries', async (barcode, number) => {
    const payload = deliveredFixture();
    const delivered = (payload.output as { packages: Record<string, unknown>[] }).packages[0]!;
    delivered.trackingNbr = number;
    delivered.displayTrackingNbr = number;
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
      tier: 3, statusCode: 200, html: '<body>Tracking app</body>',
      capturedResponses: [{ url: TRACK_API, status: 200, body: JSON.stringify(payload) }],
    }));

    const result = await new FedExTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(barcode);

    expect(fedexTrackingUrl(barcode)).toBe(fedexTrackingUrl(number));
    expect(new URL(fedexTrackingUrl(barcode)).searchParams.get('trknbr')).toBe(number);
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({ url: fedexTrackingUrl(number) });
    expect(result).toMatchObject({ status: 'delivered', tracking_url: fedexTrackingUrl(number) });
  });

  it('tracks a twenty-digit Ground Economy number, even one whose check digit fails', async () => {
    for (const number of [GROUND_ECONOMY_NUMBER, '61299999999900000011']) {
      const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
        tier: 3, statusCode: 200, html: '<body>Tracking app</body>',
        capturedResponses: [{ url: TRACK_API, status: 200, body: JSON.stringify(groundEconomyFixture(USPS_SCANS.slice(3), number)) }],
      }));

      const result = await new FedExTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(`${number.slice(0, 4)} ${number.slice(4)}`);

      expect(new URL(fedexTrackingUrl(number)).searchParams.get('trknbr')).toBe(number);
      expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({ url: fedexTrackingUrl(number) });
      expect(result).toMatchObject({ status: 'in_transit', tracking_url: fedexTrackingUrl(number) });
      fetcher.mockRestore();
    }
    // Nor a shipper's 18-digit SSCC, which providers file as FedEx's.
    for (const number of ['340000000000000014', '6129999999990000001', '612999999999000000100']) {
      await expect(new FedExTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(number)).rejects.toMatchObject({ kind: 'invalid_input' });
    }
  });

  it('rejects a label barcode whose embedded number fails its check before any request', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('must not fetch'));
    for (const barcode of [
      '9611020987654312345673',
      '9622001560001234567100794808390595',
      // The 34-digit layout keeps two zeros before the 12-digit number.
      '9622001560001234567141794808390594',
    ]) {
      await expect(new FedExTracker({ trawl: new TrawlClient(TRAWL_URL) }).fetch(barcode))
        .rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('FedEx rendered page', () => {
  it('tells a challenge from an inconclusive load', () => {
    expect(parseFedExTrackingHtml('<html><body><h1>Access Denied</h1></body></html>')).toBe('challenged');
    expect(parseFedExTrackingHtml('<html><body>We can’t find that tracking number.</body></html>')).toBe('inconclusive');
  });

  it('builds the canonical tracking URL', () => {
    const url = new URL(fedexTrackingUrl(DELIVERED_NUMBER));
    expect(url.searchParams.get('trknbr')).toBe(DELIVERED_NUMBER);
  });
});
