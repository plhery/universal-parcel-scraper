import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { finishAdapterAnswer } from '../../core/adapter/run.js';
import { viewerText } from '../../testing/viewerText.js';
import { normalizeOmgoNumber, parseOmgoNonce, parseOmgoTrackingJson } from './parser.js';
import { omgoStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = 'OMGO9999999999980';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const payload = () => JSON.parse(fixture('tracking.json'));
const parse = (value: unknown) => parseOmgoTrackingJson(JSON.stringify(value), NUMBER);

describe('OMGO tracking parser', () => {
  it('binds the whole shipment and retains local scan clocks and carrier milestones', () => {
    const result = parseOmgoTrackingJson(fixture('tracking.json'), NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      destination_country: 'CA', service_name: 'OMGO Express', last_update: null, last_update_local: '2026-01-05T10:45' });
    expect(result.events!.map(event => event.stage)).toEqual(['in_transit', 'in_transit', 'in_transit', 'in_transit', 'accepted', 'registered', 'registered']);
    expect(result.events!.every(event => !event.time && event.local_time)).toBe(true);
    expect(result.delivered_at).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('PRIVATE-SYNTHETIC-INVOICE');
    expect(JSON.stringify(result)).not.toContain('shi-status');
  });

  it("reads the clearance agent's receipt as transit once customs has released the parcel", () => {
    const value = payload(), [newest, before] = value.data.tracking_data[0].trackHistory;
    newest.message = 'Customs clearance agent received the shipment in destnation country.';
    expect(parse(value).current_stage).toBe('customs');
    before.message = 'Released from customs: customs cleared.';
    expect(parse(value)).toMatchObject({ current_stage: 'in_transit', last_status_text: newest.message });
  });

  it('keeps generic negative and empty history inconclusive', () => {
    expect(() => parseOmgoTrackingJson(fixture('unknown.json'), NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
    expect(() => parse({ success: false, data: {} })).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: undefined }));
    const empty = payload(); empty.data.tracking_data[0].trackHistory = [];
    expect(() => parse(empty)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: undefined }));
    expect(() => parse({ success: true, data: { total_found: 0, tracking_data: [] } }))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
  });

  it.each([
    (value: ReturnType<typeof payload>) => { value.data.tracking_data[0].trackingNumber = `X${NUMBER}`; },
    (value: ReturnType<typeof payload>) => { value.data.found[0] = `${NUMBER}1`; },
    (value: ReturnType<typeof payload>) => { value.data.tracking_data[0].trackingNumber = {}; },
    (value: ReturnType<typeof payload>) => { value.data.tracking_data.push(value.data.tracking_data[0]); },
    (value: ReturnType<typeof payload>) => { value.data.not_found.push(NUMBER); },
    (value: ReturnType<typeof payload>) => { value.data.total_found = 2; },
    (value: ReturnType<typeof payload>) => { value.data.tracking_data[0].trackHistory[0].message = {}; },
    (value: ReturnType<typeof payload>) => { value.data.tracking_data[0].trackHistory[0].location = {}; },
    (value: ReturnType<typeof payload>) => { value.data.tracking_data[0].trackHistory[0].time = {}; },
  ])('rejects wrong identities, conflicting counts and invalid public fields', mutate => {
    const value = payload(); mutate(value);
    expect(() => parse(value)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('preserves valid explicit offsets and impossible dates as unresolved text', () => {
    const value = payload();
    const scans = value.data.tracking_data[0].trackHistory;
    scans[0].time = '2026-01-05 10:45:30-05:00';
    scans[1].time = '2026-02-30 14:20';
    scans[2].time = '2026-01-03 17:00+99:00';
    const result = parse(value);
    expect(result.events![0]).toMatchObject({ time: '2026-01-05T10:45:30-05:00' });
    expect(result.events![1]).toMatchObject({ provider_time_text: '2026-02-30 14:20' });
    expect(result.events![2]).toMatchObject({ provider_time_text: '2026-01-03 17:00+99:00' });
    expect(result.events![1]!.time).toBeUndefined();
    expect(result.events![2]!.time).toBeUndefined();
  });

  it('retains upstream order when clocks differ between facilities and deduplicates only identical scans', () => {
    const value = payload();
    const scans = value.data.tracking_data[0].trackHistory;
    scans[0].time = '2026-01-03 01:00'; scans[1].time = '2026-01-03 12:00';
    scans.push({ ...scans[0] }); scans.push({ ...scans[0], location: 'Another terminal' });
    const result = parse(value);
    expect(result.events![0]!.local_time).toBe('2026-01-03T01:00');
    expect(result.events![1]!.local_time).toBe('2026-01-03T12:00');
    expect(result.events).toHaveLength(8);
  });

  it('marks capped histories and rejects excessive upstream histories', () => {
    const value = payload();
    value.data.tracking_data[0].trackHistory = Array.from({ length: 101 }, (_, index) => ({ message: 'Arrived at Terminal Location', location: `Synthetic facility ${index}`, time: '' }));
    expect(parse(value)).toMatchObject({ history_truncated: true, events: expect.any(Array) });
    expect(parse(value).events).toHaveLength(100);
    value.data.tracking_data[0].trackHistory = Array.from({ length: 501 }, () => ({ message: 'Loaded on Truck', location: '', time: '' }));
    expect(() => parse(value)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps new unknown wording neutral and preserves real wording classification provenance', () => {
    const value = payload(); value.data.tracking_data[0].trackHistory[0].message = 'New unrecognized observation';
    value.data.tracking_data[0].trackHistory[1].message = 'Out for delivery';
    expect(parse(value)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'wording:language' });
    expect(parse(value).events![0]).toMatchObject({ stage: 'pending', stage_source: 'none' });
  });

  it("reads the last-mile carrier's acceptance after the hand-over to the delivery network as transit, not the parcel's acceptance", () => {
    const value = payload(); value.data.tracking_data[0].trackHistory = [
      { location: 'Example delivery depot', time: '2026-01-06 17:00', message: 'Your shipment has been accepted by delivery carrier' },
      { location: '', time: '2026-01-06 14:30', message: 'In transit, Cargo is handed over to delivery network.' },
      { location: 'Example airport', time: '2026-01-06 12:00', message: 'Arrive at overseas processing center' },
      { location: 'Example origin facility', time: '2026-01-01 10:00', message: 'Shipment picked up.' },
      { location: '', time: '2025-12-15 09:00', message: 'Parcel information received' },
    ];
    const result = parse(value);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Your shipment has been accepted by delivery carrier' });
    expect(result.events!.map(event => [event.stage, event.stage_source])).toEqual([['in_transit', 'carrier_map'],
      ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map'], ['accepted', 'carrier_map'], ['registered', 'carrier_map']]);
  });

  it("dates GOFO's rows in France on China's clock, as OMGO writes them, and leaves other rows to their place", () => {
    const parcel = (country: string) => {
      const value = payload();
      Object.assign(value.data.tracking_data[0], { destinationCountry: country, trackHistory: [
        { location: 'EXAMPLEVILLE', time: '2026-02-05 03:34', message: 'Delivered by Mailbox, PIN: No, Door NO: -. If you have any questions, please contact GOFO FR（www.gofo.com/fr）' },
        { location: 'EXAMPLEVILLE', time: '2026-02-05 00:52', message: 'The driver is out for delivery' },
        { location: 'MSL', time: '2026-02-03 21:12', message: 'Arrived at GOFO Regional Destination Facility' },
        { location: 'Paris', time: '2026-02-02 22:18', message: 'The package left sorting center' },
        { location: 'Paris', time: '2026-02-01 09:00', message: 'Arrived at Terminal Location' },
        { location: 'Guangzhou', time: '2026-01-24 01:32', message: 'Parcel received at Guangzhou Sorting Centre.' },
        { location: 'FR', time: '2026-01-21 11:20', message: 'Your package is being prepared by the sender and will be handed over to us soon' },
        { location: '', time: '2026-01-21 11:20', message: 'Parcel Data Received' },
      ] });
      return parse(value);
    };
    const dated = finishAdapterAnswer('omgo', parcel('FR')).events!.map(event => new Date(event.time!).toISOString().slice(0, 16));
    // The delivery at 20:34 in France, the round at 17:52, and both rows of the order's data at one moment.
    expect(dated).toEqual(['2026-02-04T19:34', '2026-02-04T16:52', '2026-02-03T13:12', '2026-02-02T14:18', '2026-02-01T08:00',
      '2026-01-23T17:32', '2026-01-21T03:20', '2026-01-21T03:20']);
    // GOFO's code for its agency and the country alone are no place, and a town in capitals reads as the town.
    expect(parcel('FR').events!.map(event => event.location)).toEqual(['Exampleville', 'Exampleville', undefined, 'Paris', 'Paris', 'Guangzhou', undefined, undefined]);
    // Seen in France alone: elsewhere the rows keep their wall clock.
    expect(parcel('DE').events!.some(event => event.time)).toBe(false);
  });

  it.each(statuses.entries)('maps the observed wording $wording', entry => {
    expect(omgoStage(entry.wording)).toBe(entry.stage);
  });

  it.each([
    ['Parcel received at Example City Sorting Centre.', 'accepted'], ['Parcel received at Sorting Centre.', 'accepted'],
    ['Parcel processed at Sorting Centre.', 'in_transit'], ['Parcel departure in Sorting Centre.', 'in_transit'],
  ])('reads the sorting centre with or without its city: %s', (wording, stage) => {
    expect(omgoStage(wording)).toBe(stage);
  });

  it("reads an air line's sort facility, airports and customs releases in transit, whatever bag its inbound scan names", () => {
    const value = payload(); value.data.tracking_data[0].trackHistory = [
      { location: 'Example import airport', time: '2026-01-08 17:00', message: 'Released From Import Customs' },
      { location: 'Example import airport', time: '2026-01-07 18:00', message: 'Arrived at Import Airport' },
      { location: 'Example export airport', time: '2026-01-05 13:00', message: 'Released From Export Customs' },
      { location: 'Example sort facility', time: '2026-01-03 04:00', message: 'Inbound scan【SAMPLE-BAG-1】' },
      { location: 'Example sort facility', time: '2026-01-02 04:00', message: 'Shipment Processed' },
      { location: '', time: '2025-12-29 08:00', message: 'Parcel Infomation Received' },
    ];
    const result = parse(value);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events!.map(event => [event.stage, event.stage_source])).toEqual([...Array(5).fill(['in_transit', 'carrier_map']),
      ['registered', 'carrier_map']]);
    expect(omgoStage('Inbound scan【Another reference 2】')).toBe('in_transit');
    // The last-mile carrier taking the parcel in after the import release: not yet the round.
    expect(omgoStage('Arrived At The Delivery Company')).toBe('in_transit');
  });

  it('tells the owner that GOFO left the parcel in the mailbox', () => {
    const delivered = (message: string) => {
      const value = payload();
      value.data.tracking_data[0].trackHistory.unshift({ location: '', time: '2026-01-06 11:00', message });
      return finishAdapterAnswer('omgo', parse(value));
    };
    const result = delivered('Delivered by Mailbox, PIN: No, Door NO: -. If you have any questions, please contact GOFO FR（www.gofo.com/fr）');
    expect(result.delivery_note).toBe('Mailbox');
    expect(viewerText(result)).not.toContain('Mailbox');
    expect(delivered('Delivered.')).not.toHaveProperty('delivery_note');
  });

  it('rejects malformed JSON and blocked HTML distinctly', () => {
    expect(() => parseOmgoTrackingJson('{', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseOmgoTrackingJson('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });
});

describe('OMGO page configuration', () => {
  it('reads its synthetic nonce and normalizes only the supported identifier', () => {
    expect(parseOmgoNonce(fixture('tracking-page.html'))).toBe('aabbccddee');
    expect(normalizeOmgoNumber('omgo 9999999999980')).toBe(NUMBER);
    expect(() => normalizeOmgoNumber(`X${NUMBER}`)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });

  it.each([
    '<html>Empty tracking page</html>',
    'var shiAjax = {"ajax_url":"https://another.invalid/","nonce":"aabbccddee"};',
    'var shiAjax = {"ajax_url":"https://omgoexpress.cn/wp-admin/admin-ajax.php","nonce":{}};',
    'var shiAjax = {"ajax_url":"https://omgoexpress.cn/wp-admin/admin-ajax.php","nonce":"invalid"};',
    'var shiAjax = {};' + 'var shiAjax = {};',
  ])('rejects invalid or ambiguous bootstrap without executing scripts', html => {
    expect(() => parseOmgoNonce(html)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});

describe('OMGO parcels Yodel delivers in Britain', () => {
  it("reads the driver's round with its hours, the hub before the depot and the receipt on the way", () => {
    expect(omgoStage('Your parcel is with one of our drivers for delivery (due between 10:53 - 12:53)')).toBe('out_for_delivery');
    expect(omgoStage('Your parcel is at our national hub')).toBe('in_transit');
    expect(omgoStage('We have your parcel. Please check back for updates')).toBe('in_transit');
  });
});
