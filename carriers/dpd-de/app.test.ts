import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { IndeterminateError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter } from './adapter.js';
import { DPD_DE_APP_RAIL, DpdDeAppClient } from './app.js';
import { dpdDeEnglish, dpdDeSentence } from './language.js';
import { DPD_DE_APP_API, sharedDpdAppService, warmDpdSession, type DpdSession } from './service.js';
import { DPD_DE_APP_SCANS } from './status.js';

// All identifiers, credentials, sessions, clocks and private-field markers here are invented.
const NUMBER = '01000000000001';
const PARTNER = { name: 'Synthetic Partner', token: 'SYNTHETIC_TOKEN', password: 'SYNTHETIC_PASSWORD' };
const NOW = Date.UTC(2026, 0, 3, 10, 0);
const fixture = (name: string) => readFileSync(new URL(`./fixtures/app-${name}.xml`, import.meta.url), 'utf8');
const xml = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/xml; charset=utf-8' } });
const failure = (operation: string, ...codes: string[]) => `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>`
  + `<${operation}Response xmlns="https://cloud.dpd.com/"><${operation}Result><Ack>false</Ack><ErrorDataList>`
  + codes.map(code => `<ErrorData><ErrorID>1</ErrorID><ErrorCode>${code}</ErrorCode><ErrorMsg>PRIVATE_MARKER</ErrorMsg></ErrorData>`).join('')
  + `</ErrorDataList></${operation}Result></${operation}Response></soap:Body></soap:Envelope>`;

/** A result without what it shows of the recipient, which the fixtures fill with private markers. */
const withoutRecipient = (result: CarrierResult) => JSON.stringify({ ...result, receiver_name: undefined, receiver_address: undefined });

interface Call { operation: string; body: string; headers: Headers; signal?: AbortSignal | null }

/** Answers each operation from its queue, then from its fixture. */
function service(replies: Record<string, Array<() => Response | Promise<Response>>> = {}) {
  const calls: Call[] = [];
  const fetcher = ((url: string | URL, init?: RequestInit) => {
    expect(String(url)).toBe(DPD_DE_APP_API);
    const headers = new Headers(init?.headers);
    const operation = /^"https:\/\/cloud\.dpd\.com\/(\w+)"$/.exec(headers.get('SOAPAction') ?? '')?.[1] ?? '';
    calls.push({ operation, body: String(init?.body), headers, signal: init?.signal });
    const queued = replies[operation]?.shift();
    if (queued) return Promise.resolve(queued());
    const name = { getSessionFullState: 'session', getTrackingData: 'tracking', getTrackingScanList: 'scans', getParcelShopByID: 'shop' }[operation];
    return name ? Promise.resolve(xml(fixture(name))) : Promise.reject(new Error('Unexpected operation'));
  }) as typeof fetch;
  const client = new DpdDeAppClient({ partner: PARTNER, fetcher, userAgent: 'Host/1.0', now: () => NOW });
  const track = (signal = new AbortController().signal) => client.track(NUMBER, { signal, timeoutMs: 1_000 });
  return { calls, client, fetcher, replies, track };
}

describe('DPD Germany app service', () => {
  it('opens a session, binds the parcel and projects scans with their established clocks', async () => {
    const { calls, track } = service();
    const result = await track();
    expect(calls.map(call => call.operation)).toEqual(['getSessionFullState', 'getTrackingData', 'getTrackingScanList']);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'failed_attempt', current_stage_source: 'carrier_map',
      last_status_text: 'Unfortunately we have not been able to deliver your parcel. (Consignee not located, notification has been left)', last_update: '2026-01-03T09:40:00+01:00', weight_kg: 2.5 });
    expect(result.events).toEqual([
      // DPD lists the attempt twice, its reason on one of the rows.
      { time: '2026-01-03T09:40:00+01:00', location: 'Musterstadt, DE', description: 'Unfortunately we have not been able to deliver your parcel. (Consignee not located, notification has been left)', stage: 'failed_attempt', stage_source: 'carrier_map' },
      { time: '2026-01-03T06:10:00+01:00', location: 'Musterstadt, DE', description: 'Out for delivery.', stage: 'out_for_delivery', stage_source: 'carrier_map' },
      { time: '2026-01-03T03:55:00+01:00', location: 'Musterstadt, DE', description: 'At parcel delivery centre.', stage: 'in_transit', stage_source: 'carrier_map' },
      // The first depot's scan, before which nothing moved the parcel, is DPD taking it over.
      { local_time: '2026-01-02T17:39:00', provider_time_text: '02.01.2026 17:39', location: 'Musterville, FR', description: 'In transit.', stage: 'accepted', stage_source: 'carrier_map' },
      { time: '2026-01-01T13:29:00+01:00', local_time: '2026-01-01T13:29:00', provider_time_text: '01.01.2026 13:29', time_zone: 'Europe/Berlin', time_zone_basis: 'carrier', description: 'Order information has been transmitted to DPD.', stage: 'registered', stage_source: 'carrier_map' },
    ]);
    expect(result.expected_delivery).toBe('2026-01-03');
    // The recipient's name and street; the reference and the depot's mail are not read.
    expect(result).toMatchObject({ receiver_name: 'PRIVATE RECIPIENT', receiver_address: 'PRIVATE STREET' });
    expect(withoutRecipient(result)).not.toMatch(/PRIVATE|SYNTHETIC|estimated/);
  });

  it('reads no recipient from a view that leaves the name and the street empty', async () => {
    const anonymous = fixture('tracking').replace('<ReceiverName>PRIVATE RECIPIENT</ReceiverName>', '<ReceiverName />')
      .replaceAll('<Name>PRIVATE RECIPIENT</Name><Street>PRIVATE STREET</Street>', '');
    const result = await service({ getTrackingData: [() => xml(anonymous)] }).track();
    expect(result.receiver_name).toBeUndefined();
    expect(result.receiver_address).toBeUndefined();
    expect(result.events).toHaveLength(5);
  });

  const tracked = (tracking: string, scans = fixture('scans')) => service({ getTrackingData: [() => xml(tracking)], getTrackingScanList: [() => xml(scans)] }).track();

  it('reads the recipient’s whole address, but none a shop or a neighbour takes the parcel at', async () => {
    const addressed = fixture('tracking').replace('<ReceiverName>PRIVATE RECIPIENT</ReceiverName>', '<ReceiverName />').replace(/<LabelAddress>.*<\/LabelAddress>/, '')
      .replace(/<ShipAddress>.*<\/ShipAddress>/, '<ShipAddress><Name>Ann Example</Name><Street>Musterweg</Street><HouseNo>7</HouseNo><Country>DE</Country>'
        + '<ZipCode>00000</ZipCode><City>Musterstadt</City></ShipAddress>');
    const result = await tracked(addressed);
    expect(result).toMatchObject({ receiver_name: 'Ann Example', receiver_address: 'Musterweg 7\n00000 Musterstadt' });
    expect(viewerText(result)).not.toMatch(/Ann Example|Musterweg/);
    for (const elsewhere of ['<DeliveryParcelShop><isParcelShopDelivery>true</isParcelShopDelivery></DeliveryParcelShop>',
      '<NewDeliveryInfo><NewShipAddressGroup>Neighbour</NewShipAddressGroup></NewDeliveryInfo>']) {
      const bound = await tracked(addressed.replace('</TrackingData>', `${elsewhere}</TrackingData>`));
      expect(bound).not.toHaveProperty('receiver_name');
      expect(bound).not.toHaveProperty('receiver_address');
    }
  });

  it('names the driver from live tracking, else from the tip, and no company or role', async () => {
    const driven = (fields: string) => tracked(fixture('tracking').replace('</TrackingData>', `${fields}</TrackingData>`));
    const live = await driven('<LiveTracking><DriverName>Bo Example</DriverName></LiveTracking><DriverTip><DriverName>Cy Example</DriverName></DriverTip>');
    expect(live.courier_name).toBe('Bo Example');
    expect(viewerText(live)).not.toContain('Bo Example');
    expect((await driven('<LiveTracking><DriverName /></LiveTracking><DriverTip><DriverName>Cy Example</DriverName></DriverTip>')).courier_name).toBe('Cy Example');
    for (const name of ['', '-', '0100', 'DPD Zusteller', 'Example Transporte GmbH']) {
      expect(await driven(`<LiveTracking><DriverName>${name}</DriverName></LiveTracking>`), name).not.toHaveProperty('courier_name');
    }
  });

  it('names the product of the newest scan that has one', async () => {
    const described = (...words: string[]) => tracked(fixture('tracking'), fixture('scans').replaceAll('<ServiceCode>101</ServiceCode>',
      () => `<ServiceCode>101</ServiceCode><ServiceCode_Description_ENG>${words.shift() ?? ''}</ServiceCode_Description_ENG>`));
    expect((await described('DPD PARCELLetter', 'DPD CLASSIC,B2C')).service_name).toBe('DPD CLASSIC');
    expect(await described()).not.toHaveProperty('service_name');
  });

  it('lists the parcels of a shipment of several, only when it has them all', async () => {
    const other = '01000000000002';
    const shipped = (count: number, ...parcels: string[]) => tracked(fixture('tracking').replace('<OrderInfo>',
      `<OrderInfo><MPSID>MPS${NUMBER}20260101</MPSID><Collis>${count}</Collis><ParcelNoList>${parcels.join(';')}</ParcelNoList>`));
    expect(await shipped(2, NUMBER, other)).toMatchObject({ shipment_number: `MPS${NUMBER}20260101`, piece_numbers: [NUMBER, other] });
    for (const partial of [shipped(1, NUMBER), shipped(3, NUMBER, other), shipped(2, other, '01000000000003')]) expect(await partial).not.toHaveProperty('piece_numbers');
  });

  const noAnnouncement = () => fixture('scans').replace(/<TrackingScan>\s*<ScanDate>03\.01\.2026<\/ScanDate>\s*<ScanTime>06:00<\/ScanTime>[\s\S]*?<\/TrackingScan>/, '');
  const withForecast = (fields: string) => fixture('tracking').replace('</TrackingData>', `${fields}</TrackingData>`);
  const window = (from: string, to: string, specified = 'true') => `<LiveTracking><EstimatedDeliveryDateTimeSpecified>${specified}</EstimatedDeliveryDateTimeSpecified>`
    + `<EstimatedDeliveryDateTimeFrom>${from}</EstimatedDeliveryDateTimeFrom><EstimatedDeliveryDateTimeTo>${to}</EstimatedDeliveryDateTimeTo></LiveTracking>`;
  const planned = (day: string, specified = 'true', changed = 'false') => `<NewDeliveryInfo><DateChanged>${changed}</DateChanged>`
    + `<PlannedDeliveryDateSpecified>${specified}</PlannedDeliveryDateSpecified><PlannedDeliveryDate>${day}</PlannedDeliveryDate></NewDeliveryInfo>`;

  it('projects the flagged window without changing scan history or telling where the driver is', async () => {
    const from = '2026-01-04T10:15:00+01:00';
    const to = '2026-01-04T12:45:00+01:00';
    const fields = window(from, to).replace('</LiveTracking>', '<CarGeoData><Latitude>52</Latitude></CarGeoData></LiveTracking>');
    const baseline = await service().track();
    const result = await service({ getTrackingData: [() => xml(withForecast(fields))] }).track();
    expect(result).toEqual({ ...baseline, expected_delivery: '2026-01-04 10:15–12:45' });
  });

  it.each([
    ['naive clocks', '2026-01-04T10:15:00', '2026-01-04T12:45:00', null, '2026-01-04 10:15–12:45'],
    ['a window crossing midnight', '2026-01-04T23:30:00+01:00', '2026-01-05T00:30:00+01:00', '2026-01-04', '2026-01-05'],
    ['naive clocks across days', '2026-01-04T10:15:00', '2026-01-05T12:45:00', '2026-01-04', '2026-01-05'],
    ['source UTC clocks', '2026-01-04T09:15:00Z', '2026-01-04T11:45:00Z', null, '2026-01-04 10:15–12:45'],
    ['offsets crossing a calendar boundary', '2026-01-05T00:30:00+05:00', '2026-01-05T01:30:00+05:00', null, '2026-01-04 20:30–21:30'],
    ['offsets moving onto the German day after', '2026-01-04T22:30:00Z', '2026-01-04T23:30:00Z', '2026-01-04', '2026-01-05'],
    ['the summer delivery clock', '2026-07-04T08:15:00Z', '2026-07-04T10:45:00Z', null, '2026-07-04 10:15–12:45'],
  ])('renders %s on the German clock only when the source establishes an instant', async (_, from, to, start, expected) => {
    const result = await service({ getTrackingData: [() => xml(withForecast(window(from, to)))] }).track();
    expect([result.expected_delivery_from ?? null, result.expected_delivery]).toEqual([start, expected]);
  });

  it.each([
    ['an unspecified window', '2026-01-04T10:00:00+01:00', '2026-01-04T12:00:00+01:00', 'false'],
    ['placeholder clocks', '2000-01-01T00:00:00+01:00', '2000-01-01T00:00:00+01:00', 'true'],
    ['a default minimum day', '0001-01-01T00:00:00', '0001-01-01T00:00:00', 'true'],
    ['a missing end', '2026-01-04T10:00:00+01:00', '', 'true'],
    ['a reversed window', '2026-01-04T12:00:00+01:00', '2026-01-04T10:00:00+01:00', 'true'],
    ['mixed unresolved and offset clocks', '2026-01-04T10:00:00', '2026-01-04T12:00:00+01:00', 'true'],
    ['an impossible day', '2026-02-30T10:00:00+01:00', '2026-02-30T12:00:00+01:00', 'true'],
    ['an impossible hour', '2026-01-04T24:00:00+01:00', '2026-01-05T01:00:00+01:00', 'true'],
    ['an impossible offset', '2026-01-04T10:00:00+25:00', '2026-01-04T12:00:00+25:00', 'true'],
  ])('does not turn %s into an ETA and retains a valid date fallback', async (_, from, to, specified) => {
    const { track } = service({ getTrackingData: [() => xml(withForecast(window(from, to, specified)))] });
    expect((await track()).expected_delivery).toBe('2026-01-03');
    // The same reply without a dated announcement has no estimate.
    const empty = service({ getTrackingData: [() => xml(withForecast(window(from, to, specified)))], getTrackingScanList: [() => xml(noAnnouncement())] });
    expect((await empty.track()).expected_delivery).toBeNull();
  });

  it('withdraws the estimate when the app changes the date without giving a new day or window', async () => {
    const withdrawn = await service({ getTrackingData: [() => xml(withForecast(planned('', 'false', 'true')))] }).track();
    expect(withdrawn).toMatchObject({ expected_delivery: null, expected_delivery_withdrawn: true });
    const unchanged = await service({ getTrackingData: [() => xml(withForecast(planned('', 'false', 'false')))] }).track();
    expect(unchanged.expected_delivery).toBe('2026-01-03');
    expect(unchanged).not.toHaveProperty('expected_delivery_withdrawn');
  });

  it('prefers a changed planned date over an old window, else uses the precise window', async () => {
    const fields = window('2026-01-04T10:00:00+01:00', '2026-01-04T12:00:00+01:00') + planned('2026-01-05T00:00:00+01:00', '1', '1');
    const changed = await service({ getTrackingData: [() => xml(withForecast(fields))] }).track();
    expect(changed.expected_delivery).toBe('2026-01-05');
    const unchanged = await service({ getTrackingData: [() => xml(withForecast(fields.replace('<DateChanged>1</DateChanged>', '<DateChanged>false</DateChanged>')))] }).track();
    expect(unchanged.expected_delivery).toBe('2026-01-04 10:00–12:00');
  });

  it.each([
    [planned('2026-01-05T00:00:00+01:00'), '2026-01-05'],
    [planned('2026-01-05T00:00:00+01:00', 'false'), null],
    [planned('2000-01-01T00:00:00+01:00'), null],
    ['<DeliveryDateTime>05.01.2026</DeliveryDateTime>', '2026-01-05'],
    ['<DeliveryDateTime>2026-01-05</DeliveryDateTime>', '2026-01-05'],
    ['<DeliveryDateTime>05.01.</DeliveryDateTime>', null],
    ['<DeliveryDateTime>tomorrow</DeliveryDateTime>', null],
  ])('reads only a specified or complete delivery date (%s)', async (fields, expected) => {
    const result = await service({ getTrackingData: [() => xml(withForecast(fields))], getTrackingScanList: [() => xml(noAnnouncement())] }).track();
    expect(result.expected_delivery).toBe(expected);
  });

  it('uses the latest dated announcement without requiring or projecting its scan clock', async () => {
    const notice = '<TrackingScan><StatusText>Your parcel is estimated to be delivered on: Monday, 05.01.2026</StatusText></TrackingScan>';
    const result = await service({ getTrackingScanList: [() => xml(fixture('scans').replace('</TrackingScanList>', `${notice}</TrackingScanList>`))] }).track();
    expect(result).toMatchObject({ expected_delivery: '2026-01-05', last_update: '2026-01-03T09:40:00+01:00', current_stage: 'failed_attempt' });
    expect(result.events).toHaveLength(5);
    const invalid = notice.replace('Monday, 05.01.2026', 'Monday');
    const revised = await service({ getTrackingScanList: [() => xml(fixture('scans').replace('</TrackingScanList>', `${invalid}</TrackingScanList>`))] }).track();
    expect(revised.expected_delivery).toBeNull();
    // A day DPD moved the delivery to is an announcement as well, with or without a scan clock, and no scan.
    const changed = '<TrackingScan><ScanDate>04.01.2026</ScanDate><ScanTime>03:47</ScanTime><StatusText>Your parcel delivery date has changed, it will be delivered on: Wednesday, 07.01.2026</StatusText></TrackingScan>';
    const moved = await service({ getTrackingScanList: [() => xml(fixture('scans').replace('</TrackingScanList>', `${notice}${changed}</TrackingScanList>`))] }).track();
    expect(moved).toMatchObject({ expected_delivery: '2026-01-07', last_update: '2026-01-03T09:40:00+01:00', current_stage: 'failed_attempt' });
    expect(moved.events).toHaveLength(5);
  });

  it.each([
    ['the delivered flag', (body: string) => body.replace('<Delivered>false</Delivered>', '<Delivered>true</Delivered>'), (body: string) => body],
    ['the delivered rail', (body: string) => body.replace('<StatusID>AT_DELIVERY_DEPOT</StatusID>', '<StatusID>DELIVERED</StatusID>'), (body: string) => body],
    ['a delivered scan', (body: string) => body, (body: string) => body.replaceAll('Unfortunately we have not been able to deliver your parcel.', 'Delivered.')],
    ['delivery to a pickup point', (body: string) => body, (body: string) => body.replaceAll('Unfortunately we have not been able to deliver your parcel.', 'Delivered by driver to DPD Pickup parcelshop/ station.')],
    ['an exception', (body: string) => body.replace('<StatusID>AT_DELIVERY_DEPOT</StatusID>', '<StatusID>FUTURE</StatusID>'), (body: string) => body.replaceAll('Unfortunately we have not been able to deliver your parcel.', "We're sorry but your parcel couldn't be delivered as arranged.")],
  ])('clears forecasts after %s even when an old window remains', async (_, tracking, scans) => {
    const fields = window('2026-01-04T10:00:00+01:00', '2026-01-04T12:00:00+01:00');
    const result = await service({ getTrackingData: [() => xml(tracking(withForecast(fields)))], getTrackingScanList: [() => xml(scans(fixture('scans')))] }).track();
    expect(result.expected_delivery).toBeNull();
  });

  it('signs each call for its operation and minute and sends the host identity', async () => {
    const { calls, track } = service();
    await track();
    for (const call of calls) {
      const key = `4800${createHash('md5').update(`4800${PARTNER.name}0${call.operation}${PARTNER.password}`).digest('base64').slice(0, 16)}`;
      expect(call.body).toContain(`<PartnerCredentials><Name>${PARTNER.name}</Name><Token>${PARTNER.token}</Token><KeyPhase>${key}</KeyPhase></PartnerCredentials>`);
      expect(call.headers.get('user-agent')).toBe('Host/1.0');
      expect(call.signal).toBeInstanceOf(AbortSignal);
    }
    expect(calls[1]!.body).toContain(`<ParcelNo>${NUMBER}</ParcelNo><DeliveryZipCode></DeliveryZipCode><UpdateNewDeliveryData>false</UpdateNewDeliveryData>`
      + '<addParcelIfNoTrackingdataAvailable>false</addParcelIfNoTrackingdataAvailable>');
    expect(calls[0]!.body).not.toMatch(/PushToken|Pixel/);
  });

  it('keeps one session across lookups and shares the one being opened', async () => {
    const { calls, track } = service();
    await Promise.all([track(), track()]);
    await track();
    expect(calls.filter(call => call.operation === 'getSessionFullState')).toHaveLength(1);
    expect(calls.filter(call => call.operation === 'getTrackingData')).toHaveLength(3);
  });

  it('replaces an expired session once', async () => {
    const expired = () => xml(failure('getTrackingData', 'ERROR_SESSION_NOT_VALID'));
    const { calls, track } = service({ getTrackingData: [expired] });
    expect((await track()).events).toHaveLength(5);
    expect(calls.map(call => call.operation)).toEqual(['getSessionFullState', 'getTrackingData', 'getSessionFullState', 'getTrackingData', 'getTrackingScanList']);
    const stuck = service({ getTrackingData: [expired, expired] });
    await expect(stuck.track()).rejects.toMatchObject({ kind: 'transport' });
    expect(stuck.calls).toHaveLength(4);
  });

  it.each([
    ['a refused partner', () => xml(failure('getSessionFullState', 'ERROR_PARTNER', 'ERROR_KEYPHASE')), 'challenge'],
    ['a refused key', () => xml(failure('getSessionFullState', 'ERROR_KEYPHASE')), 'challenge'],
    ['an unusable session', () => xml(fixture('session').replace(/<SessionToken>[^<]*/, '<SessionToken>no')), 'schema'],
    ['a document type', () => xml(`<!DOCTYPE x>${fixture('session')}`), 'schema'],
    ['a page', () => xml('<html>PRIVATE_MARKER</html>'), 'schema'],
    ['a SOAP fault', () => xml('PRIVATE_MARKER', 500), 'indeterminate'],
    ['a missing endpoint', () => xml('', 404), 'transport'],
    ['a refusal', () => xml('', 403), 'challenge'],
    ['a rate limit', () => new Response('', { status: 429, headers: { 'retry-after': '120' } }), 'rate_limited'],
  ])('reports %s without tracking and without its contents', async (_, reply, kind) => {
    const { calls, track } = service({ getSessionFullState: [reply] });
    const error = await track().catch((caught: unknown) => caught) as Error & { kind: string; retryAfterMs?: number };
    expect(error).toMatchObject({ kind, ...(kind === 'rate_limited' ? { retryAfterMs: 120_000 } : {}) });
    expect(calls).toHaveLength(1);
    expect(`${JSON.stringify(error)}${error.message}`).not.toMatch(/PRIVATE_MARKER|SYNTHETIC/);
    expect(error).not.toHaveProperty('request');
  });

  it.each([
    ['another parcel', (body: string) => body.replace(`<TrackingData>\n          <ParcelNo>${NUMBER}`, '<TrackingData>\n          <ParcelNo>01000000000002'), { kind: 'schema' }],
    ['no tracking data', () => failure('getTrackingData', 'ERROR_TRACKING_PARCELNO_NO_TRACKINGDATA'), { kind: 'indeterminate' }],
  ])('does not project %s', async (_, change, expected) => {
    const { track } = service({ getTrackingData: [() => xml(change(fixture('tracking')))] });
    await expect(track()).rejects.toMatchObject(expected);
  });

  it('places the parcel by its newest placed scan, else by the depot of its last status', async () => {
    // The recipient address reads Germany for parcels delivered elsewhere in the group too.
    const abroad = fixture('scans').replaceAll('Musterstadt (DE)', 'Musterville (CH)');
    await expect(service({ getTrackingScanList: [() => xml(abroad)] }).track()).rejects.toMatchObject({ kind: 'indeterminate', reason: 'other_country' });
    const unplaced = () => xml(fixture('scans').replace(/<Location>[^<]*<\/Location>/g, '<Location>DPD data centre</Location>'));
    const depot = (country: string) => () => xml(fixture('tracking').replace('<City>Musterstadt</City>', `<City>Musterstadt</City><Country>${country}</Country>`));
    await expect(service({ getTrackingData: [depot('AT')], getTrackingScanList: [unplaced] }).track()).rejects.toMatchObject({ reason: 'other_country' });
    // An unknown depot carries a three-letter placeholder.
    await expect(service({ getTrackingData: [depot('DEU')], getTrackingScanList: [unplaced] }).track()).resolves.toMatchObject({ status: 'in_transit' });
  });

  it('places the parcel by its last status when that status, newer than every scan, is at a depot abroad', async () => {
    // The scans stop at the border while the last status follows the parcel on.
    const status = (country: string, date: string) => () => xml(fixture('tracking')
      .replace('<StatusDate>03.01.2026, 09:40</StatusDate>', `<StatusDate>${date}</StatusDate>`)
      .replace('<City>Musterstadt</City>', `<City>Musterstadt</City><Country>${country}</Country>`));
    const onward = service({ getTrackingData: [status('FR', '03.01.2026, 11:00')] }).track();
    await expect(onward).rejects.toMatchObject({ reason: 'other_country', country: 'FR', reply: { status: 'in_transit', current_stage: 'failed_attempt' } });
    // A status no newer than the newest scan, or at a German depot, leaves the parcel where its scans put it.
    await expect(service({ getTrackingData: [status('FR', '03.01.2026, 09:40')] }).track()).resolves.toMatchObject({ current_stage: 'failed_attempt' });
    await expect(service({ getTrackingData: [status('DE', '03.01.2026, 11:00')] }).track()).resolves.toMatchObject({ current_stage: 'failed_attempt' });
  });

  it('sends a postcode on both calls and reports whether DPD verified it', async () => {
    const signal = new AbortController().signal;
    const zip = (call: Call) => /<DeliveryZipCode>(\d*)<\/DeliveryZipCode>/.exec(call.body)?.[1];
    const withPostcode = (client: DpdDeAppClient, postcode = '10115') => client.track(NUMBER, { signal, timeoutMs: 1_000, postcode });
    const verifiedReply = () => xml(fixture('tracking').replace('<DataViewStatus>Anonym</DataViewStatus>', '<DataViewStatus>DeliveryZipCode_isValid</DataViewStatus>'));
    const verified = service({ getTrackingData: [verifiedReply] });
    await expect(withPostcode(verified.client)).resolves.toMatchObject({ status: 'in_transit', dpd_postcode_verified: true });
    expect(verified.calls.slice(1).map(zip)).toEqual(['10115', '10115']);
    expect(verified.calls[1]!.body).toContain('<UpdateNewDeliveryData>false</UpdateNewDeliveryData>');

    // A rejected postcode gets one lookup without it.
    const rejected = service({ getTrackingData: [() => xml(failure('getTrackingData', 'ERROR_TRACKING_DELIVERYZIPCODE_NOT_VALID'))] });
    await expect(withPostcode(rejected.client)).resolves.toMatchObject({ status: 'in_transit', dpd_postcode_verified: false });
    expect(rejected.calls.slice(1).map(call => [call.operation, zip(call)])).toEqual([
      ['getTrackingData', '10115'], ['getTrackingData', ''], ['getTrackingScanList', ''],
    ]);
    // An accepted call that keeps the anonymous view has not verified it either.
    const anonymous = service();
    await expect(withPostcode(anonymous.client)).resolves.toMatchObject({ dpd_postcode_verified: false });
    expect(zip(anonymous.calls.at(-1)!)).toBe('');
    // An unknown parcel rejects any postcode, then has no tracking data.
    const unknown = service({ getTrackingData: [() => xml(failure('getTrackingData', 'ERROR_TRACKING_DELIVERYZIPCODE_NOT_VALID')),
      () => xml(failure('getTrackingData', 'ERROR_TRACKING_PARCELNO_NO_TRACKINGDATA'))] });
    await expect(withPostcode(unknown.client)).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(await service().track()).not.toHaveProperty('dpd_postcode_verified');
    await expect(withPostcode(service().client, '1011')).rejects.toThrow(TypeError);
  });

  it.each([
    ['no scans', (body: string) => body.replace(/<TrackingScan>[\s\S]*<\/TrackingScan>/, ''), 'indeterminate'],
    ['only an announced day', (body: string) => body.replace(/<TrackingScan>[\s\S]*<\/TrackingScan>/,
      '<TrackingScan><ScanDate>03.01.2026</ScanDate><ScanTime>06:00</ScanTime><StatusText>Your parcel is estimated to be delivered on: Saturday</StatusText></TrackingScan>'), 'indeterminate'],
    ['a refused list', () => failure('getTrackingScanList', 'ERROR_UNKNOWN'), 'indeterminate'],
    ['an invalid clock', (body: string) => body.replace('<ScanTime>13:29</ScanTime>', '<ScanTime>25:99</ScanTime>'), 'schema'],
    ['an invalid day', (body: string) => body.replace('<ScanDate>01.01.2026</ScanDate>', '<ScanDate>2026-01-01</ScanDate>'), 'schema'],
    ['an unworded scan', (body: string) => body.replace('<StatusText>In transit.</StatusText>', '<StatusText></StatusText>'), 'schema'],
  ])('does not turn %s into tracking success', async (_, change, kind) => {
    const { track } = service({ getTrackingScanList: [() => xml(change(fixture('scans')))] });
    await expect(track()).rejects.toMatchObject({ kind });
  });

  it('leaves unknown wording unstaged, reads no delivery in one that names who took the parcel and reads the status from the rail', async () => {
    const scans = fixture('scans').replace('Unfortunately we have not been able to deliver your parcel.', 'Delivered to PRIVATE NEIGHBOUR')
      .replace('Unfortunately we have not been able to deliver your parcel.', 'A future notice')
      .replace('<Location>Musterstadt (DE)</Location>\n            <ServiceCode>101</ServiceCode>\n            <TrackingScanAdditionalList><TrackingScanAdditionalType><AdditionalCode>999', '<Location>Elsewhere</Location>\n            <ServiceCode>101</ServiceCode>\n            <TrackingScanAdditionalList><TrackingScanAdditionalType><AdditionalCode>999');
    const { track } = service({ getTrackingScanList: [() => xml(scans)] });
    const result = await track();
    expect(result.events?.[0]).toEqual({ local_time: '2026-01-03T09:40:00', provider_time_text: '03.01.2026 09:40', description: 'A future notice' });
    expect(result.events?.[1]).toEqual({ time: '2026-01-03T09:40:00+01:00', location: 'Musterstadt, DE', description: 'Delivered to PRIVATE NEIGHBOUR',
      stage: 'in_transit', stage_source: 'none' });
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update: null, last_update_local: '2026-01-03T09:40:00' });
  });

  it('ends a lookup with its signal, and the opening with the last lookup that asked for it', async () => {
    const first = new AbortController();
    const second = new AbortController();
    const { calls, track } = service({ getSessionFullState: [() => new Promise<Response>(() => undefined)] });
    const pending = [track(first.signal), track(second.signal)];
    first.abort(new Error('Cancelled'));
    await expect(pending[0]).rejects.toThrow('Cancelled');
    expect(calls[0]!.signal?.aborted).toBe(false);
    second.abort(new Error('Cancelled too'));
    await expect(pending[1]).rejects.toThrow('Cancelled too');
    expect(calls[0]!.signal?.aborted).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('stops waiting for an opening session after its wait, without a request', async () => {
    let open!: () => void;
    const { calls, client } = service({ getSessionFullState: [() => new Promise<Response>((resolve) => { open = () => resolve(xml(fixture('session'))); })] });
    const signal = new AbortController().signal;
    await expect(client.track(NUMBER, { signal, timeoutMs: 1_000, sessionWaitMs: 0 })).rejects.toMatchObject({ kind: 'indeterminate', reason: 'session_opening' });
    expect(calls).toHaveLength(1);
    open();
    expect((await client.track(NUMBER, { signal, timeoutMs: 1_000, sessionWaitMs: 0 })).events).toHaveLength(5);
    expect(calls.filter(call => call.operation === 'getSessionFullState')).toHaveLength(1);
  });
});

type Row = [day: string, time: string, wording: string, location: string, additional?: [code: string, text: string]];
const scanList = (rows: Row[]) => fixture('scans').replace(/<TrackingScanList>[\s\S]*<\/TrackingScanList>/, `<TrackingScanList>${rows.map(([day, time, wording, location, additional]) =>
  `<TrackingScan><ScanDate>${day}</ScanDate><ScanTime>${time}</ScanTime><StatusText>${wording}</StatusText><Location>${location}</Location>`
  + `<ServiceCode>101</ServiceCode><TrackingScanAdditionalList>${additional ? `<TrackingScanAdditionalType><AdditionalCode>${additional[0]}</AdditionalCode>`
  + `<Description>${additional[1]}</Description></TrackingScanAdditionalType>` : ''}</TrackingScanAdditionalList></TrackingScan>`).join('')}</TrackingScanList>`);
/** The tracking data with the progress rail in the given state. */
const railed = (rail: string, order = '') => fixture('tracking').replace('<StatusID>AT_DELIVERY_DEPOT</StatusID>', `<StatusID>${rail}</StatusID>`)
  .replace('<Weight>2,50</Weight>', `<Weight>2,50</Weight>${order}`);

describe('DPD Germany app projection', () => {
  const lookup = (rail: string, rows: Row[], order = '', shop?: () => Response) => {
    const app = service({ getTrackingData: [() => xml(railed(rail, order))], getTrackingScanList: [() => xml(scanList(rows))],
      ...(shop ? { getParcelShopByID: [shop] } : {}) });
    return { calls: app.calls, result: app.track() };
  };
  const track = (rail: string, rows: Row[], order = '') => lookup(rail, rows, order).result;
  const stages = (result: Awaited<ReturnType<typeof track>>) => result.events?.map(event => [event.description, event.stage]);

  it('reads a return to the sender as an exception that ends in a returned stage', async () => {
    const returning: Row[] = [
      ['05.01.2026', '10:00', 'Unfortunately we have not been able to deliver your parcel.', 'Musterstadt (DE)', ['011', 'Consignee address not correct.']],
      ['05.01.2026', '16:00', 'Back at parcel delivery centre after an unsuccessful delivery attempt.', 'Musterstadt (DE)'],
      ['07.01.2026', '22:00', 'In transit. (Return to sender)', 'Musterstadt (DE)'],
      ['08.01.2026', '03:00', 'At parcel delivery centre. (Return to sender)', 'Absenderstadt (DE)'],
    ];
    // The rail turns to the return before the return's own scans, and stays there after its delivery.
    await expect(track('RETURN_TO_SENDER', [...returning, ['08.01.2026', '05:00', 'A future notice', 'Absenderstadt (DE)']]))
      .resolves.toMatchObject({ status: 'exception', current_stage: 'exception' });
    const result = await track('RETURN_TO_SENDER', [...returning, ['09.01.2026', '12:00', 'Delivered. (Return to sender)', 'Absenderstadt (DE)']]);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', expected_delivery: null });
    expect(result.delivered_at).toBeUndefined();
    expect(stages(result)).toEqual([
      ['Delivered. (Return to sender)', 'returned'],
      ['At parcel delivery centre. (Return to sender)', 'exception'],
      ['In transit. (Return to sender)', 'exception'],
      ['Back at parcel delivery centre after an unsuccessful delivery attempt.', 'failed_attempt'],
      ['Unfortunately we have not been able to deliver your parcel. (Consignee address not correct)', 'failed_attempt'],
    ]);
    // The reason stays as DPD writes it for a reader of another language, and both read as one scan of the map's stage.
    const reasoned = 'Unfortunately we have not been able to deliver your parcel. (Consignee address not correct)';
    const german = 'Leider konnten wir Ihr Paket nicht zustellen. (Consignee address not correct)';
    expect(dpdDeSentence(null, reasoned, 'de')).toBe(german);
    expect(dpdDeEnglish(null, german)).toBe(reasoned);
    for (const description of [reasoned, german]) {
      expect(statusMapAnswer({ carrier: 'dpd-de', description })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    }
    expect(statusMapAnswer({ carrier: 'dpd-de', description: 'in transit. (return to sender)' })).toEqual({ kind: 'mapped', stage: 'exception' });
  });

  it('reads a sender collection, a mailbox delivery, the delivery time and the measured size', async () => {
    const result = await track('DELIVERED', [
      ['05.01.2026', '00:05', 'Pickup ordered for: 05.01.2026', 'Absenderstadt (DE)'],
      ['05.01.2026', '14:50', 'Pickup not possible No goods acceptance / goods pickup.', 'Absenderstadt (DE)'],
      ['06.01.2026', '10:00', 'Parcel handed to DPD', 'Absenderstadt (DE)'],
      ['07.01.2026', '12:31', 'Parcel has been left in: mail box', 'Musterstadt (DE)'],
      ['07.01.2026', '12:31', 'Delivered.', 'Musterstadt (DE)'],
    ], '<Length>550</Length><Width>420</Width><Height>305</Height><LengthByCustomer>0</LengthByCustomer>');
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-01-07T12:31:00+01:00',
      dimensions_text: '55 × 42 × 30.5 cm', weight_kg: 2.5 });
    expect(stages(result)).toEqual([
      ['Delivered.', 'delivered'],
      ['Parcel has been left in: mail box', 'delivered'],
      ['Parcel handed to DPD', 'accepted'],
      ['Pickup not possible No goods acceptance / goods pickup.', 'registered'],
      ['Pickup ordered for: 05.01.2026', 'registered'],
    ]);
    expect(result.events?.every(event => event.stage_source === 'carrier_map')).toBe(true);
    const unpadded = await track('DELIVERED', [['5.1.2026', '0:05', 'Pickup ordered for: 5.1.2026', 'Absenderstadt (DE)']]);
    expect(unpadded.events?.at(-1)).toMatchObject({ time: '2026-01-05T00:05:00+01:00', description: 'Pickup ordered for: 5.1.2026', stage: 'registered' });
  });

  it('lets a newest scan that is no delivery set the status beside a delivered rail', async () => {
    const result = await track('DELIVERED', [
      ['05.01.2026', '10:00', 'At parcel delivery centre.', 'Musterstadt (DE)'],
      ['05.01.2026', '15:10', 'Unfortunately we have not been able to deliver your parcel.', 'Musterstadt (DE)'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'failed_attempt', expected_delivery: null });
    expect(result.delivered_at).toBeUndefined();
    // A newest scan without a stage leaves the rail's delivery standing.
    await expect(track('DELIVERED', [['05.01.2026', '12:31', 'Delivered.', 'Musterstadt (DE)'], ['06.01.2026', '08:00', 'A future notice', 'Musterstadt (DE)']]))
      .resolves.toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-01-05T12:31:00+01:00' });
  });

  it('keeps the stage of the scan before a newest row that moves nothing, rather than the rail\'s', async () => {
    const handedOver: Row[] = [
      ['07.01.2026', '07:47', 'Order information has been transmitted to DPD.', 'DPD data centre'],
      ['09.01.2026', '10:11', 'In transit.', 'Absenderstadt (DE)'],
      ['09.01.2026', '11:36', 'The data of your delivery specifications has been transmitted', 'Musterstadt (DE)'],
    ];
    const result = await track('ON_THE_ROAD', handedOver);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map',
      last_status_text: 'The data of your delivery specifications has been transmitted' });
    expect(stages(result)?.slice(0, 2)).toEqual([['The data of your delivery specifications has been transmitted', undefined], ['In transit.', 'accepted']]);
    // A newest row the map does not know still leaves the rail's stage standing.
    await expect(track('ON_THE_ROAD', [...handedOver.slice(0, 2), ['09.01.2026', '11:36', 'A future notice', 'Musterstadt (DE)']]))
      .resolves.toMatchObject({ current_stage: 'in_transit' });
  });

  it('reads the sender booking the parcel out as before DPD has it', async () => {
    const result = await track('ACCEPTED', [
      ['01.11.2026', '22:46', 'Order information has been transmitted to DPD.', ''],
      ['02.11.2026', '04:00', 'Goods issue at sender.', ''],
    ]);
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Goods issue at sender.' });
    expect(stages(result)).toEqual([
      ['Goods issue at sender.', 'registered'],
      ['Order information has been transmitted to DPD.', 'registered'],
    ]);
  });

  it("dates the order's record on Germany's clock wherever its depot is, and no other scan abroad", async () => {
    // DPD Ireland's own "Order received / DPD awaiting parcel" comes at 05:16Z, this row's 06:16 in Germany.
    const { events } = await track('ACCEPTED', [
      ['07.01.2026', '06:16', 'Order information has been transmitted to DPD.', 'ATHLONE (IE)'],
      ['08.01.2026', '20:37', 'In transit.', 'Musterstadt (DE)'],
      ['10.01.2026', '04:44', 'At parcel delivery centre.', 'Dublin (IE)'],
      ['11.01.2026', '08:00', 'Out for delivery.', 'Musterstadt (DE)'],
    ]);
    expect(events?.map(({ time, local_time, time_zone }) => [time, local_time, time_zone]).slice(1)).toEqual([
      [undefined, '2026-01-10T04:44:00', undefined],
      ['2026-01-08T20:37:00+01:00', undefined, undefined],
      ['2026-01-07T06:16:00+01:00', '2026-01-07T06:16:00', 'Europe/Berlin'],
    ]);
  });

  const depotScan: Row = ['05.01.2026', '23:45', 'In transit.', 'Musterstadt (DE)'];

  it("reads the app's first depot scan as DPD taking the parcel over, in the guest API's words", async () => {
    // The rail reads on the road from DPD's first scan on: the scan sets the stage.
    const result = await track('ON_THE_ROAD', [['05.01.2026', '20:10', 'Order information has been transmitted to DPD.', 'DPD data centre'], depotScan]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map',
      last_status_text: 'Parcel handed to DPD', last_update: '2026-01-05T23:45:00+01:00' });
    expect(stages(result)).toEqual([['In transit.', 'accepted'], ['Order information has been transmitted to DPD.', 'registered']]);
    await expect(track('ON_THE_ROAD', [depotScan])).resolves.toMatchObject({ status: 'in_transit', current_stage: 'accepted',
      last_status_text: 'Parcel handed to DPD' });
  });

  it.each([
    ['a hub after the first depot', [depotScan, ['06.01.2026', '03:10', 'In transit.', 'Hubstadt (DE)']], 'accepted'],
    ["the driver's collection from the sender", [['05.01.2026', '18:02', 'Parcel handed to DPD', 'Absenderstadt (DE)'], depotScan], 'accepted'],
    ["the sender's drop-off at a shop", [['05.01.2026', '12:31', 'Parcel handed to Pickup parcelshop by consignor.', 'Absenderstadt (DE)'],
      ['05.01.2026', '18:02', 'Pick-up from the Pickup parcelshop by DPD driver', 'Absenderstadt (DE)'], depotScan], 'in_transit'],
  ] satisfies Array<[string, Row[], string]>)("reads the app's depot scan after %s as on the way", async (_, rows, before) => {
    const result = await track('ON_THE_ROAD', rows);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'In transit.' });
    expect(stages(result)?.slice(0, 2)).toEqual([['In transit.', 'in_transit'], [rows.at(-2)![2], before]]);
  });

  it("reads DPD's hand-over after the driver's pickup from the sender's shop as on the way, not a step back", async () => {
    const dropped: Row[] = [['05.01.2026', '12:31', 'Parcel handed to Pickup parcelshop by consignor.', 'Absenderstadt (DE)'],
      ['06.01.2026', '11:08', 'Pick-up from the Pickup parcelshop by DPD driver', 'Absenderstadt (DE)'],
      ['06.01.2026', '11:12', 'Parcel handed to DPD', 'Absenderstadt (DE)']];
    const result = await track('ON_THE_ROAD', dropped);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(stages(result)?.slice(0, 2)).toEqual([['Parcel handed to DPD', 'in_transit'], ['Pick-up from the Pickup parcelshop by DPD driver', 'in_transit']]);
    // At the shop, before the driver moved it, or as DPD's first scan, it is the hand-over.
    expect(stages(await track('ON_THE_ROAD', [dropped[0]!, dropped[2]!]))?.[0]).toEqual(['Parcel handed to DPD', 'accepted']);
    expect(stages(await track('ON_THE_ROAD', [dropped[2]!]))?.[0]).toEqual(['Parcel handed to DPD', 'accepted']);
  });

  it.each([
    ['ACCEPTED', [['05.01.2026', '20:10', 'Order information has been transmitted to DPD.', 'DPD data centre']], 'pending', 'registered'],
    // A rail ahead of the scans leaves the stage to them.
    ['AT_DELIVERY_DEPOT', [depotScan], 'in_transit', 'accepted'],
    ['AT_DELIVERY_DEPOT', [depotScan, ['06.01.2026', '05:10', 'At parcel delivery centre.', 'Musterstadt (DE)']], 'in_transit', 'in_transit'],
    ['OUT_FOR_DELIVERY', [depotScan, ['06.01.2026', '07:30', 'Out for delivery.', 'Musterstadt (DE)']], 'out_for_delivery', 'out_for_delivery'],
    ['DELIVERED', [depotScan, ['06.01.2026', '12:31', 'Delivered.', 'Musterstadt (DE)']], 'delivered', 'delivered'],
    // The rail's delivery stands beside a newest scan the map does not know.
    ['DELIVERED', [depotScan, ['06.01.2026', '12:31', 'A future notice', 'Musterstadt (DE)']], 'delivered', 'delivered'],
    ['RETURN_TO_SENDER', [depotScan, ['08.01.2026', '03:00', 'At parcel delivery centre. (Return to sender)', 'Absenderstadt (DE)']], 'exception', 'exception'],
  ] satisfies Array<[string, Row[], string, string]>)('reads the %s rail beside the scans as before', async (rail, rows, status, stage) => {
    await expect(track(rail, rows)).resolves.toMatchObject({ status, current_stage: stage });
  });

  it('skips a size with an unmeasured side', async () => {
    const result = await track('AT_DELIVERY_DEPOT', [['05.01.2026', '10:00', 'At parcel delivery centre.', 'Musterstadt (DE)']],
      '<Length>0</Length><Width>0</Width><Height>0</Height><LengthByCustomer>350</LengthByCustomer><WidthByCustomer>250</WidthByCustomer><HeightByCustomer>100</HeightByCustomer>');
    expect(result.dimensions_text).toBeUndefined();
  });

  const atShop: Row[] = [
    ['05.01.2026', '13:33', 'Transfer to DPD Pickup station by DPD driver.', 'Musterstadt (DE)', ['999', 'DE00001|Kiosk Muster']],
    ['05.01.2026', '13:34', 'Delivered by driver to DPD Pickup parcelshop/ station.', 'Musterstadt (DE)', ['999', 'DE00001|Kiosk Muster']],
  ];

  it('names the shop holding the parcel and its address while it waits there and once it was collected', async () => {
    // The rail keeps its handover state after the pickup too, so the scans decide.
    const waiting = lookup('HANDOVER_TO_PARCELSHOP', atShop);
    expect(await waiting.result).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup',
      pickup_point: 'Kiosk Muster\nMusterstr. 1\n00000 Musterstadt', expected_delivery: null });
    // A rail already at delivered while the shop holds the parcel: the status agrees with the stage, no delivery yet.
    const railAhead = await lookup('DELIVERED', atShop).result;
    expect(railAhead).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', expected_delivery: null });
    expect(railAhead.delivered_at).toBeUndefined();
    const shop = waiting.calls.find(call => call.operation === 'getParcelShopByID')!;
    expect(shop.body).toContain('<ParcelShopID>0</ParcelShopID><PudoID>DE00001</PudoID><ParcelShopOnly>false</ParcelShopOnly>');
    expect(JSON.stringify(await waiting.result)).not.toMatch(/SHOP|8\.1/);
    expect((await waiting.result).pickup_hours).toMatchObject({ time_zone: 'Europe/Berlin', days: { '2027-01-01': [] } });
    // The recipient's collection, from a station or a shop, is the delivery.
    for (const wording of ['Picked up from DPD Pickup station by consignee.', 'Picked up from Pickup parcelshop by consignee.']) {
      const collected = lookup('HANDOVER_TO_PARCELSHOP', [...atShop,
        ['06.01.2026', '09:57', wording, 'Musterstadt (DE)', ['999', 'DE00001|Kiosk Muster']]]);
      expect(await collected.result).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-01-06T09:57:00+01:00' });
      expect((await collected.result).events?.[0]).toMatchObject({ description: wording, stage: 'delivered', stage_source: 'carrier_map' });
      expect((await collected.result).pickup_point).toBe('Kiosk Muster\nMusterstr. 1\n00000 Musterstadt');
      expect(await collected.result).not.toHaveProperty('pickup_hours');
    }
  });

  it.each([
    ['delivered straight to the door', 'delivered', []],
    ['taken out again after it waited at a shop', 'delivered', [...atShop, ['06.01.2026', '08:10', 'Out for delivery.', 'Musterstadt (DE)']]],
    ['sent back after it waited at a shop', 'returned', [...atShop, ['06.01.2026', '10:39', 'Pick-up from the Pickup parcelshop by DPD driver', 'Musterstadt (DE)']]],
  ] satisfies Array<[string, string, Row[]]>)('names and asks for no shop on a parcel %s', async (_, stage, rows) => {
    const last = stage === 'delivered' ? 'Delivered.' : 'Delivered. (Return to sender)';
    const { calls, result } = lookup('DELIVERED', [['05.01.2026', '07:30', 'Out for delivery.', 'Musterstadt (DE)'], ...rows, ['06.01.2026', '14:10', last, 'Musterstadt (DE)']]);
    expect(await result).toMatchObject({ current_stage: stage });
    expect((await result).pickup_point).toBeUndefined();
    expect(calls.map(call => call.operation)).not.toContain('getParcelShopByID');
  });

  it("reads a driver's collection from a locker as one from a shop", async () => {
    const wording = 'Pick-up from the DPD Pickup station by DPD driver';
    const collected: Row = ['06.01.2026', '10:39', wording, 'Musterstadt (DE)'];
    const dropped = await track('ON_THE_ROAD', [['05.01.2026', '12:31', 'Parcel handed to DPD Pickup station by consignor.', 'Musterstadt (DE)'], collected,
      ['06.01.2026', '10:40', 'Parcel handed to DPD', 'Musterstadt (DE)']]);
    expect(stages(dropped)?.slice(0, 2)).toEqual([['Parcel handed to DPD', 'in_transit'], [wording, 'in_transit']]);
    expect(stages(await track('ON_THE_ROAD', [...atShop, collected]))?.[0]).toEqual([wording, 'exception']);
    expect(statusMapAnswer({ carrier: 'dpd-de', description: wording })).toMatchObject({ kind: 'intentional_gap' });
  });

  it('reads a shop\'s collection by the scans before it', async () => {
    const collection: Row[] = [
      ['06.01.2026', '07:18', 'The consignee did not collect the parcel.', 'Musterstadt (DE)'],
      ['06.01.2026', '10:39', 'Pick-up from the Pickup parcelshop by DPD driver', 'Musterstadt (DE)'],
    ];
    // The sender's parcel, taken on from the shop it was dropped at.
    const dropped = await track('ON_THE_ROAD', [['05.01.2026', '12:31', 'Parcel handed to Pickup parcelshop by consignor.', 'Musterstadt (DE)'], ...collection]);
    expect(stages(dropped)).toEqual([
      ['Pick-up from the Pickup parcelshop by DPD driver', 'in_transit'],
      ['The consignee did not collect the parcel.', undefined],
      ['Parcel handed to Pickup parcelshop by consignor.', 'accepted'],
    ]);
    // A parcel its recipient left at the shop starts its way back.
    expect(stages(await track('ON_THE_ROAD', [...atShop, ...collection]))?.slice(0, 2)).toEqual([
      ['Pick-up from the Pickup parcelshop by DPD driver', 'exception'],
      ['The consignee did not collect the parcel.', 'exception'],
    ]);
    for (const wording of ['the consignee did not collect the parcel.', 'pick-up from the pickup parcelshop by dpd driver',
      'The data of your delivery specifications has been transmitted', 'We are exchanging data internally']) {
      expect(statusMapAnswer({ carrier: 'dpd-de', description: wording })).toMatchObject({ kind: 'intentional_gap' });
    }
    // DPD's data exchange keeps the stage before it with its code ENA too.
    expect(statusMapAnswer({ carrier: 'dpd-de', providerCode: 'ENA', description: 'We are exchanging data internally' })).toMatchObject({ kind: 'intentional_gap' });
    // DPD Portugal's notices, relayed on a parcel it delivers, keep their code and wording.
    expect(statusMapAnswer({ carrier: 'dpd-de', providerCode: '714', description: 'DATA PREVISTA DE ENTREGA' })).toMatchObject({ kind: 'intentional_gap' });
    expect(statusMapAnswer({ carrier: 'dpd-de', providerCode: '714', description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
    // Chronopost's rows on a parcel it delivers in France: its notice to the recipient and a coded scan.
    expect(statusMapAnswer({ carrier: 'dpd-de', providerCode: 'SM', description: 'Destinataire informé par SMS ou mail' })).toMatchObject({ kind: 'intentional_gap' });
    expect(statusMapAnswer({ carrier: 'dpd-de', providerCode: 'TA', description: 'Colis en cours de livraison par le livreur' })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    // So do its scans, read by its map.
    for (const [code, wording] of [['INB', 'ENTRADA EM ARMAZÉM'], ['PEC', 'ENTRADA EM ARMAZÉM'], ['HUB', 'PASSAGEM POR HUB']] as const) {
      expect(statusMapAnswer({ carrier: 'dpd-de', providerCode: code, description: wording }), code).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'dpd-de', providerCode: 'HUB', description: 'Synthetic scan' })).toEqual({ kind: 'unknown' });
  });

  it.each([
    ['its tracking data', 'getTrackingData', ['getSessionFullState', 'getTrackingData']],
    ['its scans', 'getTrackingScanList', ['getSessionFullState', 'getTrackingData', 'getTrackingScanList']],
  ])('reads nothing more once stopped while it waits for %s', async (_, operation, expected) => {
    let answer!: () => void;
    const held = (reply: () => Response) => () => new Promise<Response>((resolve) => { answer = () => resolve(reply()); });
    const data = () => xml(railed('HANDOVER_TO_PARCELSHOP'));
    const scans = () => xml(scanList(atShop));
    const app = service({
      getTrackingData: [operation === 'getTrackingData' ? held(data) : data],
      getTrackingScanList: [operation === 'getTrackingScanList' ? held(scans) : scans],
    });
    const stop = new AbortController();
    const pending = app.client.track(NUMBER, { signal: new AbortController().signal, timeoutMs: 1_000, stop: stop.signal });
    await vi.waitFor(() => expect(app.calls.at(-1)?.operation).toBe(operation));
    stop.abort(new IndeterminateError('DPD Germany', 'Answered without the app service', { reason: 'session_opening' }));
    answer();
    await expect(pending).rejects.toMatchObject({ kind: 'indeterminate', reason: 'session_opening' });
    expect(app.calls.map(call => call.operation)).toEqual(expected);
  });

  it.each([
    ['another shop', () => xml(fixture('shop').replace('DE00001', 'DE00002'))],
    ['a shop without a street', () => xml(fixture('shop').replace('<Street>Musterstr.</Street>', '<Street />'))],
    ['a refusal', () => xml(failure('getParcelShopByID', 'ERROR_NO_PARCELSHOP'))],
    ['a malformed reply', () => xml('<html>PRIVATE</html>')],
    ['an outage', () => xml('', 503)],
  ])('keeps the shop name alone after %s', async (_, reply) => {
    const result = await lookup('HANDOVER_TO_PARCELSHOP', atShop, '', reply).result;
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'Kiosk Muster' });
  });

  it('gives the parcel in time when the shop does not answer', async () => {
    const collected: Row[] = [...atShop, ['06.01.2026', '09:57', 'Picked up from Pickup parcelshop by consignee.', 'Musterstadt (DE)', ['999', 'DE00001|Kiosk Muster']]];
    for (const [rail, rows, stage] of [['DELIVERED', collected, 'delivered'], ['HANDOVER_TO_PARCELSHOP', atShop, 'ready_for_pickup']] as const) {
      const app = service({ getTrackingData: [() => xml(railed(rail))], getTrackingScanList: [() => xml(scanList(rows))], getParcelShopByID: [
        () => new Promise((_resolve, reject) => { app.calls.at(-1)!.signal!.addEventListener('abort', () => { reject(new Error('Aborted')); }); })] });
      expect(await app.track()).toMatchObject({ current_stage: stage, pickup_point: 'Kiosk Muster' });
    }
  });

  it('names no shop for a parcel left at an address after it waited there', async () => {
    const left = lookup('DELIVERED', [...atShop, ['06.01.2026', '09:57', 'Parcel has been left in: mail box', 'Musterstadt (DE)']]);
    expect(await left.result).toMatchObject({ current_stage: 'delivered' });
    expect(await left.result).not.toHaveProperty('pickup_point');
  });

  it('ends a lookup cancelled during the address request', async () => {
    const controller = new AbortController();
    const app = service({ getTrackingData: [() => xml(railed('HANDOVER_TO_PARCELSHOP'))], getTrackingScanList: [() => xml(scanList(atShop))],
      getParcelShopByID: [() => { controller.abort(new Error('Cancelled')); return xml('', 503); }] });
    await expect(app.track(controller.signal)).rejects.toThrow('Cancelled');
  });
});

describe('DPD Germany app vocabulary', () => {
  const recorded = (JSON.parse(readFileSync(new URL('./statuses.json', import.meta.url), 'utf8')) as {
    entries: Array<{ code?: string; wording: string; stage?: string; note?: string }>;
  }).entries.filter(entry => entry.note?.includes('German app'));

  it('maps every recorded scan wording and rail state to its recorded stage', () => {
    const scans = recorded.filter(entry => !entry.code);
    const rail = recorded.filter(entry => entry.code);
    expect(Object.fromEntries(scans.map(entry => [entry.wording, entry.stage]))).toEqual(DPD_DE_APP_SCANS);
    expect(Object.fromEntries(rail.map(entry => [entry.code, entry.stage]))).toEqual(
      Object.fromEntries(Object.entries(DPD_DE_APP_RAIL).map(([code, mapped]) => [code, mapped.stage])));
  });
});

describe('DPD Germany tiers', () => {
  const delivered = JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8')) as unknown;
  const guest = (reply: Response) => [
    Response.json({ fid: 'synthetic-fid', authToken: { token: 'synthetic-installation', expiresIn: '604800s' } }),
    Response.json({ entries: { basic_dpd_token: 'c3ludGhldGljOnRva2Vu' } }),
    Response.json({ access_token: 'synthetic-access', expires_in: 3600 }),
    reply,
  ];
  /** The guest protocol's typed refusal for a number it has no parcel for. */
  const unknownParcel = () => Response.json({ error: 'ParcelException', exceptionType: 'PARCEL_NOT_FOUND' }, { status: 400 });
  /** The app service, the guest protocol's replies in turn, and the pages of other hosts. */
  function tiers(replies: Response[], pages: Record<string, string> = {}, trawl: TrawlClient | null = null) {
    const app = service();
    const steps: Array<[string, string]> = [];
    const guestCalls: string[] = [];
    const fetcher = ((url: string | URL, init?: RequestInit) => {
      if (String(url) === DPD_DE_APP_API) return app.fetcher(url, init);
      const page = pages[new URL(String(url)).host];
      if (page !== undefined) return Promise.resolve(new Response(page, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
      guestCalls.push(String(url));
      return Promise.resolve(replies.shift() ?? new Response('', { status: 500 }));
    }) as typeof fetch;
    const tracking = adapter({ fetcher, trawl, browserExecutablePath: null, env: {},
      recorder: { ...NOOP_RECORDER, step: event => { steps.push([event.step, event.outcome]); } } });
    /** Opens the session the adapter reads with, as an earlier lookup would have. */
    const opened = () => sharedDpdAppService({ fetcher }).session(new AbortController().signal, 1_000);
    return { app, fetcher, guestCalls, opened, steps, tracking };
  }

  it('declares the app service before the guest protocol', () => {
    expect(tiers([]).tracking.steps).toEqual(['app', 'direct', 'abroad']);
  });

  it('reads with the session the host warmed for its transport', async () => {
    vi.useFakeTimers();
    try {
      const replies = guest(Response.json({}));
      const { app, fetcher, steps, tracking } = tiers(replies);
      warmDpdSession({ fetcher });
      await vi.advanceTimersByTimeAsync(0);
      expect(app.calls.map(call => call.operation)).toEqual(['getSessionFullState']);
      expect((await tracking.track({ number: NUMBER })).events).toHaveLength(5);
      expect(app.calls.map(call => call.operation)).toEqual(['getSessionFullState', 'getTrackingData', 'getTrackingScanList']);
      expect(steps).toEqual([['app', 'ok']]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads with the session the host warmed for the fetcher it gives a tracker', async () => {
    const { app, fetcher, guestCalls } = tiers(guest(Response.json({})));
    warmDpdSession({ fetcher });
    await vi.waitFor(() => expect(sharedDpdAppService({ fetcher }).opening).toBe(false));
    const answer = await createTracker({ fetcher, providers: [] }).track({ number: NUMBER, carrier: 'dpd-de' });
    expect(answer.result.events).toHaveLength(5);
    expect(app.calls.map(call => call.operation)).toEqual(['getSessionFullState', 'getTrackingData', 'getTrackingScanList']);
    expect(guestCalls).toHaveLength(0);
  });

  it('answers from the app service without a postcode, without asking the guest protocol', async () => {
    const replies = guest(Response.json({}));
    const { guestCalls, opened, steps, tracking } = tiers(replies);
    await opened();
    const result = await tracking.track({ number: NUMBER });
    expect(result).toMatchObject({ status: 'in_transit', tracking_url: `https://tracking.dpd.de/status/en_US/parcel/${NUMBER}` });
    expect(result.events).toHaveLength(5);
    expect(steps).toEqual([['app', 'ok']]);
    expect(guestCalls).toHaveLength(0);
  });

  it('gives a parcel whose only scan is the acceptance one stage and status line from either service', async () => {
    // The app service's first depot scan and the guest protocol's hand-over, the same scan seconds apart.
    const handed = { parcelNumber: NUMBER, status: { description: 'PARCEL_HANDED', countryCode: 'DE' },
      parcelHistory: [{ description: 'PARCEL_HANDED', eventDateAndTime: '2026-01-05T23:45:58', eventDateAndTimeZoneId: '+01:00' }] };
    const read = async (replies: Response[], answer: (app: ReturnType<typeof service>) => void) => {
      const steps: Array<[string, string]> = [];
      const { app, fetcher } = tiers(replies);
      answer(app);
      const { result } = await createTracker({ fetcher, providers: [],
        recorder: { ...NOOP_RECORDER, step: event => { steps.push([event.step, event.outcome]); } } }).track({ number: NUMBER, carrier: 'dpd-de' });
      return { result, steps };
    };
    const fromApp = await read([], (app) => {
      app.replies.getTrackingData = [() => xml(railed('ON_THE_ROAD'))];
      app.replies.getTrackingScanList = [() => xml(scanList([['05.01.2026', '23:45', 'In transit.', 'Musterstadt (DE)']]))];
    });
    const fromGuest = await read(guest(Response.json(handed)), (app) => {
      app.replies.getSessionFullState = [() => Promise.reject(new TypeError('Synthetic network failure'))];
    });
    expect(fromApp.steps).toEqual([['app', 'ok']]);
    expect(fromGuest.steps).toEqual([['app', 'transport'], ['direct', 'ok']]);
    const reading = ({ result }: typeof fromApp) => ({ status: result.status, stage: result.current_stage, line: result.last_status_text });
    expect(reading(fromApp)).toEqual({ status: 'in_transit', stage: 'accepted', line: 'Parcel handed to DPD' });
    expect(reading(fromGuest)).toEqual(reading(fromApp));
    // Each keeps its own words for the scan.
    expect([fromApp, fromGuest].map(({ result }) => result.events?.map(event => [event.description, event.stage]))).toEqual([
      [['In transit.', 'accepted']], [['Parcel handed to DPD', 'accepted']],
    ]);
  });

  it('asks the guest protocol while the session opens and ends on a parcel it does not know', async () => {
    const { app, guestCalls, steps, tracking } = tiers(guest(unknownParcel()));
    app.replies.getSessionFullState = [() => new Promise<Response>(() => undefined)];
    await expect(tracking.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    expect(steps).toEqual([['app', 'indeterminate'], ['direct', 'not_found']]);
    expect(guestCalls).toHaveLength(4);
    expect(app.calls.map(call => call.operation)).toEqual(['getSessionFullState']);
  });

  it('stops waiting for the session once the guest protocol ends the lookup, and still holds the opening', async () => {
    vi.useFakeTimers();
    try {
      const { app, tracking } = tiers(guest(unknownParcel()));
      app.replies.getSessionFullState = [() => new Promise<Response>(() => undefined)];
      await expect(tracking.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
      expect(vi.getTimerCount()).toBe(0);
      expect(app.calls[0]!.signal?.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the session opening for the next lookup without reading the parcel the guest protocol ended', async () => {
    let open!: () => void;
    const { app, fetcher, tracking } = tiers(guest(unknownParcel()));
    app.replies.getSessionFullState = [() => new Promise<Response>((resolve) => { open = () => resolve(xml(fixture('session'))); })];
    await expect(tracking.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    open();
    await vi.waitFor(() => expect(sharedDpdAppService({ fetcher }).opening).toBe(false));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(app.calls.map(call => call.operation)).toEqual(['getSessionFullState']);
  });

  it('keeps waiting for the session while the guest protocol knows the parcel, then answers with its reply', async () => {
    const { app, guestCalls, steps, tracking } = tiers(guest(Response.json(delivered)));
    app.replies.getSessionFullState = [() => new Promise<Response>(() => undefined)];
    // The app service waits for its session all but 20 seconds of the budget.
    expect((await tracking.track({ number: NUMBER }, { budgetMs: 20_200 })).status).toBe('delivered');
    expect(steps).toEqual([['app', 'indeterminate'], ['direct', 'ok']]);
    expect(guestCalls).toHaveLength(4);
  });

  it('reads the app service once its session opens, after asking the guest protocol beside it', async () => {
    let open!: () => void;
    const { app, guestCalls, steps, tracking } = tiers(guest(Response.json(delivered)));
    app.replies.getSessionFullState = [() => new Promise<Response>((resolve) => { open = () => resolve(xml(fixture('session'))); })];
    const pending = tracking.track({ number: NUMBER });
    await vi.waitFor(() => expect(guestCalls).toHaveLength(4));
    open();
    expect((await pending).events).toHaveLength(5);
    expect(steps).toEqual([['app', 'ok']]);
  });

  it('asks the guest protocol again in its own step when it failed beside the opening session', async () => {
    const { app, guestCalls, steps, tracking } = tiers([...guest(new Response('', { status: 500 })), Response.json(delivered)]);
    app.replies.getSessionFullState = [() => new Promise<Response>(() => undefined)];
    expect((await tracking.track({ number: NUMBER }, { budgetMs: 20_200 })).status).toBe('delivered');
    expect(steps).toEqual([['app', 'indeterminate'], ['direct', 'ok']]);
    expect(guestCalls).toHaveLength(5);
  });

  it('stops waiting on a parcel the guest protocol places in another country while the session opens, and asks DPD\'s group', async () => {
    // A country without a unit of its own: the group service answers alone.
    const elsewhere = { parcelNumber: NUMBER, status: { description: 'DELIVERED', countryCode: 'CZ' },
      parcelHistory: [{ description: 'DELIVERED', eventDateAndTime: '2026-01-03T10:00:00+01:00' }] };
    const { app, guestCalls, steps, tracking } = tiers([...guest(Response.json(elsewhere)), ...guest(Response.json(elsewhere))]);
    app.replies.getSessionFullState = [() => new Promise<Response>(() => undefined)];
    expect(await tracking.track({ number: NUMBER })).toMatchObject({ status: 'delivered', history_truncated: true,
      tracking_url: `https://www.dpdgroup.com/be/mydpd/my-parcels/track?parcelNumber=${NUMBER}` });
    expect(steps).toEqual([['app', 'indeterminate'], ['direct', 'indeterminate'], ['abroad', 'ok']]);
    expect(guestCalls.map(url => new URL(url).searchParams.get('businessUnit')).filter(Boolean)).toEqual(['DPD-DE', 'DPD-BE']);
  });

  it('asks the guest protocol beside the next session when the service refuses the open one', async () => {
    const { app, guestCalls, opened, steps, tracking } = tiers(guest(unknownParcel()));
    await opened();
    app.replies.getTrackingData = [() => xml(failure('getTrackingData', 'ERROR_SESSION_NOT_VALID'))];
    app.replies.getSessionFullState = [() => new Promise<Response>(() => undefined)];
    await expect(tracking.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    expect(steps).toEqual([['app', 'indeterminate'], ['direct', 'not_found']]);
    expect(guestCalls).toHaveLength(4);
    expect(app.calls.map(call => call.operation)).toEqual(['getSessionFullState', 'getTrackingData', 'getSessionFullState']);
  });

  it('waits for the session replacing a refused one only as long as is left of its wait', async () => {
    vi.useFakeTimers();
    try {
      const { app, guestCalls, steps, tracking } = tiers(guest(Response.json(delivered)));
      app.replies.getSessionFullState = [
        () => new Promise<Response>((resolve) => { setTimeout(() => resolve(xml(fixture('session'))), 30_000); }),
        () => new Promise<Response>(() => undefined),
      ];
      app.replies.getTrackingData = [() => xml(failure('getTrackingData', 'ERROR_SESSION_NOT_VALID'))];
      const pending = tracking.track({ number: NUMBER }, { budgetMs: 60_000 });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(app.calls.map(call => call.operation)).toEqual(['getSessionFullState', 'getTrackingData', 'getSessionFullState']);
      // The wait ends 40 seconds after the lookup began, not 40 seconds after the second opening.
      await vi.advanceTimersByTimeAsync(10_000 - 1);
      expect(steps).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect((await pending).status).toBe('delivered');
      expect(steps).toEqual([['app', 'indeterminate'], ['direct', 'ok']]);
      expect(guestCalls).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('answers with the guest reply when a kept session opens too late, and keeps it opening for the next lookup', async () => {
    vi.useFakeTimers();
    try {
      let open!: () => void;
      const { app, fetcher, guestCalls, steps, tracking } = tiers(guest(Response.json(delivered)));
      app.replies.getSessionFullState = [() => new Promise<Response>((resolve) => { open = () => resolve(xml(fixture('session'))); })];
      warmDpdSession({ fetcher });
      const pending = tracking.track({ number: NUMBER }, { budgetMs: 21_000 });
      await vi.advanceTimersByTimeAsync(0);
      expect(guestCalls).toHaveLength(4);
      // The guest reply waits for the session all but 20 seconds of the budget.
      await vi.advanceTimersByTimeAsync(999);
      expect(steps).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect((await pending).status).toBe('delivered');
      expect(steps).toEqual([['app', 'indeterminate'], ['direct', 'ok']]);
      await vi.advanceTimersByTimeAsync(60_000);
      open();
      await vi.advanceTimersByTimeAsync(0);
      // Nothing waits on a timer.
      expect(vi.getTimerCount()).toBe(0);
      expect((await tracking.track({ number: NUMBER })).events).toHaveLength(5);
      expect(steps.at(-1)).toEqual(['app', 'ok']);
      expect(guestCalls).toHaveLength(4);
      expect(app.calls.map(call => call.operation)).toEqual(['getSessionFullState', 'getTrackingData', 'getTrackingScanList']);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('with a host\'s store', () => {
    const SAVED = 'U0FWRURfU0VTU0lPTl9UT0tFTg==';
    const HOUR = 3_600_000;
    /** A store that gives back its sessions when the test says so. */
    function store() {
      let give!: (sessions: DpdSession[]) => void;
      return { give: (sessions: DpdSession[]) => give(sessions),
        store: { load: () => new Promise<DpdSession[]>((resolve) => { give = resolve; }), save: async () => {} } };
    }

    it('waits for the store rather than asking the guest protocol, and reads with the session it gives back', async () => {
      vi.useFakeTimers();
      try {
        const { app, fetcher, guestCalls, steps, tracking } = tiers(guest(Response.json(delivered)));
        const saved = store();
        warmDpdSession({ fetcher }, { store: saved.store });
        const pending = tracking.track({ number: NUMBER });
        await vi.advanceTimersByTimeAsync(1_000);
        expect(guestCalls).toHaveLength(0);
        saved.give([{ token: SAVED, openedAt: Date.now() - HOUR }]);
        expect((await pending).events).toHaveLength(5);
        expect(steps).toEqual([['app', 'ok']]);
        expect(guestCalls).toHaveLength(0);
        expect(app.calls.map(call => call.operation)).toEqual(['getTrackingData', 'getTrackingScanList']);
        expect(app.calls[0]!.body).toContain(`<SessionToken>${SAVED}</SessionToken>`);
      } finally {
        vi.useRealTimers();
      }
    });

    it('holds lookups for a store that does not answer, then asks the guest protocol beside the opening', async () => {
      vi.useFakeTimers();
      try {
        const { app, fetcher, guestCalls, steps, tracking } = tiers(guest(unknownParcel()));
        app.replies.getSessionFullState = [() => new Promise<Response>(() => undefined)];
        warmDpdSession({ fetcher }, { store: { load: () => new Promise<never>(() => {}), save: async () => {} } });
        const pending = tracking.track({ number: NUMBER });
        const ended = expect(pending).rejects.toMatchObject({ kind: 'not_found' });
        await vi.advanceTimersByTimeAsync(5_000 - 1);
        expect(guestCalls).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        await ended;
        expect(steps).toEqual([['app', 'indeterminate'], ['direct', 'not_found']]);
        expect(app.calls.map(call => call.operation)).toEqual(['getSessionFullState']);
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([
      ['none', () => []],
      ['only one the service refused', () => [{ token: SAVED, openedAt: Date.now() - 9 * HOUR, checkedAt: Date.now() - 2 * HOUR, refusedAt: Date.now() - HOUR }]],
    ])('asks the guest protocol beside the opening once the store gives back %s', async (_, sessions) => {
      vi.useFakeTimers();
      try {
        const { app, fetcher, guestCalls, steps, tracking } = tiers(guest(unknownParcel()));
        app.replies.getSessionFullState = [() => new Promise<Response>(() => undefined)];
        const saved = store();
        warmDpdSession({ fetcher }, { store: saved.store });
        const pending = tracking.track({ number: NUMBER });
        const ended = expect(pending).rejects.toMatchObject({ kind: 'not_found' });
        await vi.advanceTimersByTimeAsync(1_000);
        expect(guestCalls).toHaveLength(0);
        saved.give(sessions());
        await vi.advanceTimersByTimeAsync(0);
        await ended;
        expect(steps).toEqual([['app', 'indeterminate'], ['direct', 'not_found']]);
        expect(guestCalls).toHaveLength(4);
        expect(app.calls.map(call => call.operation)).toEqual(['getSessionFullState']);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it.each([
    ['is down', () => xml('', 503), 'maintenance'],
    ['refuses its credential', () => xml(failure('getSessionFullState', 'ERROR_PARTNER')), 'challenge'],
    ['limits the rate', () => new Response('', { status: 429 }), 'rate_limited'],
  ])('answers from the guest protocol when the app service %s', async (_, reply, outcome) => {
    const { app, steps, tracking } = tiers(guest(Response.json(delivered)));
    app.replies.getSessionFullState = [reply];
    expect((await tracking.track({ number: NUMBER })).status).toBe('delivered');
    expect(steps).toEqual([['app', outcome], ['direct', 'ok']]);
  });

  it('lets the guest protocol answer while the session opens, then reads the app service', async () => {
    let open!: () => void;
    const { app, steps, tracking } = tiers(guest(Response.json(delivered)));
    app.replies.getSessionFullState = [() => new Promise<Response>((resolve) => { open = () => resolve(xml(fixture('session'))); })];
    expect((await tracking.track({ number: NUMBER }, { budgetMs: 15_000 })).status).toBe('delivered');
    expect(steps).toEqual([['app', 'indeterminate'], ['direct', 'ok']]);
    open();
    expect((await tracking.track({ number: NUMBER }, { budgetMs: 15_000 })).events).toHaveLength(5);
    expect(steps.at(-1)).toEqual(['app', 'ok']);
  });

  it('ends on a parcel the guest protocol names unknown once the app service has no tracking data', async () => {
    const { app, steps, tracking } = tiers(guest(unknownParcel()));
    app.replies.getTrackingData = [() => xml(failure('getTrackingData', 'ERROR_TRACKING_PARCELNO_NO_TRACKINGDATA'))];
    await expect(tracking.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    expect(steps).toEqual([['app', 'indeterminate'], ['direct', 'not_found']]);
  });

  it('asks DPD\'s group rather than the German guest protocol about a delivery the app service places in another country', async () => {
    const { app, guestCalls, opened, steps, tracking } = tiers(guest(Response.json(delivered)));
    await opened();
    app.replies.getTrackingScanList = [() => xml(fixture('scans').replaceAll('Musterstadt (DE)', 'Musterville (CZ)'))];
    expect(await tracking.track({ number: NUMBER })).toMatchObject({ status: 'delivered' });
    expect(steps).toEqual([['app', 'indeterminate'], ['abroad', 'ok']]);
    expect(guestCalls.map(url => new URL(url).searchParams.get('businessUnit')).filter(Boolean)).toEqual(['DPD-BE']);
  });

  it("dates the scans of a unit abroad on that unit's clock", async () => {
    const portugal = readFileSync(new URL('../dpd-pt/fixtures/delivered.html', import.meta.url), 'utf8').replaceAll('09990000000101', NUMBER);
    const { app, opened, steps, tracking } = tiers([new Response('', { status: 500 })], { 'tracking.dpd.pt': portugal });
    await opened();
    app.replies.getTrackingScanList = [() => xml(fixture('scans').replaceAll('Musterstadt (DE)', 'Musterville (PT)'))];
    const result = await tracking.track({ number: NUMBER });
    expect(steps).toEqual([['app', 'indeterminate'], ['abroad', 'ok']]);
    // DPD Portugal's delivery, on Lisbon's clock, an hour behind Berlin's in March.
    expect(result.events?.[0]).toMatchObject({ provider_code: 'POD', local_time: '2026-03-05T11:30:00', time: '2026-03-05T11:30:00+00:00',
      time_zone: 'Europe/Lisbon' });
  });

  it.each([
    ['Spain', 'ES', 'www.seur.com', () => JSON.stringify({ ...JSON.parse(readFileSync(new URL('../seur/fixtures/history.json', import.meta.url), 'utf8')),
      identificador_busqueda: NUMBER }), 'LL020'],
    ['Italy', 'IT', 'vas.brt.it', () => readFileSync(new URL('../brt/fixtures/history.html', import.meta.url), 'utf8')
      .replaceAll('99000000000002', NUMBER), undefined],
  ])("reads a parcel the app service places in %s from that country's network, by its DPD number", async (_, country, host, page, code) => {
    const { app, opened, steps, tracking } = tiers([new Response('', { status: 500 })], { [host]: page() });
    await opened();
    app.replies.getTrackingScanList = [() => xml(fixture('scans').replaceAll('Musterstadt (DE)', `Musterville (${country})`))];
    const result = await tracking.track({ number: NUMBER });
    expect(steps).toEqual([['app', 'indeterminate'], ['abroad', 'ok']]);
    expect(result.events?.length).toBeGreaterThan(1);
    if (code) expect(result.events?.[0]).toMatchObject({ provider_code: code });
  });

  it("reads a parcel the app service places in France from Chronopost, which delivers it, when DPD France's page is challenged", async () => {
    const scan = (code: string, date: string, label: string) => `<events><code>${code}</code><eventDate>${date}</eventDate>`
      + `<eventLabel>${label}</eventLabel><officeLabel>EXAMPLE HUB CHRONOPOST</officeLabel></events>`;
    const chronopost = '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>'
      + '<ns2:trackSkybillV2Response xmlns:ns2="http://cxf.tracking.soap.chronopost.fr/"><return><errorCode>0</errorCode><listEventInfoComp>'
      + scan('TS', '2026-01-04T03:00:00+01:00', "Colis en cours d'acheminement")
      + scan('SC', '2026-01-04T05:10:00+01:00', "Tri effectué dans l'agence de départ")
      + `<skybillNumber>${NUMBER}</skybillNumber></listEventInfoComp></return></ns2:trackSkybillV2Response></soap:Body></soap:Envelope>`;
    const { app, opened, steps, tracking } = tiers([new Response('', { status: 500 })],
      { 'trace.dpd.fr': '<html><title>Just a moment...</title></html>', 'ws.chronopost.fr': chronopost });
    await opened();
    app.replies.getTrackingScanList = [() => xml(fixture('scans').replaceAll('Musterstadt (DE)', 'Musterville (FR)'))];
    const result = await tracking.track({ number: NUMBER });
    expect(steps).toEqual([['app', 'indeterminate'], ['abroad', 'ok']]);
    expect(result.events?.map(event => [event.provider_code, event.time])).toEqual([
      ['SC', '2026-01-04T05:10:00+01:00'], ['TS', '2026-01-04T03:00:00+01:00']]);
  });

  it('keeps the Portuguese handoff HTTP-only when a browser service is configured', async () => {
    const blocked = '<html><title>Just a moment...</title></html>';
    const { app, opened, guestCalls, tracking } = tiers([new Response('', { status: 500 })],
      { 'tracking.dpd.pt': blocked }, new TrawlClient('https://browser.test'));
    await opened();
    app.replies.getTrackingScanList = [() => xml(fixture('scans').replaceAll('Musterstadt (DE)', 'Musterville (PT)'))];
    await expect(tracking.track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(guestCalls.some(url => new URL(url).host === 'browser.test')).toBe(false);
  });

  it.each([
    ['fails', () => [new Response('', { status: 500 })], 'indeterminate'],
    ['has no history yet', () => guest(Response.json({ parcelNumber: NUMBER, status: { description: 'PARCEL_HANDED' }, parcelHistory: [] })), 'indeterminate'],
    ['changes shape', () => guest(Response.json({ parcelNumber: NUMBER })), 'schema'],
  ])('with a postcode, answers from the app service when the guest protocol %s', async (_, replies, outcome) => {
    const { app, steps, tracking } = tiers(replies());
    const result = await tracking.track({ number: NUMBER, postcode: '10115' });
    expect(result).toMatchObject({ status: 'in_transit', tracking_url: `https://tracking.dpd.de/status/en_US/parcel/${NUMBER}`, dpd_postcode_verified: false });
    expect(app.calls.find(call => call.operation === 'getTrackingData')!.body).toContain('<DeliveryZipCode>10115</DeliveryZipCode>');
    expect(result.events).toHaveLength(5);
    expect(steps).toEqual([['direct', outcome], ['app', 'ok']]);
  });

  it.each([
    ['a missing parcel', () => guest(new Response('', { status: 404 })), 'not_found'],
    ['a parcel it names unknown without the postcode', () => [...guest(unknownParcel()), unknownParcel()], 'not_found'],
  ])('with a postcode, does not ask the app service about %s', async (_, replies, kind) => {
    const { app, steps, tracking } = tiers(replies());
    await expect(tracking.track({ number: NUMBER, postcode: '10115' })).rejects.toMatchObject({ kind });
    expect(app.calls).toHaveLength(0);
    expect(steps.map(([step]) => step)).toEqual(['direct']);
  });

  it('with a postcode, asks DPD\'s group rather than the app service about another country', async () => {
    const elsewhere = { parcelNumber: NUMBER, status: { description: 'DELIVERED', countryCode: 'CZ' },
      parcelHistory: [{ description: 'DELIVERED', eventDateAndTime: '2026-01-03T10:00:00+01:00' }] };
    const { app, steps, tracking } = tiers([...guest(Response.json(elsewhere)), ...guest(Response.json(elsewhere))]);
    expect(await tracking.track({ number: NUMBER, postcode: '10115' })).toMatchObject({ status: 'delivered' });
    expect(app.calls).toHaveLength(0);
    expect(steps).toEqual([['direct', 'indeterminate'], ['abroad', 'ok']]);
  });

  it.each([
    ['names DPD France, whose page needs the browser service, beside', 'UNSUCCESSFUL_DELIVERY_ATTEMPT', 'dpd-fr'],
    ['names no unit beside', 'IN_TRANSIT', undefined],
  ])("%s the group's milestones for a parcel DPD places in France at that stage", async (_, description, unit) => {
    const placed = { parcelNumber: NUMBER, status: { description, countryCode: 'FR' }, parcelHistory: [
      { description, eventDateAndTime: '2026-01-04T08:21:00+01:00' }, { description: 'PARCEL_HANDED', eventDateAndTime: '2026-01-02T10:40:00+01:00' }] };
    const { steps, tracking } = tiers([...guest(Response.json(placed)), ...guest(Response.json(placed))],
      { 'trace.dpd.fr': '<html><title>Just a moment...</title></html>', 'ws.chronopost.fr': '<html></html>' });
    const result = await tracking.track({ number: NUMBER, postcode: '10115' });
    expect(steps).toEqual([['direct', 'indeterminate'], ['abroad', 'ok']]);
    expect(result).toMatchObject({ history_truncated: true });
    expect(result.delivery_carrier).toBe(unit);
    // The partner a consumer follows the parcel to, under the same number.
    expect(deliveryHandoff('dpd-de', NUMBER, result)).toEqual(unit ? { carrier: unit, number: NUMBER, basis: 'partner' } : null);
  });

  it("keeps the app service's reply when DPD's group does not hold a parcel it places in a country without a unit", async () => {
    const { app, guestCalls, opened, steps, tracking } = tiers(guest(unknownParcel()));
    await opened();
    app.replies.getTrackingScanList = [() => xml(fixture('scans').replaceAll('Musterstadt (DE)', 'Musterby (DK)'))];
    const result = await tracking.track({ number: NUMBER });
    expect(steps).toEqual([['app', 'indeterminate'], ['abroad', 'ok']]);
    expect(guestCalls.map(url => new URL(url).searchParams.get('businessUnit')).filter(Boolean)).toEqual(['DPD-BE']);
    expect(result).toMatchObject({ tracking_url: `https://tracking.dpd.de/status/en_US/parcel/${NUMBER}` });
    expect(result.events?.some(event => event.location === 'Musterby, DK')).toBe(true);
  });

  it("keeps the guest protocol's reply when DPD's group does not hold a parcel it places in a country without a unit", async () => {
    const elsewhere = { parcelNumber: NUMBER, status: { description: 'DELIVERED', countryCode: 'DK' },
      parcelHistory: [{ description: 'DELIVERED', eventDateAndTime: '2026-01-03T10:00:00+01:00' }] };
    const { steps, tracking } = tiers([...guest(Response.json(elsewhere)), ...guest(unknownParcel())]);
    expect(await tracking.track({ number: NUMBER, postcode: '10115' })).toMatchObject({ status: 'delivered',
      tracking_url: `https://tracking.dpd.de/status/en_US/parcel/${NUMBER}` });
    expect(steps).toEqual([['direct', 'indeterminate'], ['abroad', 'ok']]);
  });

  it('stays inconclusive when the reply that places a parcel abroad shows no activity and the group does not hold it', async () => {
    const elsewhere = { parcelNumber: NUMBER, status: { description: '', countryCode: 'DK' } };
    const { steps, tracking } = tiers([...guest(Response.json(elsewhere)), ...guest(unknownParcel())]);
    await expect(tracking.track({ number: NUMBER, postcode: '10115' })).rejects.toMatchObject({ kind: 'indeterminate' });
    expect(steps).toEqual([['direct', 'indeterminate'], ['abroad', 'indeterminate']]);
  });
});
