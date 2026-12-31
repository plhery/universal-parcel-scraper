import { describe, expect, it } from 'vitest';
import { parseTrack123Response, adapter, TRACK123_QUERY, TRACK123_POLL } from './adapter.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { universalPlan } from '../plan.js';

const NUMBER = '909876543210';
const event = { trackingNo: NUMBER, eventTime: '2026-01-08 10:00:00', timezone: '-05:00',
  eventTimeUtc: '2026-01-08 15:00:00', eventDetail: 'Delivered', address: 'Example facility' };
const fixture = () => ({ code: '00000', data: { landWaybillLists: [{ trackingNo: NUMBER, localProviderCode: 'fedex',
  localProviderName: 'FedEx', localProviderEnName: 'FedEx', querying: false, hasTrackingDetails: true, nodeStatus: 'NORMAL_QUERY',
  localDetails: [{ ...event }] }] } });
const PAKET = 'JJD000000000000000001';
const paket = () => ({ code: '00000', data: { landWaybillLists: [{ trackingNo: PAKET, localProviderCode: 'dhl-germany',
  localProviderName: 'DHL Paket', localProviderEnName: 'DHL Paket', querying: false, nodeStatus: 'NORMAL_QUERY',
  localDetails: [{ trackingNo: PAKET, eventTime: '2026-01-08 10:00:00', timezone: '+01:00', eventTimeUtc: '2026-01-08 09:00:00',
    eventDetail: 'Die Sendung wurde zugestellt.', address: 'Example' }] }] } });
const scrapeOf = (body: unknown) => ({ scrape: async (request: { url: string }) => ({ url: request.url, capturedResponses: [
  { url: TRACK123_POLL, status: 200, trackingNumberSubmitted: PAKET, body: JSON.stringify(body) }] }) });

describe('Track123 public courier history', () => {
  it('preserves the wall time and explicit offset as well as provider provenance', () => {
    expect(parseTrack123Response(fixture(), NUMBER)).toMatchObject({ tracking_provider: 'Track123', discovered_carrier: 'fedex',
      tracking_url: 'https://www.track123.com/carriers/fedex', reported_carriers: ['FedEx'], events: [{ time: '2026-01-08T15:00:00.000Z', local_time: '2026-01-08T10:00:00', stage: 'delivered' }] });
  });
  it('rejects another shipment, another provider and another event identity', () => {
    for (const change of [(p: ReturnType<typeof fixture>) => { p.data.landWaybillLists[0]!.trackingNo += '0'; },
      (p: ReturnType<typeof fixture>) => { p.data.landWaybillLists[0]!.localProviderCode = 'other'; },
      (p: ReturnType<typeof fixture>) => { p.data.landWaybillLists[0]!.localDetails[0]!.trackingNo = '908765432109'; }]) {
      const payload = fixture(); change(payload); expect(() => parseTrack123Response(payload, NUMBER)).toThrow(/match|Unbound/);
    }
  });
  it('does not turn rejection, polling or absent history into not-found', () => {
    expect(() => parseTrack123Response({ code: 'B0001' }, NUMBER)).toThrow(expect.objectContaining({
      kind: 'indeterminate', reason: 'guest_refused', message: 'The guest tracking request was refused (B0001)' }));
    // Track123's words for the refusal come along, unless they repeat the number or hold a long digit run.
    expect(() => parseTrack123Response({ code: 'B0001', msg: 'System busy' }, NUMBER)).toThrow('The guest tracking request was refused (B0001: System busy)');
    expect(() => parseTrack123Response({ code: 'A0400', msg: `No ${NUMBER}` }, NUMBER)).toThrow('The guest tracking request was refused (A0400)');
    expect(() => parseTrack123Response({ code: 'A0400', msg: 'Order 123456' }, NUMBER)).toThrow('The guest tracking request was refused (A0400)');
    const payload = fixture(); payload.data.landWaybillLists[0]!.querying = true;
    expect(() => parseTrack123Response(payload, NUMBER)).toThrow(/retrieving/);
    payload.data.landWaybillLists[0]!.querying = false; payload.data.landWaybillLists[0]!.localDetails = [];
    expect(() => parseTrack123Response(payload, NUMBER)).toThrow(/available tracking history/);
    payload.data.landWaybillLists[0]!.nodeStatus = 'UNSTABLE_OFFICIAL_WEBSITE';
    expect(() => parseTrack123Response(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'carrier_unavailable' }));
  });
  it('reads another courier asked by its code and names it as Track123 shows it', () => {
    expect(parseTrack123Response(paket(), PAKET, 'dhl-germany')).toMatchObject({ discovered_carrier: 'dhl', reported_carriers: ['DHL Paket'],
      tracking_url: 'https://www.track123.com/carriers/dhl-germany', events: [{ time: '2026-01-08T09:00:00.000Z', local_time: '2026-01-08T10:00:00' }] });
    expect(() => parseTrack123Response(paket(), PAKET)).toThrow(/match/);
    const other = paket(); other.data.landWaybillLists[0]!.localProviderCode = 'dhl';
    expect(() => parseTrack123Response(other, PAKET, 'dhl-germany')).toThrow(/match/);
  });
  it('counts DPD\'s undated steps, dated 1 January at 00:00, instead of placing them among the scans', () => {
    const row = (eventTime: string, eventDetail: string) => ({ trackingNo: PAKET, eventTime, timezone: '+01:00', eventDetail });
    const dpd = (code: string, ...localDetails: ReturnType<typeof row>[]) => ({ code: '00000', data: { landWaybillLists: [{ trackingNo: PAKET,
      localProviderCode: code, localProviderName: 'DPD', localProviderEnName: 'DPD', querying: false, nodeStatus: 'NORMAL_QUERY', localDetails }] } });
    const readAt = Date.parse('2027-01-10T12:00:00Z');
    const dated = [row('2027-01-04 09:40:00', 'Paket zugestellt'), row('2026-12-30 17:20:00', 'Paket im Paketzustellzentrum')];
    const steps = [row('2027-01-01 00:00:00', 'Paketinfo an DPD übergeben'), row('2027-01-01 00:00:03', 'Paket in Zustellung')];
    for (const code of ['dpd-de', 'dpdfr']) {
      expect(parseTrack123Response(dpd(code, ...dated, ...steps), PAKET, code, readAt)).toMatchObject({ undated_event_count: 2,
        events: [{ description: 'Paket zugestellt' }, { description: 'Paket im Paketzustellzentrum' }] });
    }
    const read = (code: string, ...rows: ReturnType<typeof row>[]) => parseTrack123Response(dpd(code, ...rows), PAKET, code, readAt);
    // Another courier's scan at that minute, a DPD scan a minute later and a reply of such steps alone keep their dates.
    for (const kept of [read('gls', ...dated, steps[0]!), read('dpd-de', ...dated, row('2027-01-01 00:01:00', 'Paket in Zustellung')), read('dpd-de', ...steps)]) {
      expect(kept).not.toHaveProperty('undated_event_count');
      expect(kept.events?.some((scan) => scan.local_time?.startsWith('2027-01-01T00:0'))).toBe(true);
    }
  });
  it('asks the courier page of the named carrier and binds the answer to its code', async () => {
    const pages: string[] = [];
    const trawl = { scrape: async (request: { url: string }) => { pages.push(request.url); return scrapeOf(paket()).scrape(request); } } as unknown as TrawlClient;
    const tracker = adapter({ trawl, env: {}, recorder: NOOP_RECORDER, browserExecutablePath: null });
    await expect(tracker.track({ number: PAKET, carrier: 'dhl' })).resolves.toMatchObject({ discovered_carrier: 'dhl', reported_carriers: ['DHL Paket'] });
    expect(pages).toEqual([`https://www.track123.com/carriers/dhl-germany#trawl-number=${PAKET}`]);
    const wrong = paket(); wrong.data.landWaybillLists[0]!.localProviderCode = 'dhl';
    const misfiled = adapter({ trawl: scrapeOf(wrong) as unknown as TrawlClient, env: {}, recorder: NOOP_RECORDER, browserExecutablePath: null });
    await expect(misfiled.track({ number: PAKET, carrier: 'dhl' })).rejects.toThrow(/match/);
    await expect(tracker.track({ number: PAKET, carrier: 'example-carrier' })).rejects.toMatchObject({ reason: 'unsupported_scope' });
    await expect(tracker.track({ number: PAKET })).rejects.toMatchObject({ reason: 'unsupported_scope' });
    expect(pages).toHaveLength(1);
  });
  it('rejects contradictory clocks and keeps an unzoned clock local', () => {
    const payload = fixture(); payload.data.landWaybillLists[0]!.localDetails[0]!.timezone = '+01:00';
    expect(() => parseTrack123Response(payload, NUMBER)).toThrow(/Conflicting/);
    payload.data.landWaybillLists[0]!.localDetails[0]!.timezone = '';
    expect(parseTrack123Response(payload, NUMBER).events![0]).not.toHaveProperty('time');
  });
  it('keeps the wall clock alone where the offset Track123 gives dates the scan after the read', () => {
    const partner = { code: '00000', data: { landWaybillLists: [{ trackingNo: NUMBER, localProviderCode: 'dpd-uk',
      localProviderEnName: 'DPD(UK)', querying: false, nodeStatus: 'NORMAL_QUERY', localDetails: [{ trackingNo: NUMBER,
        eventTime: '2026-01-08 08:22:00', timezone: '+00:00', eventTimeUtc: '2026-01-08 08:22:00',
        eventDetail: 'The parcel is in transit to its final destination', address: 'Example Partner Sarl' }] }] } };
    // DPD UK's partner abroad, on a clock ahead of London's, read at 07:50 UTC.
    const early = parseTrack123Response(partner, NUMBER, 'dpd-uk', Date.parse('2026-01-08T07:50:00Z')).events![0]!;
    expect(early).toMatchObject({ local_time: '2026-01-08T08:22:00' });
    expect(early).not.toHaveProperty('time');
    expect(parseTrack123Response(partner, NUMBER, 'dpd-uk', Date.parse('2026-01-08T08:20:00Z')).events)
      .toMatchObject([{ time: '2026-01-08T08:22:00.000Z' }]);
  });
  it("keeps the wall clock alone on Cainiao's steps from the line-haul office on, which Track123 labels with China's offset", () => {
    const row = (eventTime: string, eventTimeUtc: string, eventDetail: string, address = '') =>
      ({ trackingNo: NUMBER, eventTime, timezone: '+08:00', eventTimeUtc, eventDetail, address });
    const cainiao = { code: '00000', data: { landWaybillLists: [{ trackingNo: NUMBER, localProviderCode: 'cainiao',
      localProviderEnName: 'Cainiao', querying: false, nodeStatus: 'NORMAL_QUERY', localDetails: [
        row('2026-01-08 20:57:28', '2026-01-08 12:57:28', 'Received by local delivery company,【Example City】'),
        row('2026-01-08 17:09:20', '2026-01-08 09:09:20', 'Import customs clearance complete,Import customs clearance complete'),
        row('2026-01-06 15:48:00', '2026-01-06 07:48:00', 'Arrived at linehaul office,Arrived at linehual office'),
        row('2026-01-06 00:28:00', '2026-01-05 16:28:00', 'Departed from departure country/region,Left from departure country/region'),
        row('2026-01-05 02:26:22', '2026-01-04 18:26:22', 'Departed from sorting center', 'Example Subdistrict')] }] } };
    const events = parseTrack123Response(cainiao, NUMBER, 'cainiao', Date.parse('2026-01-09T00:00:00Z')).events!;
    for (const event of events.slice(0, 3)) {
      expect(event, event.description).not.toHaveProperty('time');
      expect(event.local_time, event.description).toMatch(/^2026-01-0[68]T/);
    }
    // So do the steps at the transit hub and the sorting centre there, in the words Cainiao's tracker shows today.
    const today = ['Departed from destination country/region sorting center', 'Departed from transit country/region', 'Leaving transit country/region',
      'Arrived in transit country/region', 'Handed over from linehaul office'];
    const [list] = cainiao.data.landWaybillLists;
    const abroad = { code: '00000', data: { landWaybillLists: [{ ...list,
      localDetails: today.map((words) => row('2026-01-07 15:48:00', '2026-01-07 07:48:00', words)) }] } };
    expect(parseTrack123Response(abroad, NUMBER, 'cainiao', Date.parse('2026-01-09T00:00:00Z')).events!
      .map(({ time, local_time }) => time ?? local_time)).toEqual(today.map(() => '2026-01-07T15:48:00'));
    // A step joined to itself is told once.
    expect(events.map(({ description }) => description)).toEqual(['Received by local delivery company,【Example City】', 'Import customs clearance complete',
      'Arrived at linehaul office,Arrived at linehual office', 'Departed from departure country/region,Left from departure country/region', 'Departed from sorting center']);
    // Its leg in China, up to the departing flight, keeps the offset Track123 gives.
    expect(events.slice(3)).toMatchObject([{ time: '2026-01-05T16:28:00.000Z' }, { time: '2026-01-04T18:26:22.000Z' }]);
  });
  it("reads UPS's scans on their town's clock, and keeps Purolator's and DHL's wall clock alone, where Track123 labels them with another", () => {
    const history = (code: string, rows: readonly (readonly [eventTime: string, timezone: string, address: string])[]) =>
      parseTrack123Response({ code: '00000', data: { landWaybillLists: [{ trackingNo: NUMBER, localProviderCode: code, querying: false,
        nodeStatus: 'NORMAL_QUERY', localDetails: rows.map(([eventTime, timezone, address]) => ({ trackingNo: NUMBER, eventTime, timezone,
          eventDetail: 'Processed', address })) }] } }, NUMBER, code, Date.parse('2026-01-20T00:00:00Z')).events!;
    const read = (...asked: Parameters<typeof history>) => history(...asked).map(({ time, local_time }) => time ?? local_time);
    // One offset for the whole history, Central Time's: a town on another clock shows it is not the scans'. A row that
    // names no town keeps its wall clock.
    const ups = history('ups', [['2026-01-08 10:00:00', '-06:00', 'Boise, ID, US'], ['2026-01-07 21:30:00', '-06:00', 'Chicago, IL, US'],
      ['2026-01-06 17:08:00', '-06:00', 'US']]);
    expect(ups).toMatchObject([
      { time: '2026-01-08T17:00:00.000Z', local_time: '2026-01-08T10:00:00', time_zone: 'America/Boise', time_zone_basis: 'place' },
      { time: '2026-01-08T03:30:00.000Z', time_zone: 'America/Chicago' }, { local_time: '2026-01-06T17:08:00' }]);
    expect(ups[2]).not.toHaveProperty('time');
    expect(read('ups', [['2026-01-08 10:00:00', '-06:00', 'Chicago, IL, US'], ['2026-01-06 17:08:00', '-06:00', 'US']]))
      .toEqual(['2026-01-08T16:00:00.000Z', '2026-01-06T23:08:00.000Z']);
    expect(read('purolator', [['2026-01-08 15:39:37', '-05:00', 'CALGARY, AB'], ['2026-01-08 11:05:29', '-05:00', 'PUROLATOR']]))
      .toEqual(['2026-01-08T15:39:37', '2026-01-08T11:05:29']);
    expect(read('purolator', [['2026-01-08 11:05:29', '-05:00', 'PUROLATOR']])).toEqual(['2026-01-08T16:05:29.000Z']);
    // DHL's own label is Germany's, in summer time too; under any other a scan keeps its wall clock.
    expect(read('dhl-germany', [['2026-01-08 12:31:08', '+08:00', 'Valladolid'], ['2026-01-07 01:54:25', '+00:00', 'Frankfurt'],
      ['2026-01-06 06:46:00', '+01:00', 'MARSEILLE - FRANCE'], ['2025-07-06 06:46:00', '+02:00', '']]))
      .toEqual(['2026-01-08T12:31:08', '2026-01-07T01:54:25', '2026-01-06T05:46:00.000Z', '2025-07-06T04:46:00.000Z']);
  });
  it("dates Japan Post's scans at a place with a Japanese postcode on Tokyo time, whatever offset Track123 gives", () => {
    const japan = (address: string) => ({ code: '00000', data: { landWaybillLists: [{ trackingNo: NUMBER, localProviderCode: 'japan-post',
      localProviderEnName: 'Japan Post', querying: false, nodeStatus: 'NORMAL_QUERY', localDetails: [{ trackingNo: NUMBER,
        eventTime: '2026-01-08 09:20:00', timezone: '+08:00', eventTimeUtc: '2026-01-08 01:20:00',
        eventDetail: 'Dispatch from outward office of exchange', address }] }] } });
    expect(parseTrack123Response(japan('EXAMPLE,EXAMPLE KEN,100-0001'), NUMBER, 'japan-post').events).toMatchObject([
      { time: '2026-01-08T00:20:00.000Z', local_time: '2026-01-08T09:20:00' }]);
    // A place elsewhere keeps the offset Track123 gives.
    expect(parseTrack123Response(japan('EXAMPLE'), NUMBER, 'japan-post').events).toMatchObject([{ time: '2026-01-08T01:20:00.000Z' }]);
    // A prefecture without a postcode is in Japan too.
    expect(parseTrack123Response(japan('TOKYO,EXAMPLE INT'), NUMBER, 'japan-post').events).toMatchObject([{ time: '2026-01-08T00:20:00.000Z' }]);
  });
  it("reads Japan Post's scans abroad on the clock Japan Post's adapter reads them on, whatever offset Track123 gives", () => {
    const abroad = (address: string) => parseTrack123Response({ code: '00000', data: { landWaybillLists: [{ trackingNo: NUMBER,
      localProviderCode: 'japan-post', localProviderEnName: 'Japan Post', querying: false, nodeStatus: 'NORMAL_QUERY', localDetails: [{
        trackingNo: NUMBER, eventTime: '2026-01-08 07:00:00', timezone: '+08:00', eventTimeUtc: '2026-01-07 23:00:00',
        eventDetail: 'Arrival at inward office of exchange', address }] }] } }, NUMBER, 'japan-post', Date.parse('2026-01-09T00:00:00Z')).events![0]!;
    // A country on one clock gives its clock, its office or not.
    expect(abroad('HONG KONG,EXAMPLE AIR MAIL CENTRE')).toMatchObject({ time: '2026-01-07T23:00:00.000Z' });
    expect(abroad('UNITED KINGDOM,EXAMPLE CITY')).toMatchObject({ time: '2026-01-08T07:00:00.000Z' });
    // A country of several clocks keeps the wall clock alone, as Japan Post's own row does.
    for (const address of ['AUSTRALIA,EXAMPLE CITY', 'UNITED STATES OF AMERICA,ISC EXAMPLE CITY CA (USPS)', 'UNITED STATES OF AMERICA']) {
      const event = abroad(address);
      expect(event, address).toMatchObject({ local_time: '2026-01-08T07:00:00' });
      expect(event, address).not.toHaveProperty('time');
    }
    const fedex = fixture(); fedex.data.landWaybillLists[0]!.localDetails[0]!.address = 'EXAMPLE,100-0001';
    expect(parseTrack123Response(fedex, NUMBER).events).toMatchObject([{ time: '2026-01-08T15:00:00.000Z' }]);
  });
  it("reads DPD France's rows on Paris's clock, whatever offset Track123 gives, without the words beside their place", () => {
    const row = (eventTime: string, eventDetail: string, address: string, timezone = '+08:00') => ({ trackingNo: PAKET, eventTime, timezone, eventDetail, address });
    const reply = { code: '00000', data: { landWaybillLists: [{ trackingNo: PAKET, localProviderCode: 'dpdfr', localProviderName: 'DPD (FR)',
      localProviderEnName: 'DPD (FR)', querying: false, nodeStatus: 'NORMAL_QUERY', localDetails: [
        row('2030-02-13 00:20:00', 'Your collection request has been registered', 'Agence DPD de Example (999)'),
        row('2030-02-13 00:10:00', 'The collection of your parcel in the Pickup parcelshop is scheduled', 'Relais Pickup See details >'),
        row('2030-02-08 08:10:00', 'The consignee is reminded by SMS about the availability of his parcel in the Pickup parcelshop', 'Relais Pickup See details >'),
        row('2030-02-05 15:30:00', 'Your parcel is available in a Pickup parcelshop, and we have informed the consignee by SMS/e-mail', 'Relais Pickup See details >'),
        row('2030-02-05 15:20:00', 'The consignee was absent when our driver attempted delivery, so we dropped off your parcel at a Pickup point', 'Relais Pickup See details >'),
        row('2030-02-04 18:05:09', 'In transit', '', '+01:00')] }] } };
    const readAt = Date.parse('2030-02-13T06:00:00Z');
    const result = parseTrack123Response(reply, PAKET, 'dpdfr', readAt);
    expect(result.events!.map(({ time, location, stage }) => [time, location, stage])).toEqual([
      ['2030-02-12T23:20:00.000Z', 'Agence DPD de Example (999)', 'pending'],
      ['2030-02-12T23:10:00.000Z', 'Relais Pickup', 'pending'],
      ['2030-02-08T07:10:00.000Z', 'Relais Pickup', 'ready_for_pickup'],
      ['2030-02-05T14:30:00.000Z', 'Relais Pickup', 'ready_for_pickup'],
      ['2030-02-05T14:20:00.000Z', 'Relais Pickup', 'failed_attempt'],
      ['2030-02-04T17:05:09.000Z', undefined, 'in_transit'],
    ]);
    // The parcel waits at the point until DPD fetches it, whatever its two newest rows plan.
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup' });
    const delivered = structuredClone(reply);
    delivered.data.landWaybillLists[0]!.localDetails = [row('2030-02-06 13:07:00', 'Your parcel has been delivered', 'Delivered to the recipient')];
    const [scan] = parseTrack123Response(delivered, PAKET, 'dpdfr', readAt).events!;
    expect(scan).toMatchObject({ time: '2030-02-06T12:07:00.000Z', stage: 'delivered' });
    expect(scan).not.toHaveProperty('location');
  });
  it("dates Correos Spain's scans on Madrid's clock, and the origin post's on that post's, whatever offset Track123 gives", () => {
    const item = 'RR904712385IN';
    const correos = (...rows: [string, string, string][]) => ({ code: '00000', data: { landWaybillLists: [{ trackingNo: item,
      localProviderCode: 'correos-spain', localProviderEnName: 'Correos Spain', querying: false, nodeStatus: 'NORMAL_QUERY',
      localDetails: rows.map(([eventTime, eventTimeUtc, eventDetail]) => ({ trackingNo: item, eventTime, timezone: '+08:00', eventTimeUtc,
        eventDetail, address: '' })) }] } });
    expect(parseTrack123Response(correos(
      ['2026-01-08 15:41:18', '2026-01-08 07:41:18', 'Shipment information has been received from the postal operator at the point of origin although the shipment has not yet arrived in Spain.'],
      ['2026-01-06 12:43:13', '2026-01-06 04:43:13', 'Shipment has been pre-registered in the Correos systems, pending deposit'],
      ['2026-01-05 10:00:00', '2026-01-05 02:00:00', 'In the exchange office'],
    ), item, 'correos-spain').events).toMatchObject([
      { time: '2026-01-08T14:41:18.000Z', local_time: '2026-01-08T15:41:18', stage: 'registered' },
      { time: '2026-01-06T11:43:13.000Z', local_time: '2026-01-06T12:43:13', stage: 'registered' },
      { time: '2026-01-05T04:30:00.000Z', local_time: '2026-01-05T10:00:00' },
    ]);
    // In summer, Madrid's clock is two hours ahead of UTC.
    expect(parseTrack123Response(correos(['2026-07-06 12:43:13', '2026-07-06 04:43:13', 'Shipment has been pre-registered in the Correos systems, pending deposit']),
      item, 'correos-spain').events).toMatchObject([{ time: '2026-07-06T10:43:13.000Z' }]);
    // From a country on several clocks, the origin post's scan is on its main one.
    const american = correos(['2026-01-05 10:00:00', '2026-01-05 02:00:00', 'In the exchange office']);
    american.data.landWaybillLists[0]!.trackingNo = 'RR904712385US'; american.data.landWaybillLists[0]!.localDetails[0]!.trackingNo = 'RR904712385US';
    expect(parseTrack123Response(american, 'RR904712385US', 'correos-spain').events).toMatchObject([{ time: '2026-01-05T15:00:00.000Z', local_time: '2026-01-05T10:00:00' }]);
  });
  it("reads China Post's copies of the destination post's scans on the country they name, or on their wall clock alone", () => {
    const china = (...rows: [string, string, string][]) => ({ code: '00000', data: { landWaybillLists: [{ trackingNo: NUMBER,
      localProviderCode: 'china-post', localProviderEnName: 'China Post', querying: false, nodeStatus: 'NORMAL_QUERY',
      localDetails: rows.map(([eventTime, eventTimeUtc, eventDetail]) => ({ trackingNo: NUMBER, eventTime, timezone: '+08:00', eventTimeUtc,
        eventDetail, address: '' })) }] } });
    const departed = ['2026-01-09 20:58:00', '2026-01-09 12:58:00', '离开【法国】处理中心'] as [string, string, string];
    const arrived = ['2026-01-08 08:47:00', '2026-01-08 00:47:00', '到达寄达地处理中心'] as [string, string, string];
    const exported = ['2026-01-05 14:16:00', '2026-01-05 06:16:00', '出口海关/放行'] as [string, string, string];
    expect(parseTrack123Response(china(departed, arrived, exported), NUMBER, 'china-post').events).toMatchObject([
      { time: '2026-01-09T19:58:00.000Z', local_time: '2026-01-09T20:58:00', time_zone: 'Europe/Paris', time_zone_basis: 'place' },
      { time: '2026-01-08T07:47:00.000Z', local_time: '2026-01-08T08:47:00', time_zone: 'Europe/Paris', time_zone_basis: 'neighbour' },
      { time: '2026-01-05T06:16:00.000Z', local_time: '2026-01-05T14:16:00' },
    ]);
    // The hold at the delivery office names no place: that post's step on the way, on its clock.
    expect(parseTrack123Response(china(['2026-01-10 08:12:00', '2026-01-10 00:12:00', '境外投递点留存'], departed), NUMBER, 'china-post').events?.[0]).toMatchObject({
      time: '2026-01-10T07:12:00.000Z', description: 'Held at the delivery office abroad', stage: 'in_transit', time_zone: 'Europe/Paris' });
    // With no country named, the destination post's scan keeps its wall clock; China Post's own keeps the label.
    const [unplaced, origin] = parseTrack123Response(china(arrived, exported), NUMBER, 'china-post').events!;
    expect(unplaced).toMatchObject({ local_time: '2026-01-08T08:47:00' }); expect(unplaced).not.toHaveProperty('time');
    expect(origin).toMatchObject({ time: '2026-01-05T06:16:00.000Z' });
    // The origin post's acceptance of an item from abroad is on that post's clock, whatever offset labels it.
    expect(parseTrack123Response(china(exported, ['2026-01-04 17:58:00', '2026-01-04 09:58:00', '【英国】已收件']), NUMBER, 'china-post').events?.[1]).toMatchObject({
      time: '2026-01-04T17:58:00.000Z', local_time: '2026-01-04T17:58:00', time_zone: 'Europe/London', time_zone_basis: 'place', description: 'Accepted', stage: 'accepted' });
    const [, american] = parseTrack123Response(china(exported, ['2026-01-04 17:58:00', '2026-01-04 09:58:00', '【美国】已收件']), NUMBER, 'china-post').events!;
    expect(american).toMatchObject({ local_time: '2026-01-04T17:58:00' }); expect(american).not.toHaveProperty('time');
    // So is its customs' release, which names no place.
    expect(parseTrack123Response(china(['2026-01-05 11:20:00', '2026-01-05 03:20:00', '海关放行'], ['2026-01-04 17:58:00', '2026-01-04 09:58:00', '【英国】已收件']),
      NUMBER, 'china-post').events?.[0]).toMatchObject({ time: '2026-01-05T11:20:00.000Z', time_zone: 'Europe/London', time_zone_basis: 'place' });
    // A country on several clocks lends none.
    for (const row of parseTrack123Response(china(['2026-01-09 20:58:00', '2026-01-09 12:58:00', '离开【美国】处理中心'], arrived), NUMBER,
      'china-post').events!) {
      expect(row).not.toHaveProperty('time'); expect(row).not.toHaveProperty('time_zone');
    }
    // Russia, under its long name too, lends the clock most of it keeps, as 17TRACK's copies take.
    expect(parseTrack123Response(china(['2026-01-09 20:58:00', '2026-01-09 12:58:00', '已到达【俄罗斯联邦】投递局'], ['2026-01-08 08:47:00', '2026-01-08 00:47:00', '离开【俄罗斯联邦】处理中心'],
      exported), NUMBER, 'china-post').events).toMatchObject([
      { time: '2026-01-09T17:58:00.000Z', local_time: '2026-01-09T20:58:00', time_zone: 'Europe/Moscow' },
      { time: '2026-01-08T05:47:00.000Z', time_zone: 'Europe/Moscow', time_zone_basis: 'place' }, { time: '2026-01-05T06:16:00.000Z' }]);
    // The destination post's row placed by its office in its own script takes that town's clock; a place in Latin
    // letters keeps China's offset.
    const placed = (address: string) => {
      const reply = china(['2026-12-05 00:00:00', '2026-12-04 16:00:00', '邮件在该国内转运中']);
      reply.data.landWaybillLists[0]!.localDetails[0]!.address = address;
      return parseTrack123Response(reply, NUMBER, 'china-post').events![0];
    };
    expect(placed('Москва 44')).toMatchObject({ time: '2026-12-04T21:00:00.000Z', local_time: '2026-12-05T00:00:00',
      time_zone: 'Europe/Moscow', time_zone_basis: 'place' });
    expect(placed('Salt Lake City, UT 84104')).toMatchObject({ time: '2026-12-04T16:00:00.000Z' });
    // Another courier's rows in the same words keep Track123's label.
    expect(parseTrack123Response({ ...china(arrived), data: { landWaybillLists: [{ ...china(arrived).data.landWaybillLists[0]!, localProviderCode: 'fedex' }] } },
      NUMBER).events).toMatchObject([{ time: '2026-01-08T00:47:00.000Z' }]);
  });
  it("shows China Post's labels in English, staged as the Chinese was, placed by their 【】 where no place is given", () => {
    const reply = (code: string) => ({ code: '00000', data: { landWaybillLists: [{ trackingNo: NUMBER, localProviderCode: code,
      localProviderEnName: 'Sample', querying: false, nodeStatus: 'NORMAL_QUERY',
      localDetails: ([['2026-01-06 09:00:00', '货物电子信息已经收到', ''], ['2026-01-05 18:00:00', '启运【香港】', ''],
        ['2026-01-05 14:16:00', '送交出口海关', '示例市'], ['2026-01-05 10:00:00', '邮件离开【示例中心】，正在发往下一站', '示例市'],
        ['2026-01-04 10:00:00', '中国邮政已收取邮件', '示例市']] as const).map(([eventTime, eventDetail, address]) => ({ trackingNo: NUMBER,
        eventTime, timezone: '+08:00', eventDetail, address })) }] } });
    const read = (code: string) => parseTrack123Response(reply(code), NUMBER, code, Date.parse('2026-02-01T00:00:00Z')).events!
      .map(({ description, location, stage }) => [description, location ?? null, stage]);
    expect(read('china-post')).toEqual([
      ['货物电子信息已经收到', null, 'registered'],
      ['Departure', '香港', 'in_transit'],
      ['Presented to export customs', '示例市', 'customs'],
      ['Departed for the next stop', '示例市', 'in_transit'],
      ['China Post has received the mail', '示例市', 'accepted'],
    ]);
    // The wait at the origin's customs is customs' as China Post's map reads it, not the export step of the shared rules.
    const waiting = { code: '00000', data: { landWaybillLists: [{ trackingNo: NUMBER, localProviderCode: 'china-post', localProviderEnName: 'China Post',
      querying: false, nodeStatus: 'NORMAL_QUERY', localDetails: [{ trackingNo: NUMBER, eventTime: '2026-01-05 19:15:00', timezone: '+08:00',
        eventDetail: '邮件到达始发地海关【CN】，等待清关', address: '' }] }] } };
    expect(parseTrack123Response(waiting, NUMBER, 'china-post', Date.parse('2026-02-01T00:00:00Z')).events).toMatchObject([
      { description: 'Arrived at origin customs, awaiting clearance', stage: 'customs' }]);
    // Import customs abroad approving the item with its taxes or duties to pay holds it in customs.
    const approved = { code: '00000', data: { landWaybillLists: [{ trackingNo: NUMBER, localProviderCode: 'china-post', localProviderEnName: 'China Post',
      querying: false, nodeStatus: 'NORMAL_QUERY', localDetails: [{ trackingNo: NUMBER, eventTime: '2026-01-07 09:00:00', timezone: '+08:00',
        eventDetail: '境外进口海关批准，需支付税款和/或关税', address: '' }] }] } };
    expect(parseTrack123Response(approved, NUMBER, 'china-post', Date.parse('2026-02-01T00:00:00Z')).events).toMatchObject([
      { description: 'Approved by import customs abroad, taxes or duties to pay', stage: 'customs' }]);
    // A step where the place belongs is the row's where its label says no more than that the item arrived.
    const depot = { code: '00000', data: { landWaybillLists: [{ trackingNo: NUMBER, localProviderCode: 'china-post', localProviderEnName: 'China Post',
      querying: false, nodeStatus: 'NORMAL_QUERY', localDetails: [{ trackingNo: NUMBER, eventTime: '2026-01-07 09:00:00', timezone: '+08:00',
        eventDetail: '抵达【Shipment Received in Depot】', address: 'Shipment Received in Depot' }] }] } };
    const [received] = parseTrack123Response(depot, NUMBER, 'china-post', Date.parse('2026-02-01T00:00:00Z')).events!;
    expect(received).toMatchObject({ description: 'Shipment Received in Depot', stage: 'in_transit' });
    expect(received).not.toHaveProperty('location');
    // Another courier's rows in the same words keep them.
    expect(read('fedex').map(([description]) => description)).toEqual(
      ['货物电子信息已经收到', '启运【香港】', '送交出口海关', '邮件离开【示例中心】，正在发往下一站', '中国邮政已收取邮件']);
  });
  it("reads the ends of Poste Italiane's sentences as Poste's own map does, and its intake of mail from abroad as a step on its way", () => {
    const reply = (number: string, code: string) => ({ code: '00000', data: { landWaybillLists: [{ trackingNo: number, localProviderCode: code,
      localProviderEnName: 'Sample', querying: false, nodeStatus: 'NORMAL_QUERY',
      localDetails: ([['2026-01-08 08:00:00', 'la spedizione è in consegna'],
        ['2026-01-07 10:00:00', 'in lavorazione per la consegna'], ['2026-01-06 10:00:00', 'in data'],
        ['2026-01-05 10:00:00', 'da un nostro operatore']] as const).map(([eventTime, eventDetail]) => ({ trackingNo: number,
        eventTime, timezone: '+01:00', eventDetail, address: '' })) }] } });
    const read = (number: string, code = 'poste-italiane') => parseTrack123Response(reply(number, code), number, code, Date.parse('2026-02-01T00:00:00Z'));
    const own = read('RR123456785IT');
    expect(own.current_stage).toBe('out_for_delivery');
    expect(own.events!.map(({ description, stage, stage_source }) => [description, stage, stage_source])).toEqual([
      ['la spedizione è in consegna', 'out_for_delivery', 'wording:language'], ['in lavorazione per la consegna', 'in_transit', 'carrier_map'],
      ['in data', 'in_transit', 'carrier_map'], ['da un nostro operatore', 'accepted', 'carrier_map'],
    ]);
    expect(read('RR123456785CN').events!.at(-1)).toMatchObject({ description: 'da un nostro operatore', stage: 'in_transit' });
    // Another courier's rows in the same words stay unread.
    expect(read('RR123456785IT', 'correos-spain').events!.at(-1)).toMatchObject({ stage: 'pending', stage_source: 'none' });
  });
  it('is opt-in, and asked only about the carrier the lookup is for when its courier page is listed', () => {
    expect(universalPlan({ carriers: ['fedex'], trackingNumber: NUMBER }).sources).not.toContain('Track123');
    expect(universalPlan({ carriers: ['fedex'], trackingNumber: NUMBER, enableTrack123: true }).sources).toContain('Track123');
    expect(universalPlan({ carriers: ['dhl'], trackingNumber: PAKET, enableTrack123: true }).sources).toContain('Track123');
    // Its page for a carrier that is only confirmed or discovered for the number could answer for another parcel.
    expect(universalPlan({ carriers: ['usps', 'fedex'], trackingNumber: NUMBER, enableTrack123: true }).sources).not.toContain('Track123');
    expect(universalPlan({ carriers: [undefined, 'fedex'], trackingNumber: NUMBER, enableTrack123: true }).sources).not.toContain('Track123');
    expect(universalPlan({ trackingNumber: NUMBER, enableTrack123: true }).sources).not.toContain('Track123');
  });
  it('takes its place by the history its page had for the carrier, among the browser providers', () => {
    // Someone waits: the HTTP providers with the same history are asked first.
    const waited = universalPlan({ carriers: ['dhl-express'], trackingNumber: NUMBER, enableTrack123: true });
    expect([waited.tier('Track123'), waited.tier('Ship24')]).toEqual(['full', 'full']);
    expect(waited.sources.indexOf('Track123')).toBeGreaterThan(waited.sources.indexOf('Ship24'));
    // Nobody waits: it shares the carrier's numbers with the providers of its tier.
    const first = new Set(Array.from({ length: 400 }, (_, index) => universalPlan({ carriers: ['dhl-express'],
      trackingNumber: String(900000000000 + index), enableTrack123: true, background: true }).sources[0]));
    expect(first).toContain('Track123');
    expect(first).toContain('Ship24');
  });
  it('does not hide a failed poll behind an earlier history', async () => {
    const trawl = { scrape: async () => ({ capturedResponses: [
      { url: TRACK123_QUERY, status: 200, trackingNumberSubmitted: NUMBER, body: JSON.stringify(fixture()) },
      { url: TRACK123_POLL, status: 0, trackingNumberSubmitted: NUMBER, body: null, error: 'request-failed' },
    ] }) } as unknown as TrawlClient;
    const tracker = adapter({ trawl, env: {}, recorder: NOOP_RECORDER, browserExecutablePath: null });
    await expect(tracker.track({ number: NUMBER, carrier: 'fedex' })).rejects.toThrow(/Incomplete/);
    await expect(tracker.track({ number: NUMBER, carrier: 'example-carrier' })).rejects.toThrow(/named carrier/);
  });
  it('is still reading the courier when the time ends with a poll on its way', async () => {
    const reading = fixture(); reading.data.landWaybillLists[0]!.querying = true;
    const query = { url: TRACK123_QUERY, status: 200, trackingNumberSubmitted: NUMBER, body: JSON.stringify(reading) };
    const poll = { url: TRACK123_POLL, status: 0, trackingNumberSubmitted: NUMBER, body: null, error: 'track123-request-pending' };
    const lookup = (capturedResponses: object[]) => adapter({ trawl: { scrape: async () => ({ capturedResponses }) } as unknown as TrawlClient,
      env: {}, recorder: NOOP_RECORDER, browserExecutablePath: null }).track({ number: NUMBER, carrier: 'fedex' });
    await expect(lookup([query, poll])).rejects.toMatchObject({ kind: 'indeterminate', reason: 'lookup_pending' });
    await expect(lookup([poll])).rejects.toThrow(/Incomplete/);
  });
});
