import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { adapter, EPOST_GLOBAL_ENDPOINT, EpostGlobalTracker } from './adapter.js';
import { normalizeEpostGlobalNumber, parseEpostGlobal } from './parser.js';
import { osmStage } from '../osm-worldwide/status.js';
import { epostGlobalScanStage, epostGlobalStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const SPRING = 'EPG990000000000001';
const ROYAL = 'EPG990000000000002';
const UNKNOWN = 'EPG999999999999999';
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const reply = (html: string) => new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const CALL = /transactionDetails\('(.*?)','0','([^']*)', '([^']*)', '(.*?)'\)"/s;
const encoded = (value: unknown) => JSON.stringify(value).replaceAll('"', '&quot;');

type Details = Record<string, unknown> & { Events: Record<string, unknown>[] };

/** A fixture whose details the test changes, encoded back as the page encodes them. */
function rewrite(name: string, change: (details: Details) => void, echoed?: string): string {
  const html = text(name);
  const call = CALL.exec(html)!;
  const details = JSON.parse(call[4]!.replaceAll('&quot;', '"')) as Details;
  change(details);
  const handler = `transactionDetails('${encoded(details.Events)}','0','${echoed ?? call[2]}', '${String(details.Track)}', '${encoded(details)}')"`;
  return html.replace(call[0], () => handler);
}

it.each([
  ['Item released by customs', 'in_transit'],
  ['The consignment has arrived in the country of destination', 'in_transit'],
  ['The item has arrived in the country of destination', 'in_transit'],
  ['The item has been processed in the country of destination', 'in_transit'],
  ['The item is at customs', 'customs'],
  ['The item is at the PostNL sorting center', 'in_transit'],
  ['The item is being processed by customs', 'customs'],
  ['The item is on transport to the country of destination', 'in_transit'],
  ['The item is out for delivery', 'out_for_delivery'],
  ['The item is processed at the PostNL sorting center', 'in_transit'],
  ['The item is received by PostNL', 'in_transit'],
  ['The item will be scheduled for a new delivery attempt', 'failed_attempt'],
  ['The item is being held, addressee being notified', 'failed_attempt'],
  ['The item could not be delivered due to an incorrect address', 'failed_attempt'],
  ['The item has been delivered successfully', 'delivered'],
] as const)('maps the PostNL relay %s to %s', (wording, stage) => {
  const html = rewrite('spring-delivered', (details) => {
    const event = details.Events[0]!;
    details.Events = [{ ...event, ECode: '27', Event: wording }];
  });
  expect(parseEpostGlobal(html, SPRING).events?.[0]).toMatchObject({
    description: wording, stage, stage_source: 'carrier_map',
  });
});

describe('ePost Global HTTP adapter', () => {
  it('posts the whole number to the tracking page’s lookup once, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(text('spring-delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new EpostGlobalTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' epg 990 000 000 000 001 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(EPOST_GLOBAL_ENDPOINT);
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', signal: expect.any(AbortSignal),
      headers: { Accept: 'text/html, */*; q=0.01', 'User-Agent': 'SyntheticHost/1.0', 'X-Requested-With': 'XMLHttpRequest' } });
    expect(String(init!.body)).toBe(`id=${SPRING}`);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'epost-global', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('dates the processing center’s scans on its clock, keeps relayed wall clocks and the postcodes, and reads no reference', () => {
    const result = parseEpostGlobal(text('spring-delivered'), SPRING);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'The item is delivered in the mailbox', last_update: null, last_update_local: '2026-03-12T10:45:00',
      expected_delivery: null, delivery_carrier: 'spring-gds', delivery_tracking_number: 'LX000000005NL', destination_country: 'FR', receiver_address: '99999' });
    expect(result.delivered_at).toBeUndefined();
    expect(result.events!.map((event) => [event.time ?? event.local_time, event.provider_code, event.stage, event.stage_source, event.location ?? null])).toEqual([
      ['2026-03-12T10:45:00', '3043', 'delivered', 'wording:language', 'FR'],
      ['2026-03-12T08:20:00', '74', 'out_for_delivery', 'carrier_map', 'FR'],
      ['2026-03-11T07:55:00', 'EPG-1265', 'in_transit', 'wording:language', null],
      ['2026-03-10T14:34:00', '30', 'in_transit', 'carrier_map', 'FR'],
      ['2026-03-09T00:51:00', '301', 'in_transit', 'carrier_map', 'NL'],
      // PostNL's acceptance after ePost Global shipped the parcel.
      ['2026-03-07T08:59:00', '173', 'in_transit', 'carrier_map', 'NL'],
      // PostNL's customs stamp, on UTC as in PostNL's own feed.
      ['2026-03-05T19:02:00Z', '6010', 'customs', 'carrier_map', 'NL'],
      // PostNL's pre-advice, which ePost Global places in the shipper's country, on PostNL's clock.
      ['2026-03-05T17:47:00+01:00', '1233', 'registered', 'wording:language', 'US'],
      ['2026-03-04T23:41:44', '41', 'in_transit', 'carrier_map', null],
      ['2026-03-04T23:40:44-06:00', '32', 'in_transit', 'carrier_map', 'Sampleton IL, 60999'],
      ['2026-03-04T15:04:46-06:00', '30', 'accepted', 'carrier_map', 'Sampleton IL, 60999'],
      ['2026-03-02T09:43:01', 'EPGS01', 'registered', 'carrier_map', null],
      ['2026-03-02T09:42:01', '11', 'registered', 'carrier_map', null],
    ]);
    expect(result.events!.filter((event) => event.time)).toHaveLength(4);
    expect(result.events![7]).toMatchObject({ local_time: '2026-03-05T17:47:00', time_zone: 'Europe/Amsterdam', time_zone_basis: 'carrier' });
    expect(JSON.stringify(result)).not.toMatch(/SYNTHETIC-ORDER|7999980|12345678/);
  });

  it('reads a Pacific center in summer time, gives a partner place its postcode as a part and names Royal Mail', () => {
    const result = parseEpostGlobal(text('royal-mail-in-transit'), ROYAL);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_update_local: '2026-07-15T08:56:00',
      delivery_carrier: 'royal-mail', delivery_tracking_number: 'GB000000005GB', destination_country: 'GB' });
    // Royal Mail's British partner dates its rows on British time; ePost Global's handover and label keep their wall clocks.
    expect(result.events!.map((event) => [event.time ?? event.local_time, event.location ?? null])).toEqual([
      ['2026-07-15T08:56:00+01:00', null],
      ['2026-07-14T08:11:00+01:00', 'Hubton, GB1 9ZZ'],
      ['2026-07-12T16:56:00+01:00', 'GB'],
      ['2026-07-12T14:45:00+01:00', null],
      ['2026-07-11T23:14:13', null],
      ['2026-07-11T23:13:13-07:00', 'Sampleville CA, 90999'],
      ['2026-07-11T21:43:47-07:00', 'Sampleville CA, 90999'],
      ['2026-07-10T15:27:28', null],
    ]);
  });

  it('keeps a center’s wall clock when its state spans zones or its place is missing', () => {
    const split = parseEpostGlobal(rewrite('spring-delivered', (details) => {
      details.Events[10]!.Loc = 'Sampleton TX';
      details.Events[11]!.Loc = '';
    }), SPRING);
    expect(split.events!.slice(-4, -2)).toMatchObject([
      { local_time: '2026-03-04T23:40:44', location: 'Sampleton TX, 60999' },
      { local_time: '2026-03-04T15:04:46' },
    ]);
    expect(split.events!.filter((event) => event.time).map((event) => event.provider_code)).toEqual(['6010', '1233']);
  });

  it('dates the records Spring’s PostNL service keeps without a country on PostNL’s clock, and no other partner’s', () => {
    // Two of PostNL's customs stamps have Amsterdam's digits since August 2026; the clearance keeps UTC's.
    const customs = parseEpostGlobal(rewrite('spring-delivered', (details) => {
      const stamp = details.Events[0]!;
      details.Events = [['6061', 'Duties and Taxes confirmed by customs', '15:10:00'], ['6060', 'Item is cleared by Customs', '14:09:00'],
        ['6010', 'Information sent to Customs', '09:20:00']].map(([ECode, Event, at]) => ({ ...stamp, ECode, Event, EventDT: `2026-12-03T${at}`, Loc: 'NL' }));
    }), SPRING);
    expect(customs.events!.map((event) => event.time)).toEqual(['2026-12-03T15:10:00+01:00', '2026-12-03T14:09:00Z', '2026-12-03T09:20:00+01:00']);
    const spring = parseEpostGlobal(rewrite('spring-delivered', (details) => {
      const advice = details.Events[8]!;
      details.Events.splice(8, 0,
        { ...advice, ECode: '2024', Event: 'The item has been manifested and ready to transport', EventDT: '2026-03-05T17:47:00' },
        { ...advice, ECode: '2001', Event: 'The shipping label has been created', EventDT: '2026-03-05T17:40:00' });
    }), SPRING);
    const unplaced = parseEpostGlobal(rewrite('spring-delivered', (details) => {
      const advice = details.Events[8]!;
      details.Events.splice(8, 0,
        { ...advice, Loc: 'NL', ECode: '6010', Event: 'Information sent to Customs', EventDT: '2026-03-06T04:20:00' },
        { ...advice, Loc: '', ECode: '3033', Event: 'Parcel is processed in sorting center', EventDT: '2026-03-06T03:50:00' },
        { ...advice, Loc: '', ECode: '2024', Event: 'The item has been manifested and ready to transport', EventDT: '2026-03-05T17:52:00' });
    }), SPRING);
    expect(unplaced.events!.slice(7, 10).map((event) => [event.provider_code, event.time, event.time_zone])).toEqual([
      ['6010', '2026-03-06T04:20:00Z', 'UTC'],
      ['3033', '2026-03-06T03:50:00Z', 'UTC'],
      ['2024', '2026-03-05T17:52:00+01:00', 'Europe/Amsterdam'],
    ]);
    expect(spring.events!.slice(7, 10).map((event) => [event.provider_code, event.time, event.time_zone])).toEqual([
      ['2024', '2026-03-05T17:47:00+01:00', 'Europe/Amsterdam'],
      ['2001', '2026-03-05T17:40:00Z', 'UTC'],
      ['1233', '2026-03-05T17:47:00+01:00', 'Europe/Amsterdam'],
    ]);
    // Placed in another country than the shipper's, or relayed for another partner: the wall clock stands.
    const elsewhere = parseEpostGlobal(rewrite('spring-delivered', (details) => { details.Events[8]!.Loc = 'CA'; }), SPRING);
    expect(elsewhere.events![7]).toMatchObject({ provider_code: '1233', local_time: '2026-03-05T17:47:00' });
    expect(elsewhere.events![7]!.time).toBeUndefined();
    const other = parseEpostGlobal(rewrite('spring-delivered', (details) => {
      Object.assign(details, { Vendor: 'DAI POST', VendorTrackingUrl: '', VendorBaseUrl: '' });
    }), SPRING);
    expect(other.events![7]!.time).toBeUndefined();
  });

  it('dates the rows it relays from GLS on GLS’s Central European clock, even at its US gateway, and its own rows as before', () => {
    const result = parseEpostGlobal(rewrite('spring-delivered', (details) => {
      Object.assign(details, { Vendor: 'GLSEU', VendorTrackingUrl: '', VendorBaseUrl: 'https://gls-group.com/GROUP/en/parcel-tracking' });
      const own = details.Events.filter((event) => /^(?:In transit to|Parcel|Shipment in Transit|Data Received)/.test(String(event.Event)));
      details.Events = [{ ...details.Events[0]!, ECode: '5', Event: 'The parcel has left the parcel center.',
        EventDT: '2026-03-06T06:30:09', Loc: 'US XYZ gateway' }, ...own];
      details.Events[1]!.Event = 'In transit to Italy tracking #:  000000000000';
    }), SPRING);
    expect(result.events!.map((event) => [event.provider_code, event.time ?? null, event.time_zone ?? null, event.time_zone_basis ?? null])).toEqual([
      // A US place, but GLS's clock: on New York's it would come five hours later.
      ['5', '2026-03-06T06:30:09+01:00', 'Europe/Berlin', 'carrier'],
      ['41', null, null, null],
      ['32', '2026-03-04T23:40:44-06:00', null, null],
      ['30', '2026-03-04T15:04:46-06:00', null, null],
      ['EPGS01', null, null, null],
      ['11', null, null, null],
    ]);
  });

  it('dates the rows it relays from DPD’s European network on Central European time, as DPD’s own tracker does', () => {
    const result = parseEpostGlobal(rewrite('spring-delivered', (details) => {
      Object.assign(details, { Vendor: 'DPD EU', Track: '09990000000001', VendorBaseUrl: '',
        VendorTrackingUrl: 'https://my.dpd.de/myParcel.aspx?parcelno=09990000000001' });
      const own = details.Events.filter((event) => /^(?:In transit to|Parcel|Shipment in Transit|Data Received)/.test(String(event.Event)));
      details.Events = [
        { ...details.Events[0]!, ECode: '02', Event: 'Inbound parcel / first scan at destination depot.', EventDT: '2026-03-09T05:57:57', Loc: '' },
        { ...details.Events[0]!, ECode: 'CC', Event: 'Cleared Customs', EventDT: '2026-03-06T14:10:38', Loc: 'AMSTERDAM' },
        ...own,
      ];
      details.Events[2]!.Event = 'In transit to DPD EU Normal tracking#: 09990000000001';
    }), SPRING);
    expect(result.events!.map((event) => [event.provider_code, event.time ?? null, event.time_zone ?? null, event.time_zone_basis ?? null])).toEqual([
      // A German depot's early scan: on New York's clock it would come in the depot's midday.
      ['02', '2026-03-09T05:57:57+01:00', 'Europe/Amsterdam', 'carrier'],
      // Amsterdam's customs release, which a place reading could put in New York State.
      ['CC', '2026-03-06T14:10:38+01:00', 'Europe/Amsterdam', 'carrier'],
      ['41', null, null, null],
      ['32', '2026-03-04T23:40:44-06:00', null, null],
      ['30', '2026-03-04T15:04:46-06:00', null, null],
      ['EPGS01', null, null, null],
      ['11', null, null, null],
    ]);
    expect(result.events![1]!.location).toBe('AMSTERDAM, NL');
  });

  it('reads DPD’s way back to the sender once a parcel sent back leaves the depot', () => {
    const [SENT_BACK, HUB, LINE_HAUL, DEPOT, ROUND, DONE] = [['06', 'Parcel returned due to an exception (e.g. an invalid address).'],
      ['10', 'Parcel is sorted and consolidated at a hub, between sending and destination depot.'], ['20', 'Parcel loaded for transport between depots.'],
      ['02', 'Inbound parcel / first scan at destination depot.'], ['03', 'Driver’s departure from the destination depot for the delivery of the parcel.'],
      ['13', 'Delivered']] as const;
    const stages = (...scans: (readonly [string, string])[]) => {
      const result = parseEpostGlobal(rewrite('spring-delivered', (details) => {
        const row = details.Events[0]!;
        details.Events = scans.map(([ECode, Event], index) => ({ ...row, ECode, Event, EventDT: `2026-03-${10 + index}T08:00:00`, Loc: '' })).reverse();
      }), SPRING);
      return [result.current_stage, ...result.events!.map((event) => event.stage).reverse()];
    };
    expect(stages(DEPOT, SENT_BACK, HUB, LINE_HAUL, DEPOT, ROUND, DONE))
      .toEqual(['returned', 'in_transit', 'exception', 'exception', 'exception', 'exception', 'exception', 'returned']);
    // A new round from the same depot goes on to the recipient.
    expect(stages(DEPOT, SENT_BACK, ROUND, DONE)).toEqual(['delivered', 'in_transit', 'exception', 'out_for_delivery', 'delivered']);
    expect(stages(SENT_BACK, ROUND, LINE_HAUL, DONE)).toEqual(['delivered', 'exception', 'out_for_delivery', 'in_transit', 'delivered']);
  });

  it('does not step back to a partner’s announcement after the parcel was shipped', () => {
    const result = parseEpostGlobal(rewrite('royal-mail-in-transit', (details) => {
      details.Events.splice(0, 2);
    }), ROYAL);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Shipment Announced' });
    expect(result.events![0]).toMatchObject({ stage: 'registered' });
  });

  it('keeps ECMS’s relayed manifest on the stage before it, without its station as a place', () => {
    const manifest = { ECode: 'S01N100', Event: 'Electronic manifest received', EventDT: '2026-07-11T21:51:25', Loc: 'Sampleton United States' };
    const result = parseEpostGlobal(rewrite('royal-mail-in-transit', (details) => {
      details.Events.splice(6, 0, { ...details.Events[6]!, ...manifest });
    }), ROYAL);
    const row = result.events!.find((event) => event.provider_code === 'S01N100')!;
    expect(row).toMatchObject({ description: 'Electronic manifest received', stage: 'accepted', stage_source: 'none' });
    expect(row.location).toBeUndefined();
    expect(statusMap.stage('S01N100', normalizeStatusWording('Electronic manifest received'))).toBeUndefined();
    expect(statusMap.gaps.map((gap) => gap.wording)).toContain(normalizeStatusWording('Electronic manifest received'));
    // As the newest row, it leaves the parcel at the stage before it.
    const newest = parseEpostGlobal(rewrite('royal-mail-in-transit', (details) => {
      details.Events.splice(0, 5, { ...details.Events[5]!, ...manifest, EventDT: '2026-07-11T23:20:00' });
    }), ROYAL);
    expect(newest).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Electronic manifest received' });
  });

  it('dates the rows it relays from USPS in the United States on Central time wherever the facility is, and a scan abroad as before', () => {
    const result = parseEpostGlobal(rewrite('spring-delivered', (details) => {
      const event = details.Events[0]!;
      const row = (EventDT: string, Event: string, Loc: string) => ({ ...event, EventDT, Event, Loc, ECode: '', Zip: '' });
      details.Events = [row('2026-03-09T13:20:00', 'PROCESSED THROUGH OFFICE OF EXCHANGE', 'ROMA,IT'),
        row('2026-03-06T10:15:00', 'INTERNATIONAL DISPATCH READY', 'SAMPLETON CA DISTRIBUTION CENTER'),
        row('2026-03-04T21:05:00', 'ARRIVED SHIP PTNR SITE, USPS AWAITS ITEM', 'SAMPLETON')];
    }), SPRING);
    expect(result.events!.map((event) => [event.time ?? null, event.local_time, event.time_zone])).toEqual([
      [null, '2026-03-09T13:20:00', undefined], ['2026-03-06T10:15:00-06:00', '2026-03-06T10:15:00', 'America/Chicago'],
      ['2026-03-04T21:05:00-06:00', '2026-03-04T21:05:00', 'America/Chicago']]);
  });

  it('dates one USPS arrival it relays under two names of the center at one instant', () => {
    const result = parseEpostGlobal(rewrite('spring-delivered', (details) => {
      const row = (EventDT: string, Loc: string, Zip: string) => ({ ...details.Events[0]!, EventDT, Event: 'ARRIVED AT INTERNATIONAL SERVICE CENTER', Loc, ECode: 'BB', Zip });
      details.Events = [row('2026-12-07T11:20:31', 'LOS ANGELES CA DISTRIBUTION CENTER', ''), row('2026-12-07T09:20:00', 'ISC LOS ANGELES CA (USPS)', '90009')];
    }), SPRING);
    expect(result.events!.map((event) => event.time)).toEqual(['2026-12-07T11:20:31-06:00', '2026-12-07T09:20:00-08:00']);
  });

  it('dates a partner’s label in the minute the processing center receives the parcel, on the partner’s clock', () => {
    const row = (ECode: string, Event: string, EventDT: string, Loc = '') => ({ ECode, Event, EventDT, Loc, Zip: '' });
    const read = (Vendor: string, ...rows: Record<string, unknown>[]) => dateLocalClocks('epost-global', parseEpostGlobal(rewrite('spring-delivered', (details) => {
      Object.assign(details, { Vendor, VendorTrackingUrl: '', VendorBaseUrl: '' });
      details.Events = [...rows, row('30', 'Parcel Received and Processing', '2026-12-07T09:12:20', 'Sampleton IL')];
    }), SPRING)).events!.map((event) => [event.provider_code, new Date(event.time!).toISOString().slice(5, 16), event.location ?? null]);
    // Maersk's in UTC, and the last mile's notice a minute later on the clock of the country it names.
    expect(read('MAERSK', row('77099', 'Waiting for parcel to enter network', '2026-12-07T16:13:00', 'Sampleton, DNK'),
      row('77538', 'Shipment Data Received', '2026-12-07T15:30:00'), row('70001', 'Maersk Shipping Label Created', '2026-12-07T15:13:00'))).toEqual([
      ['77099', '12-07T15:13', 'Sampleton, DNK'], ['77538', '12-07T15:30', null], ['70001', '12-07T15:13', null], ['30', '12-07T15:12', 'Sampleton IL']]);
    // MailAmericas' on Eastern time.
    expect(read('MAIL AMERICAS ECOMM', row('SM-2', 'Incorrect CUIL', '2026-12-07T10:13:30'), row('OC-1', 'Order created - Label generated.', '2026-12-07T10:12:20')))
      .toEqual([['SM-2', '12-07T15:13', null], ['OC-1', '12-07T15:12', null], ['30', '12-07T15:12', 'Sampleton IL']]);
  });

  it('reads Maersk’s label and its last mile’s data as data, and tells the newest scan even below them', () => {
    const result = parseEpostGlobal(rewrite('spring-delivered', (details) => {
      Object.assign(details, { Vendor: 'MAERSK', VendorTrackingUrl: '', VendorBaseUrl: '' });
      const row = (ECode: string, Event: string, EventDT: string, Loc = '') => ({ ECode, Event, EventDT, Loc, Zip: '' });
      // The hand-over is on the processing center's clock, hours behind the digits of Maersk's.
      details.Events = [row('77538', 'Shipment Data Received', '2026-12-07T17:30:00'), row('41', 'In transit to MAERSK tracking #: 000', '2026-12-07T16:40:00', 'Sampleton IL'),
        row('70001', 'Maersk Shipping Label Created', '2026-12-07T15:13:00'), row('30', 'Parcel Received and Processing', '2026-12-07T09:12:20', 'Sampleton IL')];
    }), SPRING);
    expect(result.events!.map((event) => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['77538', 'registered', 'carrier_map'], ['41', 'in_transit', 'carrier_map'], ['70001', 'registered', 'carrier_map'], ['30', 'accepted', 'carrier_map']]);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: 'In transit to MAERSK tracking #: 000', last_update_local: '2026-12-07T16:40:00' });
  });

  it('dates the airline’s arrival at Amsterdam, before any other Dutch scan, on the Netherlands’ clock', () => {
    const result = dateLocalClocks('epost-global', parseEpostGlobal(rewrite('spring-delivered', (details) => {
      Object.assign(details, { Vendor: 'MAERSK', VendorTrackingUrl: '', VendorBaseUrl: '' });
      const row = (ECode: string, Event: string, EventDT: string, Loc: string) => ({ ECode, Event, EventDT, Loc, Zip: '' });
      details.Events = [row('CC', 'Cleared Customs', '2026-12-08T10:20:30', 'AMSTERDAM'),
        row('EPGAR16', 'Shipment has been received at the destination airport facility', '2026-12-07T09:40:00', 'Amsterdam, NLD'),
        row('EPGAR15', 'Shipment has been assigned to an upcoming transit route', '2026-12-06T17:00:00', 'Philadelphia, USA')];
    }), SPRING));
    expect(result.events!.map((event) => event.time)).toEqual(['2026-12-08T10:20:30+01:00', '2026-12-07T09:40:00+01:00', '2026-12-06T17:00:00-05:00']);
  });

  it('keeps USPS’s relayed label data, after the hand-over to USPS, on the stage before it', () => {
    const label = { ECode: 'MA', Event: 'Pre-Shipment Info Sent to USPS', EventDT: '2026-07-14T00:00:00', Loc: '' };
    const result = parseEpostGlobal(rewrite('royal-mail-in-transit', (details) => {
      details.Events.splice(0, 0, { ...details.Events[0]!, ...label });
    }), ROYAL);
    const before = result.events![1]!.stage;
    // Midnight is the day alone, as USPS's own tracker gives it; an hour is kept.
    expect(result.events![0]).toMatchObject({ description: 'Pre-Shipment Info Sent to USPS', stage: before, stage_source: 'none', local_time: '2026-07-14' });
    const timed = parseEpostGlobal(rewrite('royal-mail-in-transit', (details) => {
      details.Events.splice(0, 0, { ...details.Events[0]!, ...label, EventDT: '2026-07-14T10:05:00' });
    }), ROYAL);
    expect(timed.events![0]!.local_time).toBe('2026-07-14T10:05:00');
    expect(result).toMatchObject({ current_stage: before, last_status_text: 'Pre-Shipment Info Sent to USPS' });
    expect(statusMap.stage('MA', normalizeStatusWording('Pre-Shipment Info Sent to USPS'))).toBeUndefined();
    expect(statusMap.gaps.map((gap) => gap.wording)).toContain('pre-shipment info sent to usps');
  });

  it('reads the rows it relays from MailAmericas by MailAmericas’ codes, its label for its leg on the stage before it', () => {
    const row = (ECode: string, Event: string, EventDT: string) => ({ ECode, Event, EventDT, Loc: '' });
    const result = parseEpostGlobal(rewrite('royal-mail-in-transit', (details) => {
      details.Events.splice(0, 0,
        row('LM-7', 'Delivery office - Recipient Absent.', '2026-07-16T06:55:15'),
        row('LM-2', 'Delivery office - In distribution with postman.', '2026-07-15T09:47:04'),
        row('OC-1', 'Order created - Label generated.', '2026-07-14T00:00:00'));
    }), ROYAL);
    const before = result.events![3]!.stage;
    expect(result.events!.slice(0, 3).map((event) => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['LM-7', 'failed_attempt', 'carrier_map'], ['LM-2', 'out_for_delivery', 'carrier_map'], ['OC-1', before, 'none']]);
    expect(result).toMatchObject({ current_stage: 'failed_attempt' });
  });

  it("keeps MailAmericas' check of the buyer's details, relayed under its code, on the stage before it", () => {
    const row = (ECode: string, Event: string, EventDT: string, Loc = '') => ({ ECode, Event, EventDT, Loc });
    const result = parseEpostGlobal(rewrite('royal-mail-in-transit', (details) => {
      details.Events.splice(0, 0,
        row('TD-1', 'In transit to destination country - In transit to the airport.', '2026-07-15T09:00:00'),
        row('SM-2', 'Incorrect CUIL', '2026-07-14T00:01:00', 'Sampleton'),
        row('OC-1', 'Order created - Label generated.', '2026-07-14T00:00:00'));
    }), ROYAL);
    const before = result.events![3]!.stage;
    expect(result.events!.slice(0, 3).map((event) => [event.provider_code, event.stage, event.stage_source, event.location ?? null])).toEqual([
      ['TD-1', 'in_transit', 'carrier_map', null], ['SM-2', before, 'none', null], ['OC-1', before, 'none', null]]);
    for (const code of ['SM-2', 'SM-7', 'AV-1']) {
      expect(statusMapAnswer({ carrier: 'epost-global', providerCode: code, description: 'Incorrect CUIL' }), code)
        .toMatchObject({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the row before it') });
    }
    // A code longer than MailAmericas' names no such check.
    expect(statusMapAnswer({ carrier: 'epost-global', providerCode: 'SM-200', description: 'Incorrect CUIL' })).toEqual({ kind: 'unknown' });
  });

  it('reads MailAmericas’ drop-off at its branch after a round, relayed under DV-1, as a failed round, as MailAmericas does', () => {
    const row = (ECode: string, Event: string, EventDT: string) => ({ ECode, Event, EventDT, Loc: '' });
    const result = parseEpostGlobal(rewrite('royal-mail-in-transit', (details) => {
      details.Events.splice(0, 0,
        row('DV-1', 'Last Mile Return: Dropped off at Branch', '2026-07-20T10:12:00'),
        row('LM-7', 'Delivery office - Recipient Absent.', '2026-07-16T06:55:15'));
    }), ROYAL);
    expect(result.events!.slice(0, 2).map((event) => [event.provider_code, event.stage, event.stage_source])).toEqual([
      ['DV-1', 'failed_attempt', 'carrier_map'], ['LM-7', 'failed_attempt', 'carrier_map']]);
    expect(result).toMatchObject({ current_stage: 'failed_attempt' });
    // Sent back from the branch, it is on its way to the sender, as MailAmericas reads it.
    const back = parseEpostGlobal(rewrite('royal-mail-in-transit', (details) => {
      details.Events.splice(0, 0, row('LM-5', 'Delivery office - Returned for failed delivery.', '2026-07-21T10:12:00'));
    }), ROYAL);
    expect(back.events![0]).toMatchObject({ provider_code: 'LM-5', stage: 'exception', return_state: 'under_way' });
  });

  it('reads the rows it relays from OSM Worldwide by OSM’s codes, in the stages OSM’s own tracker gives them', () => {
    const osm = (ECode: string, Event: string, EventDT: string, Loc = '') => ({ ParcelID: 12345678, ECategory: '', ECategoryID: 0, ECode, Event, EventDT, Loc, Zip: '' });
    const result = parseEpostGlobal(rewrite('royal-mail-in-transit', (details) => {
      details.Events = [
        osm('OSM09', 'Package processed by courier partner', '2026-07-14T16:56:00', 'EXAMPLE CITY NV 00000'),
        osm('OSM07', 'Package accepted at courier partner', '2026-07-14T15:41:00', 'EXAMPLE TOWN CA 00000'),
        osm('OSM05', 'Departed OSM facility', '2026-07-14T13:33:00', 'EXAMPLE CITY NV 00000'),
        osm('OSM04', 'Arrived at OSM facility', '2026-07-14T08:21:00', 'EXAMPLE CITY NV 00000'),
        osm('OSM02', 'Shipping label created - OSM awaiting item', '2026-07-12T18:50:00', 'EXAMPLE PORT CA 00000'),
        osm('41', 'In transit', '2026-07-12T18:38:46'),
      ];
    }), ROYAL);
    const flags = { group: 0, instructionsNeeded: false, isException: false };
    expect(result.events!.map((event) => [event.provider_code, event.stage, event.stage_source])).toEqual(result.events!.map((event) => [
      event.provider_code, ...event.provider_code === '41' ? ['in_transit', 'carrier_map'] : Object.values(osmStage(event.provider_code!, event.description!, flags)!),
    ]));
    expect(result.events!.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'in_transit', 'in_transit', 'registered', 'in_transit']);
    expect(result.events!.every((event) => event.stage_source === 'carrier_map')).toBe(true);
    expect(statusMapAnswer({ carrier: 'epost-global', providerCode: 'OSM07', description: 'Package accepted at courier partner' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it('names a partner only from a name the catalog knows and a link that agrees, and keeps its number', () => {
    const unlinked = parseEpostGlobal(rewrite('royal-mail-in-transit', (details) => { details.VendorTrackingUrl = null; }), ROYAL);
    expect(unlinked.delivery_carrier).toBe('royal-mail');
    const elsewhere = parseEpostGlobal(rewrite('royal-mail-in-transit', (details) => {
      details.VendorTrackingUrl = 'https://postnl.post/track?barcodes=GB000000005GB';
    }), ROYAL);
    expect(elsewhere.delivery_carrier).toBeUndefined();
    const gls = parseEpostGlobal(rewrite('royal-mail-in-transit', (details) => {
      Object.assign(details, { Vendor: 'GLSEU', Track: '000000000019', VendorTrackingUrl: '', VendorBaseUrl: 'https://gls-group.com/GROUP/en/parcel-tracking' });
    }), ROYAL);
    // GLS's European network: the group's service, which GLS Germany's tracker reads, follows the parcel in any country.
    expect(gls).toMatchObject({ delivery_carrier: 'gls-de', delivery_tracking_number: '000000000019' });
    // GLS opens a parcel number with the recipient's postcode, which only the consumer can give; a Track ID needs none.
    expect(deliveryHandoff('epost-global', ROYAL, gls)).toBeNull();
    expect(deliveryHandoff('epost-global', ROYAL, { ...gls, delivery_tracking_number: 'ZZ000019' }))
      .toEqual({ carrier: 'gls-de', number: 'ZZ000019', basis: 'partner' });
    const dai = parseEpostGlobal(rewrite('royal-mail-in-transit', (details) => {
      Object.assign(details, { Vendor: 'DAI POST', VendorTrackingUrl: 'https://daipost.com/track?tracknbr=NZC999999980', VendorBaseUrl: '' });
    }), ROYAL);
    expect(dai.delivery_carrier).toBe('dai-post');
    // DPD's European network: DPD Germany's tracker, which ePost Global links, follows the parcel abroad.
    const dpd = parseEpostGlobal(rewrite('royal-mail-in-transit', (details) => {
      Object.assign(details, { Vendor: 'DPD EU', Track: '09990000000001', VendorBaseUrl: '',
        VendorTrackingUrl: 'https://my.dpd.de/myParcel.aspx?parcelno=09990000000001' });
    }), ROYAL);
    expect(dpd).toMatchObject({ delivery_carrier: 'dpd-de', delivery_tracking_number: '09990000000001' });
    const own =parseEpostGlobal(rewrite('royal-mail-in-transit', (details) => { details.Track = ROYAL; }), ROYAL);
    expect(own.delivery_tracking_number).toBeUndefined();
  });

  it('tracks and recognizes a shipment filed under the USPS code ending in US that its label carries', async () => {
    // A synthetic USPS code with a passing check digit.
    const number = 'LV123456785US';
    const filed = rewrite('spring-delivered', (details) => { details.Ref = number; }, number);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(filed));
    await expect(carrier(fetcher).track({ number: 'lv 123 456 785 us' })).resolves.toMatchObject({ status: 'delivered' });
    await expect(carrier(fetcher).recognize!(number)).resolves.toMatchObject({ known: true });
    expect(fetcher.mock.calls.map(([, init]) => String(init!.body))).toEqual([`id=${number}`, `id=${number}`]);
    // Another post's code is not ePost Global's to answer.
    await expect(carrier(fetcher).track({ number: 'LV123456785NL' })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('binds the card to the number asked and the details to their own number', () => {
    expect(() => parseEpostGlobal(rewrite('spring-delivered', () => {}, 'LX000000005NL'), SPRING)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseEpostGlobal(rewrite('spring-delivered', (details) => { details.Ref = 'EPG990000000000009'; }), SPRING))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
    // Found by another number of the shipment: its partner number.
    expect(() => parseEpostGlobal(rewrite('spring-delivered', (details) => {
      details.Ref = 'EPG990000000000009';
      details.Track = SPRING;
    }), SPRING)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('drops repeated scans and rejects a changed reply', () => {
    for (const change of [
      (details: Details) => { details.Events[2]!.EventDT = '2026-03-11 07:55'; },
      (details: Details) => { details.Events[2]!.EventDT = '2026-02-30T07:55:00'; },
      (details: Details) => { details.Events[2]!.Event = { text: 'Out for delivery' }; },
      (details: Details) => { details.Events[2] = 'Out for delivery' as never; },
      (details: Details) => { details.Events = {} as never; },
      (details: Details) => { details.Events = Array.from({ length: 501 }, () => details.Events[0]!); },
    ]) {
      expect(() => parseEpostGlobal(rewrite('spring-delivered', change), SPRING)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const html = text('spring-delivered');
    for (const body of [html.replace(/'(\{&quot;ID.*?\})'\)"/s, () => `'{broken')"`), html.replace('tracking-card0', 'card0'),
      html.replace('</div>\n    </div>\n    <!-- detailed', () => '</div>\n<div id=tracking-card1 onclick=""></div>\n    </div>\n    <!-- detailed')]) {
      expect(() => parseEpostGlobal(body, SPRING)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('keeps an unknown number, a card without details, a shipment without scans and a browser check apart', async () => {
    const lookup = (html: string, number = UNKNOWN) => carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(html))).track({ number });
    await expect(lookup(text('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(text('not-found').replaceAll("We haven't received any tracking updates", 'Please try again later')))
      .rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup(rewrite('spring-delivered', (details) => { details.Events = []; }), SPRING)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'listed' });
    await expect(lookup('<html><title>Just a moment...</title></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>EPG Track | Track your Shipments</title></html>')).rejects.toMatchObject({ kind: 'schema' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s during retrieval and recognition', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
      await expect(carrier(fetcher).track({ number: SPRING })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(SPRING)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

  it('recognizes a known shipment and the unknown-number answer, and asks nothing for a number ePost Global does not issue', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(text('spring-delivered'))).mockResolvedValueOnce(reply(text('not-found')));
    await expect(carrier(fetcher).recognize!(SPRING)).resolves.toEqual({ known: true, lastActivityAt: '2026-03-05T19:02:00.000Z', finished: true });
    await expect(carrier(fetcher).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    await expect(carrier(fetcher).recognize!('LX000000005NL')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
    // A shipment without scans is a label ePost Global holds.
    const label = vi.fn<typeof fetch>().mockResolvedValue(reply(rewrite('spring-delivered', (details) => { details.Events = []; })));
    await expect(carrier(label).recognize!(SPRING)).resolves.toEqual({ known: true, lastActivityAt: null });
  });

  it('rejects numbers ePost Global does not issue and pre-aborted lookups without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['EPG123456789', 'EPG1234567890123456', 'EPG99000000000000A', 'LX000000005NL', 'XPG990000000000001', 'RRD99000000000001', 'RRD9900000000000012']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: SPRING }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeEpostGlobalNumber('epg-0110-0001-274')).toBe('EPG01100001274');
    expect(normalizeEpostGlobalNumber('RRD 990000000000001')).toBe('RRD990000000000001');
  });

  it('sends a read that failed to reach the site once more', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply(text('royal-mail-in-transit')));
    await expect(carrier(fetcher).track({ number: ROYAL }, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'out_for_delivery' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('ends a hanging read inside the caller’s budget', async () => {
    const fetcher = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    await expect(carrier(fetcher).track({ number: SPRING }, { budgetMs: 20.5 })).rejects.toThrow();
    // A busy runner can spend the budget before the request starts; a request that did start was aborted.
    expect(fetcher.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
  });

  it('routes a shipment filed under ePost Global to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(text('spring-delivered')));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: SPRING, carrier: 'epost-global' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'epost-global', source: 'epost-global', result: { current_stage: 'delivered' } });
    expect(fetcher.mock.calls.some(([url]) => String(url) === EPOST_GLOBAL_ENDPOINT)).toBe(true);
  });
});

describe('ePost Global status vocabulary', () => {
  it('records every wording the map knows with the stage it gives, whatever the code', () => {
    for (const entry of statuses.entries) {
      expect(epostGlobalScanStage(entry.wording, entry.code)).toBe(entry.stage);
      expect(statusMap.stage(entry.code ?? null, entry.wording.toLowerCase())).toBe(entry.stage);
    }
    expect(statusMapAnswer({ carrier: 'epost-global', providerCode: '41', description: 'In transit via Post NL PACKTRACKED DIRECT tracking #:  LX000000005NL' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'epost-global', providerCode: '41', description: 'In transit via PostNL, tracking number LX000000005NL' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // USPS's despatch readied at its international service center, relayed under its code.
    expect(statusMapAnswer({ carrier: 'epost-global', providerCode: 'DD', description: 'INTERNATIONAL DISPATCH READY' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // Royal Mail's British partner's customs release.
    expect(statusMapAnswer({ carrier: 'epost-global', providerCode: 'CUSTOMS-CLEARED', description: 'Customs cleared' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // Its delivery, staged by the map rather than the shared wording rules.
    expect(epostGlobalStage('Delivered', 'DELV')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    // Maersk's line haul reaching a facility, by the map rather than the shared wording rules.
    expect(epostGlobalStage('Arrival at Facility', '77102')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // PostNL's 30 is not ePost Global's receipt.
    expect(statusMapAnswer({ carrier: 'epost-global', providerCode: '30', description: 'Synthetic unrecognized partner wording' }))
      .toEqual({ kind: 'unknown' });
  });

  it("reads Maersk's notices before the flight as its pre-advice and a record of data, and the airline leg in transit, the forwarder's pickup included", () => {
    expect(statusMapAnswer({ carrier: 'epost-global', providerCode: '77099', description: 'Waiting for parcel to enter network' }))
      .toEqual({ kind: 'mapped', stage: 'registered' });
    expect(statusMapAnswer({ carrier: 'epost-global', providerCode: '77531', description: 'Lastmile Notice: Parcel data updated' }))
      .toMatchObject({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the row before it') });
    for (const [code, wording] of [['EPGAR13', 'Shipment has been accepted by the Airline for transit'],
      ['EPGAR14', 'Shipment is being prepared for departure at the Airline facility'],
      ['EPGAR15', 'Shipment has been assigned to an upcoming transit route'],
      ['EPGAR16', 'Shipment has been received at the destination airport facility'],
      ['EPGAR17', 'Shipment is available for pickup at the local facility']]) {
      expect(epostGlobalStage(wording!, code), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'epost-global', providerCode: code!, description: wording! }), wording).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // The data record keeps the stage of the row before it and names no place.
    const row = (ECode: string, Event: string, EventDT: string, Loc = 'Sampleton United States') => ({ ECode, Event, EventDT, Loc });
    const result = parseEpostGlobal(rewrite('royal-mail-in-transit', (details) => {
      details.Events.splice(0, 0,
        row('EPGAR17', 'Shipment is available for pickup at the local facility', '2026-07-18T10:00:00'),
        row('77099', 'Waiting for parcel to enter network', '2026-07-17T05:00:00'),
        row('77531', 'Lastmile Notice: Parcel data updated', '2026-07-17T05:00:00'));
    }), ROYAL);
    const before = result.events![3]!.stage;
    expect(result.events!.slice(0, 3).map((event) => [event.provider_code, event.stage, event.stage_source, event.location ?? null])).toEqual([
      ['EPGAR17', 'in_transit', 'carrier_map', 'Sampleton United States'],
      ['77099', 'registered', 'carrier_map', 'Sampleton United States'],
      ['77531', before, 'none', null],
    ]);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Shipment is available for pickup at the local facility' });
  });

  it("reads the delivering partner's pickup point holding the parcel, written without a space, as ready for pickup", () => {
    expect(epostGlobalScanStage('The item is available at the pickuppoint')).toBe('ready_for_pickup');
    expect(epostGlobalScanStage('The item is available at the pickuppoint', '75')).toBe('ready_for_pickup');
    expect(statusMapAnswer({ carrier: 'epost-global', providerCode: '75', description: 'The item is available at the pickuppoint' }))
      .toEqual({ kind: 'mapped', stage: 'ready_for_pickup' });
  });

  it("reads the destination post's sorting and delivery office as PostNL relays them, a partner's customs release and Aramex sending the parcel on, in transit", () => {
    for (const [code, wording] of [['1211', 'The item is on transport to the local sorting centre'], ['71', 'The item has arrived at the sorting center'],
      ['33', 'The item is at the local delivery office'], ['CC', 'Cleared Customs'],
      ['SH252', 'Shipment Forwarded to Beyond/Remote Area Sorting Location']]) {
      expect(epostGlobalScanStage(wording!, code), wording).toBe('in_transit');
      expect(statusMapAnswer({ carrier: 'epost-global', providerCode: code!, description: wording! }), wording).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });
});
