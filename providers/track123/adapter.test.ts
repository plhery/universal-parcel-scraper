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
    // From a country on several clocks, the origin post's scan keeps its wall clock alone.
    const american = correos(['2026-01-05 10:00:00', '2026-01-05 02:00:00', 'In the exchange office']);
    american.data.landWaybillLists[0]!.trackingNo = 'RR904712385US'; american.data.landWaybillLists[0]!.localDetails[0]!.trackingNo = 'RR904712385US';
    const [kept] = parseTrack123Response(american, 'RR904712385US', 'correos-spain').events!;
    expect(kept).toMatchObject({ local_time: '2026-01-05T10:00:00' }); expect(kept).not.toHaveProperty('time');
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
    // With no country named, the destination post's scan keeps its wall clock; China Post's own keeps the label.
    const [unplaced, origin] = parseTrack123Response(china(arrived, exported), NUMBER, 'china-post').events!;
    expect(unplaced).toMatchObject({ local_time: '2026-01-08T08:47:00' }); expect(unplaced).not.toHaveProperty('time');
    expect(origin).toMatchObject({ time: '2026-01-05T06:16:00.000Z' });
    // A country on several clocks lends none.
    for (const row of parseTrack123Response(china(['2026-01-09 20:58:00', '2026-01-09 12:58:00', '离开【美国】处理中心'], arrived), NUMBER,
      'china-post').events!) {
      expect(row).not.toHaveProperty('time'); expect(row).not.toHaveProperty('time_zone');
    }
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
    // Import customs abroad approving the item with its taxes or duties to pay holds it in customs.
    const approved = { code: '00000', data: { landWaybillLists: [{ trackingNo: NUMBER, localProviderCode: 'china-post', localProviderEnName: 'China Post',
      querying: false, nodeStatus: 'NORMAL_QUERY', localDetails: [{ trackingNo: NUMBER, eventTime: '2026-01-07 09:00:00', timezone: '+08:00',
        eventDetail: '境外进口海关批准，需支付税款和/或关税', address: '' }] }] } };
    expect(parseTrack123Response(approved, NUMBER, 'china-post', Date.parse('2026-02-01T00:00:00Z')).events).toMatchObject([
      { description: 'Approved by import customs abroad, taxes or duties to pay', stage: 'customs' }]);
    // Another courier's rows in the same words keep them.
    expect(read('fedex').map(([description]) => description)).toEqual(
      ['货物电子信息已经收到', '启运【香港】', '送交出口海关', '邮件离开【示例中心】，正在发往下一站', '中国邮政已收取邮件']);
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
    const waited = universalPlan({ carriers: ['fedex'], trackingNumber: NUMBER, enableTrack123: true });
    expect(waited.tier('Track123')).toBe('full');
    expect(waited.sources.indexOf('Track123')).toBeGreaterThan(waited.sources.indexOf('ParcelsApp'));
    // Nobody waits: it shares the carrier's numbers with the providers of its tier.
    const first = new Set(Array.from({ length: 400 }, (_, index) => universalPlan({ carriers: ['fedex'],
      trackingNumber: String(900000000000 + index), enableTrack123: true, background: true }).sources[0]));
    expect(first).toContain('Track123');
    expect(first).toContain('ParcelsApp');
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
});
