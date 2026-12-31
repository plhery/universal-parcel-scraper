import { DateTime } from 'luxon';
import { describe, expect, it, vi } from 'vitest';
import { sameInstantIdentityPolicy } from '../../app.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { ChallengeError } from '../../core/errors/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { adapter } from './adapter.js';
import { fetchWanbInBrowser } from './browser.js';
import { API, COURIER_API, normalizeWanbNumber, parseWanb } from './parser.js';
import { statusMap, wanbStage } from './status.js';

vi.mock('./browser.js', () => ({ fetchWanbInBrowser: vi.fn() }));

const number = 'WNBZZ9990000001YQ';
const unknown = 'WNBZZ9999999999YQ';
const found = () => ({ Succeeded: true, Data: { TrackingNumber: number, Match: 'ParcelId', Status: 'Delivered',
  Metadata: { OriginCountryCode: 'CN', DestinationCountryCode: 'US', ShippingAddress: '1 Example Road, Example Town, 00000' },
  TrackPoints: [
    { Time: '2031-04-16T10:00:00Z', TimeZone: 8, Content: 'Parcel Data Received', Status: 'DataReceived', Location: '' },
    { Time: '2031-04-18T19:30:00Z', TimeZone: -4, Content: 'Parcel has been delivered.', Status: 'LastMileDelivered', Location: 'Example City' },
  ] } });
const challenge = { Succeeded: false, Error: { Code: '0x110012', Message: 'Verification failed' } };
const missing = { Succeeded: true, Data: { TrackingNumber: unknown, Match: 'Unknown', Status: null, Metadata: null, TrackPoints: [] } };
const reply = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const capture = (value: unknown, status = 200, id = number) => ({ url: `${API}?TrackingNumber=${id}`, status,
  headers: { 'content-type': 'application/json' }, body: JSON.stringify(value), truncated: false, base64Encoded: false, error: null });

describe('WanbExpress', () => {
  it('tracks in the optional private browser without the plain request it refuses, and recognizes over HTTP first', async () => {
    vi.mocked(fetchWanbInBrowser).mockClear().mockResolvedValue(found());
    const recorded: unknown[] = [];
    const fetcher = vi.fn<typeof fetch>(async () => reply(challenge));
    const carrier = adapter({ env: { WANBEXPRESS_BROWSER_WS_ENDPOINT: 'ws://browser.test/synthetic' },
      fetcher, trawl: null, browserExecutablePath: null,
      recorder: { ...NOOP_RECORDER, step: event => { recorded.push(event); } } });
    await expect(carrier.recognize!(number)).rejects.toMatchObject({ kind: 'challenge' });
    expect(fetchWanbInBrowser).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(carrier.track({ number }, { budgetMs: 8000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(recorded).toMatchObject([{ step: 'browser', outcome: 'ok' }]);
    expect(fetchWanbInBrowser).toHaveBeenCalledWith(number, 'ws://browser.test/synthetic', expect.any(AbortSignal), expect.any(Number));
    expect(vi.mocked(fetchWanbInBrowser).mock.calls[0]![3]).toBeLessThanOrEqual(6000);
    await expect(carrier.recognizeWithBrowser!(number, {})).resolves.toMatchObject({ known: true });
  });

  it('can recover through TRAWL after the private browser is refused', async () => {
    vi.mocked(fetchWanbInBrowser).mockRejectedValueOnce(new ChallengeError('WanbExpress'));
    const carrier = adapter({ env: { WANBEXPRESS_BROWSER_WS_ENDPOINT: 'ws://browser.test/synthetic' }, fetcher: async () => reply(challenge),
      trawl: new TrawlClient('http://browser.test', async () => reply({ tier: 3, statusCode: 200, html: '', capturedResponses: [capture(found())] })),
      browserExecutablePath: null, recorder: NOOP_RECORDER });
    await expect(carrier.track({ number }, { budgetMs: 8000 })).resolves.toMatchObject({ current_stage: 'delivered' });
  });

  it('names a language, since the tracker fails on fetch\'s default wildcard', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => reply(challenge));
    const carrier = adapter({ env: {}, fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER });
    await expect(carrier.recognize!(number)).rejects.toMatchObject({ kind: 'challenge' });
    expect(new Headers(fetcher.mock.calls[0]![1]?.headers).get('accept-language')).toBe('en');
  });

  it('retains a verification failure when neither browser service is configured', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => reply(challenge));
    const carrier = adapter({ env: {}, fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER });
    await expect(carrier.recognizeWithBrowser!(number, {})).rejects.toMatchObject({ kind: 'challenge' });
    // Without a browser, a lookup still makes the plain request.
    await expect(carrier.track({ number }, { budgetMs: 8000 })).rejects.toMatchObject({ kind: 'challenge' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('binds the complete parcel id and trusts UTC instead of applying the display offset again', () => {
    const result = parseWanb(found(), number);
    expect(result).toMatchObject({ current_stage: 'delivered', status: 'delivered', origin_country: 'CN', destination_country: 'US',
      last_update: '2031-04-18T19:30:00Z', events: [{ time: '2031-04-18T19:30:00Z', stage: 'delivered' }, { stage: 'registered' }] });
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    expect(normalizeWanbNumber(number.toLowerCase())).toBe(number);
    // A letter O typed among the digits is the zero the tracker knows.
    expect(normalizeWanbNumber('WNBZZO000000001YQ')).toBe('WNBZZ0000000001YQ');
    for (const input of ['1234567890', 'WNBZZ999000000YQ', number + '0', 'WNB/ZZ9990000001YQ']) {
      expect(() => normalizeWanbNumber(input)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const other = found(); other.Data.TrackingNumber = unknown;
    expect(() => parseWanb(other, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const reference = found(); reference.Data.Match = 'TrackingNumber';
    expect(() => parseWanb(reference, number)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('takes WNB identifiers with any two closing letters, bound whole as the parcel id or its reference id', () => {
    const closing = 'WNBZZ0000000001AZ';
    expect(normalizeWanbNumber(' wnbzz 0000000001 az ')).toBe(closing);
    for (const input of ['WNBZZ000000001AZ', 'WNBZZ0000000001A', 'WNBZZ0000000001AZ1', 'WNB1Z0000000001AZ']) {
      expect(() => normalizeWanbNumber(input)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const answer = (match: string, trackingNumber = closing) => {
      const value = found(); Object.assign(value.Data, { TrackingNumber: trackingNumber, Match: match }); return value;
    };
    for (const match of ['ParcelId', 'ParcelReferenceId']) {
      expect(parseWanb(answer(match), closing)).toMatchObject({ current_stage: 'delivered' });
    }
    expect(() => parseWanb(answer('ParcelReferenceId', 'WNBZZ0000000002AZ'), closing)).toThrow(expect.objectContaining({ kind: 'schema' }));
    for (const match of ['ReferenceId', 'ParcelTrackingNumber']) {
      expect(() => parseWanb(answer(match), closing)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads J&T Australia\'s copies back on the China clock J&T hands WanbExpress, and keeps its agents\' whole-minute rows and every other row\'s instant', () => {
    const rows = [
      { Time: '2031-04-13T02:57:00Z', TimeZone: 8, Source: 'Supplier', Content: 'Depart airport', Status: 'LinehaulDeparture', Location: 'CN HKG' },
      { Time: '2031-04-13T12:38:00Z', TimeZone: 10, Source: 'Supplier', Content: 'Arrive dest airport', Status: 'LinehaulArrival', Location: 'AU MEL' },
      { Time: '2031-04-15T00:00:00Z', TimeZone: null, Source: 'Supplier', Content: 'The parcel arrives at the distribution center and is prepared for transport to the next destination.', Status: null, Location: 'AU MELBOURNE' },
      { Time: '2031-04-16T03:56:00Z', TimeZone: 10, Source: 'Supplier', Content: 'The parcel has been successfully picked up and is being prepared for transportation.', Status: null, Location: 'AU MEL' },
      { Time: '2031-04-16T23:59:52Z', TimeZone: 10, Source: 'Supplier', Content: 'The parcel is dispatched from the transit center to the next destination', Status: null, Location: 'AU MELBOURNE' },
      { Time: '2031-04-17T18:39:32Z', TimeZone: 10, Source: 'Supplier', Content: 'Your parcel is out for delivery.  , .', Status: 'LastMileOutForDelivery', Location: 'AU SUNSHINE' },
      { Time: '2031-04-18T18:12:28Z', TimeZone: 10, Source: 'Supplier', Content: "We couldn't deliver - the address details appear to be incorrect. Please update your delivery address.", Status: 'LastMileDeliveryTried', Location: 'AU SUNSHINE' },
    ];
    const times = (courier: string) => parseWanb({ Succeeded: true, Data: { TrackingNumber: number, Match: 'ParcelId', Status: null,
      Metadata: { OriginCountryCode: 'CN', DestinationCountryCode: 'AU', TrackingNumber: courier }, TrackPoints: rows } }, number).events!.map(e => e.time);
    // J&T's own reply dates the same scans two hours later, to the second.
    // The handover WanbExpress's agent enters in J&T's pickup sentence is stamped to the whole minute and keeps its instant.
    expect(times('JTAU000000000001')).toEqual(['2031-04-18T20:12:28Z', '2031-04-17T20:39:32Z', '2031-04-17T01:59:52Z',
      '2031-04-16T03:56:00Z', '2031-04-15T00:00:00Z', '2031-04-13T12:38:00Z', '2031-04-13T02:57:00Z']);
    expect(times('XY987654321098765')).toEqual(['2031-04-18T18:12:28Z', '2031-04-17T18:39:32Z', '2031-04-16T23:59:52Z',
      '2031-04-16T03:56:00Z', '2031-04-15T00:00:00Z', '2031-04-13T12:38:00Z', '2031-04-13T02:57:00Z']);
  });

  it('reads CTT Portugal\'s steps on a parcel CTT Express takes there on Lisbon\'s clock, an hour after the instant CTT Express states', () => {
    const point = (Time: string, Content: string, Status: string | null) => ({ Time, TimeZone: 1, Source: 'Supplier', Content, Status, Location: '' });
    const rows = [
      point('2031-04-14T16:09:23Z', 'Delegación de tránsito,Te entregaremos tu envío lo antes posible.', 'SupplierAndLastMileReceive'),
      point('2031-04-15T08:07:08Z', 'Delegación destino', 'LastMileWarehouseProcess'),
      point('2031-04-15T09:50:38Z', 'En reparto,Tu envío está en reparto, se entregará en el día de hoy.', 'LastMileOutForDelivery'),
      point('2031-04-15T14:36:18Z', 'Entregado,Ya hemos entregado tu envío.', 'LastMileDelivered'),
    ];
    const times = (DestinationCountryCode: string, TrackingNumber = '0082800082801234567890') => parseWanb({ Succeeded: true, Data: { TrackingNumber: number, Match: 'ParcelId',
      Status: 'Delivered', Metadata: { OriginCountryCode: 'CN', DestinationCountryCode, TrackingNumber }, TrackPoints: rows } }, number).events!.map(e => e.time);
    // CTT Express's own scans keep their instant, which its reply gives too.
    expect(times('PT')).toEqual(['2031-04-15T16:36:18+01:00', '2031-04-15T11:50:38+01:00', '2031-04-15T10:07:08+01:00', '2031-04-14T16:09:23Z']);
    expect(times('ES')).toEqual(rows.map((row) => row.Time).reverse());
    expect(times('PT', 'XY987654321098765')).toEqual(rows.map((row) => row.Time).reverse());
    // A step takes over the row stored from it on Madrid's clock.
    const policy = sameInstantIdentityPolicy('wanbexpress', { supportsScanMatching: true })!;
    expect(policy).toMatchObject({ storedSources: ['wanbexpress'], requireProviderCode: false, matchEachScan: true, relabelledFrom: 'Europe/Madrid' });
    expect(DateTime.fromISO('2031-04-15T14:36:18Z', { zone: policy.relabelledFrom! }).toFormat("yyyy-MM-dd'T'HH:mm:ss")).toBe(times('PT')[0]!.slice(0, 19));
    const scan = { stage: 'delivered', description: 'Entregado,Ya hemos entregado tu envío.', location: '', providerCode: 'LastMileDelivered' };
    expect(policy.matches!(scan, { ...scan })).toBe(true);
    for (const other of [{ ...scan, location: 'Lisboa' }, { ...scan, providerCode: 'LastMileReturn' }, { ...scan, description: 'Entregado' }]) expect(policy.matches!(scan, other)).toBe(false);
  });

  it('reads Hermes Germany\'s copies back on the UTC clock Hermes hands WanbExpress, and keeps every other row\'s instant', () => {
    const rows = [
      { Time: '2031-04-13T08:00:00Z', TimeZone: null, Source: 'System', Content: 'Parcel Data Received', Status: 'DataReceived', Location: '' },
      { Time: '2031-04-14T10:33:05Z', TimeZone: 1, Source: 'Supplier', Content: 'Die Sendung wurde Hermes elektronisch angekündigt. Weitere Informationen folgen, sobald Hermes die Sendung erhalten hat.', Status: null, Location: '' },
      { Time: '2031-04-14T11:15:16Z', TimeZone: 1, Source: 'Supplier', Content: 'Die Sendung wird an Hermes weitergeleitet. Weitere Informationen folgen, sobald uns die Sendung erreicht hat.', Status: null, Location: '' },
      { Time: '2031-04-14T11:33:03Z', TimeZone: 8, Source: 'System', Content: 'Parcel received at Example Sorting Centre.', Status: 'OriginalWarehouseReceive', Location: 'Example' },
      { Time: '2031-04-14T11:33:05Z', TimeZone: 8, Source: 'System', Content: 'Parcel processed at Example Sorting Centre.', Status: 'OriginalWarehouseProcess', Location: 'Example' },
      { Time: '2031-04-20T09:00:00Z', TimeZone: 1, Source: 'Supplier', Content: 'Parcel handed over at Example hub', Status: null, Location: '' },
      // Hermes's takeover comes under a code of WanbExpress's, an hour before Hermes's own tracker dates it; another partner's coded row keeps its instant.
      { Time: '2031-04-21T20:34:14Z', TimeZone: 1, Source: 'Supplier', Content: 'Die Sendung wurde von Hermes in Example übernommen und wird für den Weitertransport vorbereitet.', Status: 'SupplierAndLastMileReceive', Location: '' },
      { Time: '2031-04-21T20:31:40Z', TimeZone: 1, Source: 'Supplier', Content: 'Shipment processed', Status: 'SupplierAndLastMileReceive', Location: '' },
    ];
    const events = (courier: string) => parseWanb({ Succeeded: true, Data: { TrackingNumber: number, Match: 'ParcelId', Status: null,
      Metadata: { OriginCountryCode: 'CN', DestinationCountryCode: 'DE', TrackingNumber: courier }, TrackPoints: rows } }, number).events!;
    // Hermes's own tracker dates its pre-advice at the second of the sorting centre's processing, and its forwarding after it.
    // The row stamped to the whole minute, as WanbExpress's agents enter theirs, keeps its instant.
    const hermes = events('H9990000000000000001');
    expect(hermes.map(e => e.time)).toEqual(['2031-04-21T21:34:14Z', '2031-04-21T20:31:40Z', '2031-04-20T09:00:00Z', '2031-04-14T12:15:16Z',
      '2031-04-14T11:33:05Z', '2031-04-14T11:33:05Z', '2031-04-14T11:33:03Z', '2031-04-13T08:00:00Z']);
    expect(hermes.filter(e => e.description!.includes('Hermes')).map(e => [e.time, e.stage, e.stage_source]))
      .toEqual([['2031-04-21T21:34:14Z', 'in_transit', 'carrier'], ['2031-04-14T12:15:16Z', 'in_transit', 'carrier'],
        ['2031-04-14T11:33:05Z', 'registered', 'carrier']]);
    expect(events('XY987654321098765').map(e => e.time)).toEqual(['2031-04-21T20:34:14Z', '2031-04-21T20:31:40Z', '2031-04-20T09:00:00Z',
      '2031-04-14T11:33:05Z', '2031-04-14T11:33:03Z', '2031-04-14T11:15:16Z', '2031-04-14T10:33:05Z', '2031-04-13T08:00:00Z']);
  });

  it('reads GOFO\'s rows in the United States back on Pacific time, three hours after the instant WanbExpress states, and its agents\' as stated', () => {
    const rows = [
      { Time: '2031-01-14T09:20:31Z', TimeZone: 8, Source: 'System', Content: 'Parcel picked up', Status: 'PickUp', Location: 'Example' },
      // The label, at the second of the sorting centre's receipt; it can fall on a whole minute.
      { Time: '2031-01-15T08:41:00Z', TimeZone: -5, Source: 'Supplier', Content: 'Shipping Label Created', Status: 'SupplierDataReceived', Location: '' },
      { Time: '2031-01-15T11:41:00Z', TimeZone: 8, Source: 'System', Content: 'Parcel received at Example Sorting Centre.', Status: 'OriginalWarehouseReceive', Location: 'Example' },
      // Another partner's row, dated on China's clock before the flight.
      { Time: '2031-01-17T03:12:40Z', TimeZone: 8, Source: 'Supplier', Content: 'Parcel departed from the transit facility', Status: null, Location: '' },
      { Time: '2031-01-20T14:05:00Z', TimeZone: -5, Source: 'System', Content: 'Custom clearance completed', Status: 'CustomsCleared', Location: '' },
      { Time: '2031-01-21T21:14:52Z', TimeZone: -5, Source: 'Supplier', Content: 'Arrived at GOFO Regional Hub', Status: null, Location: 'Example' },
      // Whatever offset the row states, its wall clock there is Pacific time's, in summer too.
      { Time: '2031-07-02T21:14:52Z', TimeZone: -4, Source: 'Supplier', Content: 'Departed GOFO Regional Hub', Status: null, Location: 'Example' },
    ];
    const events = (courier: string) => parseWanb({ Succeeded: true, Data: { TrackingNumber: number, Match: 'ParcelId', Status: null,
      Metadata: { OriginCountryCode: 'CN', DestinationCountryCode: 'US', TrackingNumber: courier }, TrackPoints: rows } }, number).events!;
    const times = events('GFUS01099999999999').map((event) => [event.time, event.stage]);
    expect(times).toEqual([['2031-07-03T00:14:52Z', 'in_transit'], ['2031-01-22T00:14:52Z', 'in_transit'], ['2031-01-20T14:05:00Z', 'in_transit'], ['2031-01-17T03:12:40Z', 'in_transit'],
      ['2031-01-15T11:41:00Z', 'accepted'], ['2031-01-15T11:41:00Z', 'registered'], ['2031-01-14T09:20:31Z', 'accepted']]);
    // On a parcel another courier delivers, the rows keep the instants WanbExpress states.
    expect(events('XY987654321098765').map((event) => event.time)).toContain('2031-01-21T21:14:52Z');
  });

  it('reads Posti\'s sentences on a parcel to Finland back on the UTC clock Posti hands WanbExpress, and shows them on Finland\'s', () => {
    const point = (Time: string, Content: string, TimeZone = 2) => ({ Time, TimeZone, Source: 'Supplier', Content, Status: null, Location: '' });
    const rows = [
      point('2031-02-10T09:12:40Z', 'Arrived at sorting center'),
      point('2031-02-11T16:20:31Z', 'The item is in sorting.'),
      point('2031-02-12T03:44:18Z', 'The item is in transport.'),
      point('2031-07-02T05:08:27Z', 'The item has a reservation at a Posti outlet or Posti parcel locker.', 3),
    ];
    const times = (DestinationCountryCode: string, TrackingNumber: string) => parseWanb({ Succeeded: true, Data: { TrackingNumber: number, Match: 'ParcelId', Status: null,
      Metadata: { OriginCountryCode: 'CN', DestinationCountryCode, TrackingNumber }, TrackPoints: rows } }, number).events!.map(e => e.time);
    // Posti's digits are UTC, read by WanbExpress as Finland's: two hours early in winter, three in summer.
    const read = ['2031-07-02T11:08:27+03:00', '2031-02-12T07:44:18+02:00', '2031-02-11T20:20:31+02:00', '2031-02-10T09:12:40Z'];
    expect(times('FI', 'JJFI99999999999999999')).toEqual(read);
    // Posti's SSCC numbers have a shape other posts share.
    expect(times('FI', '00364999999999999991')).toEqual(read);
    for (const [country, courier] of [['FI', 'XY987654321098765'], ['SE', '00364999999999999991']] as const) {
      expect(times(country, courier)).toEqual(rows.map((row) => row.Time).reverse());
    }
  });

  it('finds a parcel under the Cainiao Express number it was relabelled with, bound as its courier number', async () => {
    const courier = 'DOFR9990000000001HD';
    const relabelled = () => {
      const value = found();
      Object.assign(value.Data, { TrackingNumber: courier, Match: 'ParcelTrackingNumber', Status: 'InTransit' });
      Object.assign(value.Data.Metadata, { TrackingNumber: courier, ShippingServiceId: 'COE_STD_PH', DestinationCountryCode: 'FR' });
      value.Data.TrackPoints.pop();
      return value;
    };
    const result = parseWanb(relabelled(), courier.toLowerCase());
    expect(result).toMatchObject({ current_stage: 'registered', destination_country: 'FR', events: [{ stage: 'registered' }] });
    expect(result.delivery_tracking_number).toBeUndefined();
    // Another courier number under that match, a reference, or the parcel id matched as a courier number stays inconclusive.
    const other = relabelled(); Object.assign(other.Data.Metadata, { TrackingNumber: 'DOFR9990000000002HD' });
    const reference = relabelled(); reference.Data.Match = 'ReferenceId';
    const parcelReference = relabelled(); parcelReference.Data.Match = 'ParcelReferenceId';
    for (const value of [other, reference, parcelReference]) expect(() => parseWanb(value, courier)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const parcel = found(); parcel.Data.Match = 'ParcelTrackingNumber';
    expect(() => parseWanb(parcel, number)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const input of ['DOFR999000000001HD', 'DEFR9990000000001HD', '1234567890']) {
      expect(() => parseWanb(relabelled(), input)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    // The last-mile panel, asked under the courier number, names Cainiao Express's network in France: the parcel's
    // delivery carrier, which the host then asks about the same number.
    const fetcher = vi.fn<typeof fetch>(async () => reply({ Succeeded: true,
      Data: { Id: 'SAMPLE', Name: 'Cainiao France', Tel: '0000', OfficialWebSite: 'http://www.cainiao.com' }, Error: null }));
    const browser = new TrawlClient('http://browser.test', async (_url, init) => {
      expect(JSON.parse(String(init?.body))).toMatchObject({ url: `https://tracking.wanbexpress.com/?trackingNumbers=${courier}` });
      return reply({ tier: 3, statusCode: 200, html: '', capturedResponses: [capture(relabelled(), 200, courier)] });
    });
    const carrier = adapter({ env: {}, fetcher, trawl: browser, browserExecutablePath: null, recorder: NOOP_RECORDER });
    const tracked = await carrier.track({ number: courier }, { budgetMs: 8000 });
    expect(tracked).toMatchObject({ current_stage: 'registered', delivery_carrier: 'aliexpress' });
    expect(tracked.delivery_tracking_number).toBeUndefined();
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([`${COURIER_API}?shippingServiceId=COE_STD_PH&trackingNumber=${courier}`]);
    expect(deliveryHandoff('wanbexpress', courier, tracked)).toEqual({ carrier: 'aliexpress', number: courier, basis: 'partner' });
    // Recognition asks only about the parcel id: the courier number is Cainiao's to recognize.
    await expect(carrier.recognize!(courier)).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('stages the last-mile partner\'s scans by iMile\'s sentences, a run that never reached the parcel as a delay', () => {
    const point = (Time: string, Content: string, Status: string | null = null) => ({ Time, TimeZone: 2, Content, Status, Location: '' });
    const result = parseWanb({ Succeeded: true, Data: { TrackingNumber: number, Match: 'ParcelId', Status: null, Metadata: null, TrackPoints: [
      point('2031-04-20T09:00:00Z', '【Sample DC】Received.'),
      point('2031-04-20T17:00:00Z', '【Sample DS】Arrived.'),
      point('2031-04-21T03:30:00Z', '【Sample DS】Dispatch task assigned to DA.'),
      point('2031-04-21T12:59:00Z', '【Sample DS】Shipment out for delivery.', 'LastMileDeliveryReady'),
      point('2031-04-21T18:48:00Z', '<Route not completed>'),
      point('2031-04-21T19:36:00Z', '【Sample DS】 Back To DS.'),
      point('2031-04-21T19:46:00Z', 'Scheduled to <2031-04-23> .'),
    ] } }, number);
    // The run ended before it reached the parcel, so no door was tried, and the parcel is back at the station; the day
    // booked for the next run moves nothing.
    expect(result.current_stage).toBe('in_transit');
    expect(result.events?.map((event) => [event.stage, event.stage_source])).toEqual([
      [undefined, undefined], ['in_transit', 'carrier'], ['in_transit', 'carrier'], ['out_for_delivery', 'carrier'],
      ['in_transit', 'carrier'], ['in_transit', 'carrier'], ['in_transit', 'carrier'],
    ]);
    // After the driver's failed attempt, the return to the station is that attempt told again.
    const attempted = parseWanb({ Succeeded: true, Data: { TrackingNumber: number, Match: 'ParcelId', Status: null, Metadata: null, TrackPoints: [
      point('2031-04-21T12:59:00Z', '【Sample DS】Shipment out for delivery.', 'LastMileDeliveryReady'),
      point('2031-04-21T18:48:00Z', 'User not at home'),
      point('2031-04-21T19:36:00Z', '【Sample DS】 Back To DS.'),
    ] } }, number);
    expect(attempted.events?.map((event) => [event.stage, event.stage_source])).toEqual([
      ['failed_attempt', 'none'], ['failed_attempt', 'carrier'], ['out_for_delivery', 'carrier'],
    ]);
    // The app reviews stored wordings by the same map.
    expect(statusMap.stage(null, '【sample ds】 back to ds.')).toBe('failed_attempt');
    expect(statusMap.stage(null, '【sample ds】 back at the delivery station.')).toBe('failed_attempt');
    expect(statusMap.stage('LastMileDeliveryReady', '【sample ds】shipment out for delivery.')).toBe('out_for_delivery');
    // Lines from before the run filed under the run's code stay in transit: iMile naming the delivery associate, and
    // Relay's route booked for the parcel, as Relay's own map reads its code `scheduled`.
    expect(wanbStage('LastMileDeliveryReady', '【Sample DS】Dispatch task assigned to DA.')).toBe('in_transit');
    expect(wanbStage('LastMileDeliveryReady', 'Dispatch task assigned to DA.')).toBe('in_transit');
    expect(wanbStage('LastMileDeliveryReady', 'Scheduled for delivery')).toBe('in_transit');
    // GOFO's depot in the Netherlands prepares the parcel minutes before its round.
    expect(wanbStage('LastMileDeliveryReady', 'Preparing for delivery')).toBe('in_transit');
    // Evri's van leaves for the courier at night, before the local depot takes the parcel in.
    expect(wanbStage('LastMileDeliveryReady', 'This parcel is on its way to the courier')).toBe('in_transit');
    expect(wanbStage('LastMileOutForDelivery', 'Out for delivery with the courier')).toBe('out_for_delivery');
    expect(wanbStage(null, 'scheduled to <2031-04-23> .')).toBeNull();
    // The recipient's change of address, at the minute of a failed attempt, moves nothing either.
    expect(statusMapAnswer({ carrier: 'wanbexpress', providerCode: null,
      description: 'Your shipment address has been updated successfully , we wil arrange delivery according to new address' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage it had/) });
    // DHL's note that the recipient chose a preferred place, relayed between the flight's departure and arrival.
    expect(statusMapAnswer({ carrier: 'wanbexpress', providerCode: null,
      description: 'A preferred location was designated as a reception option for this shipment.' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage it had/) });
    // And closes it as a gap that keeps the stage before it, whatever day it names.
    expect(statusMapAnswer({ carrier: 'wanbexpress', providerCode: null, description: 'Scheduled to <2031-04-23> .' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage it had/) });
    expect(statusMapAnswer({ carrier: 'wanbexpress', providerCode: null, description: 'Sample wording' }).kind).toBe('unknown');
    // A US partner's codeless scans between its receipt and the run.
    expect(wanbStage(null, 'In Processing at Transit Facility.')).toBe('in_transit');
    // An acceptance scan between the sorting centre's processing and its departure carries the parcel on.
    expect(wanbStage(null, 'A-Scan: shipment in international transit')).toBe('in_transit');
    expect(statusMap.stage(null, 'in transit to next facility.')).toBe('in_transit');
    expect(statusMap.stage(null, 'The item has a reservation at a Posti outlet or Posti parcel locker.')).toBe('in_transit');
    expect(wanbStage(null, 'Departed from the sorting center')).toBe('in_transit');
    expect(wanbStage(null, 'Your shipment has arrived at sorting center')).toBe('in_transit');
    expect(wanbStage(null, 'Arrived at sorting center')).toBe('in_transit');
    // Cainiao's last-mile lines, relayed without codes: the delivery carrier's acceptance is the journey going on.
    expect(wanbStage(null, 'Shipment order created')).toBe('registered');
    expect(wanbStage(null, 'Your shipment has been processed at sorting center and ready for shipping')).toBe('in_transit');
    expect(wanbStage(null, 'Your shipment has been accepted by delivery carrier')).toBe('in_transit');
    // The handover to DPD for the last mile carries the parcel on; DPD's own scans accept it.
    expect(wanbStage(null, 'Parcel handed to DPD')).toBe('in_transit');
    // A round filed as waiting for collection is the round; the code still reads other words.
    expect(wanbStage('LastMileWaitForCollection', 'Out of delivery')).toBe('out_for_delivery');
    // The way back to the sender, which the words alone read as transit.
    expect(wanbStage('LastMileReturn', 'Back to sender in transit')).toBe('exception');
    expect(wanbStage('LastMileReturn', 'Back to Sender: delivered to sender')).toBe('returned');
    expect(wanbStage('LastMileWaitForCollection', 'Your package has been processed by the courier. We will notify you when it is ready for pickup at the point.')).toBe('in_transit');
    expect(wanbStage('LastMileInTransit', 'Out for Delivery, Parcel is at courier, delivery expected soon.')).toBe('out_for_delivery');
    expect(wanbStage('LastMileInTransit', 'In transit along Poste Italiane’s logistic network')).toBe('in_transit');
    expect(wanbStage('LastMileWaitForCollection', 'Placed in Parcelshop/Parcel locker')).toBe('ready_for_pickup');
    // The origin's processing centre, the destination's customs, then the last-mile partner's collection after the
    // clearance, which carries the parcel on rather than accepting it.
    expect(wanbStage(null, 'processing center collecting')).toBe('in_transit');
    expect(wanbStage(null, 'Arrive dest customs')).toBe('customs');
    // J&T Express Germany's parcel back at a hub after a round: it can go out again, and its return has rows of its own.
    expect(wanbStage(null, 'Ihre Sendung ist zu [Sample HUB] zurückgekehrt.')).toBe('in_transit');
    // A connecting airport's uncoded copies of the line-haul's arrival and departure, and the last-mile partner's depot
    // receipt, carry the parcel on, and the app closes them by the map.
    for (const wording of ['Parcel arrives at Transit Airport, Parcel Arrival', 'Parcel is leaving Transit Airport, Parcel Leaving Port',
      'Shipment Received in Depot', 'Arrived to HU HUB']) {
      expect(statusMapAnswer({ carrier: 'wanbexpress', providerCode: null, description: wording }), wording)
        .toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // The British last mile's record of the parcel's data, at that receipt and again after the round, moves nothing.
    expect(statusMapAnswer({ carrier: 'wanbexpress', providerCode: null, description: 'Shipment Data Processed' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage it had/) });
    // The origin's export inspection, coded, before the line-haul agent's departure: the journey goes on.
    expect(wanbStage('CustomsArrival', 'Customs inspection has not yet released')).toBe('in_transit');
    // The destination's customs agent has the parcel: customs, unlike the origin's inspection above.
    expect(wanbStage('InCustomsArrival', 'Customs clearance agent received the shipment in destination country.')).toBe('customs');
    // Its clearance done, then the airline's freight station with the cargo ready for the line: nothing for the recipient to collect.
    expect(wanbStage('InCustomsCleared', 'Custom clearance completed')).toBe('in_transit');
    expect(statusMapAnswer({ carrier: 'wanbexpress', providerCode: null, description: 'The freight station has issued a pick-up notice' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(wanbStage(null, 'The parcel has been successfully picked up and is being prepared for transportation.')).toBe('in_transit');
    expect(wanbStage(null, 'The parcel arrives at the distribution center and is prepared for transport to the next destination.')).toBe('in_transit');
    // Waiting at the sorting centre for the partner that delivers it.
    expect(statusMapAnswer({ carrier: 'wanbexpress', providerCode: null, description: 'Parcel is ready for hand over to distributor' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    for (const wording of ['In Transit to Next Facility', 'It is currently in transit to the next facility', 'The package is being transferred to the next facility',
      'Parcel departed from Facility.', 'Parcel received by local Facility.', 'Parcel received by destination facility.', 'In transit to destination facility',
      'Arrival at destination facility']) {
      expect(statusMapAnswer({ carrier: 'wanbexpress', providerCode: null, description: wording }), wording).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // A partner's announcement other trackers relay too reads as they read it, through the shared map.
    const announced = 'Your package is being prepared by the sender and will be handed over to us soon';
    expect(wanbStage(null, announced)).toBe('registered');
    expect(['wanbexpress', 'yunexpress', 'unknown'].map((carrier) => statusMapAnswer({ carrier, providerCode: null, description: announced })))
      .toEqual(Array(3).fill({ kind: 'mapped', stage: 'registered' }));
    expect(wanbStage('LastMileNew', 'In Transit to Next Facility.')).toBeUndefined();
    // A partner's pre-advice beside the parcel's data, before the sorting centre has it.
    expect(statusMapAnswer({ carrier: 'wanbexpress', providerCode: null, description: "Order information received. We're expecting your parcel to arrive with us." }))
      .toEqual({ kind: 'mapped', stage: 'registered' });
    // InPost's lines on a parcel to the UK before the sorting centre has it: announced, then in hand, and a
    // note on the recipient's account that moves nothing, nor does the one on the locker they chose.
    expect(wanbStage(null, 'Your parcel is on its way to InPost. Please check back for updates')).toBe('registered');
    expect(wanbStage(null, "We're expecting your parcel from your sender. We will provide updates here once we receive it")).toBe('registered');
    expect(wanbStage(null, 'We have your parcel. Please check back for updates')).toBe('accepted');
    expect(wanbStage(null, "We'll apply your My Account preferences to this parcel delivery")).toBeNull();
    expect(statusMapAnswer({ carrier: 'wanbexpress', providerCode: null, description: "We'll apply your My Account preferences to this parcel delivery" }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage it had/) });
    expect(wanbStage(null, 'Your parcel will be delivered to your chosen InPost Locker. We will send you a collection code when your parcel can be collected')).toBeNull();
    // A partner's missed round, the parcel left at a parcel shop, its sorting centre without a code, its pre-advice in other
    // words, and its courier's call to the recipient, which moves nothing.
    expect(wanbStage('LastMileDeliveryTried', 'Consignee absent, Consignee could not be found.')).toBe('failed_attempt');
    expect(wanbStage('LastMileWaitForCollection', 'Placed in Parcelshop/Parcel locker')).toBe('ready_for_pickup');
    expect(wanbStage(null, 'Shipment arrived to sorting centre / Shipment in the sorting centre')).toBe('in_transit');
    expect(wanbStage(null, 'Your parcel will soon be handed over to us! It is being prepared by the sender.')).toBe('registered');
    // The collection from the sender still to come, not the recipient's.
    expect(statusMapAnswer({ carrier: 'wanbexpress', providerCode: null, description: 'Preparing for customer collection' }))
      .toEqual({ kind: 'mapped', stage: 'registered' });
    // USPS's shipping partner on a line into the United States, before the flight: the journey goes on.
    for (const wording of ['Picked up by Shipping Partner', 'Arrived Shipping Partner Facility', 'Departed Shipping Partner Facility']) {
      expect(wanbStage(null, wording), wording).toBe('in_transit');
    }
    // DHL eCommerce's hand-over in the United States and USPS's sorting after it; then its post office takes the parcel in
    // before the round, under the code of a parcel that waits for its recipient.
    for (const wording of ['TENDERED TO DELIVERY SERVICE PROVIDER, ALLOW 1-3 DAYS FOR UPDATES FOR PACKAGES WITHIN THE US',
      'PROCESSED THROUGH USPS SORT FACILITY', 'DEPARTURE ORIGIN DHL ECOMMERCE FACILITY',
      'ARRIVAL DESTINATION DHL ECOMMERCE FACILITY']) expect(wanbStage(null, wording), wording).toBe('in_transit');
    expect(wanbStage(null, 'LABEL CREATED')).toBe('registered');
    expect(wanbStage('LastMileWaitForCollection', 'ARRIVAL AT POST OFFICE')).toBe('in_transit');
    expect(statusMapAnswer({ carrier: 'wanbexpress', providerCode: null, description: 'Consignee Contacted' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage it had/) });
  });

  it('puts right DHL\'s relayed text whose UTF-8 was read as Latin-1, and stages its round that did not deliver as a failed attempt', () => {
    const point = (Time: string, Content: string, Status: string | null, Location = '') => ({ Time, TimeZone: 1, Content, Status, Location });
    const result = parseWanb({ Succeeded: true, Data: { TrackingNumber: number, Match: 'ParcelId', Status: null, Metadata: null, TrackPoints: [
      point('2031-04-20T14:00:00Z', 'Unfortunately, the delivery of the shipment was not possible.', 'LastMileDeliveryFailed'),
      point('2031-04-20T19:00:00Z', 'The shipment has been processed in the parcel center of origin', null, 'MÃ¼sterstadt, Germany'),
      point('2031-04-22T04:00:00Z', 'The shipment arrived in the region of recipient and will be transported to the delivery base in the next step.', null, 'GroÃ\u009fdorf, Germany'),
      point('2031-04-22T05:00:00Z', 'The shipment has been postponed and will probably be delivered on the next working day', null),
      point('2031-04-23T06:00:00Z', 'The shipment has been loaded onto the delivery vehicle. Delivery is expected to take place today.', null),
    ] } }, number);
    expect(result.events?.map((event) => [event.stage, event.location])).toEqual([
      ['out_for_delivery', undefined], ['in_transit', undefined], ['in_transit', 'Großdorf, Germany'],
      ['in_transit', 'Müsterstadt, Germany'], ['failed_attempt', undefined],
    ]);
    expect(statusMapAnswer({ carrier: 'wanbexpress', providerCode: 'LastMileDeliveryFailed', description: 'Unfortunately, the delivery of the shipment was not possible.' }))
      .toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    for (const description of ['The shipment has been postponed and will probably be delivered on the next working day',
      'Your shipment could unfortunately not be delivered today due to unexpected circumstances such as illness, accident, or overtime. A new delivery attempt will be made on the next business day.']) {
      expect(statusMapAnswer({ carrier: 'wanbexpress', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });

  it('reads the way back by its codes whatever the partner words it as, a parcel lost, and a failed attempt before the parcel shop', () => {
    const point = (Time: string, Content: string, Status: string | null = null) => ({ Time, TimeZone: 1, Content, Status, Location: '' });
    const stages = (...rows: object[]) => parseWanb({ Succeeded: true, Data: { TrackingNumber: number, Match: 'ParcelId', Status: null, Metadata: null, TrackPoints: rows } }, number);
    const back = stages(
      point('2031-02-10T09:00:00Z', 'Unsuccessful Delivery'),
      point('2031-02-10T09:00:00Z', 'Prepared for Self-collecting by Consignee'),
      point('2031-02-20T09:00:00Z', 'The recipient has not picked up the shipment from Packstation within the storage period. The shipment will be returned to the sender.', 'LastMileReturn'),
      point('2031-02-21T09:00:00Z', 'The shipment was prepared for onward transport.', 'LastMileReturn'),
      point('2031-02-23T09:00:00Z', 'The shipment has been delivered directly from the parcel center to the business customer.', 'LastMileReturn'),
    );
    expect(back.events!.map(event => [event.stage, event.return_state])).toEqual([['returned', undefined], ['exception', 'under_way'],
      ['exception', 'under_way'], ['ready_for_pickup', undefined], ['failed_attempt', undefined]]);
    expect(back.current_stage).toBe('returned');
    // Relay's last attempt comes before the parcel leaves, and the sorting centre can send a parcel back itself.
    const relay = [point('2031-02-10T09:00:00Z', 'Maximum delivery attempts reached', 'LastMileReadyReturn'),
      point('2031-02-12T09:00:00Z', 'Parcel returned to Relay Hub', 'LastMileReturnReceive')];
    expect(stages(...relay)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(stages(...relay, point('2031-02-14T09:00:00Z', 'Parcel returned to the sender', 'LastMileReturn')).events!
      .map(event => [event.stage, event.return_state])).toEqual([['returned', undefined], ['exception', 'under_way'], ['exception', undefined]]);
    expect(stages(point('2031-02-10T09:00:00Z', 'Return started', 'OriginalWarehouseReturn'), point('2031-02-11T09:00:00Z', 'Returned', 'OriginalWarehouseReturn'))
      .events!.map(event => [event.stage, event.return_state])).toEqual([['returned', undefined], ['exception', 'under_way']]);
    // Poste Italiane's scans keep their codes on the way back, and the summary with them.
    const italian = [point('2031-02-10T09:00:00Z', 'Out for delivery', 'LastMileOutForDelivery'),
      point('2031-02-11T09:00:00Z', 'Back to Sender for reason: wrong recipient address or address related problem', 'LastMileDeliveryTried'),
      point('2031-02-12T09:00:00Z', 'Back to sender in transit', 'LastMileReturn'),
      point('2031-02-13T09:00:00Z', 'Out for delivery', 'LastMileOutForDelivery')];
    const summarized = (Status: string, ...rows: object[]) => parseWanb({ Succeeded: true, Data: { TrackingNumber: number, Match: 'ParcelId', Status, Metadata: null, TrackPoints: rows } }, number);
    expect(summarized('OutForDelivery', ...italian)).toMatchObject({ current_stage: 'exception', status: 'exception',
      events: [{ stage: 'exception' }, { stage: 'exception', return_state: 'under_way' }, { stage: 'failed_attempt' }, { stage: 'out_for_delivery' }] });
    expect(summarized('Delivered', ...italian, point('2031-02-14T09:00:00Z', 'Delivered by post man', 'LastMileDelivered')))
      .toMatchObject({ current_stage: 'returned', status: 'exception' });
    expect(stages(point('2031-02-01T09:00:00Z', 'Departed USPS Regional Facility'), point('2031-05-01T09:00:00Z', 'Parcel Lost', 'LastMileLost')))
      .toMatchObject({ current_stage: 'exception', events: [{ stage: 'exception' }, {}] });
  });

  it('reads the partners\' rounds in the UK, France and Japan, without the empty field joined to a line\'s end', () => {
    const point = (Time: string, Content: string) => ({ Time, TimeZone: 0, Content, Status: null, Location: '' });
    const { events } = parseWanb({ Succeeded: true, Data: { TrackingNumber: number, Match: 'ParcelId', Status: null, Metadata: null, TrackPoints: [
      point('2031-03-01T06:00:00Z', "Your parcel is at the delivery depot and we'll let you know when it's out for delivery,null"),
      point('2031-03-01T07:00:00Z', 'Your parcel is on its way to you today,'),
      point('2031-03-01T08:00:00Z', 'Your local courier will deliver your parcel between 13:05 and 14:05 today'),
      point('2031-03-01T09:00:00Z', 'The item has been received by the courier and will be out for delivery soon.'),
      point('2031-03-01T10:00:00Z', 'Delivery 09:00 - 11:00 today'),
      point('2031-03-02T06:00:00Z', 'Votre envoi est sur son site de distribution. Nous le préparons pour le mettre en livraison.'),
      point('2031-03-03T06:00:00Z', '保管中'),
      point('2031-03-03T07:00:00Z', '配達中'),
      point('2031-03-03T08:00:00Z', 'ETA of delivery'),
    ] } }, number);
    expect(events!.map(event => event.stage).reverse()).toEqual(
      ['in_transit', 'out_for_delivery', 'out_for_delivery', 'out_for_delivery', 'out_for_delivery', 'out_for_delivery', 'in_transit', 'out_for_delivery', undefined]);
    expect(events!.map(event => event.description)).toContain('Your parcel is on its way to you today');
    expect(() => parseWanb({ Succeeded: true, Data: { TrackingNumber: number, Match: 'ParcelId', Status: null, Metadata: null, TrackPoints: [
      point('2031-03-01T06:00:00Z', ' , ')] } }, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps the courier\'s number and names the courier the last-mile panel gives for the shipping service', async () => {
    const courierNumber = '0082800082801234567890';
    const relabelled = () => { const value = found(); Object.assign(value.Data.Metadata, { TrackingNumber: courierNumber, ShippingServiceId: 'SAMPLE_ES_48H' }); return value; };
    const courier = (Name: string, OfficialWebSite = '') => ({ Succeeded: true, Data: { Id: 'SAMPLE', Name, Tel: '0000', OfficialWebSite }, Error: null });
    const track = async (panel: () => Promise<Response>, payload: unknown = relabelled()) => {
      const fetcher = vi.fn<typeof fetch>(panel);
      const trawl = new TrawlClient('http://browser.test', async () => reply({ tier: 3, statusCode: 200, html: '', capturedResponses: [capture(payload)] }));
      const result = await adapter({ env: {}, fetcher, trawl, browserExecutablePath: null, recorder: NOOP_RECORDER }).track({ number }, { budgetMs: 8000 });
      return { result, fetcher };
    };
    const named = await track(async () => reply(courier('CTT Express', 'https://www.cttexpress.com/')));
    expect(named.result).toMatchObject({ delivery_carrier: 'ctt-express', delivery_tracking_number: courierNumber });
    expect(String(named.fetcher.mock.calls[0]![0])).toBe(`${COURIER_API}?shippingServiceId=SAMPLE_ES_48H&trackingNumber=${courierNumber}`);
    // A courier the catalog does not know, or whose rules refuse the number, stays unnamed; so does Cainiao's
    // network in France on a number that is not its own.
    for (const name of ['Sample Courier', 'Royal Mail', 'Cainiao France']) {
      const { result } = await track(async () => reply(courier(name)));
      expect(result.delivery_tracking_number).toBe(courierNumber);
      expect(result).not.toHaveProperty('delivery_carrier');
    }
    // The panel only adds the courier: its failure or an empty answer leaves the tracking.
    for (const panel of [async () => new Response('', { status: 500 }), async () => reply({ Succeeded: true, Data: null }), async () => { throw new TypeError('offline'); }]) {
      const { result } = await track(panel);
      expect(result).toMatchObject({ current_stage: 'delivered', delivery_tracking_number: courierNumber });
      expect(result).not.toHaveProperty('delivery_carrier');
    }
    // A parcel relabelled for Cainiao Express in France names it by the panel's name for it.
    const cainiao = found(); Object.assign(cainiao.Data.Metadata, { TrackingNumber: 'CNFR9990000000001HD', ShippingServiceId: 'COE_STD_PH' });
    const relabelledForCainiao = await track(async () => reply(courier('Cainiao France', 'http://www.cainiao.com')), cainiao);
    expect(relabelledForCainiao.result).toMatchObject({ delivery_carrier: 'aliexpress', delivery_tracking_number: 'CNFR9990000000001HD' });
    // Without a service, or with the parcel's own number shown, there is no panel to ask.
    const own = found(); Object.assign(own.Data.Metadata, { TrackingNumber: number, ShippingServiceId: 'SAMPLE_ES_48H' });
    expect(parseWanb(own, number)).not.toHaveProperty('delivery_tracking_number');
    const unnamed = relabelled(); delete (unnamed.Data.Metadata as Record<string, unknown>).ShippingServiceId;
    const { result, fetcher } = await track(async () => reply(courier('CTT Express')), unnamed);
    expect(result.delivery_tracking_number).toBe(courierNumber);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps the newest scan\'s stage under a summary in transit until a scan moves the parcel past its acceptance', () => {
    const point = (Time: string, Content: string, Status: string) => ({ Time, TimeZone: 8, Content, Status, Location: 'Example' });
    const data = { Time: '2031-04-12T13:11:54Z', TimeZone: 8, Content: 'Parcel Data Received', Status: 'DataReceived', Location: '' };
    const received = point('2031-04-16T08:27:50Z', 'Parcel received at Example Sorting Centre.', 'OriginalWarehouseReceive');
    const parse = (...TrackPoints: object[]) => parseWanb({ Succeeded: true, Data: { TrackingNumber: number, Match: 'ParcelId', Status: 'InTransit',
      Metadata: null, TrackPoints } }, number);
    // The sorting centre's receipt is the newest scan's stage, so no row of the summary's repeats it in transit.
    expect(parse(data, received)).toMatchObject({ status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier',
      last_status_text: 'Parcel received at Example Sorting Centre.' });
    expect(parse(data)).toMatchObject({ current_stage: 'registered' });
    // Once a scan has moved it on, the summary stands.
    const processed = point('2031-04-16T08:27:55Z', 'Parcel processed at Example Sorting Centre.', 'OriginalWarehouseProcess');
    expect(parse(data, received, processed)).toMatchObject({ current_stage: 'in_transit', current_stage_source: 'carrier' });
  });

  it('numbers scans at one instant in the order the tracker lists them, oldest first', () => {
    const value = found();
    value.Data.TrackPoints.splice(1, 0, { Time: '2031-04-17T08:00:00Z', TimeZone: 8, Content: 'Departed origin facility', Status: 'Departed', Location: '' },
      { Time: '2031-04-17T08:00:00Z', TimeZone: 8, Content: 'Flight departed', Status: 'FlightDeparted', Location: '' });
    expect(parseWanb(value, number).events?.map(event => event.description)).toEqual(['Parcel has been delivered.', 'Flight departed', 'Departed origin facility', 'Parcel Data Received']);
  });

  it('leaves out the linehaul agent, the label\'s system and the country a partner names before the parcel is handed over, which are not places', () => {
    const value = found();
    value.Data.TrackPoints.splice(1, 0,
      { Time: '2031-04-16T11:00:00Z', TimeZone: 8, Content: 'Your package is being prepared by the sender and will be handed over to us soon', Status: '', Location: 'US' },
      { Time: '2031-04-17T07:00:00Z', TimeZone: 8, Content: 'Shipping Label Created', Status: 'SupplierDataReceived', Location: 'SYSTEM' },
      { Time: '2031-04-17T08:00:00Z', TimeZone: 8, Content: 'Parcel departure in Yiwu Sorting Centre.', Status: 'OriginalWarehouseDeparture', Location: 'Yiwu' },
      { Time: '2031-04-17T20:00:00Z', TimeZone: 8, Content: 'Parcel departure in Transit Facility, Parcel Departure', Status: 'LinehaulAgencyDeparture', Location: 'Linehaul Agent' });
    expect(parseWanb(value, number).events?.map(event => [event.stage, event.location])).toEqual([
      ['delivered', 'Example City'], ['in_transit', undefined], ['in_transit', 'Yiwu'], ['registered', undefined], ['registered', undefined], ['registered', undefined]]);
  });

  it('keeps verification, missing parcels and changed schemas distinct', () => {
    expect(() => parseWanb(challenge, number)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseWanb(missing, unknown)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const falseMissing = { ...missing, Data: { ...missing.Data, Metadata: {} } };
    expect(() => parseWanb(falseMissing, unknown)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const value of [null, [], {}, { Succeeded: true, Data: {} }]) expect(() => parseWanb(value, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const invalid = found(); invalid.Data.TrackPoints[0]!.Time = '2031-04-16T10:00:00';
    expect(() => parseWanb(invalid, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('recovers in TRAWL while retaining the initial challenge and using the final bound response', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => reply(challenge));
    const browserFetcher = vi.fn<typeof fetch>(async (_url, init) => {
      const request = JSON.parse(String(init?.body));
      expect(request).toMatchObject({ skipHttp: true, maxTier: 3, captureResponses: [API] });
      expect(request.maxTimeout).toBeLessThan(8000);
      expect(init?.signal).toBeDefined();
      return reply({ tier: 3, statusCode: 200, html: '', capturedResponses: [capture(challenge), capture(found())] });
    });
    const recorded: unknown[] = [];
    const carrier = adapter({ env: {}, fetcher, trawl: new TrawlClient('http://browser.test', browserFetcher), browserExecutablePath: null,
      recorder: { ...NOOP_RECORDER, step: event => { recorded.push(event); } } });
    await expect(carrier.track({ number }, { budgetMs: 8000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(recorded).toMatchObject([{ step: 'trawl', outcome: 'ok' }]);
    expect(fetcher).not.toHaveBeenCalled();
    expect(browserFetcher).toHaveBeenCalledTimes(1);
  });

  it('never launches a browser during HTTP recognition and refuses unmatched, truncated and finally challenged captures', async () => {
    const trawl = new TrawlClient('http://browser.test', vi.fn<typeof fetch>());
    const environment = { env: {}, fetcher: vi.fn<typeof fetch>(async () => reply(challenge)), trawl, browserExecutablePath: null, recorder: NOOP_RECORDER };
    await expect(adapter(environment).recognize!(number)).rejects.toMatchObject({ kind: 'challenge' });
    for (const [captures, kind] of [
      [[capture(found(), 200, unknown)], 'challenge'],
      [[capture(found()), capture(challenge)], 'challenge'],
      [[{ ...capture(found()), truncated: true }], 'transport'],
      [[capture(found(), 429)], 'rate_limited'],
      [[capture(found(), 403)], 'challenge'],
    ] as const) {
      const browser = new TrawlClient('http://browser.test', async () => reply({ tier: 3, statusCode: 200, html: '', capturedResponses: captures }));
      await expect(adapter({ ...environment, trawl: browser }).track({ number }, { budgetMs: 8000 })).rejects.toMatchObject({ kind });
    }
    await expect(adapter(environment).track({ number }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
  });

  describe('fallback proxy', () => {
    const PROXY = 'http://relay.internal:3128';
    const scrape = (...replies: unknown[][]) => {
      const fetcher = vi.fn<typeof fetch>();
      for (const captures of replies) fetcher.mockResolvedValueOnce(reply({ tier: 3, statusCode: 200, html: '', capturedResponses: captures }));
      return fetcher;
    };
    const sent = (fetcher: { mock: { calls: unknown[][] } }) => fetcher.mock.calls
      .map(call => JSON.parse(String((call[1] as RequestInit).body)) as { proxy?: string; maxTimeout: number });
    const setup = (fetcher: typeof fetch, env: Record<string, string> = { WANBEXPRESS_FALLBACK_PROXY_URL: ` ${PROXY} ` }) => {
      const records: unknown[] = [];
      const carrier = adapter({ env, fetcher: vi.fn<typeof fetch>(async () => reply(challenge)), trawl: new TrawlClient('http://browser.test', fetcher),
        browserExecutablePath: null, recorder: { ...NOOP_RECORDER, step: event => { records.push(event); } } });
      return { carrier, records };
    };

    it('reads once more through the proxy only after the service\'s own read is refused, and records each read\'s route', async () => {
      const fetcher = scrape([capture(challenge)], [capture(challenge), capture(found())]);
      const { carrier, records } = setup(fetcher);
      await expect(carrier.track({ number }, { budgetMs: 20_000 })).resolves.toMatchObject({ current_stage: 'delivered' });
      const [own, proxied] = sent(fetcher);
      expect([own!.proxy, proxied!.proxy]).toEqual([undefined, PROXY]);
      // The first read leaves the proxy half of the time.
      expect(own!.maxTimeout).toBeLessThanOrEqual(8000);
      expect(proxied!.maxTimeout).toBeGreaterThan(own!.maxTimeout);
      expect(records).toMatchObject([
        { step: 'trawl', outcome: 'challenge', networkRoute: 'default', networkAttempt: 'initial', historyAvailable: false },
        { step: 'trawl', outcome: 'ok', networkRoute: 'residential', networkAttempt: 'retry', historyAvailable: true },
      ]);
      // A read the own route answers leaves the proxy alone.
      const answered = scrape([capture(found())]);
      const { carrier: direct, records: directRecords } = setup(answered);
      await expect(direct.track({ number }, { budgetMs: 20_000 })).resolves.toMatchObject({ current_stage: 'delivered' });
      expect(sent(answered).map(request => request.proxy)).toEqual([undefined]);
      expect(directRecords).toMatchObject([{ step: 'trawl', outcome: 'ok', networkRoute: 'default', networkAttempt: 'initial', historyAvailable: true }]);
    });

    it('keeps rate limits, failed transports, missing parcels and recognition off the proxy', async () => {
      for (const captures of [[capture(found(), 429)], [{ ...capture(found()), truncated: true }], [capture(missing, 200, number)]]) {
        const fetcher = scrape(captures);
        await expect(setup(fetcher).carrier.track({ number }, { budgetMs: 20_000 })).rejects.toBeDefined();
        expect(sent(fetcher).map(request => request.proxy)).toEqual([undefined]);
      }
      const refused = scrape([capture(challenge)]);
      await expect(setup(refused).carrier.recognizeWithBrowser!(number, {})).rejects.toMatchObject({ kind: 'challenge' });
      expect(sent(refused).map(request => request.proxy)).toEqual([undefined]);
      // Without the variable the refusal stands.
      const unset = scrape([capture(challenge)]);
      await expect(setup(unset, {}).carrier.track({ number }, { budgetMs: 20_000 })).rejects.toMatchObject({ kind: 'challenge' });
      expect(sent(unset)).toHaveLength(1);
    });

    it('refuses a proxy that is not an HTTP(S) origin at setup', () => {
      for (const proxy of ['relay.internal:3128', `${PROXY}/path`]) {
        expect(() => setup(vi.fn<typeof fetch>(), { WANBEXPRESS_FALLBACK_PROXY_URL: proxy })).toThrow(TypeError);
      }
      expect(() => setup(vi.fn<typeof fetch>(), { WANBEXPRESS_FALLBACK_PROXY_URL: '  ' })).not.toThrow();
    });
  });
});
