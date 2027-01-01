import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, DpdUkTracker } from './adapter.js';
import { sameInstantIdentityPolicy } from './identity.js';
import { normalizeDpdUkNumber, parseDpdUkHistory, parseDpdUkReference } from './parser.js';
import { classifyDpdUkWording } from './status.js';
import { dpdUkWording } from './wording.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = '15500000000001';
const CODE = `${NUMBER}*10000`;
const fixture = (name = 'delivered') => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const project = (payload = fixture()) => parseDpdUkHistory(payload.detail, payload.history, NUMBER, CODE);
const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status });

describe('DPD UK public history projection', () => {
  it('binds the exact formatted number and handle, dating UK scans in winter and keeping source order', () => {
    const payload = fixture();
    expect(parseDpdUkReference(payload.reference, NUMBER)).toBe(CODE);
    const result = project(payload);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered',
      last_update: '2026-01-06T08:15:00+00:00', delivered_at: '2026-01-06T08:15:00+00:00' });
    expect(result.last_update_local).toBeUndefined();
    expect(result.events?.map(event => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit', 'accepted', 'registered']);
    expect(result.events?.map(event => event.time)).toEqual(['2026-01-06T08:15:00+00:00', '2026-01-06T06:59:00+00:00',
      '2026-01-06T02:49:00+00:00', '2026-01-05T20:22:00+00:00', '2026-01-05T12:38:00+00:00']);
    expect(result.events?.some(event => event.local_time !== undefined)).toBe(false);
    expect(result).toMatchObject({ sender_name: 'Example Merchant', receiver_name: 'Jane Example', receiver_address: '1 Example Street, Example Town\nZZ9 9ZZ' });
    expect(result).not.toHaveProperty('signed_by');
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE-SYNTHETIC|10000|15500000000001/);
  });

  it('dates DPD, sender and Pickup shop records on summer time and keeps a partner company\'s clocks local', () => {
    const result = project(fixture('partner'));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: null, last_update_local: '2026-08-04T11:20:00' });
    expect(result.delivered_at).toBeUndefined();
    expect(result).toHaveProperty('sender_name', null);
    expect(result.events?.map(event => [event.time, event.local_time])).toEqual([
      [undefined, '2026-08-04T11:20:00'],
      [undefined, '2026-08-04T07:40:00'],
      [undefined, '2026-07-31T03:10:00'],
      ['2026-07-30T04:05:00+01:00', undefined],
      ['2026-07-29T18:30:00+01:00', '2026-07-29T18:30:00'],
      ['2026-07-29T12:15:00+01:00', undefined],
    ]);
    expect(JSON.stringify(result.events)).not.toMatch(/Example|Sender/);
  });

  it('names the network abroad and its number when the reply links to that network\'s tracker with it', () => {
    const ireland = { carrierCode: 'IRE', carrierName: 'DPD Ireland', carrierRef: '000000001', carrierURL: 'https://dpd.ie/tracking?consignmentNumber=000000001' };
    const abroad = (...partnerRef: unknown[]) => { const payload = fixture('partner'); payload.detail.data.partnerRef = partnerRef; return project(payload); };
    const result = normalizeCarrierResult(abroad(ireland));
    expect(result).toMatchObject({ delivery_carrier: 'dpd-ie', delivery_tracking_number: '000000001' });
    expect(deliveryHandoff('dpd-uk', NUMBER, result)).toEqual({ carrier: 'dpd-ie', number: '000000001', basis: 'partner' });
    for (const row of [{ ...ireland, carrierRef: null }, { ...ireland, carrierRef: '000000002' }, { ...ireland, carrierURL: null }, { ...ireland, carrierURL: 'https://dpd.ie/tracking' },
      { ...ireland, carrierName: 'DPD UK', carrierURL: 'https://track.dpd.co.uk/?reference=000000001' }, { ...ireland, carrierName: 'Example Partner', carrierURL: 'https://example.invalid/?number=000000001' }, null]) {
      expect(abroad(row)).not.toHaveProperty('delivery_carrier');
      expect(abroad(row)).not.toHaveProperty('delivery_tracking_number');
    }
    expect(abroad(ireland, { ...ireland, carrierRef: '000000002', carrierURL: 'https://dpd.ie/tracking?consignmentNumber=000000002' })).not.toHaveProperty('delivery_carrier');
  });

  it('gives the consignment\'s number, by which the parcel can be asked too', () => {
    expect(normalizeCarrierResult(project()).shipment_number).toBe('0000000001');
    expect(project(fixture('partner'))).not.toHaveProperty('shipment_number');
  });

  it('reads the sender record under the account display name, and no other account', () => {
    const payload = fixture('partner');
    payload.detail.data.shipperDetails.customerDisplayName = 'Example Merchant';
    payload.history.data[5].eventLocation = 'Example Merchant';
    payload.history.data[4].eventLocation = 'Other Merchant';
    const events = project(payload).events!;
    expect(events[5]).toMatchObject({ time: '2026-07-29T12:15:00+01:00', stage: 'registered' });
    expect(events[4]).toMatchObject({ local_time: '2026-07-29T18:30:00' });
    expect(events[4]?.time).toBeUndefined();
    // The order record is the UK system's under any name, and a name that is also a town's is no place.
    payload.history.data[5].eventLocation = 'Paris';
    expect(project(payload).events![5]).toMatchObject({ time: '2026-07-29T12:15:00+01:00', time_zone: 'Europe/London', stage: 'registered' });
    expect(project(payload).events![5]).not.toHaveProperty('location');
  });

  it("places a partner's scans abroad where their rows name a town or a country, and dates them there", () => {
    const payload = fixture('partner');
    payload.history.data[0].eventLocation = 'Lyon';
    payload.history.data[1].eventLocation = 'Lyon';
    payload.history.data[2].eventLocation = 'Chronopost France, P';
    const read = dateLocalClocks('dpd-uk', project(payload));
    expect(read.events!.map(event => [event.location, event.time])).toEqual([
      ['Lyon, FR', '2026-08-04T11:20:00+02:00'],
      ['Lyon, FR', '2026-08-04T07:40:00+02:00'],
      [undefined, '2026-07-31T03:10:00+02:00'],
      [undefined, '2026-07-30T04:05:00+01:00'],
      [undefined, '2026-07-29T18:30:00+01:00'],
      [undefined, '2026-07-29T12:15:00+01:00'],
    ]);
    for (const row of payload.history.data.slice(0, 2)) row.eventLocation = 'Saudi Arabia';
    payload.history.data[2].eventLocation = ' United Kingdom';
    expect(dateLocalClocks('dpd-uk', project(payload)).events!.slice(0, 3).map(event => [event.location, event.time])).toEqual([
      ['Saudi Arabia', '2026-08-04T11:20:00+03:00'],
      ['Saudi Arabia', '2026-08-04T07:40:00+03:00'],
      ['United Kingdom', '2026-07-31T03:10:00+01:00'],
    ]);
  });

  it.each(['Spring', 'Athlone', 'Boston', 'Example Partner Sarl', 'Dpd (nederland) B.v.'])('reads no place in %s, a company\'s name or a namesake', recorder => {
    const payload = fixture('partner');
    payload.history.data[0].eventLocation = recorder;
    expect(project(payload).events![0]).not.toHaveProperty('location');
  });

  it('matches a scan to its row stored without the place', () => {
    const scan = { stage: 'delivered', description: 'The parcel has been delivered', location: 'Lyon, FR', providerCode: '' };
    expect(sameInstantIdentityPolicy.matches!(scan, { ...scan, location: '' })).toBe(true);
    expect(sameInstantIdentityPolicy.matches!(scan, { ...scan, location: 'Paris, FR' })).toBe(false);
  });

  it('dates the newest UK scan as the last update and delivery', () => {
    const payload = fixture('partner');
    payload.history.data[0].eventLocation = 'DPD';
    expect(project(payload)).toMatchObject({ last_update: '2026-08-04T11:20:00+01:00', delivered_at: '2026-08-04T11:20:00+01:00' });
    expect(project(payload).last_update_local).toBeUndefined();
  });

  it('dates the rows of a DPD network abroad on the clock of the country its name gives', () => {
    const payload = fixture('partner');
    payload.history.data[0].eventLocation = 'Dpd Polska Sp. Z O.o.';
    payload.history.data[1].eventLocation = 'Dpd Local';
    payload.history.data[2].eventLocation = 'Dpd (schweiz) Ag';
    const result = project(payload);
    expect(result.events![0]).toMatchObject({ time: '2026-08-04T11:20:00+02:00', local_time: '2026-08-04T11:20:00',
      time_zone: 'Europe/Warsaw', time_zone_basis: 'place' });
    expect(result.events![1]).toMatchObject({ time: '2026-08-04T07:40:00+01:00', local_time: '2026-08-04T07:40:00' });
    expect(result.events![2]).toMatchObject({ time: '2026-07-31T03:10:00+02:00', time_zone: 'Europe/Zurich', time_zone_basis: 'place' });
    expect(result).toMatchObject({ last_update: '2026-08-04T11:20:00+02:00', delivered_at: '2026-08-04T11:20:00+02:00' });
  });

  it('dates a partner company\'s scan beside a DPD network abroad on that network\'s clock, and the UK\'s on London\'s', () => {
    const payload = fixture('partner');
    for (const row of payload.history.data.slice(0, 2)) row.eventLocation = 'Dpd (schweiz) Ag';
    payload.history.data[2].eventLocation = 'Example Broker Services Sarl';
    expect(dateLocalClocks('dpd-uk', project(payload)).events!.map(event => event.time)).toEqual([
      '2026-08-04T11:20:00+02:00', '2026-08-04T07:40:00+02:00', '2026-07-31T03:10:00+02:00',
      '2026-07-30T04:05:00+01:00', '2026-07-29T18:30:00+01:00', '2026-07-29T12:15:00+01:00',
    ]);
  });

  it.each([
    ['2026-12-08 07:31:00', '2026-12-08T07:31:00+01:00'],
    ['2026-03-29 02:30:00', undefined],
  ])('reads a Swiss network row at %s on Switzerland\'s clock', (clock, time) => {
    const payload = fixture('partner');
    Object.assign(payload.history.data[2], { eventDate: clock, eventLocation: 'Dpd (schweiz) Ag' });
    const event = project(payload).events![2]!;
    expect(event.time).toBe(time);
    expect(event.local_time).toBe(clock.replace(' ', 'T'));
  });

  it.each([
    ['2026-03-29 00:30:00', '2026-03-29T00:30:00+00:00'],
    ['2026-03-29 01:30:00', undefined],
    ['2026-03-29 02:30:00', '2026-03-29T02:30:00+01:00'],
    ['2026-10-25 01:30:00', '2026-10-25T01:30:00+01:00'],
    ['2026-10-25 02:30:00', '2026-10-25T02:30:00+00:00'],
  ])('reads the UK clock change at %s', (clock, time) => {
    const payload = fixture(); payload.history.data[0].eventDate = clock;
    const event = project(payload).events![0]!;
    expect(event.time).toBe(time);
    expect(event.local_time).toBe(time ? undefined : clock.replace(' ', 'T'));
  });

  it('reads a check character that is a digit', () => {
    const payload = fixture();
    payload.reference.data[0].parcelNumber = '1550 0000 000 001 7';
    payload.detail.data.parcelNumber = '1550 0000 000 001 7';
    expect(parseDpdUkReference(payload.reference, NUMBER)).toBe(CODE);
    expect(project(payload).status).toBe('delivered');
  });

  it('names the network or sender of a scan nowhere as its place', () => {
    const payload = fixture();
    payload.history.data[1].eventLocation = 'Example Partner B.v.';
    const result = project(payload);
    expect(result.events?.some(event => event.location !== undefined)).toBe(false);
    expect(JSON.stringify(result.events)).not.toMatch(/Example|DPD/);
  });

  it('takes no sender from a missing or blank account name', () => {
    const payload = fixture();
    payload.detail.data.shipperDetails.customerDisplayName = '  ';
    expect(project(payload).sender_name).toBeUndefined();
    delete payload.detail.data.shipperDetails;
    expect(project(payload).sender_name).toBeUndefined();
  });

  it('names no sender for a parcel its sender hands in at a Pickup shop, whose account may be its recipient', () => {
    const payload = fixture();
    const record = payload.history.data.at(-1);
    record.eventText = "We've received your order details, and we're expecting your parcel shortly";
    expect(project(payload)).toHaveProperty('sender_name', null);
    record.eventText = "We've received your order details, but have not yet received your parcel";
    payload.history.data.splice(-1, 0, { eventDate: '2026-01-05 16:54:00', eventLocation: 'DPD', eventText: 'Your parcel has been dropped off at a DPD Pickup Shop' });
    expect(project(payload)).toHaveProperty('sender_name', null);
    payload.history.data.splice(-2, 1);
    expect(project(payload).sender_name).toBe('Example Merchant');
  });

  it("reads the driver's collection as the acceptance, and the collection from a Pickup shop as on its way", () => {
    const payload = fixture();
    expect(project(payload).events?.at(-2)).toMatchObject({ stage: 'accepted', stage_source: 'carrier_map' });
    payload.history.data.splice(-1, 0, { eventDate: '2026-01-05 16:54:00', eventLocation: 'DPD', eventText: 'Your parcel has been dropped off at a DPD Pickup Shop' });
    expect(project(payload).events?.slice(-3).map(event => event.stage)).toEqual(['in_transit', 'accepted', 'registered']);
  });

  it("reads a summary that restates the driver's collection at the collection's stage, not on the way", () => {
    const payload = fixture();
    payload.history.data.splice(0, 4);
    payload.detail.data.trackingStatusCurrent = "We have your parcel and it's on its way to our depot at 20:22 on Mon 5 January 2026";
    const result = project(payload);
    expect(result.events?.[0]).toMatchObject({ stage: 'accepted', stage_source: 'carrier_map' });
    expect(result).toMatchObject({ current_stage: 'accepted', current_stage_source: 'carrier_map' });
    // The same words after a Pickup shop drop-off are the collection from the shop, on the way, in the summary too.
    payload.history.data.splice(1, 0, { eventDate: '2026-01-05 16:54:00', eventLocation: 'DPD', eventText: 'Your parcel has been dropped off at a DPD Pickup Shop' });
    expect(project(payload)).toMatchObject({ current_stage: 'in_transit' });
    // A summary with no scan of its words keeps their own reading.
    payload.history.data.splice(0, 2);
    expect(project(payload)).toMatchObject({ current_stage: 'in_transit' });
  });

  it('keeps the round and its hour through an order record filed after it, and reads the record as the order before DPD has the parcel', () => {
    const payload = fixture();
    const eventText = "We've received your order details, and we're expecting your parcel shortly";
    const round = { eventDate: '2026-01-06 09:10:00', eventLocation: 'DPD', eventText: 'Your parcel will be with you today between 10:14 and 11:14' };
    const order = { eventDate: '2026-01-06 09:40:00', eventLocation: 'DPD', eventText };
    payload.history.data = [order, round, { eventDate: '2026-01-06 04:05:00', eventLocation: 'DPD', eventText: 'Your parcel has arrived at our depot' }];
    for (const summary of [eventText, '']) {
      payload.detail.data.trackingStatusCurrent = summary;
      const result = project(payload);
      expect(result, summary).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map',
        expected_delivery: '2026-01-06 10:14–11:14' });
      expect(result.events?.map(event => [event.stage, event.stage_source]), summary)
        .toEqual([['out_for_delivery', 'none'], ['out_for_delivery', 'carrier_map'], ['in_transit', 'carrier_map']]);
    }
    payload.history.data = [order];
    expect(project(payload)).toMatchObject({ status: 'pending', current_stage: 'registered' });
  });

  it("reads a parcel on its way back to the account it came from, by its name, as a return under way", () => {
    const payload = fixture();
    const eventText = 'Your parcel is on its way back to Sample Shop';
    payload.history.data[0]!.eventText = eventText;
    payload.detail.data.trackingStatusCurrent = eventText;
    const result = project(payload);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', current_stage_source: 'carrier_map', last_status_text: eventText });
    expect(result.events?.[0]).toMatchObject({ stage: 'exception', description: eventText });
    // Back to DPD's own depot, or to the recipient, is no return.
    expect(dpdUkWording(eventText)).toBe('your parcel is on its way back to the sender');
    for (const place of ['our depot', 'the depot', 'you']) expect(dpdUkWording(`Your parcel is on its way back to ${place}`)).toBe(`your parcel is on its way back to ${place}`);
  });

  it('reads a handed-in label on its way "back to the sender" before any depot as on its way, and a return after one as a return', () => {
    const BACK = "We have your parcel and it's on its way back to the sender";
    const payload = fixture();
    payload.history.data.splice(0, 5,
      { eventDate: '2026-01-05 17:52:00', eventLocation: 'DPD', eventText: BACK },
      { eventDate: '2026-01-05 16:54:00', eventLocation: 'DPD', eventText: 'Your parcel has been dropped off at a DPD Pickup Shop' });
    payload.detail.data.trackingStatusCurrent = `${BACK} at 17:52 on Mon 5 January 2026`;
    const result = project(payload);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events?.map(event => event.stage)).toEqual(['in_transit', 'accepted', 'registered']);
    // A label the merchant's parcel carries, or a return after a depot had the parcel, goes back to its sender.
    const sent = fixture();
    sent.history.data.splice(0, 5, { eventDate: '2026-01-05 17:52:00', eventLocation: 'DPD', eventText: BACK });
    sent.detail.data.trackingStatusCurrent = BACK;
    expect(project(sent)).toMatchObject({ current_stage: 'exception' });
    const returned = fixture();
    returned.history.data.splice(-1, 0, { eventDate: '2026-01-05 16:54:00', eventLocation: 'DPD', eventText: 'Your parcel has been dropped off at a DPD Pickup Shop' });
    returned.history.data.splice(0, 2, { eventDate: '2026-01-06 08:15:00', eventLocation: 'DPD', eventText: BACK });
    returned.detail.data.trackingStatusCurrent = BACK;
    expect(project(returned)).toMatchObject({ current_stage: 'exception' });
    expect(project(returned).events?.[0]).toMatchObject({ stage: 'exception' });
  });

  it('files every recorded wording under its stage, and its notices as gaps', () => {
    for (const entry of statuses.entries) {
      const answer = statusMapAnswer({ carrier: 'dpd-uk', providerCode: null, description: entry.wording });
      if ('unmapped' in entry) {
        expect(answer.kind).toBe('intentional_gap');
        continue;
      }
      expect(classifyDpdUkWording(entry.wording)).toEqual({ stage: entry.stage, source: 'carrier_map' });
    }
    expect(classifyDpdUkWording('constructor').source).not.toBe('carrier_map');
  });

  it.each([
    ['Your parcel is waiting for you at home (left in safe place) at 15:48 on Tue 16 Jun 2026', 'delivered'],
    ["There's a delay with your parcel", 'in_transit'],
    ['Return to consignor has been requested', 'exception'],
    ['The parcel has been delivered at 10:52 on Wed 05 Aug 2026', 'delivered'],
    ['In transit', 'in_transit'],
    ['Your parcel will be with you today ', 'out_for_delivery'],
    ['Your parcel will be with you today between 9:05 and 10:05.', 'out_for_delivery'],
    ['Your parcel is on its way to your DPD Pickup Shop', 'in_transit'],
    ["Great news, we have your parcel and it's on its way to you", 'in_transit'],
    ['Your parcel is ready for you to collect at your DPD Pickup Shop', 'ready_for_pickup'],
    ['Your parcel is at your DPD Pickup Shop', 'ready_for_pickup'],
    ['Your parcel has been collected from your DPD Pickup Shop', 'delivered'],
    ['Your delivery has been cancelled, please contact Example Merchant for further details', 'exception'],
    ["We missed you. Your driver Sample won’t be back today but we'll be back Thu 05 November with your parcel", 'failed_attempt'],
    ["We missed you. Your driver won't be back today but you can still rearrange your delivery.", 'failed_attempt'],
  ])('reads the current summary %s', (summary, stage) => {
    const payload = fixture(); payload.detail.data.trackingStatusCurrent = summary;
    expect(project(payload)).toMatchObject({ current_stage: stage, current_stage_source: 'carrier_map' });
  });

  it.each(['A notification has been sent to advise you when the delivery will take place',
    'A notification has been sent to advise you when the delivery will take place between 11:15 and 12:15',
    'There has been a delay with your delivery',
    'There is a delay with your parcel from',
    'There is a delay with your parcel from Example Merchant.',
    'Your DPD driver Sample has been delayed',
    'As requested, your parcel will now be left in your selected safe place',
    'As requested, your parcel will now be delivered on Mon 2 November 2026 at 9:30.',
    'As requested, your parcel will now be delivered on Mon 2 November 2026',
    'As requested, your parcel will now be delivered',
    'As requested, your parcel will now be delivered to your DPD Pickup Shop',
    'The parcel will now be delivered on an alternative date as requested'])('gives the notice %s no mapped stage', text => {
    expect(classifyDpdUkWording(text).source).not.toBe('carrier_map');
    expect(statusMapAnswer({ carrier: 'dpd-uk', providerCode: null, description: text }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage it had/) });
  });

  it('expects the parcel on the day the recipient asked for, until a later scan overtakes it', () => {
    const payload = fixture();
    const order = { eventDate: '2026-01-02 09:00:00', eventLocation: 'Sender', eventText: "We've received your order details, but have not yet received your parcel" };
    const request = { eventDate: '2026-01-05 07:04:00', eventLocation: 'DPD', eventText: 'As requested, your parcel will now be delivered on Wed 07 January 2026' };
    payload.history.data = [request, { ...request, eventDate: '2026-01-05 07:30:00', eventText: `${request.eventText} at 11:00` }, order];
    payload.detail.data.trackingStatusCurrent = request.eventText;
    expect(project(payload)).toMatchObject({ current_stage: 'registered', expected_delivery: '2026-01-07' });
    const missed = { eventDate: '2026-01-07 15:00:00', eventLocation: 'DPD',
      eventText: "We missed you. Your driver won't be back today but we'll be back Thu 08 January with your parcel" };
    payload.history.data = [missed, request, order];
    payload.detail.data.trackingStatusCurrent = missed.eventText;
    expect(project(payload)).toMatchObject({ current_stage: 'failed_attempt', expected_delivery: '2026-01-08' });
    missed.eventText = "We missed you. Your driver won't be back today but you can still rearrange your delivery.";
    payload.detail.data.trackingStatusCurrent = missed.eventText;
    expect(project(payload)).not.toHaveProperty('expected_delivery');
    expect(project()).not.toHaveProperty('expected_delivery');
  });

  it('expects the parcel in the slot its round names, on the day of that scan', () => {
    const payload = fixture();
    const round = { eventDate: '2026-07-07 08:12:00', eventLocation: 'DPD', eventText: 'Your parcel will be with you today between 9:14 and 10:14' };
    const depot = { eventDate: '2026-07-07 03:40:00', eventLocation: 'DPD', eventText: 'Your parcel is at our depot' };
    payload.history.data = [round, depot];
    payload.detail.data.trackingStatusCurrent = round.eventText;
    expect(project(payload)).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-07-07 09:14–10:14' });
    round.eventText = 'Your parcel will be with you today';
    payload.detail.data.trackingStatusCurrent = round.eventText;
    expect(project(payload)).toMatchObject({ expected_delivery: '2026-07-07' });
    // Back at the depot, the round is over.
    payload.history.data = [{ ...depot, eventDate: '2026-07-08 02:10:00' }, round, depot];
    payload.detail.data.trackingStatusCurrent = depot.eventText;
    expect(project(payload)).not.toHaveProperty('expected_delivery');
  });

  it('places the next round a missed one names after New Year', () => {
    const payload = fixture();
    const missed = { eventDate: '2026-12-31 15:00:00', eventLocation: 'DPD',
      eventText: "We missed you. Your driver Sample won't be back today but we'll be back Sat 02 January with your parcel" };
    payload.history.data = [missed, { eventDate: '2026-12-31 08:12:00', eventLocation: 'DPD', eventText: 'Your parcel will be with you today' }];
    payload.detail.data.trackingStatusCurrent = missed.eventText;
    expect(project(payload)).toMatchObject({ current_stage: 'failed_attempt', expected_delivery: '2027-01-02' });
    // The day before the scan is over, not a year away, on New Year's night too.
    for (const [scanned, day] of [['2026-10-29', 'Wed 28 October'], ['2027-01-01', 'Thu 31 December']]) {
      missed.eventDate = `${scanned} 00:05:00`;
      missed.eventText = `We missed you. Your driver Sample won't be back today but we'll be back ${day} with your parcel`;
      payload.detail.data.trackingStatusCurrent = missed.eventText;
      payload.history.data = [missed];
      expect(project(payload), scanned).not.toHaveProperty('expected_delivery');
    }
  });

  it('expects no day once a later notice or the summary overtakes it', () => {
    const payload = fixture();
    const round = { eventDate: '2026-07-07 08:12:00', eventLocation: 'DPD', eventText: 'Your parcel will be with you today between 9:14 and 10:14' };
    for (const eventText of ['There has been a delay with your delivery', 'There is a delay with your parcel from Example Merchant',
      'The parcel will now be delivered on an alternative date as requested',
      'As requested, your parcel will now be delivered to your DPD Pickup Shop']) {
      payload.history.data = [{ eventDate: '2026-07-07 11:02:00', eventLocation: 'DPD', eventText }, round];
      payload.detail.data.trackingStatusCurrent = round.eventText;
      expect(project(payload), eventText).not.toHaveProperty('expected_delivery');
    }
    payload.history.data = [round];
    expect(project(payload)).toHaveProperty('expected_delivery');
    for (const summary of ['Your parcel is ready for you to collect at your DPD Pickup Shop', "We have your parcel and it's on its way back to the sender"]) {
      payload.detail.data.trackingStatusCurrent = summary;
      expect(project(payload), summary).not.toHaveProperty('expected_delivery');
    }
  });

  it('expects the parcel on the day the reply holds when its scans name none', () => {
    const payload = fixture();
    const depot = { eventDate: '2026-07-07 03:40:00', eventLocation: 'DPD', eventText: 'Your parcel is at our depot' };
    const round = { eventDate: '2026-07-07 08:12:00', eventLocation: 'DPD', eventText: 'Your parcel will be with you today between 9:14 and 10:14' };
    const detail = payload.detail.data as Record<string, unknown>;
    payload.history.data = [depot];
    detail.trackingStatusCurrent = depot.eventText;
    detail.estimatedDeliveryDate = '2026-07-09';
    detail.issueDetails = { issueCode: 'SNOW', issueName: 'snow', issueDelayDays: null };
    expect(project(payload)).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-07-09' });
    expect(project(payload)).not.toHaveProperty('unread_estimates');
    payload.history.data = [round, depot];
    detail.trackingStatusCurrent = round.eventText;
    expect(project(payload)).toMatchObject({ expected_delivery: '2026-07-07 09:14–10:14' });
    // An instant is London's day.
    payload.history.data = [depot];
    detail.trackingStatusCurrent = depot.eventText;
    for (const [value, day] of [['2026-07-08T23:00:00Z', '2026-07-09'], ['2026-07-09T00:00:00Z', '2026-07-09'], ['2026-07-09T00:00:00', '2026-07-09']]) {
      detail.estimatedDeliveryDate = value;
      expect(project(payload), value).toMatchObject({ expected_delivery: day });
    }
    // After a failed round, another day the recipient chose or a Pickup shop the reply can still hold the day before; a delay shows it.
    for (const [eventText, day] of [["Sorry, we couldn't deliver your parcel", undefined], ['The parcel will now be delivered on an alternative date as requested', undefined],
      ['As requested, your parcel will now be delivered to your DPD Pickup Shop', undefined], ['There has been a delay with your delivery', '2026-07-09']] as const) {
      payload.history.data = [{ eventDate: '2026-07-07 15:30:00', eventLocation: 'DPD', eventText }, round, depot];
      detail.trackingStatusCurrent = eventText;
      expect(project(payload).expected_delivery, eventText).toBe(day);
      expect(project(payload).expected_delivery_withdrawn, eventText).toBe(day ? undefined : true);
    }
    // A day before the newest scan, no day at all, and a parcel that waits at a shop.
    payload.history.data = [depot];
    detail.trackingStatusCurrent = depot.eventText;
    for (const day of ['2026-07-06', '2026-07-32', '']) {
      detail.estimatedDeliveryDate = day;
      expect(project(payload), day).not.toHaveProperty('expected_delivery');
    }
    detail.estimatedDeliveryDate = null;
    detail.issueDetails = { issueCode: 'SNOW', issueName: 'snow', issueDelayDays: 2 };
    expect(project(payload)).toMatchObject({ unread_estimates: ['issueDetails.issueDelayDays'], unread_estimate_values: { 'issueDetails.issueDelayDays': 2 } });
    detail.estimatedDeliveryDate = '2026-07-09';
    detail.trackingStatusCurrent = 'Your parcel is ready for you to collect at your DPD Pickup Shop';
    expect(project(payload)).not.toHaveProperty('expected_delivery');
  });

  it('leaves a delivery wording that names a day without a request open', () => {
    expect(statusMapAnswer({ carrier: 'dpd-uk', providerCode: null, description: 'Your parcel will now be delivered on Mon 2 November 2026' }).kind)
      .toBe('unknown');
  });

  it.each(['different', 'missing', 'malformed', 'ambiguous', 'unsafe-handle'])('rejects a %s reference lookup', mode => {
    const payload = fixture().reference;
    if (mode === 'different') payload.data[0].parcelNumber = '1550 0000 000 002 A';
    if (mode === 'missing') delete payload.data[0].parcelNumber;
    if (mode === 'malformed') payload.data[0].parcelNumber += 'OTHER';
    if (mode === 'ambiguous') payload.data.push(payload.data[0]);
    if (mode === 'unsafe-handle') payload.data[0].parcelCode = '../private?token=PRIVATE-SYNTHETIC';
    expect(() => parseDpdUkReference(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it.each(['number', 'handle', 'missing-handle', 'scan-number', 'scan-handle'])('rejects contradictory %s identity', mode => {
    const payload = fixture();
    if (mode === 'number') payload.detail.data.parcelNumber = '1550 0000 000 002 A';
    if (mode === 'handle') payload.detail.data.parcelCode = `${NUMBER}*20000`;
    if (mode === 'missing-handle') delete payload.detail.data.parcelCode;
    if (mode === 'scan-number') payload.history.data[0].parcelNumber = '1550 0000 000 002 A';
    if (mode === 'scan-handle') payload.history.data[0].parcelCode = `${NUMBER}*20000`;
    expect(() => project(payload)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('requires nonempty history and validates all rows before truncation', () => {
    const payload = fixture(); payload.history.data = [];
    expect(() => project(payload)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const row of [null, {}, { eventText: [], eventDate: '2026-01-01 01:00:00' }]) {
      const malformed = fixture(); malformed.history.data.unshift(row);
      expect(() => project(malformed)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    payload.history.data = Array.from({ length: 1001 }, () => fixture().history.data[0]);
    expect(() => project(payload)).toThrow(expect.objectContaining({ kind: 'schema' }));
    payload.history.data = Array.from({ length: 101 }, (_, index) => ({ eventText: `Scan ${index}`, eventDate: '2026-01-01 01:00:00' }));
    expect(project(payload).events).toHaveLength(100);
    payload.history.data[100] = {};
    expect(() => project(payload)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it.each(['invalid', '2026-02-30 12:00:00', '2026-01-06T08:15:00+99:00', '2026-01-06T08:15:00+02:99',
    '2026-01-06T08:15:00+14:01', '2026-01-06 24:00:00'])('keeps invalid newest clock unresolved: %s', clock => {
    const payload = fixture(); payload.history.data[0].eventDate = clock;
    payload.history.data[1].eventDate = '2026-01-06T07:00:00Z';
    const result = project(payload);
    expect(result.last_update).toBeNull(); expect(result.last_update_local).toBeUndefined(); expect(result.delivered_at).toBeUndefined();
    expect(result.events?.[0]).toMatchObject({ provider_time_text: clock, stage: 'delivered' });
    expect(result.events?.[0]?.time).toBeUndefined(); expect(result.events?.[1]?.time).toBe('2026-01-06T07:00:00Z');
  });

  it('accepts a stated instant and never borrows a movement time for a terminal summary', () => {
    const payload = fixture(); payload.history.data[0].eventDate = '2026-01-06T08:15:00+01:00';
    expect(project(payload)).toMatchObject({ last_update: '2026-01-06T08:15:00+01:00', delivered_at: '2026-01-06T08:15:00+01:00' });
    payload.history.data[0].eventText = 'Your parcel is at our depot';
    expect(project(payload)).toMatchObject({ status: 'delivered', last_update: '2026-01-06T08:15:00+01:00' });
    expect(project(payload).delivered_at).toBeUndefined();
  });

  it('keeps the order record\'s stage while the summary reads "In transit" before DPD has the parcel', () => {
    const payload = fixture();
    payload.history.data = [{ eventDate: '2026-01-05 17:16:00', eventLocation: 'DPD', eventText: "We've received your order details, but have not yet received your parcel" }];
    payload.detail.data.trackingStatusCurrent = 'In transit';
    expect(project(payload)).toMatchObject({ status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map',
      last_status_text: "We've received your order details, but have not yet received your parcel" });
    // Once DPD has collected the parcel, the summary's stage stands.
    payload.history.data.unshift({ eventDate: '2026-01-05 20:22:00', eventLocation: 'DPD', eventText: "We have your parcel and it's on its way to our depot" });
    expect(project(payload)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'In transit' });
  });

  it('uses the authoritative current summary and preserves unknown wording as unknown', () => {
    const payload = fixture(); payload.detail.data.trackingStatusCurrent = 'Your parcel will be with you today';
    expect(project(payload)).toMatchObject({ current_stage: 'out_for_delivery', current_stage_source: 'carrier_map' });
    payload.detail.data.trackingStatusCurrent = 'Unrecognized checkpoint';
    payload.history.data = [{ eventText: 'Unrecognized checkpoint', eventDate: '2026-01-06 08:15:00' }];
    const result = project(payload);
    expect(result.status).toBe('unknown'); expect(result.current_stage).toBeUndefined();
  });

  it('does not borrow a delivered stage from history when the current summary is unrecognized', () => {
    const payload = fixture(); payload.detail.data.trackingStatusCurrent = 'Unrecognized current checkpoint';
    payload.history.data[0].eventDate = '2026-01-06T08:15:00Z';
    const result = project(payload);
    expect(result.events?.[0]).toMatchObject({ stage: 'delivered', time: '2026-01-06T08:15:00Z' });
    expect(result.status).toBe('unknown'); expect(result.current_stage).toBeUndefined(); expect(result.delivered_at).toBeUndefined();
    expect(result.last_status_text).toBe('Unrecognized current checkpoint');
  });

  it('keeps the person a delivery names, and reads a return to the sender as one', () => {
    const payload = fixture(); payload.detail.data.trackingStatusCurrent = 'Your parcel has been delivered to your neighbour at number 2';
    payload.history.data[0].eventText = 'Your parcel has been delivered and signed for by EXAMPLE';
    expect(project(payload)).toMatchObject({ status: 'delivered', current_stage_source: 'carrier_map', signed_by: 'EXAMPLE',
      last_status_text: 'Your parcel has been delivered to your neighbour at number 2' });
    expect(project(payload).events?.[0]).toMatchObject({ stage: 'delivered', stage_source: 'carrier_map',
      description: 'Your parcel has been delivered and signed for by EXAMPLE' });
    payload.detail.data.trackingStatusCurrent = 'Your parcel has been delivered and signed for by EXAMPLE at 08:15 on Tue 6 January 2026';
    payload.history.data[0].eventText = 'Your parcel has been delivered';
    expect(project(payload)).toMatchObject({ current_stage: 'delivered', signed_by: 'EXAMPLE' });
    payload.detail.data.trackingStatusCurrent = 'The parcel has been delivered back to the sender';
    payload.history.data[0].eventText = 'The parcel has been delivered back to the sender';
    expect(project(payload).current_stage).toBe('returned');
  });

  it("keeps the driver's name a scan gives, a field until the parcel moves on, unseen by people it is shared with", () => {
    const payload = fixture();
    payload.detail.data.trackingStatusCurrent = "We missed you. Your driver Sample won't be back today but we'll be back Wed 28 October with your parcel";
    payload.history.data[0].eventText = payload.detail.data.trackingStatusCurrent;
    const result = project(payload);
    expect(result).toMatchObject({ current_stage: 'failed_attempt', current_stage_source: 'carrier_map', courier_name: 'Sample',
      last_status_text: "We missed you. Your driver Sample won't be back today but we'll be back Wed 28 October with your parcel" });
    expect(result.events?.[0]).toMatchObject({ stage: 'failed_attempt', description: result.last_status_text });
    expect(viewerText(result)).not.toContain('Sample');
    payload.history.data.unshift({ eventDate: '2026-01-06 21:10:00', eventLocation: 'DPD', eventText: 'Your parcel is at our depot' });
    payload.detail.data.trackingStatusCurrent = 'Your parcel is at our depot';
    expect(project(payload)).toMatchObject({ current_stage: 'in_transit' });
    expect(project(payload)).not.toHaveProperty('courier_name');
    // A round without the driver's name has none to give.
    payload.history.data[0].eventText = payload.detail.data.trackingStatusCurrent = "We missed you. Your driver won't be back today but you can still rearrange your delivery.";
    payload.history.data.splice(1, 1);
    expect(project(payload)).not.toHaveProperty('courier_name');
  });

  it("reads the round's summary, which names the shop, the driver and the hour, and hides it from people the parcel is shared with", () => {
    const payload = fixture();
    payload.history.data.shift();
    payload.detail.data.trackingStatusCurrent = "Your Example Shop order will be delivered today by Sample, your DPD driver, between 10:14 and 11:14. Your one hour timeslot can't be changed";
    const result = project(payload);
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', current_stage_source: 'carrier_map', courier_name: 'Sample',
      last_status_text: payload.detail.data.trackingStatusCurrent });
    expect(viewerText(result)).not.toContain('Sample');
    expect(statusMapAnswer({ carrier: 'dpd-uk', providerCode: null, description: payload.detail.data.trackingStatusCurrent }))
      .toMatchObject({ kind: 'mapped', stage: 'out_for_delivery' });
  });

  it('maps the observed partner wording without assigning numeric codes', () => {
    const payload = fixture(); delete payload.detail.data.trackingStatusCurrent;
    payload.history.data[0].eventText = 'The parcel is on the vehicle for delivery';
    expect(project(payload)).toMatchObject({ current_stage: 'out_for_delivery', current_stage_source: 'carrier_map' });
  });

  it("reads a partner's Pickup point abroad, and the recipient's collection there as the delivery", () => {
    const payload = fixture(); delete payload.detail.data.trackingStatusCurrent;
    const row = payload.history.data[0];
    payload.history.data = [
      'The parcel has been collected',
      'We have sent an SMS to confirm the parcel is ready to be collected',
      'The parcel has been received at the local Pickup point',
      'The parcel is ready to be collected from the local pickup point',
      'We were unable to deliver the parcel as there was a query with the address',
    ].map((eventText, index) => ({ ...row, eventText, eventLocation: 'Partner', eventDate: `2026-11-0${5 - index} 12:00:00` }));
    const result = project(payload);
    expect(result.events?.map((event) => event.stage))
      .toEqual(['delivered', 'ready_for_pickup', 'ready_for_pickup', 'ready_for_pickup', 'failed_attempt']);
    expect(result).toMatchObject({ current_stage: 'delivered', current_stage_source: 'carrier_map' });
    // Before the Pickup point has the parcel ready, the words alone name no one.
    payload.history.data = [payload.history.data[0], payload.history.data[4]];
    expect(project(payload).events?.[0]?.stage).toBeUndefined();
  });
});

describe('DPD UK recognition', () => {
  const carrier = (fetcher: typeof fetch) => adapter({ fetcher, env: {}, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER });
  const absent = (message: string) => json({ error: { statusCode: 404, error: 'Not Found', message } }, 404);

  it('knows a parcel the reference service finds, through the same three reads', async () => {
    const payload = fixture();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(payload.reference)).mockResolvedValueOnce(json(payload.detail)).mockResolvedValueOnce(json(payload.history));
    await expect(carrier(fetcher).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('takes the named unknown reference as unknown, a bare 404 as a failure, and asks nothing about a number DPD UK does not issue', async () => {
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(absent('Your reference number could not be found'))).recognize!(NUMBER))
      .resolves.toEqual({ known: false });
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(absent('Not Found'))).recognize!(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ORDER-REFERENCE', '1550000000000', NUMBER.slice(5), `${NUMBER}N`]) await expect(carrier(fetcher).recognize!(number)).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('looks a parcel up by the ten digits after its prefix and binds the reply to them', async () => {
    const payload = fixture();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(payload.reference)).mockResolvedValueOnce(json(payload.detail)).mockResolvedValueOnce(json(payload.history));
    await expect(carrier(fetcher).recognize!(` ${NUMBER.slice(4)} `)).resolves.toMatchObject({ known: true });
    expect(fetcher.mock.calls[0]?.[0]).toBe(`https://apis.track.dpd.co.uk/v1/reference?origin=PRTK&postcode=&referenceNumber=${NUMBER.slice(4)}`);
    expect(normalizeDpdUkNumber(NUMBER.slice(4))).toBe(NUMBER.slice(4));
    expect(parseDpdUkHistory(payload.detail, payload.history, NUMBER.slice(4), CODE)).toMatchObject({ status: 'delivered' });
    // Other last digits, or a prefix's digits, are another parcel.
    for (const number of ['0000000002', NUMBER.slice(0, 10)]) expect(() => parseDpdUkReference(payload.reference, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseDpdUkHistory(payload.detail, payload.history, '0000000002', CODE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const other = { parcelNumber: '1597 0000 000 001 X', parcelCode: '15970000000001*10000' };
    const unrelated = { parcelNumber: '1550 0000 000 002 X', parcelCode: '15500000000002*10000' };
    expect(parseDpdUkReference({ data: [unrelated, ...payload.reference.data] }, NUMBER.slice(4))).toBe(CODE);
    expect(() => parseDpdUkReference({ data: [other, ...payload.reference.data] }, NUMBER.slice(4))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // The fourteen digits name one parcel only.
    expect(() => parseDpdUkReference({ data: [unrelated, ...payload.reference.data] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('tracks a parcel whose whole number is ten digits, and keeps it apart from fourteen-digit numbers', async () => {
    const payload = fixture(), number = '0000000003', code = `${number}*10000`;
    const parcel = { parcelNumber: '0000 000 003', parcelCode: code, consignmentNumber: number };
    payload.detail.data.parcelNumber = parcel.parcelNumber; payload.detail.data.parcelCode = code;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json({ data: [parcel] })).mockResolvedValueOnce(json(payload.detail)).mockResolvedValueOnce(json(payload.history));
    await expect(new DpdUkTracker({ fetcher }).fetch(` ${number} `)).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher.mock.calls.map(call => call[0])).toEqual([
      `https://apis.track.dpd.co.uk/v1/reference?origin=PRTK&postcode=&referenceNumber=${number}`,
      `https://apis.track.dpd.co.uk/v1/parcels/${encodeURIComponent(code)}`,
      `https://apis.track.dpd.co.uk/v1/parcels/${encodeURIComponent(code)}/parcelevents`,
    ]);
    // A fourteen-digit number ending in the same digits is another parcel, and both together leave the answer open.
    const longer = { parcelNumber: '1550 0000 000 003 X', parcelCode: '15500000000003*10000' };
    expect(() => parseDpdUkReference({ data: [parcel] }, '15500000000003')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseDpdUkReference({ data: [longer, parcel] }, number)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseDpdUkReference({ data: [{ ...parcel, parcelNumber: '0000 000 004' }] }, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseDpdUkHistory(payload.detail, payload.history, '0000000004', code)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});

describe('DPD UK anonymous retrieval', () => {
  it('performs three bounded reads with an empty postcode and server-returned handle', async () => {
    const payload = fixture();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(payload.reference)).mockResolvedValueOnce(json(payload.detail)).mockResolvedValueOnce(json(payload.history));
    const instance = adapter({ fetcher, env: {}, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER });
    await instance.track({ number: NUMBER, postcode: 'PRIVATE-SYNTHETIC' });
    expect(fetcher.mock.calls.map(call => call[0])).toEqual([
      `https://apis.track.dpd.co.uk/v1/reference?origin=PRTK&postcode=&referenceNumber=${NUMBER}`,
      `https://apis.track.dpd.co.uk/v1/parcels/${CODE}`,
      `https://apis.track.dpd.co.uk/v1/parcels/${CODE}/parcelevents`,
    ]);
    expect(fetcher.mock.calls.every(call => call[1]?.signal instanceof AbortSignal && call[1]?.redirect === 'error')).toBe(true);
    expect(JSON.stringify(fetcher.mock.calls)).not.toContain('PRIVATE-SYNTHETIC');
  });

  it('stops before history when the detail identity contradicts the lookup', async () => {
    const payload = fixture(); payload.detail.data.parcelCode = 'PRIVATE-SYNTHETIC';
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(payload.reference)).mockResolvedValueOnce(json(payload.detail));
    await expect(new DpdUkTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each(['exact', 'generic', 'contradictory'])('distinguishes %s reference 404', async mode => {
    const payload: Record<string, unknown> = { error: { statusCode: 404, error: 'Not Found', message: mode === 'generic' ? 'Not Found' : 'Your reference number could not be found' } };
    if (mode === 'contradictory') payload.data = fixture().reference.data;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(payload, 404));
    await expect(new DpdUkTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: mode === 'exact' ? 'not_found' : 'transport' });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each([[403, 'challenge'], [404, 'transport'], [429, 'rate_limited'], [503, 'maintenance']])('keeps detail HTTP %s separate from parcel absence and removes handle diagnostics', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture().reference))
      .mockResolvedValueOnce(new Response(`PRIVATE-SYNTHETIC ${CODE}`, { status: Number(status), headers: { 'Content-Type': 'text/plain' } }));
    const error = await new DpdUkTracker({ fetcher }).fetch(NUMBER).catch(error => error);
    expect(error).toMatchObject({ kind });
    expect(error.cause).toBeUndefined(); expect(error.request).toBeUndefined(); expect(error.diagnostics).toBeUndefined();
    expect(String(error)).not.toMatch(/PRIVATE-SYNTHETIC|10000/);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('discards malformed payload bodies and opaque handles from parser error causes', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture().reference))
      .mockResolvedValueOnce(new Response(`PRIVATE-SYNTHETIC ${CODE}`));
    const error = await new DpdUkTracker({ fetcher }).fetch(NUMBER).catch(error => error);
    expect(error.kind).toBe('schema'); expect(error.cause).toBeUndefined(); expect(error.response_body).toBeUndefined();
  });

  it('preserves cancellation before and between requests', async () => {
    const reason = new Error('Caller canceled'); const controller = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(async () => {
      controller.abort(reason); return json(fixture().reference);
    });
    await expect(new DpdUkTracker({ fetcher }).fetch(NUMBER, { signal: controller.signal })).rejects.toBe(reason);
    expect(fetcher).toHaveBeenCalledOnce();
    fetcher.mockClear();
    await expect(new DpdUkTracker({ fetcher }).fetch(NUMBER, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('bounds response allocation', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(1_000_001)));
    await expect(new DpdUkTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'response_too_large' });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each(['123', `${NUMBER}&other=1`, 'ORDER-REFERENCE'])('rejects unsupported input %s before I/O', async number => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(new DpdUkTracker({ fetcher }).fetch(number)).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeDpdUkNumber('1550 0000 000 001')).toBe(NUMBER);
    // The printed check letter is dropped when it matches; a mistyped one is not another parcel.
    expect(normalizeDpdUkNumber('1550 0000 000 001 M')).toBe(NUMBER);
    expect(() => normalizeDpdUkNumber(`${NUMBER}N`)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  });
});

describe('DPD UK ten-digit numbers', () => {
  it('suggests DPD UK for ten digits, and asks it first only for a lookup from Great Britain', () => {
    expect(detectCarrierMatch('6599999990').candidates).toContain('dpd-uk');
    expect(recognitionCandidates('6599999990', { countryHint: 'GB' })[0]?.carrier).toBe('dpd-uk');
    for (const countryHint of ['IE', 'FR', 'US', undefined]) {
      expect(recognitionCandidates('6599999990', { countryHint }).map((row) => row.carrier), countryHint).not.toContain('dpd-uk');
    }
    for (const number of ['659999999', '65999999901', '659999999A']) {
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('dpd-uk');
    }
  });
});
