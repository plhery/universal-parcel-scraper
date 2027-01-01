// @vitest-environment node
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { IndeterminateError, NoHistoryError, UpstreamHttpError } from '../../core/errors/index.js';
import { hasPrivateDeliveryDetails } from '../../core/status/index.js';
import { NOOP_RECORDER, type LookupRecord, type StepRecord, type StepRecorder } from '../../core/telemetry/index.js';
import { scrapeUniversalPage } from '../../core/transport/browser.js';
import { adapter, parseShip24Response, Ship24Tracker } from './adapter.js';
import { ship24Checksum, Ship24HttpClient } from './http.js';

vi.mock('../../core/transport/browser', () => ({ scrapeUniversalPage: vi.fn() }));

const number = 'ZZ12345678900';
const delivered = JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8')) as unknown;
const history = { data: { tracking_number: number,
  events: [{ timestamp: '2026-09-10T10:00:00+02:00', status: 'Delivered', dispatch_code_id: 7 }] } };
const reply = (data: unknown) => new Response(JSON.stringify(data), { status: 201 });
const parcelId = '00000000-0000-4000-8000-000000000000';
const stale = (events: unknown[] = history.data.events) => ({ data: { _id: parcelId, tracking_number: number, to_updated: true, events } });
/** Ship24's 404, whose message names the number or a courier it keeps for subscribers. */
const missing = (message = `${number} Not Found`) => new Response(JSON.stringify({ message, error: 'Not Found', statusCode: 404 }),
  { status: 404, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const body = (call: Parameters<typeof fetch> | undefined) => JSON.parse(String(call![1]!.body)) as Record<string, unknown>;

/** The instant of one offset-less noon scan at `location`, or undefined when it stays a wall time. */
function noonAt(location: string | undefined, data: Record<string, unknown> = {}, tracking = number, timezone: string | null = null) {
  const [scan] = parseShip24Response({ data: { tracking_number: tracking, ...data,
    events: [{ timestamp: '2026-09-20T12:00:00', status: 'In transit', location }] } }, tracking, timezone).events!;
  return scan!.time;
}

function fixture(executablePath: string | null = '/test/chromium') {
  const steps: StepRecord[] = [];
  const lookups: LookupRecord[] = [];
  const recorder: StepRecorder = { step: (record) => { steps.push(record); }, lookup: (record) => { lookups.push(record); } };
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(history));
  const client = new Ship24HttpClient(fetcher);
  return { client, fetcher, steps, lookups,
    tracker: new Ship24Tracker({ httpClient: client, executablePath: executablePath ?? undefined, recorder }) };
}
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

describe('Ship24 result parsing', () => {
  it('tells the country the parcel goes to, where Ship24 names one', () => {
    const to = (country: unknown) => parseShip24Response({ data: { tracking_number: number, origin_country_code: 'CN', destination_country_code: country,
      events: [{ timestamp: '2026-09-20T12:00:00', status: 'In transit' }] } }, number).destination_country;
    expect([to('IT'), to('UK'), to(null), to(undefined)]).toEqual(['IT', 'GB', undefined, undefined]);
  });

  it('retains the aggregated history in the carriers\' words, scan places and courier names, without recipient fields or courier contacts', () => {
    const parsed = parseShip24Response(delivered, number);
    expect(parsed).toMatchObject({ status: 'delivered', current_stage: 'delivered', tracking_provider: 'Ship24' });
    expect(parsed.events?.length).toBeGreaterThan(0);
    // The delivery keeps its words and place, PIN and signatory included: a host shows them only to the parcel's owner.
    expect(parsed.events?.[0]).toMatchObject({ stage: 'delivered', description: 'Delivered by Mailbox, PIN: 4821, signed by PRIVATE',
      location: 'PRIVATE door number 4' });
    expect(hasPrivateDeliveryDetails(parsed.events![0]!.description!)).toBe(true);
    expect(parsed.events?.[1]).toMatchObject({ description: 'Out for delivery', location: 'Example Town, CH' });
    expect(parsed.reported_carriers).toEqual(['Swiss Post', 'UPS']);
    // Swiss Post's numbers all have a layout of their own and this one fits none: UPS's leg is the hint.
    expect(parsed.discovered_carrier).toBe('ups');
    // The recipient's name and address and the courier's phone and website are never read.
    expect(JSON.stringify({ ...parsed, last_status_text: undefined, events: parsed.events?.slice(1) })).not.toMatch(/PRIVATE|PIN:|signed by/i);
    expect(JSON.stringify(parsed)).not.toMatch(/PRIVATE (?:recipient|street|city)|private\.example/);
  });

  it('reads a wording no shared rule reads by the map of the courier the scan names', () => {
    const stages = (name: string | undefined) => parseShip24Response({ data: { tracking_number: number, events: [
      { timestamp: '2026-09-10T10:14:27+10:00', status: 'Order placed' }, { timestamp: '2026-09-10T10:15:41+10:00', status: 'Packing order' },
      { timestamp: '2026-09-10T15:48:09+10:00', status: 'Booked for delivery' }, { timestamp: '2026-09-12T08:21:36+10:00', status: 'On its way' },
    ].map((scan) => name ? { ...scan, courier: { crawler_code: 'example-tracking', translation: { name } } } : scan) } }, number).events!
      .map((scan) => [scan.description, scan.stage, scan.stage_source]);
    expect(stages('Shippit')).toEqual([['On its way', 'in_transit', 'wording:language'], ['Booked for delivery', 'registered', 'carrier_map'],
      ['Packing order', 'registered', 'carrier_map'], ['Order placed', 'registered', 'wording:language']]);
    // The words alone say nothing, nor do they under a courier whose map does not hold them.
    for (const name of [undefined, 'UPS', 'Example Couriers']) {
      expect(stages(name).filter(([, , source]) => source === 'none').map(([wording]) => wording), name).toEqual(['Booked for delivery', 'Packing order']);
    }
  });

  it('reads Nationex\'s scans, which come once Nationex is named, by their wording', async () => {
    const { tracker, fetcher } = fixture();
    const courier = { crawler_code: 'nationex-tracking', country_code: null, translation: { name: 'Nationex' } };
    fetcher.mockResolvedValueOnce(missing()).mockResolvedValueOnce(reply({ data: { tracking_number: number, couriers: [courier], events: [
      { timestamp: '2026-10-07T04:17:39', status: 'Parcel scanned', courier }, { timestamp: '2026-10-06T14:23:51', status: 'Picture taken', courier },
      { timestamp: '2026-10-06T14:23:18', status: 'Pickup of the parcel confirmed', courier },
      { timestamp: '2026-10-06T09:41:07', status: 'Driver in route for pickup', courier },
    ] } }));
    const result = await tracker.fetch(number, undefined, null, undefined, 'nationex');
    expect(body(fetcher.mock.calls[1])).toMatchObject({ to_check: ['nationex'] });
    expect(result).toMatchObject({ current_stage: 'in_transit', reported_carriers: ['Nationex'] });
    expect(result.events!.map((event) => [event.stage, event.time])).toEqual([['in_transit', '2026-10-07T08:17:39.000Z'],
      ['pending', '2026-10-06T18:23:51.000Z'], ['accepted', '2026-10-06T18:23:18.000Z'], ['registered', '2026-10-06T13:41:07.000Z']]);
  });

  it('leaves out the DPD group feed\'s placeless copy of a Jadlog scan at the same minute and stage', () => {
    const jadlog = { crawler_code: 'dpd-br-tracking', country_code: 'BR', translation: { name: 'DPD Brazil (Jadlog)' } };
    const dpd = { slug: 'dpd-tracking', crawler_code: 'dpd-tracking', country_code: null, translation: { name: 'DPD' } };
    const transfer = 'Seu produto está em transferência interna para Jadlog destino.';
    const parsed = parseShip24Response({ data: { tracking_number: number, events: [
      { timestamp: '2026-09-22T14:41:30', status: 'In transit', dispatch_code_id: 3, courier: dpd },
      { timestamp: '2026-09-22T14:40:45', status: 'In transit', dispatch_code_id: 3, location: 'Example Hub', courier: dpd },
      { timestamp: '2026-09-22T14:40:21', status: 'In transit', dispatch_code_id: 3, courier: dpd },
      { timestamp: '2026-09-22T14:40:00', status: transfer, courier: jadlog },
    ] } }, number, 'America/Sao_Paulo');
    // A copy a minute later, or at a place, is another scan.
    expect(parsed.events?.map((event) => [event.time, event.description, event.location])).toEqual([
      ['2026-09-22T17:41:30.000Z', 'In transit', undefined],
      ['2026-09-22T17:40:45.000Z', 'In transit', 'Example Hub'],
      ['2026-09-22T17:40:00.000Z', transfer, undefined],
    ]);
  });

  it('leaves out a line\'s copy of the last mile\'s scan in UTC digits', () => {
    const line = { crawler_code: 'example-line-tracking', country_code: 'CN', translation: { name: 'Cainiao' } };
    const post = { crawler_code: 'correios-tracking', country_code: 'BR', translation: { name: 'Correios (Brazil)' } };
    const read = 'Objeto recebido pelos Correios do Brasil';
    const events = (copy: string) => parseShip24Response({ data: { tracking_number: number, events: [
      { timestamp: copy, status: read, location: 'EXEMPLO, SP', courier: line },
      { timestamp: '2026-03-11T09:21:47', status: read, location: 'Unidade Exemplo, SAO PAULO - SP', courier: post },
    ] } }, number, 'Asia/Shanghai').events?.map((event) => event.time);
    expect(events('2026-03-11T12:21:47')).toEqual(['2026-03-11T12:21:47.000Z']);
    // The same words a second apart are another scan.
    expect(events('2026-03-11T12:21:48')).toHaveLength(2);
  });

  it('keeps a scan two feeds tell at the same second where the clock is UTC itself', () => {
    const post = { crawler_code: 'royal-mail-tracking', country_code: 'GB', translation: { name: 'Royal Mail' } };
    const partner = { crawler_code: 'example-partner-tracking', country_code: 'GB', translation: { name: 'Parcelforce' } };
    const line = { crawler_code: 'example-line-tracking', country_code: 'CN', translation: { name: 'Cainiao' } };
    const read = 'Item received at the delivery office';
    const times = (day: string, zone: string, ...couriers: object[]) => parseShip24Response({ data: { tracking_number: number,
      events: couriers.map((courier) => ({ timestamp: `${day}T09:21:47`, status: read, location: 'Example Town', courier })) } }, number, zone)
      .events?.map((event) => event.time);
    // In winter each feed's digits are the other's instant. In summer they are not. The two are told as one scan.
    for (const zone of ['Europe/London', 'Europe/Dublin', 'Europe/Lisbon']) {
      expect(times('2026-01-14', zone, post, partner), zone).toEqual(['2026-01-14T09:21:47.000Z']);
      expect(times('2026-07-14', zone, post, partner), zone).toEqual(['2026-07-14T08:21:47.000Z']);
    }
    // A copy dated on another clock is still left out, and the scan it copies stays.
    expect(times('2026-01-14', 'Asia/Shanghai', post, line)).toEqual(['2026-01-14T09:21:47.000Z']);
  });

  it('keeps two scans that each look like the other\'s copy in UTC digits', () => {
    const line = { crawler_code: 'example-line-tracking', country_code: 'CN', translation: { name: 'Cainiao' } };
    const post = { crawler_code: 'usps-tracking', country_code: 'US', translation: { name: 'USPS' } };
    const events = (digits: string, location: string) => parseShip24Response({ data: { tracking_number: number, events: [
      { timestamp: '2026-01-14T17:21:47', status: 'Arrived at the sorting center', courier: line },
      { timestamp: digits, status: 'Arrived at the sorting center', location, courier: post },
    ] } }, number, 'Asia/Shanghai').events?.map((event) => [event.time, event.time_zone]);
    // California is as far behind UTC as China is ahead; New York is not.
    expect(events('2026-01-14T09:21:47', 'LOS ANGELES, CA, US')).toEqual([
      ['2026-01-14T17:21:47.000Z', 'America/Los_Angeles'], ['2026-01-14T09:21:47.000Z', 'Asia/Shanghai']]);
    expect(events('2026-01-14T12:21:47', 'NEW YORK, NY, US')).toEqual([['2026-01-14T17:21:47.000Z', 'America/New_York']]);
  });

  it('leaves a courier that keeps only other clocks off the zone routing passes', () => {
    // Routing passes ePost Global's Los Angeles clock; DPD's networks keep none that reads 08:15 as Los Angeles does.
    const dpd = { slug: 'dpd-tracking', crawler_code: 'dpd-tracking', country_code: null, translation: { name: 'DPD' } };
    const epost = { crawler_code: 'epost-global-tracking', translation: { name: 'ePost Global' } };
    const parsed = parseShip24Response({ data: { tracking_number: number,
      couriers: [{ translation: { name: 'DPD' } }, { translation: { name: 'ePost Global' } }],
      events: [
        { timestamp: '2026-12-16T08:25:45', status: 'Parcel out for delivery', courier: dpd },
        { timestamp: '2026-12-14T18:00:00', status: 'Shipment received', location: 'Example City', courier: epost },
      ] } }, number, 'America/Los_Angeles');
    expect(parsed.events?.map((event) => [event.time, event.local_time, event.time_zone])).toEqual([
      [undefined, '2026-12-16T08:25:45', undefined],
      ['2026-12-15T02:00:00.000Z', undefined, 'America/Los_Angeles'],
    ]);
  });

  it('reads offset-less scans named "Correos de España" on Correos\'s Madrid clock', () => {
    const result = parseShip24Response({ data: { tracking_number: number,
      couriers: [{ translation: { name: 'Correos de España' } }],
      events: [{ timestamp: '2026-07-02T18:30:00', status: 'Delivered', dispatch_code_id: 7 },
        { timestamp: '2026-01-14T09:15:00', status: 'Admitted' }] } }, number);
    expect(result.events?.map((scan) => scan.time)).toEqual(['2026-07-02T16:30:00.000Z', '2026-01-14T08:15:00.000Z']);
    expect(result).toMatchObject({ reported_carriers: ['Correos de España'], discovered_carrier: 'correos-spain' });
  });

  it('reads Correos\'s copies of an origin post\'s scans on that post\'s clock', () => {
    const correos = { translation: { name: 'Correos de España' } };
    const times = (item: string, data: Record<string, unknown> = {}) => parseShip24Response({ data: { tracking_number: item,
      couriers: [{ translation: { name: 'India Post' } }, correos], ...data, events: [
        { timestamp: '2026-09-29T17:01:00', status: 'En aduana de origen', courier: correos },
        { timestamp: '2026-09-29T16:56:00', status: 'In the exchange office', courier: correos },
      ] } }, item, 'Europe/Madrid').events?.map((scan) => scan.time ?? `local ${scan.local_time}`);
    // Without a destination named, routing's Madrid would date them.
    expect(times('RR123456785IN')).toEqual(['2026-09-29T11:31:00.000Z', '2026-09-29T11:26:00.000Z']);
    expect(times('RR123456785IN', { origin_country_code: 'IN', destination_country_code: 'ES' }))
      .toEqual(['2026-09-29T11:31:00.000Z', '2026-09-29T11:26:00.000Z']);
    // An origin on several clocks gives its main one.
    expect(times('RR123456785US')).toEqual(['2026-09-29T21:01:00.000Z', '2026-09-29T20:56:00.000Z']);
  });

  it('reads SDA\'s offset-less scans beside Poste Italiane\'s instants on Rome\'s clock', () => {
    const result = parseShip24Response({ data: { tracking_number: number,
      couriers: [{ translation: { name: 'Italy SDA' } }, { translation: { name: 'Poste Italiane' } }],
      events: [{ timestamp: '2026-10-16T16:49:00', status: 'LA SPEDIZIONE E\' STATA CONSEGNATA', location: 'CD EXAMPLE' },
        { timestamp: '2026-10-16T14:49:30Z', status: 'la spedizione è stata consegnata', location: 'EXAMPLE (CO)' }] } }, number);
    expect(result.events?.map((scan) => scan.time)).toEqual(['2026-10-16T14:49:30.000Z', '2026-10-16T14:49:00.000Z']);
  });

  it('gives a Posti scan abroad no location rather than Posti\'s "abroad" label', () => {
    const result = parseShip24Response({ data: { tracking_number: number, couriers: [{ translation: { name: 'Posti' } }],
      events: [{ timestamp: '2026-01-13T18:00:00+02:00', status: 'Item has arrived to destination country', location: 'ULKOMAILLA' },
        { timestamp: '2026-01-11T22:00:00+02:00', status: 'The item is on its way to the destination country.', location: 'EXAMPLE AIRPORT' }] } }, number);
    expect(result.events?.[0]?.location).toBeUndefined();
    expect(result.events?.[1]?.location).toBe('EXAMPLE AIRPORT');
  });

  it("leaves the scan's own place out of the words it follows after four dashes", () => {
    const scan = (hour: number, status: string, location?: string) => ({ timestamp: `2026-01-13T1${hour}:00:00+01:00`, status, location });
    const result = parseShip24Response({ data: { tracking_number: number, couriers: [{ translation: { name: 'GLS' } }],
      events: [scan(4, 'Arrived at sort facility----Sample City', 'Example Town'), scan(3, 'Arrived at sort facility----Sample City'),
        scan(2, 'Departed from facility----SAMPLE TOWN, SAMPLE TOWN, GB', 'SAMPLE TOWN, GB'),
        scan(1, 'The parcel is expected to be delivered during the day.----Poland Sample Town', 'Poland Sample Town')] } }, number);
    expect(result.events?.map(({ description }) => description)).toEqual(['Arrived at sort facility----Sample City', 'Arrived at sort facility----Sample City',
      'Departed from facility', 'The parcel is expected to be delivered during the day.']);
    expect(result.events?.[3]).toMatchObject({ stage: 'out_for_delivery', location: 'Poland Sample Town' });
  });

  it('gives a scan no location when the provider names no place there', () => {
    const result = parseShip24Response({ data: { tracking_number: number, couriers: [{ translation: { name: 'GLS Italy' } }],
      events: [{ timestamp: '2026-01-13T18:00:00+01:00', status: 'Shipment in transit.', location: 'Centro Di Smistamento - Hub' },
        { timestamp: '2026-01-11T22:00:00+01:00', status: 'Shipment in transit.', location: 'Example Town' }] } }, number);
    expect(result.events?.[0]?.location).toBeUndefined();
    expect(result.events?.[1]?.location).toBe('Example Town');
  });

  it('keeps "DHL Express" a reported name for a waybill whose check digit DHL Express refuses', () => {
    const named = (waybill: string) => parseShip24Response({ data: { tracking_number: waybill,
      couriers: [{ translation: { name: 'DHL Express' } }], events: history.data.events } }, waybill);
    expect(named('1234567890')).toMatchObject({ reported_carriers: ['DHL Express'] });
    expect(named('1234567890').discovered_carrier).toBeUndefined();
    expect(named('1234567891').discovered_carrier).toBe('dhl-express');
  });

  it('leaves out a scan dated without a time instead of failing the history', () => {
    const parsed = parseShip24Response({ data: { tracking_number: number, events: [...history.data.events,
      { timestamp: '2026-09-08', status: 'The shipment has been created by the sender' }] } }, number);
    expect(parsed.events?.map((scan) => scan.description)).toEqual(['Delivered']);
  });

  it('keeps the day alone of an ECMS flight row Ship24 dates at midnight UTC', () => {
    const scan = (timestamp: string, status: string, name = 'ECMS Express') => ({ timestamp, status, courier: { translation: { name } } });
    const other = scan('2026-11-02T00:00:00Z', 'Flight arrival', 'DHL Express');
    expect(parseShip24Response({ data: { tracking_number: number, events: [other] } }, number).events?.[0]?.time)
      .toBe('2026-11-02T00:00:00.000Z');
    const parsed = parseShip24Response({ data: { tracking_number: number, origin_country_code: 'CN', destination_country_code: 'US', events: [
      scan('2026-11-02T00:00:00Z', 'Flight arrival'), scan('2026-10-30T00:00:00.000+00:00', 'Flight departure'),
      scan('2026-10-30T07:10:00Z', 'Flight departure'), scan('2026-10-30T00:00:00Z', 'Shipment departed from origin facility.')] } }, number);
    expect(parsed.events?.map(({ time, local_time }) => time ?? local_time)).toEqual(
      ['2026-11-02', '2026-10-30T07:10:00.000Z', '2026-10-30T00:00:00.000Z', '2026-10-30']);
  });

  it('rejects history that belongs to another shipment', () => {
    expect(() => parseShip24Response({ data: { tracking_number: 'OTHER123', events: [] } }, number))
      .toThrow('no matching shipment history');
  });

  it('reports a matching reply with only a notice as inconclusive, never as a reply of the wrong shape', () => {
    const parse = () => parseShip24Response({ data: { tracking_number: number,
      events: [{ timestamp: '2026-09-10T10:00:00+02:00', status: 'Tracking number not found' }] } }, number);
    expect(parse).toThrow(IndeterminateError);
    expect(parse).toThrow(expect.objectContaining({ kind: 'indeterminate', provider: 'Ship24', message: 'No usable tracking events' }));
  });

  it('reports a known parcel without scans as having no history, unless Ship24 has yet to ask the carriers', () => {
    for (const events of [[], undefined]) {
      expect(() => parseShip24Response({ data: { tracking_number: number, events } }, number)).toThrow(NoHistoryError);
    }
    const pending = () => parseShip24Response(stale([]), number);
    expect(pending).toThrow(IndeterminateError);
    expect(pending).not.toThrow(NoHistoryError);
  });

  it.each([
    ['Kuwait', '2026-09-20T09:00:00.000Z'], ['Example Hub, Saudi Arabia', '2026-09-20T09:00:00.000Z'],
    ['КИТАЙ', '2026-09-20T04:00:00.000Z'], ['Example (CZ)', '2026-09-20T10:00:00.000Z'],
    ['EXAMPLE - CHINA', '2026-09-20T04:00:00.000Z'], ['Example Town, ON, Canada', '2026-09-20T16:00:00.000Z'],
  ])('reads an offset-less scan at %s on that place\'s clock, whichever courier relayed it', (location, time) => {
    expect(noonAt(location, { couriers: [{ translation: { name: 'Correos de España' } }] })).toBe(time);
  });

  it('reads a US state or Canadian province only for a parcel in North America or a town that lies there', () => {
    expect(noonAt('Example Town, TX', { origin_country_code: 'CN', destination_country_code: 'US' })).toBe('2026-09-20T17:00:00.000Z');
    expect(noonAt('Example Town, ON', { origin_country_code: 'CN', destination_country_code: 'CA' })).toBe('2026-09-20T16:00:00.000Z');
    // An Italian province is no state.
    expect(noonAt('MILANO MI', { origin_country_code: 'CN', destination_country_code: 'IT' })).toBeUndefined();
  });

  it('places an unlocated scan of a parcel that stays in one country there', () => {
    expect(noonAt(undefined, { origin_country_code: 'PL', destination_country_code: 'PL' })).toBe('2026-09-20T10:00:00.000Z');
    // An S10 item's suffix is its origin; Ship24 can still write the UK as "UK".
    expect(noonAt(undefined, { destination_country_code: 'PL' }, 'ZZ123456785PL')).toBe('2026-09-20T10:00:00.000Z');
    expect(noonAt(undefined, { origin_country_code: 'UK', destination_country_code: 'GB' })).toBe('2026-09-20T11:00:00.000Z');
    // That is the destination's clock, not a place the scan names; a place it names stays its basis.
    const basis = (country: string, location: string) => parseShip24Response({ data: { tracking_number: number, origin_country_code: country,
      destination_country_code: country, events: [{ timestamp: '2026-09-20T12:00:00', status: 'In transit', location }] } }, number)
      .events!.map(({ time_zone, time_zone_basis }) => [time_zone, time_zone_basis]);
    expect(basis('DE', 'EXAMPLE TOWN')).toEqual([['Europe/Berlin', 'destination']]);
    expect(basis('CA', 'EXAMPLE TOWN ON')).toEqual([['America/Toronto', 'place']]);
  });

  it('places a cross-border item\'s UPU events on the side of the border their words name, until it is sent back', () => {
    const upu = { translation: { name: 'UPU' } };
    const walls = (origin: string) => parseShip24Response({ data: { tracking_number: 'ZZ123456785CH',
      origin_country_code: origin, destination_country_code: 'CN', events: [
        { timestamp: '2026-09-12T10:00:00', status: 'Departure from outward office of exchange', location: 'EXAMPLE 2', courier: upu },
        { timestamp: '2026-09-10T10:00:00', status: 'Unsuccessful delivery, Incorrect Address/Item returned to sender', courier: upu },
        { timestamp: '2026-09-08T10:00:00', status: 'Arrival at inward office of exchange', location: 'EXAMPLE', courier: upu },
        { timestamp: '2026-09-06T10:00:00', status: 'In transit', courier: upu },
        { timestamp: '2026-09-04T10:00:00', status: 'Posting/Collection', location: 'EXAMPLE 1', courier: upu },
      ] } }, 'ZZ123456785CH').events!.map((scan) => scan.time ?? scan.local_time);
    expect(walls('CH')).toEqual(['2026-09-12T10:00:00', '2026-09-10T02:00:00.000Z', '2026-09-08T02:00:00.000Z',
      '2026-09-06T10:00:00', '2026-09-04T08:00:00.000Z']);
    // A Swiss number posted in Germany was posted at an office of exchange abroad.
    expect(walls('DE').at(-1)).toBe('2026-09-04T10:00:00');
  });

  it('reads Australia Post\'s Z on a scan abroad as the clock of the postal union\'s copy, and its own scans as instants', () => {
    const auPost = { crawler_code: 'australia-post-tracking', translation: { name: 'Australia Post' } };
    const upu = { crawler_code: 'upu-tracking', translation: { name: 'UPU' } };
    const events = parseShip24Response({ data: { tracking_number: 'ZZ123456785AU', origin_country_code: 'AU', destination_country_code: 'DE',
      events: [
        { timestamp: '2026-11-07T14:20:00Z', status: 'Unsuccessful delivery - Address issue', location: 'EXAMPLE', courier: auPost },
        { timestamp: '2026-11-07T14:20:00', status: 'Unsuccessful delivery, Incorrect Address/Item returned to sender', courier: upu },
        { timestamp: '2026-10-27T05:50:00Z', status: 'Received and ready for processing', location: 'EXAMPLE', courier: auPost },
      ] } }, 'ZZ123456785AU').events!;
    expect(events.map((scan) => [scan.time, scan.time_zone, scan.time_zone_basis])).toEqual([
      ['2026-11-07T13:20:00.000Z', 'Europe/Berlin', 'neighbour'], ['2026-11-07T13:20:00.000Z', 'Europe/Berlin', expect.any(String)],
      ['2026-10-27T05:50:00.000Z', undefined, undefined]]);
    // The return the union's copy names is the action decided at a failed round, which a later round can overtake.
    expect(events[1]!.stage).toBe('exception');
    const number = '9'.repeat(12);
    const domestic = { timestamp: '2026-11-07T14:20:42Z', status: 'Processed at facility', location: 'Sydney, Australia', courier: auPost };
    const advice = { timestamp: '2026-11-07T14:20:00', status: 'Electronic pre-advice', location: 'Frankfurt, Germany', courier: upu };
    const mixed = parseShip24Response({ data: { tracking_number: number, events: [domestic, advice] } }, number, 'Europe/Berlin');
    expect(mixed.events?.find((event) => event.description === domestic.status)?.time).toBe('2026-11-07T14:20:42.000Z');
    // A copy on a clock Australia keeps, here the zone routing passes, does not move Australia Post's instant.
    const home = parseShip24Response({ data: { tracking_number: 'ZZ123456785AU',
      couriers: [{ translation: { name: 'Australia Post' } }, { translation: { name: 'UPU' } }],
      events: [
        { timestamp: '2026-11-07T14:20:00Z', status: 'Delivered', location: 'EXAMPLE', courier: auPost },
        { timestamp: '2026-11-07T14:20:00', status: 'Final delivery', courier: upu },
      ] } }, 'ZZ123456785AU', 'Australia/Sydney').events!;
    expect(home.find((scan) => scan.description === 'Delivered' && !scan.time_zone)?.time).toBe('2026-11-07T14:20:00.000Z');
  });

  it('reads Australia Post\'s item turned back at its sender\'s request as the return on its way, and the one delivered back as returned', () => {
    const courier = { crawler_code: 'australia-post-tracking', translation: { name: 'Australia Post' } };
    const number = '9'.repeat(12);
    const stage = (status: string) => parseShip24Response({ data: { tracking_number: number,
      events: [{ timestamp: '2026-06-07T02:50:53Z', status, location: 'Sydney, Australia', courier }] } }, number).current_stage;
    expect(stage('Returned to Sender - At Sender Request')).toBe('exception');
    expect(stage('Delivered back to Sender')).toBe('returned');
    expect(stage('Returned to Sender')).toBe('returned');
  });

  it('places EMS\'s origin leg in the origin post\'s country, at a place written as a code', () => {
    // China Post's scans in China share these digits; read as UTC, export customs would follow the release.
    const ems = { crawler_code: 'ems-tracking', translation: { name: 'EMS' } };
    expect(parseShip24Response({ data: { tracking_number: 'ZZ123456785CN', origin_country_code: 'CN', destination_country_code: 'GB',
      events: [
        { timestamp: '2026-10-11T02:42:00', status: 'Released from export customs and security', location: 'GZSGJHHJ', courier: ems },
        { timestamp: '2026-10-10T21:58:00', status: 'Presented to export customs and security', location: 'GZSGJHHJ', courier: ems },
        { timestamp: '2026-10-10T15:55:00', status: 'Posted', location: '510000', courier: ems },
      ] } }, 'ZZ123456785CN').events!.map((scan) => scan.time)).toEqual([
      '2026-10-10T18:42:00.000Z', '2026-10-10T13:58:00.000Z', '2026-10-10T07:55:00.000Z',
    ]);
  });

  it('reads EMS\'s delivery office scans on an item bound for the US in the state of their ZIP Code', () => {
    const ems = { crawler_code: 'ems-tracking', translation: { name: 'EMS' } };
    const parse = (destination: string, location: string, courier: Record<string, unknown> = ems) => parseShip24Response({ data: {
      tracking_number: 'ZZ123456785CN', origin_country_code: 'CN', destination_country_code: destination,
      events: [{ timestamp: '2026-11-20T09:33:00', status: 'Out for delivery', location, courier }] } }, 'ZZ123456785CN').events![0]!;
    expect(parse('US', '10001')).toMatchObject({ time: '2026-11-20T14:33:00.000Z', time_zone: 'America/New_York', time_zone_basis: 'place' });
    expect(parse('US', '90001-1234').time).toBe('2026-11-20T17:33:00.000Z');
    // Elsewhere five digits are another post's code; another feed's need not be the delivery office's.
    expect(parse('FR', '75001').local_time).toBe('2026-11-20T09:33:00');
    expect(parse('US', '10001', { crawler_code: 'example-tracking', translation: { name: 'Example Courier' } }).local_time).toBe('2026-11-20T09:33:00');
  });

  it('reads an Argentine office\'s scans of an item from abroad on UTC, as that post writes them', () => {
    const parse = (number: string, location: string) => parseShip24Response({ data: { tracking_number: number,
      events: [{ timestamp: '2026-12-11T02:39:00', status: 'Arrival at inward office of exchange', location }] } }, number).events![0]!;
    for (const location of ['BUE SAL', 'BUE AVION', 'ARSTD1']) {
      expect(parse('ZZ123456785CN', location), location).toMatchObject({ time: '2026-12-11T02:39:00.000Z', time_zone: 'UTC', time_zone_basis: 'carrier' });
    }
    expect(parse('ZZ123456785CN', 'ARCATA').time_zone).not.toBe('UTC');
    expect(parse('ZZ123456785AR', 'BUE AVION').time_zone).not.toBe('UTC');
  });

  it('leaves an unlocated scan of a cross-border parcel a wall time, not on its relay\'s or carrier\'s clock', () => {
    const correos = { couriers: [{ translation: { name: 'Correos de España' } }] };
    expect(noonAt(undefined, correos)).toBe('2026-09-20T10:00:00.000Z');
    expect(noonAt(undefined, { ...correos, origin_country_code: 'ES', destination_country_code: 'CN' })).toBeUndefined();
    expect(noonAt(undefined, { destination_country_code: 'SV' }, 'ZZ123456785CH', 'Europe/Zurich')).toBeUndefined();
    expect(noonAt(undefined, {}, number, 'Europe/Zurich')).toBe('2026-09-20T10:00:00.000Z');
  });

  it('reads a town and bracketed code on a cross-border parcel by the country of the scan\'s courier, when it keeps one clock', () => {
    const noon = (location: string, country?: string) => parseShip24Response({ data: { tracking_number: number,
      origin_country_code: 'CN', destination_country_code: 'DE', events: [{ timestamp: '2026-09-20T12:00:00', status: 'In transit',
        location, courier: { crawler_code: 'example-tracking', country_code: country, translation: { name: 'Example Courier' } } }] } },
    number).events![0]!.time;
    // "(DE)" alone could be Delaware.
    expect(noonAt('Example Town (DE)', { origin_country_code: 'CN', destination_country_code: 'DE' })).toBeUndefined();
    expect(noon('Example Town (DE)', 'DE')).toBe('2026-09-20T10:00:00.000Z');
    expect(noon('Example Town (DE)', 'AT')).toBeUndefined();
    expect(noon('Example Town (DE)')).toBeUndefined();
    expect(noon('Example data centre', 'DE')).toBeUndefined();
    // The United States keep several clocks.
    expect(noon('Example Town (US)', 'US')).toBeUndefined();
  });

  describe('a parcel wnDirect hands to Hermes Germany', () => {
    const barcode = 'H1000000000000000001';
    const hermes = { crawler_code: 'hermes-de-tracking', country_code: 'DE', translation: { name: 'Hermes Germany' } };
    const wnDirect = { crawler_code: 'wndirect-tracking', country_code: 'GB', translation: { name: 'WnDirect/Asendia UK' } };
    const scans = [
      { timestamp: '2026-11-17T08:10:00Z', status: 'Die Sendung wurde im Hermes Verteilzentrum sortiert.', courier: hermes },
      { timestamp: '2026-11-16T22:13:00', status: 'Scanned to Container', courier: wnDirect },
      { timestamp: '2026-11-15T10:00:00', status: 'Manifest received', courier: wnDirect },
    ];
    const listing = (crawlers: string[], id = barcode) => ({ is_main: false, tracking_number: id, crawler_codes: crawlers });
    const parse = (events: unknown[] = scans, listed: unknown[] = [listing(['hermes-de-tracking', 'wndirect-tracking'])]) => parseShip24Response({ data: {
      tracking_number: number, destination_country_code: 'DE', couriers: [hermes, wnDirect],
      tracking_numbers: [{ is_main: true, tracking_number: number, crawler_codes: ['wndirect-tracking'] }, ...listed], events } }, number);

    it('reads wnDirect\'s offset-less scans on London\'s clock, which its joined name shares, and Hermes\'s at their own offset', () => {
      expect(parse().events!.map(({ time, time_zone }) => [time, time_zone])).toEqual([
        ['2026-11-17T08:10:00.000Z', undefined], ['2026-11-16T22:13:00.000Z', 'Europe/London'], ['2026-11-15T10:00:00.000Z', 'Europe/London']]);
    });

    it("keeps London's clock on a parcel Ship24 calls French from end to end, and leaves out the rows it gives by their heading alone", () => {
      const laPoste = { crawler_code: 'la-poste-colissimo-tracking', country_code: 'FR', translation: { name: 'La Poste' } };
      const events = [
        { timestamp: '2026-12-14T22:14:25+01:00', status: 'Votre colis est en transit sur nos plateformes logistiques.', location: 'FR', courier: laPoste },
        { timestamp: '2026-12-14T21:14:00', status: 'Received at carrier facility', courier: wnDirect },
        { timestamp: '2026-12-09T15:59:00', status: 'Information', courier: wnDirect },
        { timestamp: '2026-12-09T12:01:37+01:00', status: 'Votre Colissimo va bientôt nous être confié ! Il est en cours de préparation chez votre expéditeur.', location: 'FR', courier: laPoste },
        { timestamp: '2026-12-09T11:01:00', status: 'Processed down packet line', courier: { ...wnDirect, country_code: null } },
        { timestamp: '2026-12-09T11:01:00', status: 'Information', courier: wnDirect },
      ];
      const read = parseShip24Response({ data: { tracking_number: number, origin_country_code: 'FR', destination_country_code: 'FR',
        couriers: [laPoste, wnDirect], events } }, number);
      // wnDirect's receipt and its processing at La Poste's own minutes, not an hour before them.
      expect(read.events!.map(({ description, time, time_zone }) => [description, time, time_zone])).toEqual([
        ['Votre colis est en transit sur nos plateformes logistiques.', '2026-12-14T21:14:25.000Z', undefined],
        ['Received at carrier facility', '2026-12-14T21:14:00.000Z', 'Europe/London'],
        ['Votre Colissimo va bientôt nous être confié ! Il est en cours de préparation chez votre expéditeur.', '2026-12-09T11:01:37.000Z', undefined],
        ['Processed down packet line', '2026-12-09T11:01:00.000Z', 'Europe/London']]);
    });

    it('names Hermes and the barcode Ship24 lists for it as the delivery partner, while Hermes has the newest scan', () => {
      expect(parse()).toMatchObject({ delivery_carrier: 'hermes-de', delivery_tracking_number: barcode });
      const partner = (events: unknown[], listed?: unknown[]) => {
        const { delivery_carrier, delivery_tracking_number } = parse(events, listed);
        return [delivery_carrier, delivery_tracking_number];
      };
      // wnDirect's scan is the newest: no partner yet.
      expect(partner(scans.slice(1))).toEqual([undefined, undefined]);
      // A number Hermes's feed does not follow, or one Hermes's rule does not claim.
      expect(partner(scans, [listing(['wndirect-tracking'])])).toEqual([undefined, undefined]);
      expect(partner(scans, [listing(['hermes-de-tracking'], 'H10000')])).toEqual([undefined, undefined]);
      // Two numbers for one partner name none.
      expect(partner(scans, [listing(['hermes-de-tracking']), listing(['hermes-de-tracking'], 'H1000000000000000002')]))
        .toEqual([undefined, undefined]);
    });
  });
});

describe('Ship24 feeds that relabel the carrier\'s wall clock', () => {
  /** The clocks Ship24's `crawler` feed gives for scans `[timestamp, location, status]`, as the result keeps them. */
  function feed(crawler: string, name: string, scans: [string, string | undefined, string?][], data: Record<string, unknown> = {}, tracking = number) {
    const courier = { crawler_code: crawler, translation: { name } };
    return parseShip24Response({ data: { tracking_number: tracking, couriers: [{ translation: { name } }], ...data,
      events: scans.map(([timestamp, location, status], index) => ({ timestamp, location, status: status ?? `Scan ${index}`, courier })) } }, tracking)
      .events!.map((scan) => scan.time ?? `local ${String(scan.local_time)}`);
  }

  it('reads Canada Post\'s constant -05:00 as a label on the province\'s clock, which an unlocated scan borrows', () => {
    expect(feed('canada-post-tracking', 'Canada Post', [['2026-10-10T12:43:21-05:00', 'EXAMPLE TOWN ON'],
      ['2026-10-03T11:28:48-05:00', undefined]])).toEqual(['2026-10-10T16:43:21.000Z', '2026-10-03T15:28:48.000Z']);
    // With no scan of the feed to borrow from, and no clock for the carrier, it stays a wall time.
    expect(feed('canada-post-tracking', 'Canada Post', [['2026-10-03T11:28:48-05:00', undefined]])).toEqual(['local 2026-10-03T11:28:48']);
  });

  it('reads the unlocated rows of DHL\'s feed on the clock of its nearest placed row', () => {
    // DHL's German parcel rows come with no offset; the delivery vehicle's and the sender's data name no place.
    expect(feed('dhl-express-tracking', 'DHL Express', [['2026-11-09T09:00:00', ''], ['2026-11-09T02:25:00', 'Germany'],
      ['2026-11-06T16:00:00', '']])).toEqual(['2026-11-09T08:00:00.000Z', '2026-11-09T01:25:00.000Z', '2026-11-06T15:00:00.000Z']);
    // Its offsets stand.
    expect(feed('dhl-express-tracking', 'DHL Express', [['2026-11-09T09:00:00+09:00', '']])).toEqual(['2026-11-09T00:00:00.000Z']);
  });

  it('reads the one row Cainiao dates without an offset, its notice to the last mile, on Beijing\'s clock', () => {
    // Synthetic: Ecoscooting's clock is UTC; Cainiao's last-mile forecast follows a sorting centre's departure in China.
    const courier = { crawler_code: 'cainiao-tracking', country_code: 'CN', translation: { name: 'Cainiao' } };
    const read = (rows: [string, string][]) => parseShip24Response({ data: { tracking_number: number, couriers: [courier], origin_country_code: 'CN', destination_country_code: 'PT',
      events: rows.map(([timestamp, status]) => ({ timestamp, status, courier })) } }, number, 'UTC').events!
      .map((scan) => [scan.description, scan.time, scan.time_zone, scan.time_zone_basis]);
    expect(read([['2026-12-05T18:05:00+01:00', 'Departed from customs'], ['2026-12-02T07:46:46', 'Carrier update'],
      ['2026-12-02T07:46:08+08:00', '[Example Town] Departed from sorting center']])).toEqual([
      ['Departed from customs', '2026-12-05T17:05:00.000Z', undefined, undefined],
      ['Carrier update', '2026-12-01T23:46:46.000Z', 'Asia/Shanghai', 'carrier'],
      ['Departed from sorting center', '2026-12-01T23:46:08.000Z', undefined, undefined]]);
    // In the destination country too, whose offset the scans around it state.
    expect(read([['2026-12-05T18:05:00+01:00', 'Departed from customs'], ['2026-12-06T00:46:46', 'Carrier update'],
      ['2026-12-05T17:46:08+01:00', 'Import customs clearance complete']]).map(([, time]) => time))
      .toEqual(['2026-12-05T17:05:00.000Z', '2026-12-05T16:46:46.000Z', '2026-12-05T16:46:08.000Z']);
  });

  it('reads DHL\'s group feed on the destination\'s clock from the shipment\'s arrival there, as DHL\'s own adapter places it', () => {
    // Synthetic: a German parcel handed to An Post, whose feed names Ireland; DHL's rows name no place and no offset.
    const scans: [string, string | undefined, string?][] = [['2026-12-20T10:40:00', '', 'The recipient was not present.'],
      ['2026-12-17T13:42:00', '', 'The shipment has arrived in the destination country/destination area'],
      ['2026-12-15T06:54:00', '', 'The shipment will be transported to the destination country/destination area and, from there, handed over to the delivery organization.']];
    const couriers = [{ crawler_code: 'an-post-tracking', country_code: 'IE', translation: { name: 'An Post' } }, { crawler_code: 'dhl-group-tracking', translation: { name: 'DHL' } }];
    const read = (data: Record<string, unknown>, rows = scans) => parseShip24Response({ data: { tracking_number: number, ...data, events: rows.map(([timestamp, location, status]) =>
      ({ timestamp, location, status, courier: { crawler_code: 'dhl-group-tracking', translation: { name: 'DHL' } } })) } }, number, 'Europe/Berlin').events!.map((scan) => scan.time);
    expect(read({ couriers })).toEqual(['2026-12-20T10:40:00.000Z', '2026-12-17T13:42:00.000Z', '2026-12-15T05:54:00.000Z']);
    // Sent back, the rows return to Germany's clock; with no country named, all stay on DHL's.
    expect(read({ couriers }, [['2026-12-28T09:00:00', '', 'The shipment is on its way back to the sender.'], ...scans]))
      .toEqual(['2026-12-28T08:00:00.000Z', '2026-12-20T10:40:00.000Z', '2026-12-17T13:42:00.000Z', '2026-12-15T05:54:00.000Z']);
    expect(read({ couriers: [couriers[1]] })).toEqual(['2026-12-20T09:40:00.000Z', '2026-12-17T12:42:00.000Z', '2026-12-15T05:54:00.000Z']);
  });

  it('keeps the stage before DHL Freight\'s word to the consignee, which DHL\'s feed relays and which says nothing of the parcel\'s move', () => {
    const courier = { crawler_code: 'dhl-express-tracking', translation: { name: 'DHL Express' } };
    const parsed = parseShip24Response({ data: { tracking_number: number, couriers: [{ translation: { name: 'DHL Express' } }], events: [
      { timestamp: '2026-11-30T14:39:00', location: 'Germany', status: 'Receiver notified', courier },
      { timestamp: '2026-11-30T11:29:36', location: 'Germany', status: 'Received at terminal', courier },
    ] } }, number);
    expect(parsed.events?.map((event) => [event.description, event.stage])).toEqual([
      ['Receiver notified', 'in_transit'], ['Received at terminal', 'in_transit'],
    ]);
  });

  it('keeps a failed attempt through Cainiao\'s note of a changed address, relayed without its code', () => {
    const courier = { crawler_code: 'cainiao-tracking', translation: { name: 'Cainiao' } };
    const parsed = parseShip24Response({ data: { tracking_number: number, couriers: [{ translation: { name: 'Cainiao' } }], events: [
      { timestamp: '2026-10-27T10:58:57Z', location: 'France', status: 'Address Updated', courier },
      { timestamp: '2026-10-27T08:21:37Z', location: 'Example Town', status: 'Delivery Failed', courier },
      { timestamp: '2026-10-27T05:16:45Z', location: 'Example Town', status: 'Out for Delivery', courier },
    ] } }, number);
    expect(parsed.events?.map((event) => [event.description, event.stage])).toEqual([
      ['Address Updated', 'failed_attempt'], ['Delivery Failed', 'failed_attempt'], ['Out for Delivery', 'out_for_delivery'],
    ]);
    expect(parsed.current_stage).toBe('failed_attempt');
    expect(statusMapAnswer({ carrier: 'unknown', providerCode: null, description: 'Address Updated' })).toMatchObject({ kind: 'intentional_gap' });
  });

  it('reads UniUni\'s Z as the depot\'s clock, in the states and provinces its catalog entry serves', () => {
    expect(feed('uniuni-tracking', 'UniUni', [['2026-10-09T10:20:54Z', 'Example Town MI'], ['2026-10-01T08:21:40Z', 'Example Town ON'],
      ['2026-09-30T13:02:00Z', 'EXAMPLE DATA CENTER']]))
      .toEqual(['2026-10-09T14:20:54.000Z', '2026-10-01T12:21:40.000Z', '2026-09-30T17:02:00.000Z']);
  });

  it('reads GOFO\'s -07:00 as a label on its station\'s clock, which a delivery round and an unlocated scan borrow', () => {
    // Ocala keeps New York's clock and Melrose Park Chicago's; GOFO dates a label on Pacific time.
    expect(feed('gofo-express-tracking', 'GOFO Express', [['2026-10-03T16:01:13-07:00', 'Example Town'],
      ['2026-10-03T08:44:20-07:00', 'Ocala'], ['2026-09-25T16:46:27-07:00', undefined], ['2026-09-24T21:46:19-07:00', 'melrose park'],
      ['2026-09-18T19:47:37-07:00', undefined, 'Shipping Label Created']])).toEqual(['2026-10-03T20:01:13.000Z',
      '2026-10-03T12:44:20.000Z', '2026-09-25T21:46:27.000Z', '2026-09-25T02:46:19.000Z', '2026-09-19T02:47:37.000Z']);
    // A town the stations do not list, with no station to borrow from, keeps Ship24's Pacific label, the last guess.
    // A state still places it, and a town named like a country ("Holland") is in the US.
    const alone = (location: string) => feed('gofo-express-tracking', 'GOFO Express', [['2026-10-03T16:01:13-07:00', location]]);
    expect([alone('Example Town'), alone('Holland'), alone('Example Town, FL')])
      .toEqual([['2026-10-03T23:01:13.000Z'], ['2026-10-03T23:01:13.000Z'], ['2026-10-03T20:01:13.000Z']]);
    // Pensacola's station, in Cantonment, and its round keep Central time, not the hub's Eastern before them.
    expect(feed('gofo-express-tracking', 'GOFO Express', [['2026-11-03T07:50:07-07:00', 'PENSACOLA'],
      ['2026-11-03T07:37:50-07:00', 'Cantonment'], ['2026-11-02T18:14:29-07:00', 'Orlando']]))
      .toEqual(['2026-11-03T13:50:07.000Z', '2026-11-03T13:37:50.000Z', '2026-11-02T23:14:29.000Z']);
    // Its Texas stations are on Central time, as GOFO's own API dates them, and so is the scan without a place after them.
    expect(feed('gofo-express-tracking', 'GOFO Express', [['2026-10-29T03:46:24-07:00', undefined],
      ['2026-10-24T04:08:15-07:00', 'Austin'], ['2026-10-23T14:50:07-07:00', 'Lewisville']]))
      .toEqual(['2026-10-29T08:46:24.000Z', '2026-10-24T09:08:15.000Z', '2026-10-23T19:50:07.000Z']);
  });

  it('reads PostNL\'s and Amazon UK\'s Z as the clock of the scan\'s country or of the marketplace', () => {
    expect(feed('postnl-tracking', 'PostNL', [['2026-08-12T11:19:00Z', 'SWEDEN'], ['2026-08-06T16:56:00Z', 'THE NETHERLANDS']],
      { destination_country_code: 'SE' })).toEqual(['2026-08-12T09:19:00.000Z', '2026-08-06T14:56:00.000Z']);
    expect(feed('amazon-uk-tracking', 'Amazon UK', [['2026-09-28T17:35:52Z', undefined]])).toEqual(['2026-09-28T16:35:52.000Z']);
  });

  it('keeps the UTC of PostNL\'s label creation and processing record, which name no country', () => {
    expect(feed('postnl-tracking', 'PostNL', [['2026-10-19T13:09:00Z', 'THE NETHERLANDS'],
      ['2026-10-14T20:11:00Z', undefined, 'The item is pre-advised to PostNL'], ['2026-10-12T01:07:00Z', undefined, 'The item is being processed'],
      ['2026-10-08T08:27:00Z', undefined, 'The shipping label has been created']]))
      .toEqual(['2026-10-19T11:09:00.000Z', '2026-10-14T18:11:00.000Z', '2026-10-12T01:07:00.000Z', '2026-10-08T08:27:00.000Z']);
    // Its customs clearance keeps UTC under a place too, as PostNL's own feed dates it; the pre-declaration's receipt and
    // the duties' confirmation have been on Dutch time since August 2026.
    expect(feed('postnl-tracking', 'PostNL', [['2026-11-27T10:18:00Z', 'THE NETHERLANDS', 'Duties and Taxes confirmed by customs'],
      ['2026-11-27T09:18:00Z', 'THE NETHERLANDS', 'Item is cleared by customs'],
      ['2026-11-20T14:20:00Z', 'THE NETHERLANDS', 'Pre-declaration of the item has been received by customs'],
      ['2026-11-20T14:05:00Z', 'THE NETHERLANDS', 'The item is ready for shipment']]))
      .toEqual(['2026-11-27T09:18:00.000Z', '2026-11-27T09:18:00.000Z', '2026-11-20T13:20:00.000Z', '2026-11-20T13:05:00.000Z']);
    expect(feed('postnl-tracking', 'PostNL', [['2026-07-19T17:09:00Z', 'THE NETHERLANDS', 'Pre-declaration of the item has been received by customs']]))
      .toEqual(['2026-07-19T17:09:00.000Z']);
  });

  it('reads CTT\'s Z as the clock of its Portuguese sites, which an unlocated scan abroad borrows', () => {
    expect(feed('portugal-ctt-tracking', 'Portugal CTT', [['2026-08-31T20:53:13Z', 'PTEXAA - (OUTRO) EXAMPLE'],
      ['2026-08-29T11:46:23Z', 'Centro operacional Example'], ['2026-08-28T10:13:58Z', undefined]],
    { origin_country_code: 'PT', destination_country_code: 'MX' }, 'ZZ123456785PT'))
      .toEqual(['2026-08-31T19:53:13.000Z', '2026-08-29T10:46:23.000Z', '2026-08-28T09:13:58.000Z']);
    expect(feed('portugal-ctt-tracking', 'Portugal CTT', [['2026-05-11T10:42:39Z', 'Centro operacional 9580 Example'],
      ['2026-05-11T08:54:09Z', undefined]])).toEqual(['2026-05-11T10:42:39.000Z', '2026-05-11T07:54:09.000Z']);
  });

  it('reads CTT\'s Z at a CTT Express agency in Spain as Madrid\'s clock, as CTT\'s own adapter does', () => {
    expect(feed('portugal-ctt-tracking', 'Portugal CTT', [['2026-10-28T03:17:09Z', '9999999 - (CO) C.O. EXAMPLE'],
      ['2026-10-27T11:00:05Z', '009999 - (PL) CENTRO DE TRATAMIENTO ADUANERO']],
    { origin_country_code: 'ES', destination_country_code: 'PT' }))
      .toEqual(['2026-10-28T03:17:09.000Z', '2026-10-27T10:00:05.000Z']);
  });

  it('reads InPost UK\'s offset-less clocks as UTC, the instants of Collect+\'s London offsets', () => {
    // Live shape (2026-10-16): one parcel's scans from both feeds, an hour apart on the digits.
    const scan = (timestamp: string, status: string, crawler: string) => ({ timestamp, status, courier: { crawler_code: crawler } });
    const reply = parseShip24Response({ data: { tracking_number: number,
      couriers: [{ translation: { name: 'Collect+' } }, { translation: { name: 'Inpost (UK)' } }],
      events: [scan('2026-10-14T19:18:43+01:00', 'Received at EXAMPLE LOCAL', 'collect-plus-tracking'),
        scan('2026-10-14T18:18:43', 'Parcel Stored by Customer', 'inpost-uk-tracking')] } }, number);
    expect(reply.events?.map((event) => event.time)).toEqual(['2026-10-14T18:18:43.000Z', '2026-10-14T18:18:43.000Z']);
  });

  it("reads iMile's feed on the recipient country's clock, as iMile's tracker shows it, and keeps it where that country has several", () => {
    // Live shape: no offset, no location, no origin; iMile's catalog clock is Dubai's.
    const scan = (timestamp: string, status: string) => ({ timestamp, datetime: `${timestamp}.000Z`, status,
      courier: { crawler_code: 'imile-tracking', translation: { name: 'iMile' } } });
    const read = (destination: string) => parseShip24Response({ data: { tracking_number: number, couriers: [{ translation: { name: 'iMile' } }],
      origin_country_code: null, destination_country_code: destination,
      events: [scan('2026-11-08T21:06:11', 'Our delivery associate is out for delivery.'),
        scan('2026-11-05T19:11:40', 'Your order has arrived at 【Example Hub】')] } }, number, 'Asia/Dubai').events;
    expect(read('AU')?.map((event) => [event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-11-08T10:06:11.000Z', 'Australia/Sydney', 'carrier'], ['2026-11-05T08:11:40.000Z', 'Australia/Sydney', 'carrier']]);
    expect(read('AE')?.[0]?.time).toBe('2026-11-08T17:06:11.000Z');
    expect(read('US')?.map((event) => event.time ?? event.local_time)).toEqual(['2026-11-08T21:06:11', '2026-11-05T19:11:40']);
  });

  it("reads GLS Italy's offset-less feed on Italy's clock, as GLS group's copies of the same scans date them", () => {
    // Live shape: both feeds relay each scan, GLS group's to the second with an offset, GLS Italy's to the minute
    // without one, at a depot named without its country, for a parcel the reply gives no country.
    const scan = (timestamp: string, crawler: string, location: string) => ({ timestamp, datetime: `${timestamp.slice(0, 19)}.000Z`,
      status: 'The parcel has reached the parcel center.', location, courier: { crawler_code: crawler } });
    const read = (couriers: unknown[]) => parseShip24Response({ data: { tracking_number: number, couriers,
      events: [scan('2026-11-19T07:32:00', 'gls-italy-tracking', 'Example Depot (Hub)'),
        scan('2026-11-19T07:32:53+01:00', 'gls-tracking', 'IT')] } }, number, 'UTC').events;
    // Neither the parcel's clock nor GLS's catalog clock, Zurich's, is the Italian network's.
    for (const couriers of [[], [{ translation: { name: 'GLS' } }]]) {
      expect(read(couriers)?.map((event) => [event.time, event.time_zone ?? null])).toEqual([
        ['2026-11-19T06:32:53.000Z', null], ['2026-11-19T06:32:00.000Z', 'Europe/Rome']]);
    }
  });

  it('leaves out a DHL Parcel UK row about another shipment, which is no delivery of this one', () => {
    // Live shape: the feed relayed "Your shipment <another number> is part delivered" beside this parcel's rows.
    const asked = '99999999999981';
    const scan = (timestamp: string, status: string) => ({ timestamp, status, courier: { crawler_code: 'dhlparcel-uk-tracking' } });
    const read = (data: Record<string, unknown>) => parseShip24Response({ data: { tracking_number: asked,
      couriers: [{ translation: { name: 'DHL Parcel UK' } }], ...data } }, asked).events?.map((event) => event.description);
    const events = [scan('2026-10-31T06:59:00', `Your shipment ${asked} is at the delivery depot`),
      scan('2026-10-31T02:19:00', `Your shipment ${asked} has been collected`), scan('2026-10-30T17:53:00', 'Your shipment 99999000000001 is part delivered')];
    expect(read({ events })).toEqual([`Your shipment ${asked} is at the delivery depot`, `Your shipment ${asked} has been collected`]);
    const delivery = `Your shipment ${asked} was delivered under collection reference ${"8".repeat(8)}`;
    expect(read({ events: [scan("2026-11-01T12:00:00", delivery), ...events] })).toContain(delivery);
    // A number Ship24 lists for the same parcel is the parcel's, and another feed's sentence is not read so.
    expect(read({ events, tracking_numbers: [{ tracking_number: asked, is_main: true }, { tracking_number: '99999000000001' }] })).toHaveLength(3);
    const other = events.map((event) => ({ ...event, courier: { crawler_code: 'example-tracking' } }));
    expect(read({ events: other })).toHaveLength(3);
    // A feed that names only a number Ship24 does not list keeps its rows.
    expect(read({ events: events.slice(2) })).toHaveLength(1);
  });

  it('leaves out a milestone Mainfreight\'s feed relays before its clock has come anywhere', () => {
    // Live shape: an air job's arrival a day ahead, without the tracker's "(Estimated)".
    const scan = (timestamp: string, status: string) => ({ timestamp, status, courier: { crawler_code: 'mainfreight-tracking' } });
    const reply = parseShip24Response({ data: { tracking_number: number, couriers: [{ translation: { name: 'Mainfreight' } }],
      events: [scan('2026-10-22T05:40:00', 'Arrival at Final Discharge Port'), scan('2026-10-21T19:00:00', 'Arrival at Transshipment Port'),
        scan('2026-10-20T16:55:00', 'Departed')] } }, number, 'Pacific/Auckland', Date.parse('2026-10-21T06:00:00Z'));
    // 19:00 has come at UTC+14, so it may have happened.
    expect(reply.events?.map((event) => event.description)).toEqual(['Arrival at Transshipment Port', 'Departed']);
  });

  it('keeps the wall clocks of a Mainfreight air or ocean job, whose ports can be anywhere', () => {
    const scan = (timestamp: string, status: string, location?: string) => ({ timestamp, status, courier: { crawler_code: 'mainfreight-tracking' },
      ...(location ? { location } : {}) });
    const read = (events: unknown[]) => parseShip24Response({ data: { tracking_number: number, couriers: [{ translation: { name: 'Mainfreight' } }],
      events } }, number, 'Pacific/Auckland', Date.parse('2026-10-21T06:00:00Z')).events?.map((event) => event.time ?? event.local_time);
    expect(read([scan('2026-10-20T16:55:00', 'Departed'), scan('2026-10-17T14:50:00', 'Departure from First Load Port')]))
      .toEqual(['2026-10-20T16:55:00', '2026-10-17T14:50:00']);
    // A placed scan still takes its place's clock, and a transport consignment New Zealand's.
    expect(read([scan('2026-10-20T16:55:00', 'Departed', 'Example Port, Singapore'), scan('2026-10-17T14:50:00', 'Departure from First Load Port')])?.[0])
      .toBe('2026-10-20T08:55:00.000Z');
    expect(read([scan('2026-10-20T16:55:00', 'In Transit'), scan('2026-10-17T14:50:00', 'Picked Up')]))
      .toEqual(['2026-10-20T03:55:00.000Z', '2026-10-17T01:50:00.000Z']);
  });

  it('reads FedEx International Connect\'s rows at Canada Post\'s facility in UTC, as its adapter does', () => {
    // On Toronto's clock, a hub scan came five hours after FIC's own.
    expect(feed('fedex-cross-border-tracking', 'FedEx Cross Border', [
      ['2026-12-18T21:06:00', 'CANADA POST CORPORATION FACILITY, TORONTO-A', 'IN TRANSIT - HUB SCAN'],
      ['2026-12-10T22:28:38', 'Example, United Kingdom', 'ACCEPTED AT FEDEX PROCESSING CENTRE']], { origin_country_code: 'GB', destination_country_code: 'CA' }))
      .toEqual(['2026-12-18T21:06:00.000Z', '2026-12-10T22:28:38.000Z']);
  });

  it('turns 4PX\'s instant back into the wall clock it read on China\'s, then places it', () => {
    expect(feed('4px-tracking', '4PX', [['2026-05-26T06:30:03+00:00', 'US  NY  EXAMPLE TOWN 12345'], ['2026-05-24T23:39:05+00:00', 'US     '],
      ['2026-05-21T12:35:30+00:00', 'CN'], ['2026-05-21T09:08:01+00:00', 'US  NY  EXAMPLE TOWN 12345'], ['2026-05-21T09:04:13+00:00', undefined]],
    { origin_country_code: 'CN', destination_country_code: 'US' })).toEqual(['2026-05-26T18:30:03.000Z', '2026-05-25T11:39:05.000Z',
      // USPS's label comes before the pickup in China, so the first scan borrows the pickup's clock, not the label's.
      '2026-05-21T21:08:01.000Z', '2026-05-21T12:35:30.000Z', '2026-05-21T09:04:13.000Z']);
  });

  it('reads LM Parcel\'s UTC instants back on China\'s clock, then places the wall clock, abroad too', () => {
    const scans: [string, string | undefined, string?][] = [['2026-12-02T12:48:00', 'XMP, US', 'Custom clearance completed'],
      ['2026-12-02T03:32:00', 'EXAMPLE TOWN, CN', 'Flight Depart'], ['2026-11-29T04:05:55', undefined, 'Last mile, tracking number XMP0000000000'],
      ['2026-11-29T02:38:22', 'EXAMPLE TOWN, CN', 'Departed from Facility'], ['2026-11-26T02:53:41', 'CN', 'Item information received.']];
    // An airport abroad names no clock, so its scan keeps the wall clock LM Parcel shows; the unplaced number takes China's.
    expect(feed('lm-parcel-tracking', 'Liumai Express', scans, { origin_country_code: 'CN', destination_country_code: 'US' })).toEqual([
      'local 2026-12-02T20:48:00', '2026-12-02T03:32:00.000Z', '2026-11-29T04:05:55.000Z', '2026-11-29T02:38:22.000Z', '2026-11-26T02:53:41.000Z']);
  });

  it('reads HuaHan\'s relay after the hand-off as its adapter does: Landmark Global\'s on Chicago\'s clock, another\'s on the destination\'s', () => {
    const relayed: [string, string | undefined, string?][] = [['2026-12-02T06:38:00', undefined, 'Delivery failed'],
      ['2026-11-26T13:33:00', ', Romania', 'Arrival from abroad'], ['2026-11-23T15:45:00', undefined, 'arrived at last mile sorting center'],
      ['2026-11-23T15:13:23', undefined, 'Has been given to local carrier'], ['2026-11-20T14:21:53', 'NL', 'Arrived at destination airport']];
    const journey = { origin_country_code: 'CN', destination_country_code: 'RO' };
    // Landmark's record of the sender's data, before HuaHan's receipt in China, is on its clock too; HuaHan's own rows are not,
    // and its arrival at the destination airport is on Beijing's.
    expect(feed('hh-exp-cn-tracking', 'HuaHan Logistics', [...relayed, ['2026-11-11T00:22:00', 'Example, Belgium', 'Shipment Data Uploaded'],
      ['2026-11-09T09:57:02', undefined, 'Shipment information received']], journey)).toEqual(['2026-12-02T12:38:00.000Z',
      '2026-11-26T19:33:00.000Z', '2026-11-23T21:45:00.000Z', 'local 2026-11-23T15:13:23', '2026-11-20T06:21:53.000Z',
      '2026-11-11T06:22:00.000Z', 'local 2026-11-09T09:57:02']);
    expect(feed('hh-exp-cn-tracking', 'HuaHan Logistics', relayed, journey)).toEqual(['2026-12-02T04:38:00.000Z',
      '2026-11-26T11:33:00.000Z', 'local 2026-11-23T15:13:23', '2026-11-23T13:45:00.000Z', '2026-11-20T06:21:53.000Z']);
  });

  it('reads ePost Global\'s relay as its adapter does: DPD\'s European network\'s rows after the handover on Central European time', () => {
    const scans: [string, string | undefined, string?][] = [['2026-12-17T00:09:42', undefined, 'Parcel loaded for transport between depots.'],
      ['2026-12-16T23:25:44', undefined, 'Inbound / first scan when the parcel arrives at sending/first depot.'],
      ['2026-12-16T10:21:52', 'AMSTERDAM', 'Cleared Customs'], ['2026-12-10T01:49:21', undefined, 'In transit to DPD EU Normal tracking#: 09990000000001'],
      ['2026-12-10T01:48:21', 'Cypress CA', 'Parcel Shipped'], ['2026-12-10T00:25:30', 'Cypress CA', 'Parcel Received and Processing'],
      ['2026-12-08T23:09:28', undefined, 'Shipment in Transit to the ePost Global Processing Center']];
    // Read on ePost Global's Californian clock, DPD's depot scans came hours after the check that returned them; DPD's
    // own tracker dates them on Central European time. ePost Global's own rows keep the clocks they had.
    expect(feed('epostglobal-tracking', 'ePost Global', scans, {}, 'EPG000000000000001')).toEqual(['2026-12-16T23:09:42.000Z',
      '2026-12-16T22:25:44.000Z', '2026-12-16T09:21:52.000Z', '2026-12-10T09:49:21.000Z', '2026-12-10T09:48:21.000Z',
      '2026-12-10T08:25:30.000Z', '2026-12-09T07:09:28.000Z']);
  });

  it('reads Korea Post\'s relay on Korea\'s clock until the item leaves Korea, as its adapter does, whatever its offices\' codes name', () => {
    const scans: [string, string | undefined, string?][] = [['2026-12-10T08:06:00', 'USJECS', 'Arrival at inward office of exchange'],
      ['2026-10-21T08:23:00', 'BUSAN P.O.B', 'Arrival at outward office of exchange'],
      ['2026-10-20T11:59:00', 'KG.EXAMPL6', 'Departure from inward office of exchange'], ['2026-10-20T10:15:00', 'KG.EXAMPL6', 'Posting/Collection']];
    // "KG." is Korea Post's code for an office in Korea, not Kyrgyzstan.
    expect(feed('kpost-tracking', 'Korea Post', scans, {}, 'RR123456785KR')).toEqual(['local 2026-12-10T08:06:00',
      '2026-10-20T23:23:00.000Z', '2026-10-20T02:59:00.000Z', '2026-10-20T01:15:00.000Z']);
    // An item from China is on Korea's clock from its arrival there: "CN." is an office in Korea too.
    expect(feed('kpost-tracking', 'Korea Post', [['2026-12-14T11:59:00', 'CN.EXAMPLE', 'Delivery complete'],
      ['2026-12-10T13:41:00', 'INTERNATIONAL POST OFFICE', 'Arrival at inward office of exchange']], {}, 'RR123456785CN'))
      .toEqual(['2026-12-14T02:59:00.000Z', '2026-12-10T04:41:00.000Z']);
  });

  it('keeps the stage before LM Parcel\'s record of the last-mile number, as its own map does', () => {
    const courier = { crawler_code: 'lm-parcel-tracking', translation: { name: 'Liumai Express' } };
    const result = parseShip24Response({ data: { tracking_number: number, couriers: [{ translation: { name: 'Liumai Express' } }],
      origin_country_code: 'CN', destination_country_code: 'US', events: [
        { timestamp: '2026-11-29T04:05:55', status: 'Last mile, tracking number XMP0000000000', courier },
        { timestamp: '2026-11-29T02:38:22', location: 'EXAMPLE TOWN, CN', status: 'Departed from Facility', courier }] } }, number);
    expect(result.events!.map((event) => [event.stage, event.stage_source])).toEqual([['in_transit', 'none'], ['in_transit', expect.any(String)]]);
  });

  it('reads 17FEIA\'s rows as its adapter does: the warehouse on Beijing, a relayed scan on its country\'s clock, the flight on its wall clock', () => {
    expect(feed('feia-tracking', 'FEIA', [['2026-10-23T11:43:00', 'Example Town (NL)', 'Delivered., 成功签收'],
      ['2026-10-22T01:30:00', 'Example Town (DE)', 'In transit., 运输途中'],
      ['2026-10-18T11:45:00', undefined, 'Broker picked up Shipment and delivered to warehouse., OTHER'],
      ['2026-10-16T20:05:00', undefined, 'Flight has departed., 航班已起飞'],
      ['2026-10-14T18:00:00', undefined, 'Order dispatched from warehouse., OTHER'],
      ['2026-10-12T16:33:42', 'Example Town', 'Warehouse receipt., 仓库收货'],
      ['2026-09-21T21:16:14', undefined, 'Item information received., OTHER']])).toEqual([
      '2026-10-23T09:43:00.000Z', '2026-10-21T23:30:00.000Z', 'local 2026-10-18T11:45:00', 'local 2026-10-16T20:05:00',
      '2026-10-14T10:00:00.000Z', '2026-10-12T08:33:42.000Z', '2026-09-21T13:16:14.000Z']);
  });

  it('reads 17FEIA\'s truck rows on the clocks its adapter gives them, the queue at the EU\'s border and the entry on Beijing time', () => {
    expect(feed('feia-tracking', 'FEIA', [['2026-12-13T07:10:00', undefined, 'Entered the EU., OTHER'],
      ['2026-12-10T10:21:37', undefined, 'Arrived at EU border, queuing for entry; estimated entry on:, OTHER'],
      ['2026-12-04T20:16:00', undefined, 'Arrived in Russia, OTHER'],
      ['2026-12-02T13:58:00', undefined, 'Arrived in Kazakhstan, OTHER'],
      ['2026-12-02T08:47:00', undefined, 'Truck has departed the country., OTHER']])).toEqual([
      '2026-12-12T23:10:00.000Z', '2026-12-10T02:21:37.000Z', '2026-12-04T17:16:00.000Z', '2026-12-02T08:58:00.000Z', 'local 2026-12-02T08:47:00']);
  });

  it('reads DPD UK\'s rows of a DPD network abroad, and DPD\'s placeless copies at their minute, on that country\'s clock', () => {
    const uk = { crawler_code: 'dpd-uk-tracking', country_code: 'UK', translation: { name: 'DPD UK' } };
    const dpd = { crawler_code: 'dpd-tracking', country_code: null, translation: { name: 'DPD' } };
    const parsed = parseShip24Response({ data: { tracking_number: number, events: [
      { timestamp: '2026-12-08T07:31:44', status: 'At delivery center', courier: dpd },
      { timestamp: '2026-12-08T07:31:00', location: 'Dpd (schweiz) Ag', status: 'The parcel has arrived at the delivery depot', courier: uk },
      { timestamp: '2026-12-01T09:12:00', location: 'DPD', status: 'Your parcel has left our sortation facility', courier: uk },
      { timestamp: '2026-11-30T15:05:10', status: 'Parcel handed', courier: dpd },
    ] } }, number, 'Europe/London');
    expect(parsed.events?.map((event) => [event.time, event.time_zone])).toEqual([
      ['2026-12-08T06:31:44.000Z', 'Europe/Zurich'], ['2026-12-08T06:31:00.000Z', 'Europe/Zurich'],
      ['2026-12-01T09:12:00.000Z', 'Europe/London'], ['2026-11-30T15:05:10.000Z', 'Europe/London']]);
  });

  it("reads DPD's first \"Parcel handed\" of a DPD China number as the label, in UTC, and the next as the depot's", () => {
    const dpd = { crawler_code: 'dpd-tracking', country_code: null, translation: { name: 'DPD' } };
    const read = (parcel: string, scans: { timestamp: string; status: string; location?: string }[]) => parseShip24Response({ data: { tracking_number: parcel,
      events: scans.map((scan) => ({ ...scan, courier: dpd })) } }, parcel, 'Asia/Shanghai').events!
      .map((event) => [event.time, event.time_zone, event.stage, event.description]);
    const label = { timestamp: '2026-11-03T02:10:11', status: 'Parcel handed' };
    const depot = { timestamp: '2026-11-05T14:20:30', status: 'Parcel handed' };
    expect(read('84159999999990', [depot, label])).toEqual([
      ['2026-11-05T06:20:30.000Z', 'Asia/Shanghai', 'accepted', 'Parcel handed'],
      ['2026-11-03T02:10:11.000Z', undefined, 'registered', 'Order Created']]);
    // Another depot's number, and a first scan that names a place, keep DPD's words.
    expect(read('01239999999990', [label])).toEqual([['2026-11-03T01:10:11.000Z', 'Europe/Berlin', 'accepted', 'Parcel handed']]);
    expect(read('84159999999990', [{ ...label, location: 'Shenzhen, CN' }])).toEqual([['2026-11-02T18:10:11.000Z', 'Asia/Shanghai', 'accepted', 'Parcel handed']]);
  });

  it('takes the offset of any other feed as sent', () => {
    expect(feed('example-tracking', 'Example Courier', [['2026-10-10T12:43:21-05:00', 'EXAMPLE TOWN ON']])).toEqual(['2026-10-10T17:43:21.000Z']);
  });

  it('says how it chose the zone it read a scan on, and gives an offset the feed sent none', () => {
    const clocks = (crawler: string, name: string, scans: [string, string | undefined][]) => {
      const courier = { crawler_code: crawler, translation: { name } };
      return parseShip24Response({ data: { tracking_number: number, couriers: [{ translation: { name } }],
        events: scans.map(([timestamp, location], index) => ({ timestamp, location, status: `Scan ${index}`, courier })) } }, number)
        .events!.map(({ time, time_zone, time_zone_basis }) => ({ time, time_zone, time_zone_basis }));
    };
    expect(clocks('canada-post-tracking', 'Canada Post', [['2026-10-10T12:43:21-05:00', 'EXAMPLE TOWN ON'], ['2026-10-03T11:28:48-05:00', undefined]])).toEqual([
      { time: '2026-10-10T16:43:21.000Z', time_zone: 'America/Toronto', time_zone_basis: 'place' },
      { time: '2026-10-03T15:28:48.000Z', time_zone: 'America/Toronto', time_zone_basis: 'neighbour' },
    ]);
    expect(clocks('example-tracking', 'Example Courier', [['2026-10-10T12:43:21-05:00', 'EXAMPLE TOWN ON']])).toEqual([{ time: '2026-10-10T17:43:21.000Z' }]);
  });

  it('reads the destination post\'s scans Swiss Post\'s feed relays on that office\'s clock, under Swiss Post\'s offset', () => {
    // UPU has China's arrival at 08:15 in Beijing; Swiss Post's own scans keep their offset.
    const scans: [string, string | undefined, string][] = [['2026-09-04T06:21:49+02:00', undefined, 'Enquiry initiated'],
      ['2026-08-07T08:15:00+02:00', undefined, 'Arrival in destination country'],
      ['2026-08-04T02:30:11+02:00', 'Example, CH', 'Forwarding abroad']];
    expect(feed('swiss-post-tracking', 'Swiss Post', scans, { origin_country_code: 'CH', destination_country_code: 'CN' }, 'ZZ123456785CH'))
      .toEqual(['2026-09-04T04:21:49.000Z', '2026-08-07T00:15:00.000Z', '2026-08-04T00:30:11.000Z']);
    // A destination on several clocks keeps Swiss Post's offset, the last guess.
    expect(feed('swiss-post-tracking', 'Swiss Post', scans, { origin_country_code: 'CH', destination_country_code: 'US' }, 'ZZ123456785CH')[1])
      .toBe('2026-08-07T06:15:00.000Z');
  });

  it("reads another post's scan in Thailand Post's feed on that post's clock, under Thailand's offset", () => {
    const scans: [string, string | undefined, string][] = [
      ['2026-02-12T14:10:00+07:00', 'International (United Kingdom)', 'Arrival at inward office of exchange'],
      ['2026-02-10T08:15:00+07:00', 'Air carrier', 'In transit'],
      ['2026-02-09T21:05:32+07:00', 'SAMPLE TOWN', 'Departure From Outward OE']];
    expect(feed('th-post-tracking', 'Thailand Post', scans, { origin_country_code: 'TH', destination_country_code: 'GB' }, 'ZZ123456785TH'))
      .toEqual(['2026-02-12T14:10:00.000Z', '2026-02-10T01:15:00.000Z', '2026-02-09T14:05:32.000Z']);
    // A country on several clocks keeps the wall clock.
    const away = parseShip24Response({ data: { tracking_number: 'ZZ123456785TH', origin_country_code: 'TH', destination_country_code: 'US',
      events: [{ timestamp: scans[0]![0], location: 'International (United States)', status: scans[0]![2],
        courier: { crawler_code: 'th-post-tracking', translation: { name: 'Thailand Post' } } }] } }, 'ZZ123456785TH').events![0]!;
    expect(away.local_time).toBe('2026-02-12T14:10:00');
    expect(away.time).toBeUndefined();
  });

  it("reads the postal union's rows in ELTA's two feeds on UTC+3 all year, wherever ELTA Courier's copy places them", () => {
    // Synthetic winter item to Germany, as ELTA's tracker and ELTA Courier's feed both give it.
    const elta = (crawler: string, name: string) => ({ crawler_code: crawler, translation: { name } });
    const tracker = elta('elta-tracking', 'ELTA Hellenic Post');
    const courier = elta('elta-courier-tracking', 'ELTA Courier');
    const tracking = 'ZZ123456785GR';
    const parsed = parseShip24Response({ data: { tracking_number: tracking, couriers: [{ translation: { name: 'ELTA Courier' } },
      { translation: { name: 'ELTA Hellenic Post' } }], events: [
      { timestamp: '2026-01-15T10:20:00', status: 'Arrival in destination country', courier: tracker },
      { timestamp: '2026-01-15T10:20:00', status: 'Arrival in destination country', location: 'GERMANY', courier },
      { timestamp: '2026-01-12T11:49:00', status: 'Arrival at the airport', location: 'SAMPLE AIRPORT HUB', courier: tracker },
      { timestamp: '2026-01-12T11:49:00', status: 'Arrive at Airport Hub', courier },
      { timestamp: '2026-01-09T20:24:00', status: 'Shipment in transit', location: 'SAMPLE TOWN', courier: tracker },
      { timestamp: '2026-01-08T12:12:00', status: 'Label printed by customer', courier: tracker },
    ] } }, tracking);
    // The two copies of the arrival are one scan, read once.
    expect(parsed.events!.map((scan) => [scan.description, scan.location, scan.time, scan.time_zone])).toEqual([
      ['Arrival in destination country', 'GERMANY', '2026-01-15T07:20:00.000Z', 'Etc/GMT-3'],
      ['Arrival at the airport', 'SAMPLE AIRPORT HUB', '2026-01-12T08:49:00.000Z', 'Etc/GMT-3'],
      ['Arrive at Airport Hub', undefined, '2026-01-12T08:49:00.000Z', 'Etc/GMT-3'],
      // ELTA's own stations and the sender's label keep Athens' clock.
      ['Shipment in transit', 'SAMPLE TOWN', '2026-01-09T18:24:00.000Z', 'Europe/Athens'],
      ['Label printed by customer', undefined, '2026-01-08T10:12:00.000Z', 'Europe/Athens'],
    ]);
  });
});

describe('Ship24 anonymous HTTP tracking', () => {
  it('makes one signed JSON POST per lookup with no browser, bootstrap, cookie or login', async () => {
    const { tracker, fetcher, steps, lookups } = fixture();
    for (let index = 0; index < 2; index++) {
      await expect(tracker.fetch(number)).resolves.toMatchObject({ current_stage: 'delivered', tracking_source: 'structured-web-response' });
    }
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(scrapeUniversalPage).not.toHaveBeenCalled();
    expect(steps.map(({ step, outcome }) => [step, outcome])).toEqual([['direct', 'ok'], ['direct', 'ok']]);
    expect(lookups.map(({ carrier, finalStep, outcome }) => [carrier, finalStep, outcome]))
      .toEqual([['Ship24', 'direct', 'ok'], ['Ship24', 'direct', 'ok']]);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://api.ship24.com/api/parcels/${number}?lang=en`);
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store' });
    const headers = init!.headers as Record<string, string>;
    const [encoded, signature] = headers['x-ship24-token']!.split('.') as [string, string];
    expect(signature).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.parse(Buffer.from(encoded, 'base64').toString())).toMatchObject({ a: expect.any(Number), b: expect.any(Number), c: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(headers).not.toHaveProperty('Cookie');
    expect(headers).not.toHaveProperty('Authorization');
  });

  it('uses standard unsigned MurmurHash3 checksums and binds tokens to the requested number', async () => {
    expect(ship24Checksum('')).toBe(0);
    expect(ship24Checksum('hello')).toBe(613153351);
    expect(ship24Checksum('foo')).toBe(4138058784);
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const { client, fetcher } = fixture();
    await client.fetch(number, 1000);
    await client.fetch('ZZ12345678901', 1000);
    const tokens = fetcher.mock.calls.map(([, init]) => (init!.headers as Record<string, string>)['x-ship24-token']);
    expect(tokens[0]).not.toBe(tokens[1]);
  });

  it('records the rejected HTTP path before browser recovery starts', async () => {
    const { tracker, fetcher, steps } = fixture();
    fetcher.mockResolvedValueOnce(new Response('rejected', { status: 403 }));
    vi.mocked(scrapeUniversalPage).mockImplementationOnce(async () => {
      expect(steps).toMatchObject([{ carrier: 'Ship24', step: 'direct', outcome: 'challenge', errorType: 'UpstreamHttpError' }]);
      return { events: [], status: 'delivered' };
    });
    await expect(tracker.fetch(number)).resolves.toMatchObject({ tracking_source: 'browser-session-response' });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(steps[1]).toMatchObject({ step: 'browser', outcome: 'ok', fallbackFrom: 'direct', fallbackReason: 'challenge' });
  });

  it('reports the rejected HTTP path itself when no Chromium is configured', async () => {
    const { tracker, fetcher, steps, lookups } = fixture(null);
    fetcher.mockResolvedValueOnce(new Response('rejected', { status: 403 }));
    await expect(tracker.fetch(number)).rejects.toMatchObject({ status: 403, kind: 'challenge' });
    expect(scrapeUniversalPage).not.toHaveBeenCalled();
    expect(steps.map(({ step, outcome }) => [step, outcome])).toEqual([['direct', 'challenge']]);
    expect(lookups).toMatchObject([{ finalStep: 'direct', outcome: 'challenge', stepsAvailable: 1 }]);
  });

  it.each([429, 503])('preserves HTTP %i and Retry-After without browser amplification', async (status) => {
    const { tracker, fetcher } = fixture();
    fetcher.mockResolvedValueOnce(new Response('', { status, headers: { 'Retry-After': '120' } }));
    await expect(tracker.fetch(number)).rejects.toMatchObject({ status, retryAfterMs: 120_000 });
    expect(scrapeUniversalPage).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each([404, 410])('reports HTTP %i as not found without waiting for the browser', async (status) => {
    const { tracker, fetcher, steps } = fixture();
    fetcher.mockResolvedValueOnce(new Response('', { status }));
    await expect(tracker.fetch(number)).rejects.toMatchObject({ status, kind: 'not_found' });
    expect(scrapeUniversalPage).not.toHaveBeenCalled();
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ step: 'direct', outcome: 'not_found' });
  });

  it('asks once more naming the courier of the carrier the parcel is filed under after a 404, as the page\'s details dialog does', async () => {
    const { tracker, fetcher, steps } = fixture();
    fetcher.mockResolvedValueOnce(missing());
    await expect(tracker.fetch(number, undefined, null, undefined, 'dpd-pl'))
      .resolves.toMatchObject({ current_stage: 'delivered', tracking_source: 'structured-web-response' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(body(fetcher.mock.calls[0])).not.toHaveProperty('to_check');
    expect(String(fetcher.mock.calls[1]![0])).toBe(`https://api.ship24.com/api/parcels/${number}?lang=en`);
    expect(body(fetcher.mock.calls[1])).toMatchObject({ postCode: '', destinationCountryCode: '', to_check: ['dpd-pl'], uL: 'en-US' });
    expect(scrapeUniversalPage).not.toHaveBeenCalled();
    expect(steps.map(({ step, outcome }) => [step, outcome])).toEqual([['direct', 'ok']]);
  });

  it('keeps the first 404 when the courier named is not found either, and reports any other failure of that request', async () => {
    const { tracker, fetcher } = fixture();
    fetcher.mockResolvedValueOnce(missing()).mockResolvedValueOnce(new Response('', { status: 404 }));
    const first = await tracker.fetch(number, undefined, null, undefined, 'dpd-pl').catch((error: unknown) => error);
    expect(first).toMatchObject({ status: 404, kind: 'not_found', diagnostics: { body_read: 'complete' } });
    fetcher.mockResolvedValueOnce(missing()).mockResolvedValueOnce(new Response('', { status: 429, headers: { 'Retry-After': '120' } }));
    await expect(tracker.fetch(number, undefined, null, undefined, 'dpd-pl')).rejects.toMatchObject({ status: 429, retryAfterMs: 120_000 });
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(scrapeUniversalPage).not.toHaveBeenCalled();
  });

  it('asks once for a carrier without a Ship24 code, or with too little time left', async () => {
    let clock = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const { client, tracker, fetcher } = fixture(null);
    fetcher.mockResolvedValueOnce(missing());
    await expect(tracker.fetch(number, undefined, null, undefined, 'usps')).rejects.toMatchObject({ status: 404 });
    expect(fetcher).toHaveBeenCalledOnce();
    vi.spyOn(client, 'fetch').mockImplementationOnce(async () => { clock += 44_000; throw new UpstreamHttpError('Ship24 HTTP', 404); });
    await expect(tracker.fetch(number, 45_000, null, undefined, 'dpd-pl')).rejects.toMatchObject({ status: 404 });
    expect(client.fetch).toHaveBeenCalledOnce();
  });

  it('reports a courier Ship24 shows its subscribers only as not found, without its name or the browser', async () => {
    const { tracker, fetcher, steps } = fixture();
    fetcher.mockResolvedValueOnce(missing('Example Courier (Example) is not available for website.'));
    const error = await tracker.fetch(number, undefined, null, undefined, 'dpd-pl').catch((caught: unknown) => caught);
    expect(error).toMatchObject({ name: 'NotFoundError', kind: 'not_found', status: 404, reason: 'subscriber_only' });
    expect(String((error as Error).message)).not.toContain('Example');
    expect((error as Error).cause).toBeInstanceOf(UpstreamHttpError);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(scrapeUniversalPage).not.toHaveBeenCalled();
    expect(steps).toMatchObject([{ step: 'direct', outcome: 'not_found', errorType: 'NotFoundError' }]);
  });

  it('passes the carrier the parcel is filed under from the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(missing()).mockResolvedValueOnce(reply(history));
    const provider = adapter({ fetcher, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null, env: {} });
    await expect(provider.track({ number, carrier: 'four-px' })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(body(fetcher.mock.calls[1])).toMatchObject({ to_check: ['4px'] });
  });

  it('reports a history without usable scans as inconclusive when no Chromium is configured', async () => {
    const { tracker, fetcher, steps } = fixture(null);
    fetcher.mockResolvedValueOnce(reply({ data: { tracking_number: number,
      events: [{ timestamp: '2026-09-10T10:00:00+02:00', status: 'Tracking number not found' }] } }));
    await expect(tracker.fetch(number)).rejects.toMatchObject({ kind: 'indeterminate', message: 'No usable tracking events' });
    expect(steps.map(({ step, outcome, errorType }) => [step, outcome, errorType])).toEqual([['direct', 'indeterminate', 'NoHistoryError']]);
  });

  it('asks Ship24 to query the carriers again when the stored parcel says so, as the web app does', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const { tracker, fetcher } = fixture();
    fetcher.mockResolvedValueOnce(reply(stale([])));
    await expect(tracker.fetch(number)).resolves.toMatchObject({ current_stage: 'delivered', tracking_source: 'structured-web-response' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [url, init] = fetcher.mock.calls[1]!;
    expect(String(url)).toBe(`https://api.ship24.com/api/parcels/update/${parcelId}/mainTN/${number}?lang=en`);
    expect(init).toMatchObject({ method: 'POST' });
    // Decimal UTF-8 bytes of the markers, the time and the number, two bytes changed to 150.
    const signature = (init!.headers as Record<string, string>)['x-ship24-token']!;
    expect(Buffer.from(signature.split(',').map(Number)).toString()).toBe(`\u1580,1000000,\u1782,${number},\u1581`);
    expect(scrapeUniversalPage).not.toHaveBeenCalled();
  });

  it('keeps a stored history when its refresh fails or takes too long', async () => {
    const { client, tracker, fetcher } = fixture();
    const refresh = vi.spyOn(client, 'refresh');
    fetcher.mockResolvedValueOnce(reply(stale())).mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(tracker.fetch(number)).resolves.toMatchObject({ current_stage: 'delivered', tracking_source: 'structured-web-response' });
    expect(refresh).toHaveBeenCalledWith(parcelId, number, 15_000, expect.anything());
    expect(scrapeUniversalPage).not.toHaveBeenCalled();
  });

  it.each([
    ['no scans', { events: [] }],
    ['an error', { error: 'Synthetic failure', events: history.data.events }],
    ['scans that are not a list', { events: {} }],
  ])('keeps a stored history when its refresh succeeds with %s', async (_, data) => {
    const { tracker, fetcher } = fixture();
    fetcher.mockResolvedValueOnce(reply(stale())).mockResolvedValueOnce(reply({ data: { tracking_number: number, ...data } }));
    await expect(tracker.fetch(number)).resolves.toMatchObject({ current_stage: 'delivered', tracking_source: 'structured-web-response' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(scrapeUniversalPage).not.toHaveBeenCalled();
  });

  it('reports a parcel Ship24 still has no scans for after the refresh, without the browser', async () => {
    const { tracker, fetcher, steps } = fixture();
    fetcher.mockResolvedValueOnce(reply(stale([]))).mockResolvedValueOnce(reply({ data: { tracking_number: number, events: [] } }));
    await expect(tracker.fetch(number)).rejects.toThrow(NoHistoryError);
    expect(scrapeUniversalPage).not.toHaveBeenCalled();
    expect(steps.map(({ step, errorType }) => [step, errorType])).toEqual([['direct', 'NoHistoryError']]);
  });

  it('lets the browser try when the refresh of a parcel without scans fails', async () => {
    const { tracker, fetcher } = fixture();
    fetcher.mockResolvedValueOnce(reply(stale([]))).mockRejectedValueOnce(new TypeError('fetch failed'));
    vi.mocked(scrapeUniversalPage).mockResolvedValueOnce({ events: [], status: 'delivered' });
    await expect(tracker.fetch(number)).resolves.toMatchObject({ tracking_source: 'browser-session-response' });
  });

  it('gives the direct request all of the budget but a second', async () => {
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    for (const [executablePath, budget, direct] of [['/test/chromium', 45_000, 44_000], ['/test/chromium', 1500, 750], [null, 30_000, 29_000]] as const) {
      const { client, tracker } = fixture(executablePath);
      const fetch = vi.spyOn(client, 'fetch');
      await tracker.fetch(number, budget);
      expect(fetch).toHaveBeenCalledWith(number, direct, expect.anything());
    }
  });

  it('reports a direct request that timed out while Ship24 queried the carriers, or before it did, without the browser', async () => {
    const { tracker, fetcher, steps } = fixture();
    fetcher.mockRejectedValueOnce(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
    await expect(tracker.fetch(number, 30_000)).rejects.toMatchObject({ kind: 'transport' });
    fetcher.mockResolvedValueOnce(reply(stale([]))).mockResolvedValueOnce(reply(stale([])));
    await expect(tracker.fetch(number, 30_000)).rejects.toThrow(IndeterminateError);
    expect(scrapeUniversalPage).not.toHaveBeenCalled();
    expect(steps.map(({ step, errorType }) => [step, errorType])).toEqual([['direct', 'UpstreamNetworkError'], ['direct', 'IndeterminateError']]);
  });

  it('rejects unrelated history before falling back and does not leak it into the result', async () => {
    const { tracker, fetcher, steps } = fixture();
    fetcher.mockResolvedValueOnce(reply({ data: { ...history.data, tracking_number: 'OTHER123' } }));
    vi.mocked(scrapeUniversalPage).mockRejectedValueOnce(new UpstreamHttpError('Ship24', 403));
    await expect(tracker.fetch(number)).rejects.toMatchObject({ status: 403 });
    expect(steps[1]).toMatchObject({ step: 'browser', fallbackFrom: 'direct', fallbackErrorType: 'SchemaError' });
  });

  it('validates inputs before network access', async () => {
    const { client, fetcher } = fixture();
    await expect(client.fetch('https://private.test', 1000)).rejects.toThrow('tracking number');
    await expect(client.fetch(number, Infinity)).rejects.toThrow('timeout');
    await expect(client.fetch(number, 1000, undefined, 'Example Courier')).rejects.toThrow('courier code');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('subtracts direct time from the browser budget', async () => {
    let clock = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const { client, tracker } = fixture();
    vi.spyOn(client, 'fetch').mockImplementationOnce(async () => { clock += 7500; throw new Error('timeout'); });
    vi.mocked(scrapeUniversalPage).mockResolvedValueOnce({ events: [] });
    await tracker.fetch(number);
    expect(scrapeUniversalPage).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 37_500 }), expect.anything(), expect.anything());
  });

  it('ends the browser recovery when the caller cancels', async () => {
    const { tracker, fetcher } = fixture();
    fetcher.mockResolvedValueOnce(new Response('rejected', { status: 403 }));
    vi.mocked(scrapeUniversalPage).mockImplementationOnce(({ signal }) => new Promise((_, reject) => {
      signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
    }));
    const controller = new AbortController();
    const lookup = tracker.fetch(number, undefined, null, controller.signal);
    await vi.waitFor(() => expect(scrapeUniversalPage).toHaveBeenCalledOnce());
    controller.abort(new Error('caller cancelled'));
    await expect(lookup).rejects.toThrow('caller cancelled');
  });

  it('runs the browser alone when no signed HTTP client is configured', async () => {
    vi.mocked(scrapeUniversalPage).mockResolvedValueOnce({ events: [], status: 'delivered' });
    await expect(new Ship24Tracker({ executablePath: '/test/chromium' }).fetch(number))
      .resolves.toMatchObject({ tracking_source: 'browser-session-response' });
    await expect(new Ship24Tracker({ executablePath: '/test/chromium', timeoutMs: Infinity }).fetch(number)).rejects.toThrow('timeout');
  });
});
