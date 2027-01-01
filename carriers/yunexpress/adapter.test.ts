import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient, type TrawlScrapeResponse } from '../../core/transport/index.js';
import { adapter, normalizeYunExpressNumber, parse, parseCaptured, YunExpressTracker, yunExpressTrackingUrl } from './adapter.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { PAGE_REST_MS } from '../../core/runner/pageRest.js';
import { recognitionCandidates } from '../../core/recognition/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { viewerText } from '../../testing/viewerText.js';
import statuses from './statuses.json' with { type: 'json' };
import { withReturnStates } from '../../core/status/returnState.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { sameInstantIdentityPolicy } from './identity.js';
import { isYunExpressDataRecord, isYunExpressNotice, statusMap, withoutRepeatedParts, yunExpressCodeStatus, yunExpressStatus } from './status.js';

const NUMBER = 'YT0000000000000001';
const API = 'https://services.yuntrack.com/Track/Query';
const fixture = (name = 'in-transit') => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const captured = (body = fixture()): TrawlScrapeResponse => ({ url: 'https://www.yuntrack.com/parcelTracking', html: '<div>Tracking results</div>', tier: 2,
  statusCode: 200, userAgent: null, cookies: [], raw: {}, capturedResponses: [{ url: API, status: 200, headers: {}, body: JSON.stringify(body), base64Encoded: false, truncated: false, error: null }] });

it.each([
  ["Arrived at Carrier's Delivery Station", "in_transit"],
  ["Votre colis est en transit sur nos plateformes logistiques.", "in_transit"],
  ["Votre Colissimo est en transit sur nos plateformes logistiques.", "in_transit"],
  ["Arrived at Pickup Facility", "in_transit"],
  ["In transit (12)", "in_transit"],
  ["In transit to Sample Parcels", "in_transit"],
  ["Shipment delivered to iMile RDC or Lastmile vendor", "in_transit"],
  ["Arrived at USPS Regional Facility", "in_transit"],
  ["Departed USPS Regional Facility", "in_transit"],
  ["Arrived at Origin Hub", "in_transit"],
  ["Departed Destination Hub", "in_transit"],
  ["【Sample DC】Received.", "in_transit"],
  ["【Sample DS】Arrived.", "in_transit"],
  ["Shipment information received，Sample is waiting for shipment", "registered"],
  ["Out for Delivery, Expected Delivery by 7:15pm", "out_for_delivery"],
  ["Out for Delivery, Expected Delivery Between 11:30am and 3:30pm", "out_for_delivery"], ] as const)('maps the YunExpress scan %s to %s', (wording, stage) => {
  const payload = fixture();
  const item = payload.ResultList[0];
  item.TrackInfo.LastTrackEvent.ProcessContent = wording;
  item.TrackData.ProcessGroupList[0].ProcessDetailList[0].ProcessContent =
    `${wording}----${item.TrackInfo.LastTrackEvent.ProcessLocation}`;
  expect(parse(payload, NUMBER).events?.[0]).toMatchObject({ description: wording, stage });
  expect(statusMap.stage(null, normalizeStatusWording(wording))).toBe(stage);
});

describe('YunExpress captured response projection', () => {
  it('binds a JM waybill as it binds a YT one', () => {
    const jm = 'JM0000000000000001';
    const payload = fixture();
    payload.ResultList[0].Id = jm;
    payload.ResultList[0].TrackInfo.WaybillNumber = jm;
    expect(parse(payload, jm).events).toHaveLength(14);
    expect(() => parse(payload, NUMBER)).toThrow('different or ambiguous');
  });
  it('binds a YT waybill that U and three digits continue by the whole number', () => {
    const waybill = `${NUMBER}U001`;
    expect(normalizeYunExpressNumber(waybill.toLowerCase())).toBe(waybill);
    expect(yunExpressTrackingUrl(waybill)).toBe(`https://www.yuntrack.com/parcelTracking?id=${waybill}`);
    for (const bad of [`${NUMBER}U01`, `${NUMBER}U0001`, `${NUMBER}A001`, 'JM0000000000000001U001']) {
      expect(() => normalizeYunExpressNumber(bad)).toThrow(InvalidInputError);
    }
    const payload = fixture();
    payload.ResultList[0].Id = waybill;
    payload.ResultList[0].TrackInfo.WaybillNumber = waybill;
    expect(parse(payload, waybill).events).toHaveLength(14);
    expect(() => parse(payload, NUMBER)).toThrow('different or ambiguous');
    payload.ResultList[0].TrackInfo.WaybillNumber = NUMBER;
    expect(() => parse(payload, waybill)).toThrow('inconsistent parcel identity');
  });
  it('binds an Aramex New Zealand label to the waybill YunExpress handed over with it', () => {
    const label = 'MX0000000017';
    const payload = fixture();
    payload.ResultList[0].Id = label;
    payload.ResultList[0].TrackInfo.TrackingNumber = label;
    payload.ResultList[0].TrackInfo.DestinationCountryCode = 'NZ';
    const handed = parse(payload, label);
    expect(handed.events).toHaveLength(14);
    // Aramex New Zealand delivers the parcel under the label, so YunExpress's answer is the leg before.
    expect(normalizeCarrierResult(handed)).toMatchObject({ destination_country: 'NZ', delivery_carrier: 'aramex-nz', delivery_tracking_number: label });
    expect(deliveryHandoff('yunexpress', label, handed)).toEqual({ carrier: 'aramex-nz', number: label, basis: 'partner' });
    payload.ResultList[0].TrackInfo.DestinationCountryCode = 'AU';
    expect(() => parse(payload, label)).toThrow('inconsistent parcel identity');
    payload.ResultList[0].TrackInfo.DestinationCountryCode = 'NZ';
    payload.ResultList[0].TrackInfo.TrackingNumber = 'MX0000000025';
    expect(() => parse(payload, label)).toThrow('inconsistent parcel identity');
    payload.ResultList[0].TrackInfo.TrackingNumber = label;
    payload.ResultList[0].TrackInfo.WaybillNumber = label;
    expect(() => parse(payload, label)).toThrow('inconsistent parcel identity');
    const unknown = fixture('not-found');
    unknown.ResultList[0].Id = label;
    unknown.ResultList[0].TrackInfo.WaybillNumber = label;
    expect(() => parse(unknown, label)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });
  it.each([['PN00000000017', 'PN00000000025'], ['SO20260305000017', 'SO20260305000025']])('binds a shipper order number, %s, to the waybill the tracker names beside it', (order, another) => {
    expect(normalizeYunExpressNumber(` ${order.toLowerCase().replace(/(\d{4})/g, '$1 ')}`)).toBe(order);
    expect(yunExpressTrackingUrl(order)).toBe(`https://www.yuntrack.com/parcelTracking?id=${order}`);
    for (const bad of ['PN0000000001', 'PN000000000017', 'PM00000000017', 'SO20261305000017', 'SO2026030500001', 'SO20260305000017A']) expect(() => normalizeYunExpressNumber(bad)).toThrow(InvalidInputError);
    const payload = fixture();
    const item = payload.ResultList[0];
    item.Id = order;
    item.TrackInfo.CustomerOrderNumber = order;
    expect(normalizeCarrierResult(parse(payload, order))).toMatchObject({ canonical_tracking_number: NUMBER, current_stage: 'customs',
      delivery_tracking_number: '9000000000000000000001' });
    // A waybill asked by itself names no other number, whatever order it was shipped for.
    item.Id = NUMBER;
    expect(parse(payload, NUMBER)).not.toHaveProperty('canonical_tracking_number');
    item.Id = order;
    item.TrackInfo.CustomerOrderNumber = another;
    expect(() => parse(payload, order)).toThrow('inconsistent parcel identity');
    item.TrackInfo.CustomerOrderNumber = order;
    item.TrackInfo.WaybillNumber = order;
    expect(() => parse(payload, order)).toThrow('inconsistent parcel identity');
    const unknown = fixture('not-found');
    unknown.ResultList[0].Id = order;
    unknown.ResultList[0].TrackInfo.WaybillNumber = order;
    expect(() => parse(unknown, order)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });
  it.each(['PN00000000017', 'SO20260305000017'])('is asked in browser recognition for a shipper order number alone, %s', async (order) => {
    expect(recognitionCandidates(order).map(({ carrier }) => carrier)).not.toContain('yunexpress');
    expect(recognitionCandidates(order, { phase: 'browser' }).map(({ carrier }) => carrier)).toContain('yunexpress');
    const reply = (known: boolean) => {
      const body = fixture(known ? 'in-transit' : 'not-found');
      body.ResultList[0].Id = order;
      body.ResultList[0].TrackInfo.WaybillNumber = known ? NUMBER : order;
      body.ResultList[0].TrackInfo.CustomerOrderNumber = known ? order : '';
      return captured(body);
    };
    const asked = (known: boolean) => adapter({ trawl: { scrape: vi.fn().mockResolvedValue(reply(known)) }, browserExecutablePath: null } as never)
      .recognizeWithBrowser!(order, { budgetMs: 40_000 });
    expect(await asked(true)).toMatchObject({ known: true, lastActivityAt: '2026-03-20T17:39:00.000Z', result: { canonical_tracking_number: NUMBER } });
    expect(await asked(false)).toMatchObject({ known: false });
  });
  it('binds both result identities, preserves per-event clock evidence and reads the consignee', () => {
    const result = normalizeCarrierResult(parse(fixture(), NUMBER));
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', last_update: '2026-03-20T13:39:00-04:00',
      destination_country: 'US', delivery_tracking_number: '9000000000000000000001' });
    expect(result.events).toHaveLength(14);
    expect(result.events?.[0]).toMatchObject({ time: '2026-03-20T13:39:00-04:00', location: 'Example facility' });
    expect(result.events?.[1]).toMatchObject({ local_time: '2026-03-19T13:39:00' });
    expect(result.events?.[1]!.time).toBeUndefined();
    expect(result.events?.at(-1)?.stage).toBe('registered');
    expect(result).toMatchObject({ receiver_name: 'PRIVATE_NAME', receiver_address: 'PRIVATE_ADDRESS' });
    expect(JSON.stringify({ ...result, receiver_name: null, receiver_address: null })).not.toContain('PRIVATE');
  });

  it("tells the page's estimated delivery time while it is ahead of the scans", () => {
    const planned = (from: unknown, to: unknown) => {
      const payload = fixture();
      Object.assign(payload.ResultList[0].TrackInfo, { etdFormDate: from, etdToDate: to });
      const { expected_delivery: until, expected_delivery_from: since, unread_estimates: unread } = parse(payload, NUMBER);
      return { until, since, unread };
    };
    expect(planned('2026-03-24', '2026-03-27')).toEqual({ since: '2026-03-24', until: '2026-03-27' });
    expect(planned('', '2026-03-27 00:00:00')).toEqual({ until: '2026-03-27' });
    // The newest scan is of 20 March.
    expect(planned('2026-03-14', '2026-03-17')).toEqual({});
    expect(planned('0001-01-01', ' ')).toEqual({});
    expect(planned('03/04/2026', '')).toEqual({ unread: ['TrackInfo.etdFormDate'] });
  });
  it('gives a delivered parcel no estimate', () => {
    const payload = fixture('la-poste-relay');
    Object.assign(payload.ResultList[0].TrackInfo, { etdFormDate: '2026-07-08', etdToDate: '2026-07-10' });
    const result = parse(payload, NUMBER);
    expect(result.status).toBe('delivered');
    expect(result.expected_delivery).toBeUndefined();
  });

  it.each(['description', 'location', 'clock', 'missing summary'])('rejects a latest %s mismatch instead of returning older progress', mode => {
    const payload = fixture();
    const item = payload.ResultList[0];
    if (mode === 'description') item.TrackInfo.LastTrackEvent.ProcessContent = 'Different description';
    if (mode === 'location') item.TrackInfo.LastTrackEvent.ProcessLocation = 'Different facility';
    if (mode === 'clock') item.TrackInfo.LastTrackEvent.ProcessDate = '2026-03-20T13:40:00';
    if (mode === 'missing summary') delete item.TrackInfo.LastTrackEvent;
    expect(() => parse(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('maps an explicit delivered latest-event code without promoting earlier partner scans', () => {
    const payload = fixture();
    const item = payload.ResultList[0];
    item.Status = item.TrackInfo.TrackingStatus = item.TrackInfo.LastTrackEvent.TrackingStatus = 50;
    item.TrackInfo.LastTrackEvent.ProcessContent = 'Delivered by Mailbox, synthetic delivery note';
    item.TrackData.ProcessGroupList[0].ProcessDetailList[0].ProcessContent = 'Delivered by Mailbox, synthetic delivery note----Example facility';
    const result = parse(payload, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: '2026-03-20T13:39:00-04:00' });
    expect(result.events?.[1]!.stage).toBe('in_transit');
    expect(result).not.toHaveProperty('delivery_note');
    // GOFO's words name where the parcel was left.
    item.TrackInfo.LastTrackEvent.ProcessContent = 'Delivered, Door/Yard. Please contact the sender.';
    item.TrackData.ProcessGroupList[0].ProcessDetailList[0].ProcessContent = 'Delivered, Door/Yard. Please contact the sender.----Example facility';
    expect(parse(payload, NUMBER)).toMatchObject({ current_stage: 'delivered', delivery_note: 'Door/Yard' });
    expect(viewerText(parse(payload, NUMBER))).not.toContain('Yard');
    item.TrackInfo.LastTrackEvent.ProcessContent = 'Different description';
    expect(() => parse(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads a place part given twice in a row once, but keeps a country after a town of its name', () => {
    const payload = fixture();
    const item = payload.ResultList[0];
    item.TrackInfo.LastTrackEvent.ProcessLocation = 'EXAMPLE, EXAMPLE, ES';
    item.TrackData.ProcessGroupList[0].ProcessDetailList[0].ProcessContent = 'Customs inspection - Import----EXAMPLE, EXAMPLE, ES';
    expect(parse(payload, NUMBER).events?.[0]).toMatchObject({ location: 'EXAMPLE, ES' });
    expect(withoutRepeatedParts('Mexico, Mexico')).toBe('Mexico, Mexico');
    expect(withoutRepeatedParts('Example, Example')).toBe('Example');
    expect(withoutRepeatedParts('Example facility')).toBe('Example facility');
  });

  it("reads China's export declaration in transit, as its release reads, and the destination's import customs as customs", () => {
    expect(['The country of origin commences customs declaration.', 'Clearence processing completed - Export', 'Start Customs Clearence', 'In clearance processing - Import']
      .map((wording) => yunExpressStatus(wording)?.stage)).toEqual(['in_transit', 'in_transit', 'customs', 'customs']);
  });

  it("reads the customs broker's warehouse after a completed import clearance as no new clearance", () => {
    const payload = (cleared: string) => {
      const reply = fixture();
      const item = reply.ResultList[0];
      const scan = (date: string, content: string) => ({ ProcessDetailList: [{ ProcessDate: date, ProcessContent: `${content}----Example facility`, IsSignature: false, Comments: [], marks: [] }] });
      // The fixture's own import customs and clearance go: the history reaches the broker after the flight.
      item.TrackData.ProcessGroupList.splice(0, 3, scan('2026-03-21T10:00:30', 'Arrived at the warehouse of Customs Broker'),
        scan('2026-03-21T10:00:00', 'Collected at Cargo Terminal'), scan('2026-03-21T03:00:00', cleared));
      Object.assign(item.TrackInfo.LastTrackEvent, { ProcessDate: '2026-03-21T10:00:30', ProcessContent: 'Arrived at the warehouse of Customs Broker' });
      return reply;
    };
    const afterClearance = parse(payload('Clearance processing completed - Import'), NUMBER);
    expect(afterClearance).toMatchObject({ current_stage: 'in_transit' });
    expect(afterClearance.events![0]).toMatchObject({ stage: 'in_transit', stage_source: 'none' });
    // Before the clearance completes, the broker's warehouse is where it starts.
    const beforeClearance = parse(payload('Start Customs Clearence'), NUMBER);
    expect(beforeClearance).toMatchObject({ current_stage: 'customs' });
    expect(beforeClearance.events![0]!.stage).toBe('customs');
  });

  it("reads iMile's run that never reached the parcel, and its return to the station after, as no attempt", () => {
    const payload = (run: string) => {
      const reply = fixture();
      const item = reply.ResultList[0];
      const scan = (date: string, content: string) => ({ ProcessDetailList: [{ ProcessDate: date, ProcessContent: `${content}----Example facility`, IsSignature: false, Comments: [], marks: [] }] });
      item.TrackData.ProcessGroupList.splice(0, 0, scan('2026-03-25T20:41:00', '【Sample DS】 Back To DS.'), scan('2026-03-25T15:35:00', run),
        scan('2026-03-25T08:12:00', '【Sample DS】Shipment out for delivery.'));
      Object.assign(item.TrackInfo.LastTrackEvent, { ProcessDate: '2026-03-25T20:41:00', ProcessContent: '【Sample DS】 Back To DS.', ProcessLocation: 'Example facility' });
      return reply;
    };
    for (const run of ['<Route not completed>', 'Route not completed']) {
      const unreached = parse(payload(run), NUMBER);
      expect(unreached, run).toMatchObject({ current_stage: 'in_transit' });
      expect(unreached.events!.slice(0, 3).map((event) => event.stage), run).toEqual(['in_transit', 'in_transit', 'out_for_delivery']);
    }
    // After the driver's failed attempt, the return to the station is that attempt told again.
    const attempted = parse(payload('【Sample DS】Consignee not at home.'), NUMBER);
    expect(attempted).toMatchObject({ current_stage: 'failed_attempt' });
    expect(attempted.events!.slice(0, 2).map((event) => event.stage)).toEqual(['failed_attempt', 'failed_attempt']);
    expect(attempted.events![0]).toMatchObject({ stage_source: 'none' });
  });

  it("reads DHL's relayed loading as the round after the destination parcel centre or the depot's arrival, else as a trunk run", () => {
    const payload = (...scans: [string, string][]) => {
      const reply = fixture();
      const item = reply.ResultList[0];
      item.TrackData.ProcessGroupList.splice(0, 0, ...scans.map(([date, content]) => ({ ProcessDetailList: [{ ProcessDate: date, ProcessContent: `${content}----DE`, IsSignature: false, Comments: [], marks: [] }] })));
      Object.assign(item.TrackInfo.LastTrackEvent, { ProcessDate: scans[0]![0], ProcessContent: scans[0]![1], ProcessLocation: 'DE' });
      return reply;
    };
    const loading = 'Loaded to movement / tour vehicle';
    const centre = 'The shipment has been processed in the destination parcel center';
    // DHL's own rows at these seconds say the parcel was loaded into the delivery vehicle.
    for (const before of [centre, 'Movement / tour vehicle arrived']) {
      const round = parse(payload(['2026-03-26T07:59:07', loading], ['2026-03-26T01:48:02', before]), NUMBER);
      expect(round, before).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
      expect(round.events!.slice(0, 2).map((event) => event.stage), before).toEqual(['out_for_delivery', 'in_transit']);
    }
    // A trunk run on from the export parcel centre, and on from the destination parcel centre at its second.
    for (const scans of [[[`2026-03-26T20:21:00`, loading], ['2026-03-26T20:21:00', centre], ['2026-03-25T02:15:11', loading]],
      [['2026-03-26T20:21:00', centre], ['2026-03-26T20:21:00', loading], ['2026-03-25T02:15:11', loading]]] as [string, string][][]) {
      const trunk = parse(payload(...scans), NUMBER);
      expect(trunk.current_stage).toBe('in_transit');
      expect(trunk.events!.slice(0, 3).map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'in_transit']);
    }
  });

  it("reads the scans after a last mile sent the parcel back as its way back, and a delivery then as the return", () => {
    const payload = (...scans: [string, string][]) => {
      const reply = fixture();
      const item = reply.ResultList[0];
      item.TrackData.ProcessGroupList.splice(0, 0, ...scans.map(([date, content]) => ({ ProcessDetailList: [{ ProcessDate: date, ProcessContent: `${content}----FR`, IsSignature: false, Comments: [], marks: [] }] })));
      Object.assign(item.TrackInfo.LastTrackEvent, { ProcessDate: scans[0]![0], ProcessContent: scans[0]![1], ProcessLocation: 'FR' });
      return parse(reply, NUMBER);
    };
    const back: [string, string][] = [['2026-03-28T09:00:00', 'Transport to delivery centre'], ['2026-03-27T09:00:00', 'Returned (Unclaimed item)'], ['2026-03-26T09:00:00', 'Sorting in hub']];
    const moving = payload(...back);
    expect(moving).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(moving.events!.slice(0, 3).map((event) => event.stage)).toEqual(['exception', 'exception', 'in_transit']);
    expect(withReturnStates(moving).events!.slice(0, 3).map((event) => event.return_state)).toEqual(['under_way', 'under_way', undefined]);
    expect(payload(...back.slice(1))).toMatchObject({ status: 'exception', current_stage: 'exception' });
  });

  it("reads GOFO's scans after it started a return as the way back, up to YunExpress's processing centre, unless GOFO gives it up", () => {
    const payload = (...scans: [string, string][]) => {
      const reply = fixture();
      const item = reply.ResultList[0];
      item.TrackData.ProcessGroupList.splice(0, 0, ...scans.map(([date, content]) => ({ ProcessDetailList: [{ ProcessDate: date, ProcessContent: `${content}----Exampletown, NC`, IsSignature: false, Comments: [], marks: [] }] })));
      Object.assign(item.TrackInfo.LastTrackEvent, { ProcessDate: scans[0]![0], ProcessContent: scans[0]![1], ProcessLocation: 'Exampletown, NC' });
      return withReturnStates(parse(reply, NUMBER));
    };
    const back: [string, string][] = [['2026-03-30T09:00:00', 'Departed GOFO Regional Hub'], ['2026-03-29T10:00:00', 'In Transit, Return in Progress'],
      ['2026-03-28T10:30:00', 'Return to Sender Processed'], ['2026-03-28T10:00:00', 'Return Initiated'],
      ['2026-03-27T10:00:00', 'Incorrect/Insufficient Address, Additional Details Required for Delivery.'],
      ['2026-03-26T15:00:00', 'Delivery Exception, Incorrect/Insufficient Address.'], ['2026-03-26T09:00:00', 'Out for Delivery']];
    const moving = payload(...back);
    expect(moving).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(moving.events!.slice(0, 7).map((event) => event.stage)).toEqual(['exception', 'exception', 'exception', 'exception', 'exception', 'failed_attempt', 'out_for_delivery']);
    expect(moving.events!.slice(0, 5).map((event) => event.return_state)).toEqual(['under_way', 'under_way', 'under_way', 'under_way', undefined]);
    const returned = payload(['2026-04-02T09:00:00', 'Returned shipment has been received by processing center'], ...back);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned' });
    // A corrected address before the parcel sets off gives the return up: the next round is the recipient's.
    const again = payload(['2026-03-30T12:00:00', 'Out for Delivery'], ['2026-03-29T12:00:00', 'Address Corrected'], ...back.slice(3));
    expect(again).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    for (const wording of ['Address Corrected', 'Address Corrected.']) {
      const corrected = payload(['2026-03-29T12:00:00', wording], ...back.slice(3));
      expect(corrected, wording).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
      expect(corrected.events![0]!.return_state, wording).toBeUndefined();
      // Once the parcel is on its way back, it stays so.
      expect(payload(['2026-03-31T12:00:00', wording], ...back), wording).toMatchObject({ status: 'exception', current_stage: 'exception' });
    }
  });

  it("names no place for DPD's data record, relayed with the depot that will receive the parcel", () => {
    const reply = fixture();
    const item = reply.ResultList[0];
    const scan = (date: string, content: string) => ({ ProcessDetailList: [{ ProcessDate: date, ProcessContent: `${content}----Exampletown`, IsSignature: false, Comments: [], marks: [] }] });
    item.TrackData.ProcessGroupList.splice(0, 0, scan('2026-03-25T10:00:00', 'Sender goods issue'));
    Object.assign(item.TrackInfo.LastTrackEvent, { ProcessDate: '2026-03-25T10:00:00', ProcessContent: 'Sender goods issue', ProcessLocation: 'Exampletown' });
    const result = parse(reply, NUMBER);
    expect(result.events![0]).toMatchObject({ description: 'Sender goods issue', location: '' });
    expect(result.events!.slice(1).some((event) => event.location)).toBe(true);
  });

  it("reads the destination partner's records, written while the parcel is still in China, as notices with no place", () => {
    for (const wording of ['Processed', 'Grouped at partner facility']) {
      expect(yunExpressStatus(wording), wording).toBeUndefined();
      expect(isYunExpressNotice(wording) && isYunExpressDataRecord(wording), wording).toBe(true);
      expect(statusMap.gaps.some((gap) => gap.wording === normalizeStatusWording(wording)), wording).toBe(true);
    }
  });

  it("stages Evri's rows with the last mile named \"Carrier\", and its delivery estimate as a notice", () => {
    expect(yunExpressStatus('We have received the details for this parcel and expect it to reach the Carrier network shortly'))
      .toEqual({ status: 'pending', stage: 'registered' });
    expect(yunExpressStatus('Collected by Carrier')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    // The courier has the parcel on the day of the round.
    expect(yunExpressStatus('The item has been received by the courier and will be out for delivery soon.'))
      .toEqual({ status: 'out_for_delivery', stage: 'out_for_delivery' });
    // The courier does not have it yet, and a round that found the business closed.
    expect(yunExpressStatus('The courier hasn’t received this parcel, please allow 24hrs for the courier to receive it'))
      .toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(yunExpressStatus('Not Delivered - Business Closed')).toEqual({ status: 'exception', stage: 'failed_attempt' });
    const wish = 'Safe place - Back door request';
    expect(yunExpressStatus(wish)).toBeUndefined();
    expect(isYunExpressNotice(wish)).toBe(true);
    expect(statusMap.gaps.some((gap) => gap.wording === normalizeStatusWording(wish))).toBe(true);
    expect(yunExpressStatus('ETA of delivery')).toBeUndefined();
    // The weather putting USPS's round off, as USPS's own map reads it.
    expect(yunExpressStatus('Delivery Delay, Local Weather Issue')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(isYunExpressNotice('Delivery Delay, Local Weather Issue')).toBe(false);
    // Its round that left a notice, whatever the reason in brackets.
    for (const reason of ['Receptacle Full/Item Oversized', 'No Authorized Recipient Available', 'Business Closed']) {
      expect(yunExpressStatus(`Notice Left (${reason})`), reason).toEqual({ status: 'exception', stage: 'failed_attempt' });
    }
    expect(isYunExpressNotice('ETA of delivery')).toBe(true);
    expect(statusMap.gaps.some((gap) => gap.wording === normalizeStatusWording('ETA of delivery'))).toBe(true);
  });

  it("reads DPD's e-mail of the round's day and window as a notice, whatever they are", () => {
    for (const window of ['Monday, January 6, 2031 between 10:05 AM and 11:05 AM', 'Friday, February 14, 2031 between 9:30 AM and 12:30 PM']) {
      const wording = `We informed you via email that your parcel will be delivered on ${window}`;
      expect(yunExpressStatus(wording), window).toBeUndefined();
      expect(isYunExpressNotice(wording), window).toBe(true);
      expect(statusMapAnswer({ carrier: 'yunexpress', providerCode: null, description: wording }), window).toMatchObject({ kind: 'intentional_gap' });
    }
    expect(isYunExpressNotice('Your parcel will be delivered on Monday')).toBe(false);
  });

  it("stages GLS's data record, its ParcelShop's scan and Intelcom's missort, and GLS's saved delivery option as a notice", () => {
    expect(yunExpressStatus('The parcel data was entered into the GLS IT system; the parcel was not yet handed over to GLS.'))
      .toEqual({ status: 'pending', stage: 'registered' });
    expect(yunExpressStatus('The parcel has reached the Parcelshop.')).toEqual({ status: 'out_for_delivery', stage: 'ready_for_pickup' });
    // A loading that found the parcel on the wrong route starts no round.
    expect(yunExpressStatus('Loading:Mis - sort')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    const option = 'The changed delivery option has been saved in the GLS system and will be implemented as requested.';
    expect(yunExpressStatus(option)).toBeUndefined();
    expect(isYunExpressNotice(option)).toBe(true);
    expect(statusMap.gaps.some((gap) => gap.wording === normalizeStatusWording(option))).toBe(true);
  });

  it('stages the destination leg, and a hand-over to the local carrier is no delivery', () => {
    expect(yunExpressStatus('Delivered to local carrier')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(yunExpressStatus('Package accepted at courier partner')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(yunExpressStatus('Package processed by courier partner')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    // The sender's order deleted before YunExpress had the parcel.
    expect(yunExpressStatus('The order has been deleted')).toEqual({ status: 'exception', stage: 'exception' });
    // The last-mile carrier's intake after that hand-over, and the flight out before it.
    expect(yunExpressStatus('Item accepted')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(yunExpressStatus('Accepted by Evri gateway')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    // Speedy's failed round sending the parcel to an office, and the office holding it for the recipient.
    expect(yunExpressStatus('Unsuccessful delivery routed to office, self-collecting recipient')).toEqual({ status: 'exception', stage: 'failed_attempt' });
    expect(yunExpressStatus('Prepared for self-collecting by consignee')).toEqual({ status: 'out_for_delivery', stage: 'ready_for_pickup' });
    expect(yunExpressStatus('Parcel handed to DPD Pick-up (first scan)')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(yunExpressStatus('At delivery centre Inbound = in Transit')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(yunExpressStatus('Out of delivery Out for delivery')).toEqual({ status: 'out_for_delivery', stage: 'out_for_delivery' });
    // Japan Post's round, and its attempt the hour after that found the recipient out.
    expect(yunExpressStatus('Out of delivery')).toEqual({ status: 'out_for_delivery', stage: 'out_for_delivery' });
    expect(yunExpressStatus('Attempt to deliver')).toEqual({ status: 'exception', stage: 'failed_attempt' });
    expect(yunExpressStatus('Redelivery')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    // DHL's lines in Germany: its collection after the hand-over moves the parcel on, its data record registers it.
    expect(['Pick-up was successful.', 'Loaded to movement / tour vehicle', 'The shipment has been processed in the parcel center of origin',
      'The shipment has been processed in the destination parcel center', 'The instruction data for this shipment have been provided by the sender to DHL electronically']
      .map((wording) => statusMap.stage(null, normalizeStatusWording(wording)))).toEqual(['in_transit', 'in_transit', 'in_transit', 'in_transit', 'registered']);
    // The feed can name DHL "Carrier" in the same lines.
    expect(yunExpressStatus('Shipment is in transit to carrier')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(yunExpressStatus('The shipment is in transit to Carrier')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(yunExpressStatus('The instruction data for this shipment have been provided by the sender to Carrier electronically'))
      .toEqual({ status: 'pending', stage: 'registered' });
    expect(statusMap.stage(null, normalizeStatusWording('Departed from AIRPORT'))).toBe('in_transit');
    expect(yunExpressStatus('Arrived at GOFO Regional Destination Facility')?.stage).toBe('in_transit');
    expect(yunExpressStatus('The driver is out for delivery')?.stage).toBe('out_for_delivery');
    expect(['Sort - loaded to trailer', 'Arrived at depot', 'Driver enroute'].map((wording) => yunExpressStatus(wording)?.stage))
      .toEqual(['in_transit', 'in_transit', 'out_for_delivery']);
    // PostNL's sorting centre after the hand-over to it.
    expect(yunExpressStatus('The item is at the local sorting centre')?.stage).toBe('in_transit');
    expect(yunExpressStatus('The item is at the local delivery office')?.stage).toBe('in_transit');
    // A European last-mile carrier's steps after the flight, and its return of an unclaimed item.
    expect(['Departure transit facility', 'Sorting in hub', 'Transport to destination', 'Returned (Unclaimed item)']
      .map((wording) => statusMap.stage(null, wording.toLowerCase()))).toEqual(['in_transit', 'in_transit', 'in_transit', 'exception']);
    expect(['Arrived at GOFO Regional Hub', 'Loaded on Vehicle', 'Arrived at GOFO Delivery Station', 'Out for Delivery']
      .map((wording) => yunExpressStatus(wording)?.stage)).toEqual(['in_transit', 'in_transit', 'in_transit', 'out_for_delivery']);
    // Yuntrack's capitals and spacing vary; the wording does not.
    expect(yunExpressStatus('arrived at  SORT facility ')?.stage).toBe('in_transit');
    expect(statusMapAnswer({ carrier: 'yunexpress', providerCode: null, description: 'Change tracking number and relabel' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(yunExpressStatus('Delivered')).toBeUndefined();
  });

  it("reads partners' missed deliveries by their fixed words, whatever place or reason follows", () => {
    const missed = { status: 'exception', stage: 'failed_attempt' };
    expect(yunExpressStatus('Delivery failed, type: Recipient absent or delivery location inaccessible. We will attempt redelivery soon.')).toEqual(missed);
    expect(yunExpressStatus('The parcel is being stored in the GLS parcel center. It could not be delivered as the parcel box was occupied.')).toEqual(missed);
    expect(yunExpressStatus('1 item has been transferred to Example (synthville) CARD LEFT')).toEqual(missed);
    expect(yunExpressStatus('2 items have been transferred to Example depot CARD LEFT')).toEqual(missed);
    // Any type GOFO names, when another delivery is promised after it.
    expect(yunExpressStatus('Delivery failed, type: Synthetic reason. We will arrange another delivery as soon as possible.')).toEqual(missed);
    // Another type of failure without that promise, or a transfer without a card, is not read as one.
    expect(yunExpressStatus('Delivery failed, type: Synthetic reason')).toBeUndefined();
    expect(yunExpressStatus('1 item has been transferred to Example (synthville)')).toBeUndefined();
  });

  it('requires a unique returned number and matching waybill identity', () => {
    const payload = fixture();
    payload.ResultList[0].TrackInfo.WaybillNumber = 'YT0000000000000002';
    expect(() => parse(payload, NUMBER)).toThrow('identity');
    payload.ResultList[0].TrackInfo.WaybillNumber = NUMBER;
    payload.ResultList.push(payload.ResultList[0]);
    expect(() => parse(payload, NUMBER)).toThrow('ambiguous');
  });

  it('recognizes only explicit missing-item records and separates interactive verification', () => {
    expect(() => parse(fixture('not-found'), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const payload = fixture();
    payload.ResultList[0].TrackData.ProcessGroupList = [];
    expect(() => parse(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse({ Code: 1003 }, NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parse({ ResultList: [] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it.each(['count absent', 'count positive', 'summary populated', 'child parcel', 'last status absent'])('keeps an incomplete negative %s indeterminate', mode => {
    const payload = fixture('not-found');
    const item = payload.ResultList[0];
    if (mode === 'count absent') delete item.TrackInfo.TrackEventCount;
    if (mode === 'count positive') item.TrackInfo.TrackEventCount = 1;
    if (mode === 'summary populated') item.TrackInfo.LastTrackEvent.ProcessContent = 'Shipment information received';
    if (mode === 'child parcel') item.TrackData.ChildCount = 1;
    if (mode === 'last status absent') delete item.TrackInfo.LastTrackEvent.TrackingStatus;
    expect(() => parse(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('rejects mismatched history even when every scan already carries an explicit offset', () => {
    const payload = fixture();
    const item = payload.ResultList[0];
    for (const group of item.TrackData.ProcessGroupList) for (const scan of group.ProcessDetailList) scan.ProcessDate += '-04:00';
    item.TrackInfo.LastTrackEvent.ProcessDate += '-04:00';
    item.TrackInfo.LastTrackEvent.ProcessLocation = 'Different facility';
    expect(() => parseCaptured(captured(payload), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('compares full latest text before applying output length limits', () => {
    const payload = fixture();
    const item = payload.ResultList[0];
    const prefix = 'A'.repeat(520);
    item.TrackData.ProcessGroupList[0].ProcessDetailList[0].ProcessContent = `${prefix}first----Example facility`;
    item.TrackInfo.LastTrackEvent.ProcessContent = `${prefix}other`;
    expect(() => parse(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('skips an older row that has a place but no wording', () => {
    const payload = fixture();
    const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: unknown[] }) => group.ProcessDetailList);
    rows[3].ProcessContent = '----Example airport';
    const result = parse(payload, NUMBER);
    expect(result.events).toHaveLength(13);
    expect(result.events?.some((event) => !event.description)).toBe(false);
  });

  it("reads the origin facility's arrival as the acceptance when no pick-up came before it", () => {
    const arrival = (payload: ReturnType<typeof fixture>) => parse(payload, NUMBER).events?.find((event) => event.description === 'Arrived at origin facility');
    expect(arrival(fixture())).toMatchObject({ stage: 'in_transit' });
    const payload = fixture();
    const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string }[] }) => group.ProcessDetailList);
    const pickup = rows.find((row: { ProcessContent: string }) => row.ProcessContent.startsWith('Shipment picked up'))!;
    pickup.ProcessContent = 'Order submitted----Example facility';
    expect(arrival(payload)).toMatchObject({ stage: 'accepted' });
  });

  it("stages China Post's relayed scans, moves the office of an arrival or departure into its place and shows them in English", () => {
    const payload = fixture();
    const item = payload.ResultList[0];
    const rows = item.TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string }[] }) => group.ProcessDetailList);
    const relayed = [
      '邮件到达【示例市国际互换局】----示例省示例市',
      '已交承运商运输----示例市',
      '送交出口海关----',
      '【示例市国际互换局】已出口直封----示例省示例市',
      '邮件到达【示例市】，准备发往【示例航空中心】----示例市',
      '邮件离开【示例揽投部】，正在发往下一站----示例市',
      '邮件已在【示例揽投部】完成分拣，准备发出----示例市',
      '中国邮政已收取邮件----示例市',
    ];
    relayed.forEach((content, at) => { rows[at + 4].ProcessContent = content; });
    rows[0].ProcessContent = '邮件离开【示例市国际互换局】，正在发往【示例航空中心】----示例省示例市';
    Object.assign(item.TrackInfo.LastTrackEvent, { ProcessContent: '邮件离开【示例市国际互换局】，正在发往【示例航空中心】', ProcessLocation: '示例省示例市', GmtProcessTimezone: 'GMT+08:00' });
    const result = parse(payload, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Departed for the next office' });
    expect(result.events?.[0]).toMatchObject({ description: 'Departed for the next office', location: '示例市国际互换局', time: '2026-03-20T13:39:00+08:00' });
    expect(result.events?.slice(4, 12).map(({ description, location, stage }) => ({ description, location, stage }))).toEqual([
      { description: 'Arrival', location: '示例市国际互换局', stage: 'in_transit' },
      { description: 'Handed to the carrier for transport', location: '示例市', stage: 'in_transit' },
      { description: 'Presented to export customs', location: '', stage: 'customs' },
      { description: 'Closed into an export dispatch', location: '示例省示例市', stage: 'in_transit' },
      { description: 'Arrived, to leave for the next office', location: '示例市', stage: 'in_transit' },
      { description: 'Departed for the next stop', location: '示例揽投部', stage: 'in_transit' },
      { description: 'Sorted and ready to leave', location: '示例市', stage: 'in_transit' },
      { description: 'China Post has received the mail', location: '示例市', stage: 'in_transit' },
    ]);
    // The map stages the English as it does the Chinese.
    for (const event of result.events!.slice(4, 12)) expect(statusMap.stage('', event.description!), event.description).toBe(event.stage);
    // An office the feed left empty is no place.
    rows[4].ProcessContent = '邮件到达【】----示例市';
    expect(parse(payload, NUMBER).events?.[4]).toMatchObject({ description: 'Arrival', location: '示例市', stage: 'in_transit' });
    // A partner's line in Japanese keeps its wording.
    rows[4].ProcessContent = '到着しました----Sample Town';
    expect(parse(payload, NUMBER).events?.[4]).toMatchObject({ description: '到着しました' });
  });

  it("stages China Post's relayed scans in the destination country, its import customs holding the item until the release", () => {
    const payload = fixture();
    const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string }[] }) => group.ProcessDetailList);
    ['离开【示例国】处理中心----', '寄达地海关允许进口----', '境外进口海关留存待验(等待提交给边境机构/安全部门)----', '送交境外进口海关----', '到达寄达地处理中心----']
      .forEach((content, at) => { rows[at + 4].ProcessContent = content; });
    const events = parse(payload, NUMBER).events!.slice(4, 9);
    expect(events.map(({ description, stage }) => ({ description, stage }))).toEqual([
      { description: 'Departure from processing center', stage: 'in_transit' },
      { description: 'Import allowed by destination customs', stage: 'in_transit' },
      { description: 'Held by import customs abroad for inspection', stage: 'customs' },
      { description: 'Presented to import customs abroad', stage: 'customs' },
      { description: 'Arrival at processing center in the destination country', stage: 'in_transit' },
    ]);
    for (const event of events) expect(statusMap.stage('', event.description!), event.description).toBe(event.stage);
  });

  it("gives no place to China Post's relayed landing that names the airline as one", () => {
    const payload = fixture();
    const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string }[] }) => group.ProcessDetailList);
    rows[4].ProcessContent = '飞机进港----邮政航空';
    rows[5].ProcessContent = '飞机进港----示例航空中心';
    expect(parse(payload, NUMBER).events!.slice(4, 6).map(({ description, location }) => ({ description, location }))).toEqual([
      { description: 'Plane has landed', location: '' },
      { description: 'Plane has landed', location: '示例航空中心' },
    ]);
  });

  // Rows newest first: 4 the flight's arrival, 5 its departure, 6 the export clearance,
  // 7 to 12 the origin leg's facilities, 13 the order data.
  const placing = (places: Record<number, string>) => {
    const payload = fixture();
    const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string }[] }) => group.ProcessDetailList);
    for (const [at, place] of Object.entries(places)) {
      const row = rows[Number(at)]!;
      row.ProcessContent = `${row.ProcessContent.split('----')[0]}${place ? `----${place}` : ''}`;
    }
    return payload;
  };

  it("dates the rows without a place on China's leg on China's clock, up to the flight out", () => {
    const china = Object.fromEntries([7, 8, 9, 10, 11, 12].map((at) => [at, 'Mainland China, CN']));
    const result = parse(placing({ ...china, 4: 'ES', 5: '', 6: '', 13: '' }), NUMBER);
    for (const [at, time] of [[5, '2026-03-15T13:39:00+08:00'], [6, '2026-03-14T13:39:00+08:00'], [13, '2026-03-07T13:39:00+08:00']] as const) {
      expect(result.events?.[at]).toMatchObject({ time, local_time: time.slice(0, 19), time_zone: 'Asia/Shanghai', time_zone_basis: 'neighbour' });
    }
    for (const at of [1, 2, 3, 4, 7, 12]) expect(result.events?.[at]!.time).toBeUndefined();
    // A leg in Hong Kong is on Hong Kong's clock.
    const hongKong = Object.fromEntries([7, 8, 9, 10, 11, 12].map((at) => [at, 'HONG KONG, HK']));
    expect(parse(placing({ ...hongKong, 4: 'ES', 5: '', 6: '' }), NUMBER).events?.[6])
      .toMatchObject({ time: '2026-03-14T13:39:00+08:00', time_zone: 'Asia/Hong_Kong', time_zone_basis: 'neighbour' });
    // One in Thailand is on Thailand's.
    const thailand = Object.fromEntries([7, 8, 9, 10, 11, 12].map((at) => [at, 'BANGKOK, TH']));
    expect(parse(placing({ ...thailand, 4: 'ES', 5: '', 6: '' }), NUMBER).events?.[6])
      .toMatchObject({ time: '2026-03-14T13:39:00+07:00', time_zone: 'Asia/Bangkok', time_zone_basis: 'neighbour' });
  });

  it("leaves a row without a place to the facade when its nearest placed row is abroad or it follows the flight out", () => {
    const china = Object.fromEntries([7, 10, 11, 12].map((at) => [at, 'Mainland China, CN']));
    // A sender's row abroad inside China's leg lends China's clock to nothing.
    const abroad = parse(placing({ ...china, 9: 'Sample Town', 8: '', 5: '', 6: '' }), NUMBER);
    expect(abroad.events?.[8]!.time).toBeUndefined();
    expect(abroad.events?.[6]!.time).toBe('2026-03-14T13:39:00+08:00');
    // With no arrival row, the rows after the departure are the destination's.
    const payload = placing({ ...china, 1: '', 2: '', 3: '', 4: '', 5: '', 6: '' });
    payload.ResultList[0].TrackData.ProcessGroupList[4].ProcessDetailList[0].ProcessContent = 'Arrived at sort facility';
    const landed = parse(payload, NUMBER);
    for (const at of [1, 2, 3, 4]) expect(landed.events?.[at]!.time).toBeUndefined();
    expect(landed.events?.[5]!.time).toBe('2026-03-15T13:39:00+08:00');
    // Thailand as the destination, not the origin.
    const thai = placing({ ...china, 1: 'BANGKOK, TH', 2: '', 3: '', 4: '', 5: '', 6: '' });
    thai.ResultList[0].TrackData.ProcessGroupList[4].ProcessDetailList[0].ProcessContent = 'Arrived at sort facility';
    const bangkok = parse(thai, NUMBER);
    for (const at of [2, 3, 4]) expect(bangkok.events?.[at]!.time_zone).toBeUndefined();
    expect(bangkok.events?.[5]!.time).toBe('2026-03-15T13:39:00+08:00');
    // A history without China's leg keeps every wall clock.
    expect(parse(placing({ 5: '', 6: '', 13: '' }), NUMBER).events?.filter((event) => event.time)).toHaveLength(1);
  });

  it("names no place for DHL's pre-advice, which gives the destination country while the parcel is in China, and keeps that country's clock", () => {
    const china = Object.fromEntries([7, 9, 10, 11, 12].map((at) => [at, 'Mainland China, CN']));
    const payload = placing({ ...china, 8: 'DE' });
    const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string }[] }) => group.ProcessDetailList);
    rows[8]!.ProcessContent = 'Shipment in transit to DHL----DE';
    payload.ResultList[0].TrackInfo.DestinationCountryCode = 'DE';
    const result = parse(payload, NUMBER);
    expect(result.events?.[8]).toEqual({ description: 'Shipment in transit to DHL', location: '', stage: 'in_transit',
      time: '2026-03-12T13:39:00+01:00', local_time: '2026-03-12T13:39:00', time_zone: 'Europe/Berlin', time_zone_basis: 'destination' });
    expect(result.events?.[9]).toMatchObject({ location: 'Mainland China, CN' });
    // The latest scan keeps the offset its record states.
    rows[0]!.ProcessContent = 'Shipment in transit to DHL----DE';
    Object.assign(payload.ResultList[0].TrackInfo.LastTrackEvent, { ProcessContent: 'Shipment in transit to DHL', ProcessLocation: 'DE', GmtProcessTimezone: 'GMT+01:00' });
    expect(parse(payload, NUMBER).events?.[0]).toMatchObject({ location: '', time: '2026-03-20T13:39:00+01:00' });
    // A country that is not the destination, or a destination of several clocks, keeps the place for the facade.
    for (const country of ['FR', 'US']) {
      payload.ResultList[0].TrackInfo.DestinationCountryCode = country;
      rows[8]!.ProcessContent = `Shipment in transit to DHL----${country === 'FR' ? 'DE' : 'US'}`;
      expect(parse(payload, NUMBER).events?.[8], country).toMatchObject({ location: country === 'FR' ? 'DE' : 'US' });
      expect(parse(payload, NUMBER).events?.[8]!.time, country).toBeUndefined();
    }
  });

  it("names no place for the pickup at the sender's warehouse, which gives the destination country, and dates it on China's clock", () => {
    const payload = placing({ 9: 'CL' });
    const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string }[] }) => group.ProcessDetailList);
    rows[9]!.ProcessContent = "Pick up at shipper's warehouse----CL";
    const info = payload.ResultList[0].TrackInfo;
    Object.assign(info, { OriginCountryCode: 'CN', DestinationCountryCode: 'CL' });
    expect(parse(payload, NUMBER).events?.[9]).toEqual({ description: "Pick up at shipper's warehouse", location: '', stage: 'accepted',
      time: '2026-03-11T13:39:00+08:00', local_time: '2026-03-11T13:39:00', time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier' });
    // A parcel sent within that country is picked up there.
    info.OriginCountryCode = 'CL';
    expect(parse(payload, NUMBER).events?.[9]).toMatchObject({ location: 'CL', local_time: '2026-03-11T13:39:00' });
    expect(parse(payload, NUMBER).events?.[9]!.time).toBeUndefined();
  });

  it("dates the flight's arrival and import customs without a place on the clock of the airport the flight lands at", () => {
    const payload = placing({ 0: '', 1: '', 4: 'US', 5: '' });
    const info = payload.ResultList[0].TrackInfo;
    Object.assign(info, { DestAirport: 'ORD' });
    Object.assign(info.LastTrackEvent, { ProcessLocation: '' });
    const result = parse(payload, NUMBER);
    // The latest scan keeps the offset its record states.
    expect(result.events?.[0]).toMatchObject({ time: '2026-03-20T13:39:00-04:00' });
    for (const [at, time] of [[1, '2026-03-19T13:39:00-05:00'], [4, '2026-03-16T13:39:00-05:00']] as const) {
      expect(result.events?.[at]).toMatchObject({ time, local_time: time.slice(0, 19), time_zone: 'America/Chicago', time_zone_basis: 'destination' });
    }
    // The departure is not the destination's, and a customs row that names its town keeps the town's clock.
    expect(result.events?.[5]!.time).toBeUndefined();
    const placed = placing({ 1: 'Sample Town, US' });
    Object.assign(placed.ResultList[0].TrackInfo, { DestAirport: 'ORD' });
    expect(parse(placed, NUMBER).events?.[1]!.time).toBeUndefined();
    // An airport outside the destination country says nothing of its clocks.
    Object.assign(info, { DestAirport: 'AMS' });
    expect(parse(payload, NUMBER).events?.[1]!.time).toBeUndefined();
  });

  it("dates the import clearance's start on the clock of the airport the flight lands at, where China's would put it before the flight out", () => {
    const payload = placing({ 0: '', 4: 'US', 5: '', 6: '', 7: 'Mainland China, CN' });
    const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string }[] }) => group.ProcessDetailList);
    // A US clearance started while the flight is in the air, listed by its wall clock among China's rows.
    rows[6]!.ProcessContent = 'Start Customs Clearence';
    Object.assign(payload.ResultList[0].TrackInfo, { DestAirport: 'LAX' });
    Object.assign(payload.ResultList[0].TrackInfo.LastTrackEvent, { ProcessLocation: '' });
    const result = parse(payload, NUMBER);
    expect(result.events?.[6]).toMatchObject({ time: '2026-03-14T13:39:00-07:00', time_zone: 'America/Los_Angeles', time_zone_basis: 'destination' });
    expect(result.events?.[5]).toMatchObject({ time: '2026-03-15T13:39:00+08:00', time_zone: 'Asia/Shanghai', time_zone_basis: 'neighbour' });
    // Without the airport it keeps its wall clock: import customs is not China's leg.
    delete payload.ResultList[0].TrackInfo.DestAirport;
    expect(parse(payload, NUMBER).events?.[6]!.time).toBeUndefined();
  });

  it("dates the export clearance and the flight out on China's clock when the destination cleared the parcel before it flew", () => {
    const china = Object.fromEntries([9, 10, 11, 12].map((at) => [at, 'Mainland China, CN']));
    const payload = placing({ ...china, 4: '', 5: '', 6: '', 7: '', 8: 'CHICAGO, ILLINOIS, US' });
    const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string }[] }) => group.ProcessDetailList);
    // The US clearance, started at its airport and completed before the export's, among China's rows.
    rows[8]!.ProcessContent = 'Start Customs Clearence----CHICAGO, ILLINOIS, US';
    rows[7]!.ProcessContent = 'Clearance processing completed - Import';
    rows[6]!.ProcessContent = 'Clearence processing completed - Export';
    const result = parse(payload, NUMBER);
    for (const [at, time] of [[5, '2026-03-15T13:39:00+08:00'], [6, '2026-03-14T13:39:00+08:00']] as const) {
      expect(result.events?.[at]).toMatchObject({ time, time_zone: 'Asia/Shanghai', time_zone_basis: 'neighbour' });
    }
    // The import rows stay the destination's.
    expect(result.events?.[7]!.time_zone).not.toBe('Asia/Shanghai');
  });

  it("dates the export clearance and the flight out on the clock of the origin's steps when a notice abroad comes between them", () => {
    const leaving = (origin: string) => {
      const payload = placing({ ...Object.fromEntries([8, 9, 10, 11, 12].map((at) => [at, origin])), 5: '', 6: '', 7: 'Auckland' });
      const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string }[] }) => group.ProcessDetailList);
      rows[8]!.ProcessContent = `Arrived at the origin international airport----${origin}`;
      rows[7]!.ProcessContent = 'Your parcel has been electronically submitted to New Zealand Post.----Auckland';
      // Listed after the flight out, though the clearance came first.
      rows[6]!.ProcessContent = 'International flight has departed';
      rows[5]!.ProcessContent = 'Clearence processing completed - Export';
      return parse(payload, NUMBER).events!.filter(({ description }) => /Export$|departed$/.test(description!));
    };
    for (const [origin, zone, offset] of [['Mainland China, CN', 'Asia/Shanghai', '+08:00'], ['HONG KONG, HK', 'Asia/Hong_Kong', '+08:00'],
      ['BANGKOK, TH', 'Asia/Bangkok', '+07:00']] as const) {
      const events = leaving(origin);
      expect(events).toHaveLength(2);
      for (const event of events) expect(event).toMatchObject({ time: `${event.local_time}${offset}`, time_zone: zone, time_zone_basis: 'neighbour' });
    }
    // Another origin's clock is the facade's to read.
    for (const event of leaving('HANOI, VN')) expect(event.time).toBeUndefined();
  });

  it("dates the destination leg on the latest scan's stated offset when none of its rows names a place", () => {
    const payload = placing({ 0: '', 1: '', 2: '', 3: '' });
    const info = payload.ResultList[0].TrackInfo;
    Object.assign(info.LastTrackEvent, { ProcessLocation: '', GmtProcessTimezone: 'GMT+10:00' });
    const result = parse(payload, NUMBER);
    expect(result.events?.[0]).toMatchObject({ time: '2026-03-20T13:39:00+10:00' });
    for (const [at, time] of [[1, '2026-03-19T13:39:00+10:00'], [3, '2026-03-17T13:39:00+10:00']] as const) {
      expect(result.events?.[at]).toMatchObject({ time, local_time: time.slice(0, 19), time_zone: 'UTC+10', time_zone_basis: 'neighbour' });
    }
    // The flight's arrival and what precedes it are not the leg.
    for (const at of [4, 5, 13]) expect(result.events?.[at]!.time).toBeUndefined();
    // A row of the leg with a place leaves the leg to the facade.
    payload.ResultList[0].TrackData.ProcessGroupList[2].ProcessDetailList[0].ProcessContent = 'Collected at Cargo Terminal----Sample Town';
    expect(parse(payload, NUMBER).events?.slice(1).filter((event) => event.time)).toHaveLength(0);
  });

  it("dates what follows the hand-over to the last-mile carrier on the stated offset when no flight in is listed", () => {
    // GOFO's scans relayed as "In Transit" have GOFO's wall clocks and no place;
    // on China's clock they came half a day early.
    const payload = placing({ 0: '', 1: '', 2: '', 3: '', 4: '' });
    const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string }[] }) => group.ProcessDetailList);
    Object.assign(payload.ResultList[0].TrackInfo.LastTrackEvent, { ProcessLocation: '', GmtProcessTimezone: 'GMT-05:00' });
    rows[3].ProcessContent = 'Shipment is in transit to carrier';
    rows[4].ProcessContent = 'Arrived at sort facility';
    expect(parse(payload, NUMBER).events?.slice(0, 5).map((event) => event.time)).toEqual(['2026-03-20T13:39:00-05:00',
      '2026-03-19T13:39:00-05:00', '2026-03-18T13:39:00-05:00', undefined, undefined]);
    // From abroad, without the hand-over, no leg is named.
    rows[3].ProcessContent = 'Start Customs Clearence';
    expect(parse(payload, NUMBER).events?.filter((event) => event.time)).toHaveLength(1);
    // Unless GOFO names its facility: the leg starts at the first one.
    rows[2].ProcessContent = 'Arrived at GOFO Regional Hub';
    rows[4].ProcessContent = 'Shipping Label Created';
    expect(parse(payload, NUMBER).events?.slice(0, 5).map((event) => event.time)).toEqual(['2026-03-20T13:39:00-05:00',
      '2026-03-19T13:39:00-05:00', '2026-03-18T13:39:00-05:00', undefined, undefined]);
  });

  it("reads CTT Express's rows on UTC wherever they are listed, and YunExpress's own around them on the destination's clock", () => {
    const payload = placing({ 0: '', 1: '', 2: '', 3: '', 4: '' });
    const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string }[] }) => group.ProcessDetailList);
    const info = payload.ResultList[0].TrackInfo;
    info.DestinationCountryCode = 'ES';
    Object.assign(info.LastTrackEvent, { ProcessContent: 'Entregado', ProcessLocation: '', GmtProcessTimezone: 'GMT+00:00' });
    ['Entregado', 'Delegación de tránsito', 'Delivered to local carrier', 'International flight has arrived', 'En Transito Internacional']
      .forEach((wording, at) => { rows[at].ProcessContent = wording; });
    expect(parse(payload, NUMBER).events?.slice(0, 5).map((event) => event.time)).toEqual(['2026-03-20T13:39:00Z', '2026-03-19T13:39:00Z',
      '2026-03-18T13:39:00+01:00', undefined, expect.stringMatching(/T\d{2}:\d{2}:\d{2}Z$/)]);
    // The same words elsewhere, or without one of CTT Express's own, are another carrier's.
    rows[1].ProcessContent = 'Departed from facility';
    rows[4].ProcessContent = 'In Transit';
    expect(parse(payload, NUMBER).events?.[4]?.time).toBeUndefined();
  });

  it("reads the steps CTT Express relays from CTT Portugal on Lisbon's wall clock, and its own branch scans on UTC", () => {
    const payload = placing({ 0: '', 1: '', 2: '', 3: '', 4: '' });
    const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string }[] }) => group.ProcessDetailList);
    const info = payload.ResultList[0].TrackInfo;
    info.DestinationCountryCode = 'PT';
    Object.assign(info.LastTrackEvent, { ProcessContent: 'Entregado', ProcessLocation: '', GmtProcessTimezone: 'GMT+00:00' });
    ['Entregado', 'Delegación destino', 'Delegación de tránsito', 'Delegación destino', 'Delegación de tránsito']
      .forEach((wording, at) => { rows[at].ProcessContent = wording; });
    const { events } = parse(payload, NUMBER);
    expect(events?.slice(0, 3).map((event) => event.time)).toEqual(['2026-03-20T14:39:00+00:00', '2026-03-19T13:39:00Z', '2026-03-18T13:39:00Z']);
    expect(events?.[3]).toMatchObject({ time: '2026-03-17T14:39:00+00:00', local_time: '2026-03-17T14:39:00', time_zone: 'Europe/Lisbon', time_zone_basis: 'carrier' });
    expect(events?.[4]).toMatchObject({ time: '2026-03-16T13:39:00Z', time_zone: 'UTC' });
  });

  it("reads Evri's rows on UTC, in summer too, and YunExpress's own around them on London's clock", () => {
    const read = (contents: string[], country = 'GB') => {
      const payload = fixture();
      const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string; ProcessDate: string }[] }) => group.ProcessDetailList);
      // A parcel sent in June, its newest row the one the record states on UTC.
      rows.forEach((row: { ProcessContent: string; ProcessDate: string }) => { row.ProcessDate = row.ProcessDate.replace('2026-03-', '2026-06-'); });
      contents.forEach((content, at) => { rows[at].ProcessContent = content; });
      const info = payload.ResultList[0].TrackInfo;
      Object.assign(info, { DestinationCountryCode: country, DestAirport: 'LHR', TrackingNumber: '' });
      const [wording, place = ''] = contents[0]!.split('----');
      Object.assign(info.LastTrackEvent, { ProcessDate: rows[0].ProcessDate, ProcessContent: wording, ProcessLocation: place, GmtProcessTimezone: 'GMT+00:00' });
      return dateLocalClocks('yunexpress', parse(payload, NUMBER));
    };
    const rows = ['Safe place - Back door request', 'Not Delivered - Business Closed', 'Out For Delivery', 'This parcel is on its way to the courier', 'Collected by Evri',
      'Delivered to local carrier', 'International flight has arrived'];
    const clocks = ['20T13:39:00Z', '19T13:39:00Z', '18T13:39:00Z', '17T13:39:00Z', '16T13:39:00Z', '15T13:39:00+01:00', '14T13:39:00+01:00'].map((clock) => Date.parse(`2026-06-${clock}`));
    for (const placed of [rows, rows.map((row, at) => at < 5 ? `${row}----GB` : row)]) {
      const result = read(placed);
      expect(result.events!.slice(0, 7).map((event) => Date.parse(event.time!))).toEqual(clocks);
      // The recipient's wish leaves the parcel where the round left it.
      expect(result).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    }
    // The shared words alone are any carrier's, and so are Evri's own elsewhere.
    expect(Date.parse(read(['Delivered', 'Out For Delivery', 'Parcel processed at the depot'].map((row) => `${row}----GB`)).events![1]!.time!))
      .toBe(Date.parse('2026-06-19T13:39:00+01:00'));
    expect(Date.parse(read(rows.map((row) => `${row}----Dublin, IE`), 'IE').events![2]!.time!)).toBe(Date.parse('2026-06-18T13:39:00+01:00'));
  });

  it("keeps J&T Express Australia's wall clocks on a parcel bound for Australia, without the Sydney offset the latest-scan record labels one with", () => {
    const payload = placing({});
    const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string }[] }) => group.ProcessDetailList);
    rows[0].ProcessContent = 'Your parcel is out for delivery.----BRISBANE-HUB';
    rows[1].ProcessContent = 'The parcel arrives at the distribution center and is prepared for transport to the next destination.----BRISBANE-HUB';
    const info = payload.ResultList[0].TrackInfo;
    info.DestinationCountryCode = 'AU';
    Object.assign(info.LastTrackEvent, { ProcessContent: 'Your parcel is out for delivery.', ProcessLocation: 'BRISBANE-HUB', GmtProcessTimezone: 'GMT+11:00' });
    // J&T's own instants are these wall clocks on Brisbane's, an hour after the record's Sydney summer offset.
    const events = parse(payload, NUMBER).events;
    expect(events?.slice(0, 2).map(({ time, local_time, location }) => ({ time, local_time, location }))).toEqual([
      { time: undefined, local_time: '2026-03-20T13:39:00', location: 'BRISBANE-HUB' },
      { time: undefined, local_time: '2026-03-19T13:39:00', location: 'BRISBANE-HUB' },
    ]);
    // Bound elsewhere, the record's offset stands.
    info.DestinationCountryCode = 'GB';
    expect(parse(payload, NUMBER).events?.[0]!.time).toBe('2026-03-20T13:39:00+11:00');
  });

  it("dates the newest US scan on its place's clock when the stated offset puts it before the scan it follows", () => {
    const payload = placing({ 0: 'Chicago, IL', 1: '', 2: 'Chicago, IL' });
    const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string; ProcessDate: string }[] }) => group.ProcessDetailList);
    Object.assign(rows[0], { ProcessDate: '2026-11-24T10:22:00', ProcessContent: 'DELIVERED----Chicago, IL' });
    Object.assign(rows[1], { ProcessDate: '2026-11-24T10:22:00', ProcessContent: 'Scheduled delivery date' });
    Object.assign(rows[2], { ProcessDate: '2026-11-24T09:25:00', ProcessContent: 'Out For Delivery Today----Chicago, IL' });
    const info = payload.ResultList[0].TrackInfo;
    Object.assign(info.LastTrackEvent, { ProcessDate: '2026-11-24T10:22:00', ProcessContent: 'DELIVERED', ProcessLocation: 'Chicago, IL', GmtProcessTimezone: 'GMT-05:00', TrackingStatus: 50 });
    // On the stated GMT-05:00 the delivery came three minutes before the round's 09:25 in Chicago, on Central time.
    const result = parse(payload, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', delivered_at: '2026-11-24T10:22:00-06:00', last_update: '2026-11-24T10:22:00-06:00' });
    expect(result.events?.[0]).toMatchObject({ time: '2026-11-24T10:22:00-06:00', local_time: '2026-11-24T10:22:00', time_zone: 'America/Chicago', time_zone_basis: 'place' });
    // The day's note keeps no stage, and the round is the carrier's.
    expect(result.events?.slice(1, 3).map((event) => event.stage)).toEqual([undefined, 'out_for_delivery']);
    // Read after the round, the stated offset stands.
    Object.assign(rows[2], { ProcessDate: '2026-11-24T08:25:00' });
    expect(parse(payload, NUMBER).events?.[0]).toMatchObject({ time: '2026-11-24T10:22:00-05:00' });
    expect(parse(payload, NUMBER).events?.[0]).not.toHaveProperty('time_zone');
  });

  it("reads La Poste's platform scans in France on UTC, and its delivery office's on the office's clock", () => {
    // Against La Poste's own instants: its arrival in France at 18:08:37+02:00 came as 16:08:37.
    const relay = () => fixture('la-poste-relay');
    const delivered = parse(relay(), NUMBER);
    expect(delivered).toMatchObject({ status: 'delivered', delivered_at: '2026-07-08T10:27:08+02:00', receiver_name: 'PRIVATE_RECIPIENT' });
    expect(delivered).not.toHaveProperty('receiver_address');
    expect(delivered.events?.slice(0, 8).map((event) => event.time ?? `local ${event.local_time}`)).toEqual([
      '2026-07-08T10:27:08+02:00', 'local 2026-07-08T08:56:20', 'local 2026-07-08T08:37:13', '2026-07-07T03:52:00Z',
      '2026-07-06T21:07:00Z', '2026-07-06T19:58:00Z', '2026-07-06T19:09:03Z', '2026-07-06T16:08:37Z']);
    expect(delivered.events?.[8]!.time).toBeUndefined();
    // Newest, the platform's scan disregards the offset its record states.
    const payload = relay();
    const item = payload.ResultList[0];
    item.TrackData.ProcessGroupList.shift();
    item.TrackInfo.TrackEventDetails.splice(0, 3);
    Object.assign(item.TrackInfo.LastTrackEvent, { ProcessDate: '2026-07-07T03:52:00', ProcessContent: 'Transport to delivery centre', TrackingStatus: 20 });
    expect(parse(payload, NUMBER)).toMatchObject({ status: 'in_transit', last_update: '2026-07-07T03:52:00Z' });
    // Another partner's reference, or another destination, keeps the wall clocks.
    for (const change of [{ TrackingNumber: '9000000000000000000001' }, { DestinationCountryCode: 'BE' }]) {
      const other = relay();
      Object.assign(other.ResultList[0].TrackInfo, change);
      expect(parse(other, NUMBER).events?.slice(1, 8).every((event) => !event.time)).toBe(true);
    }
  });

  it("leaves out the early copy of La Poste's platform scan, Paris's offset before it at the same place", () => {
    const listed = (handled: string, arrived: string, place = 'SAMPLE PLATFORM A', change = {}) => {
      const payload = fixture('la-poste-relay');
      const item = payload.ResultList[0];
      Object.assign(item.TrackInfo, change);
      const rows = item.TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string; ProcessDate: string }[] }) => group.ProcessDetailList);
      rows.find((row: { ProcessContent: string }) => row.ProcessContent.startsWith('Handled by local carrier')).ProcessDate = handled;
      Object.assign(rows.find((row: { ProcessContent: string }) => row.ProcessContent.startsWith('Arrived at destination')),
        { ProcessDate: arrived, ProcessContent: `Arrived at destination----${place}` });
      return parse(payload, NUMBER).events!.map((event) => event.description).filter((text) => /^(?:Arrived at destination|Handled by local carrier)$/.test(text!));
    };
    const both = ['Handled by local carrier', 'Arrived at destination'];
    // An hour in winter, two in summer.
    expect(listed('2026-01-14T09:21:35', '2026-01-14T08:21:35')).toEqual(['Handled by local carrier']);
    expect(listed('2026-07-06T19:09:03', '2026-07-06T17:09:03')).toEqual(['Handled by local carrier']);
    // Another gap, another place or another partner is a scan of its own.
    expect(listed('2026-07-06T19:09:03', '2026-07-06T18:09:03')).toEqual(both);
    expect(listed('2026-01-14T09:21:35', '2026-01-14T08:21:36')).toEqual(both);
    expect(listed('2026-01-14T09:21:35', '2026-01-14T08:21:35', 'SAMPLE HUB')).toEqual(both);
    expect(listed('2026-01-14T09:21:35', '2026-01-14T08:21:35', 'SAMPLE PLATFORM A', { TrackingNumber: '9000000000000000000001' })).toEqual(both);
  });

  it("dates China Post's relayed scans on China's clock, abroad too", () => {
    const payload = fixture();
    const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string }[] }) => group.ProcessDetailList);
    rows[1].ProcessContent = '飞机进港----日本';
    rows[2].ProcessContent = '飞机进港----邮政航空';
    rows[3].ProcessContent = '航空公司启运';
    const result = parse(payload, NUMBER);
    for (const [at, time] of [[1, '2026-03-19T13:39:00+08:00'], [2, '2026-03-18T13:39:00+08:00'], [3, '2026-03-17T13:39:00+08:00']] as const) {
      expect(result.events?.[at]).toMatchObject({ time, local_time: time.slice(0, 19), time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier' });
    }
    // A partner's row keeps its wall clock, in Japanese too.
    rows[1].ProcessContent = 'お届け済み----Sample Town';
    expect(parse(payload, NUMBER).events?.[1]!.time).toBeUndefined();
  });

  it("dates a Japanese courier's rows on Japan's clock, not China Post's", () => {
    const payload = fixture();
    const item = payload.ResultList[0];
    const rows = item.TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string }[] }) => group.ProcessDetailList);
    ['配達中----見本営業所', '保管中----見本営業所', '集荷----見本営業所', 'Delivered to local carrier----', 'Clearance processing completed - Import----',
      'International flight has arrived----'].forEach((content, at) => { rows[at].ProcessContent = content; });
    Object.assign(item.TrackInfo, { DestinationCountryCode: 'JP', DestAirport: 'KIX' });
    Object.assign(item.TrackInfo.LastTrackEvent, { ProcessContent: '配達中', ProcessLocation: '見本営業所', GmtProcessTimezone: 'GMT+09:00' });
    const events = dateLocalClocks('yunexpress', parse(payload, NUMBER)).events!;
    expect(events.slice(0, 4).map(({ time, time_zone }) => [time, time_zone])).toEqual([
      ['2026-03-20T13:39:00+09:00', undefined], ['2026-03-19T13:39:00+09:00', 'Asia/Tokyo'],
      ['2026-03-18T13:39:00+09:00', 'Asia/Tokyo'], ['2026-03-17T13:39:00+09:00', 'Asia/Tokyo'],
    ]);
  });

  it("dates the destination post's own scans China Post relays on the destination's clock", () => {
    const payload = fixture();
    const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string }[] }) => group.ProcessDetailList);
    ['离开【日本】处理中心----', '寄达地海关允许进口----', '境外进口海关留存待验(等待提交给边境机构/安全部门)----', '送交境外进口海关----', '到达寄达地处理中心----', '到达寄达地----日本']
      .forEach((content, at) => { rows[at + 1].ProcessContent = content; });
    const read = () => parse(payload, NUMBER).events!.slice(1, 7).map(({ time, time_zone, time_zone_basis }) => [time, time_zone, time_zone_basis]);
    payload.ResultList[0].TrackInfo.DestinationCountryCode = 'JP';
    expect(read()).toEqual([
      ['2026-03-19T13:39:00+09:00', 'Asia/Tokyo', 'destination'],
      ['2026-03-18T13:39:00+09:00', 'Asia/Tokyo', 'destination'],
      ['2026-03-17T13:39:00+09:00', 'Asia/Tokyo', 'destination'],
      ['2026-03-16T13:39:00+09:00', 'Asia/Tokyo', 'destination'],
      ['2026-03-15T13:39:00+09:00', 'Asia/Tokyo', 'destination'],
      ['2026-03-14T13:39:00+09:00', 'Asia/Tokyo', 'destination'],
    ]);
    // A destination with several clocks leaves them to the scans around them.
    payload.ResultList[0].TrackInfo.DestinationCountryCode = 'US';
    expect(read().every(([time]) => time === undefined)).toBe(true);
    // A departure from a processing centre in China is China Post's own.
    rows[1].ProcessContent = '离开【示例处理中心】处理中心----';
    expect(parse(payload, NUMBER).events?.[1]).toMatchObject({ time: '2026-03-19T13:39:00+08:00', time_zone_basis: 'carrier' });
  });

  it("dates the destination post's latest scan on its clock, though the record states China's", () => {
    const payload = fixture();
    const item = payload.ResultList[0];
    const rows = item.TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: { ProcessContent: string }[] }) => group.ProcessDetailList);
    rows[0].ProcessContent = '【日本】已妥投----日本';
    Object.assign(item.TrackInfo.LastTrackEvent, { ProcessContent: '【日本】已妥投', ProcessLocation: '日本', GmtProcessTimezone: 'GMT+08:00' });
    item.TrackInfo.DestinationCountryCode = 'JP';
    expect(parse(payload, NUMBER).events?.[0]).toMatchObject({ time: '2026-03-20T13:39:00+09:00', time_zone: 'Asia/Tokyo', time_zone_basis: 'destination' });
    // China Post's own latest scan keeps the stated offset.
    rows[0].ProcessContent = '飞机进港----日本';
    Object.assign(item.TrackInfo.LastTrackEvent, { ProcessContent: '飞机进港' });
    expect(parse(payload, NUMBER).events?.[0]!.time).toBe('2026-03-20T13:39:00+08:00');
  });

  it('dates a parcel sent within its destination country as one leg', () => {
    const payload = placing(Object.fromEntries(Array.from({ length: 14 }, (_, at) => [at, ''])));
    const item = payload.ResultList[0];
    Object.assign(item.TrackInfo.LastTrackEvent, { ProcessLocation: '', GmtProcessTimezone: 'GMT+09:30' });
    item.TrackData.ProcessGroupList[4].ProcessDetailList[0].ProcessContent = 'Arrived at sort facility';
    item.TrackData.ProcessGroupList[5].ProcessDetailList[0].ProcessContent = 'Departed from facility';
    Object.assign(item.TrackInfo, { DestinationCountryCode: 'AU', OriginCountryCode: 'AU' });
    const events = parse(payload, NUMBER).events!;
    expect(events.every((event) => event.time?.endsWith('+09:30'))).toBe(true);
    expect(events[13]).toMatchObject({ time: '2026-03-07T13:39:00+09:30', time_zone: 'UTC+9:30', time_zone_basis: 'neighbour' });
    // From abroad, a history without the flight in names no leg.
    item.TrackInfo.OriginCountryCode = 'CN';
    expect(parse(payload, NUMBER).events?.filter((event) => event.time)).toHaveLength(1);
  });

  it("hands over to the partner whose own reference a relayed row's contact link carries", () => {
    const payload = fixture();
    const info = payload.ResultList[0].TrackInfo;
    const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: unknown[] }) => group.ProcessDetailList);
    info.TrackingNumber = '';
    info.DestinationCountryCode = 'AU';
    rows[3].ProcessContent = "1 item has been transferred to Example (synthville) <b><a href='/Contact?tracNum=CPABC0000000001'>CARD LEFT</a></b>----Example facility";
    const result = parse(payload, NUMBER);
    expect(result).toMatchObject({ delivery_carrier: 'couriersplease', delivery_tracking_number: 'CPABC0000000001' });
    expect(deliveryHandoff('yunexpress', NUMBER, result)).toEqual({ carrier: 'couriersplease', number: 'CPABC0000000001', basis: 'partner' });
    // A carrier that does not deliver where the parcel goes owns no reference.
    info.DestinationCountryCode = 'US';
    expect(parse(payload, NUMBER)).not.toHaveProperty('delivery_tracking_number');
    info.DestinationCountryCode = 'AU';
    // Neither does a shape no carrier claims, nor one of two references.
    rows[3].ProcessContent = rows[3].ProcessContent.replace('CPABC0000000001', 'CP000000000001');
    expect(parse(payload, NUMBER)).not.toHaveProperty('delivery_tracking_number');
    rows[3].ProcessContent = rows[3].ProcessContent.replace('CP000000000001', 'CPABC0000000001');
    rows[2].ProcessContent = "Card left <a href='/Contact?tracNum=CPXYZ0000000002'>here</a>----Example facility";
    expect(parse(payload, NUMBER)).not.toHaveProperty('delivery_tracking_number');
    // A reference the reply declares wins over the link.
    info.TrackingNumber = 'GFUS01000000000001';
    expect(parse(payload, NUMBER)).toMatchObject({ delivery_tracking_number: 'GFUS01000000000001' });
    expect(parse(payload, NUMBER).delivery_carrier).toBeUndefined();
  });

  it("keeps a partner link's text and drops its markup and the number it holds", () => {
    const payload = fixture();
    const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: unknown[] }) => group.ProcessDetailList);
    rows[3].ProcessContent = "1 item has been transferred to Example (synthville) <b><a href='/Contact?tracNum=CP000000000001'>CARD LEFT</a></b>----Example facility";
    const event = parse(payload, NUMBER).events?.[3];
    expect(event).toMatchObject({ description: '1 item has been transferred to Example (synthville) CARD LEFT', location: 'Example facility',
      stage: 'failed_attempt' });
    expect(JSON.stringify(event)).not.toMatch(/CP000000000001|href|</);
    // The map reads wording stored with the markup as the adapter now writes it.
    const stored = normalizeStatusWording("1 item has been transferred to Example (synthville) <b><a href='/Contact?tracNum=CP000000000001'>CARD LEFT</a></b>");
    expect(statusMap.stage(null, stored)).toBe('failed_attempt');
    expect(statusMap.stage(null, normalizeStatusWording(event!.description!))).toBe('failed_attempt');
  });

  it("leaves the parcel's number out of a partner's line haul", () => {
    const payload = fixture();
    const rows = payload.ResultList[0].TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: unknown[] }) => group.ProcessDetailList);
    rows[3].ProcessContent = 'In Transit (GFFR00000000000000)----';
    rows[4].ProcessContent = 'In Transit (Example Town)----';
    expect(parse(payload, NUMBER).events?.slice(3, 5).map((event) => [event.description, event.stage])).toEqual([
      ['In Transit', 'in_transit'], ['In Transit (Example Town)', undefined]]);
    expect(statusMap.stage(null, normalizeStatusWording('In Transit (0000000000000000000000)'))).toBe('in_transit');
  });

  it('keeps a dash given as the place out of a relayed line, newest or older', () => {
    const payload = fixture();
    const item = payload.ResultList[0];
    const rows = item.TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: unknown[] }) => group.ProcessDetailList);
    const preAdvice = 'Order information received. We\'re expecting your parcel to arrive with us.';
    rows[13].ProcessContent = `${preAdvice}-----`;
    const older = parse(payload, NUMBER);
    expect(older.events?.[13]).toMatchObject({ description: preAdvice, location: '', stage: 'registered' });
    // The latest scan's own record gives the dash as its place.
    rows[0].ProcessContent = `${preAdvice}-----`;
    Object.assign(item.TrackInfo.LastTrackEvent, { ProcessContent: preAdvice, ProcessLocation: '-' });
    const newest = parse(payload, NUMBER);
    expect(newest).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: preAdvice });
    expect(newest.events?.[0]).toMatchObject({ description: preAdvice, location: '', time: '2026-03-20T13:39:00-04:00' });
    rows[0].ProcessContent = 'Customs inspection - Import----Example facility';
    rows[13].ProcessContent = 'Shipment information received----Example-facility';
    Object.assign(item.TrackInfo.LastTrackEvent, { ProcessContent: 'Customs inspection - Import', ProcessLocation: 'Example facility' });
    expect(parse(payload, NUMBER).events?.[13]).toMatchObject({ description: 'Shipment information received', location: 'Example-facility' });
    // A wording that ends in a dash before an empty place, as its latest-scan record gives it.
    rows[0].ProcessContent = 'Arrived at sorting center -----';
    Object.assign(item.TrackInfo.LastTrackEvent, { ProcessContent: 'Arrived at sorting center -', ProcessLocation: '' });
    expect(parse(payload, NUMBER).events?.[0]).toMatchObject({ description: 'Arrived at sorting center -', location: '' });
  });

  it("reads no place in DPD's word for who holds the parcel, newest or older, over the row stored with it", () => {
    const payload = fixture();
    const item = payload.ResultList[0];
    item.TrackInfo.DestinationCountryCode = 'EE';
    const rows = item.TrackData.ProcessGroupList.flatMap((group: { ProcessDetailList: unknown[] }) => group.ProcessDetailList);
    rows[0].ProcessContent = 'Parcel was picked up by consignee from Pickup point.----Delivered  At the consignee';
    Object.assign(item.TrackInfo.LastTrackEvent, { ProcessContent: 'Parcel was picked up by consignee from Pickup point.', ProcessLocation: 'Delivered  At the consignee' });
    rows[1].ProcessContent = 'Parcel was delivered by courier to pickup point.----In pickup point';
    rows[2].ProcessContent = 'Parcel was scanned by courier before going out of terminal for delivery to consignee.----At the courier';
    rows[3].ProcessContent = 'cel was accepted in terminal.----In terminal';
    rows[4].ProcessContent = 'Arrived at sort facility----Terminal In, EE';
    const events = parse(payload, NUMBER).events!;
    expect(events.slice(0, 5).map((event) => [event.location, event.stage])).toEqual([
      ['', 'delivered'], ['', 'ready_for_pickup'], ['', 'out_for_delivery'], ['', 'in_transit'], ['Terminal In, EE', 'in_transit']]);
    const scan = (location: string) => ({ stage: 'ready_for_pickup', description: 'Parcel was delivered by courier to pickup point.', location, providerCode: '' });
    expect(sameInstantIdentityPolicy.matches?.(scan(''), scan('In pickup point'))).toBe(true);
    expect(sameInstantIdentityPolicy.matches?.(scan(''), scan('Exampletown'))).toBe(false);
  });

  it('names the last-mile carrier its notes link to only when that carrier offers the reference', () => {
    const payload = fixture();
    const info = payload.ResultList[0].TrackInfo;
    info.TrackingNumber = 'GFUS01000000000001';
    info.AdditionalNotes = '<p>Last Mile Website:</p><p><a href="https://www.gofo.com/" target="_blank">https://www.gofo.com</a></p>';
    expect(parse(payload, NUMBER)).toMatchObject({ delivery_carrier: 'gofo', delivery_tracking_number: 'GFUS01000000000001' });
    // The same brand's host also serves networks outside the carrier's scope.
    info.TrackingNumber = 'GFFR00000000000019';
    const regional = parse(payload, NUMBER);
    expect(regional.delivery_carrier).toBeUndefined();
    expect(regional.delivery_tracking_number).toBe('GFFR00000000000019');
    info.TrackingNumber = 'GFUS01000000000001';
    info.AdditionalNotes += '<p><a href="https://tracking.dpd.de/">https://tracking.dpd.de</a></p>';
    expect(parse(payload, NUMBER).delivery_carrier).toBeUndefined();
    info.AdditionalNotes = '<p><a href="https://www.example.com/">https://www.example.com</a></p>';
    expect(parse(payload, NUMBER).delivery_carrier).toBeUndefined();
  });

  it('names Emile when the notes link its site for an EM…CA reference', () => {
    const payload = fixture();
    const info = payload.ResultList[0].TrackInfo;
    info.TrackingNumber = 'EM000000000001CA';
    info.AdditionalNotes = '<p>Last Mile Website:</p><p><a href="https://www.emileps.com/" target="_blank">https://www.emileps.com</a></p>';
    expect(parse(payload, NUMBER)).toMatchObject({ delivery_carrier: 'emile', delivery_tracking_number: 'EM000000000001CA' });
  });

  it('names a last mile whose site the notes link without its scheme or with a space after it', () => {
    const payload = fixture();
    const item = payload.ResultList[0];
    const info = item.TrackInfo;
    info.DestinationCountryCode = 'IL';
    info.TrackingNumber = 'RE0000000017M';
    const notes = (site: string) => `<p>Last Mile：Israel post</p><p>Last Mile Website：</p><p><a href="${site}" rel="noopener noreferrer" target="_blank">${site}</a></p>`;
    for (const site of ['www.israelpost.co.il&nbsp;', 'www.israelpost.co.il', 'https://www.israelpost.co.il/']) {
      info.AdditionalNotes = notes(site);
      expect(parse(payload, NUMBER), site).toMatchObject({ delivery_carrier: 'israel-post', delivery_tracking_number: 'RE0000000017M', destination_country: 'IL' });
    }
    info.TrackingNumber = 'JTDE999999999980';
    info.AdditionalNotes = notes('www.jtexpress.de/tracking');
    expect(parse(payload, NUMBER)).toMatchObject({ delivery_carrier: 'j-and-t-de', delivery_tracking_number: 'JTDE999999999980' });
    info.TrackingNumber = 'RE0000000017M';
    info.AdditionalNotes = notes('www.example.com');
    expect(parse(payload, NUMBER)).not.toHaveProperty('delivery_carrier');
    // A number that carrier's rules don't take names nobody.
    info.AdditionalNotes = notes('www.israelpost.co.il&nbsp;');
    info.TrackingNumber = 'GFFR00000000000019';
    expect(parse(payload, NUMBER)).not.toHaveProperty('delivery_carrier');
  });

  it("dates Emile's relayed scans in western Canada on Toronto's clock, as Emile states them", () => {
    const payload = (delivery: string) => {
      const reply = fixture();
      const item = reply.ResultList[0];
      const scans = [['2026-03-24T15:10:00', 'DELIVERED----Edmonton'], ['2026-03-24T09:05:00', 'OUT FOR DELIVERY----Edmonton'],
        ['2026-03-23T01:20:00', 'ORDER SORTED----Vancouver'], ['2026-03-22T23:45:00', 'ARRIVE TRANSITHUB----Vancouver']];
      item.TrackData.ProcessGroupList.splice(0, 0, ...scans.map(([date, content]) => ({ ProcessDetailList: [{ ProcessDate: date, ProcessContent: content, IsSignature: false, Comments: [], marks: [] }] })));
      Object.assign(item.TrackInfo, { DestinationCountryCode: 'CA', TrackingNumber: delivery });
      Object.assign(item.TrackInfo.LastTrackEvent, { ProcessDate: '2026-03-24T15:10:00', ProcessContent: 'DELIVERED', ProcessLocation: 'Edmonton', GmtProcessTimezone: 'GMT-04:00' });
      return reply;
    };
    const events = parse(payload('EM000000000001CA'), NUMBER).events!;
    expect(events[0]).toMatchObject({ time: '2026-03-24T15:10:00-04:00', location: 'Edmonton' });
    expect(events.slice(1, 4)).toEqual(['2026-03-24T09:05:00-04:00', '2026-03-23T01:20:00-04:00', '2026-03-22T23:45:00-04:00']
      .map((time) => expect.objectContaining({ time, time_zone: 'America/Toronto', time_zone_basis: 'carrier' })));
    // The rows before the flight in keep their clocks, and another last mile's scans keep their towns'.
    const other = parse(payload('000000000001'), NUMBER).events!;
    expect(events.slice(4)).toEqual(other.slice(4));
    expect(other[1]).toMatchObject({ local_time: '2026-03-24T09:05:00', location: 'Edmonton' });
    expect(other[1]).not.toHaveProperty('time');
  });

  it("dates the notices a last-mile carrier writes while the parcel is in China on that carrier's clock", () => {
    const events = (country: string, delivery: string, scans: readonly (readonly [string, string])[]) => {
      const reply = fixture();
      const item = reply.ResultList[0];
      item.TrackData.ProcessGroupList = [['2026-03-22T10:00:00', 'Shipment is in transit to carrier----'], ...scans, ['2026-03-18T10:00:00', 'Arrived at origin facility----Mainland China, CN']]
        .map(([date, content]) => ({ ProcessDetailList: [{ ProcessDate: date, ProcessContent: content, IsSignature: false, Comments: [], marks: [] }] }));
      Object.assign(item.TrackInfo, { DestinationCountryCode: country, TrackingNumber: delivery, TrackEventDetails: [] });
      Object.assign(item.TrackInfo.LastTrackEvent, { ProcessDate: '2026-03-22T10:00:00', ProcessContent: 'Shipment is in transit to carrier', ProcessLocation: '', GmtProcessTimezone: 'GMT+08:00' });
      return parse(reply, NUMBER).events!.slice(1, -1).map(({ time, time_zone, time_zone_basis }) => [time, time_zone, time_zone_basis]);
    };
    // DPD's data record, whose depot is no place, Canada Post's and CTT Express's in its own words.
    expect(events('DE', '01000000000001', [['2026-03-19T18:30:00', 'Sender goods issue----Exampletown']])).toEqual([['2026-03-19T18:30:00+01:00', 'Europe/Berlin', 'carrier']]);
    expect(events('CA', '1000000000000001', [['2026-03-19T18:30:00', 'ELECTRONIC INFORMATION SUBMITTED BY SHIPPER----']]))
      .toEqual([['2026-03-19T18:30:00-04:00', 'America/Toronto', 'carrier']]);
    const ctt = '0082800011298638008391';
    const waiting = [['2026-03-19T17:00:21', 'En Transito Internacional----'], ['2026-03-19T15:00:33', 'In Transit----']] as const;
    expect(events('ES', ctt, waiting)).toEqual([['2026-03-19T17:00:21Z', 'UTC', 'carrier'], ['2026-03-19T15:00:33Z', 'UTC', 'carrier']]);
    // Another partner words its rows "In Transit" too, which say nothing about their clock.
    expect(events('ES', '000000000001', waiting)[1]).toEqual([undefined, undefined, undefined]);
  });

  it('files every recorded wording under its recorded stage', () => {
    for (const entry of statuses.entries) {
      if (!entry.wording) expect(yunExpressCodeStatus(Number(entry.code)), entry.code).toBeDefined();
      else expect(yunExpressStatus(entry.wording.replace('<code>', '12'), entry.code === undefined ? undefined : Number(entry.code))?.stage, entry.wording).toBe(entry.stage);
    }
    // J&T Express Australia's pickup reads the same with the customer service line it can end with.
    expect(yunExpressStatus('The parcel has been successfully picked up and is being prepared for transportation. Customer service:130000'))
      .toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(yunExpressStatus('Your parcel is out for delivery. If you have any questions, please call customer service:130000, thank you for your patience.'))
      .toEqual({ status: 'out_for_delivery', stage: 'out_for_delivery' });
    // Aramex New Zealand's intake after the flight is not the parcel's acceptance, and its line haul names two depots.
    for (const description of ['International inbound accepted', 'Your parcel is currently in transit between our Example and EXA depots.']) {
      expect(yunExpressStatus(description), description).toEqual({ status: 'in_transit', stage: 'in_transit' });
    }
    // Its rural partner taking the parcel, then that partner's round, staged as Aramex New Zealand's own codes for them.
    for (const [code, description] of [['RUR', 'Your parcel has been processed into the rural network for final mile delivery which may take an additional 2 to 3 business days.'],
      ['RUO', 'Your parcel is now onboard with our rural contractor']] as const) {
      expect(statusMapAnswer({ carrier: 'yunexpress', providerCode: null, description }), description)
        .toEqual(statusMapAnswer({ carrier: 'aramex-nz', providerCode: code, description: 'In transit with our freight partners' }));
    }
    expect(yunExpressStatus('Your parcel is now onboard with our rural contractor')).toEqual({ status: 'out_for_delivery', stage: 'out_for_delivery' });
    // DPD's parcel held at the depot for the pickup point its recipient chose, staged as DPD's own code for it.
    const retrieval = 'Your parcel will be delivered to a retrieval point according to your instructions';
    expect(statusMapAnswer({ carrier: 'yunexpress', providerCode: null, description: retrieval }))
      .toEqual(statusMapAnswer({ carrier: 'dpd', providerCode: 'DLW', description: retrieval }));
    // A British last mile's national hub, named in brackets.
    expect(yunExpressStatus('At national hub (Example Hub)')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    // The last mile's processing and its hub abroad, and Czech Post's intake after the hand-over and its entry for
    // delivery: on the way.
    for (const description of ['Processing at Designated Facility', 'Departed from overseas hub', '21 - Řádně podaná zásilka - do rozhodné doby',
      '51 - pořízeno na dodání']) {
      expect(statusMapAnswer({ carrier: 'yunexpress', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // GOFO's missed round at a closed business, Royal Mail's notice of the sender's despatch and Colissimo's sort into the round.
    for (const [description, stage] of [['Delivery Exception, Business Closed. Please contact the sender.', 'failed_attempt'],
      ['Delivery Exception, Business Closed.', 'failed_attempt'], ['Delivery Exception, Incorrect/Insufficient Address.', 'failed_attempt'],
      ['Incorrect/Insufficient Address, Additional Details Required for Delivery.', 'exception'],
      ['Returned shipment has been received by processing center', 'returned'],
      ['Sender has despatched item', 'registered'], ['Delivered,handed_to_customer', 'delivered'], ['Delivered,pod_upload', 'delivered'],
      ['Votre colis est sur son site de distribution. Nous le préparons pour le mettre en livraison.', 'out_for_delivery']] as const) {
      expect(statusMapAnswer({ carrier: 'yunexpress', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
  });

  it("reads DPD Hungary's scan names: its pickup after the hand-over, its depot after a missed round, and the pickup shop", () => {
    for (const [description, stage] of [['Pick-up', 'in_transit'], ['HUB scan', 'in_transit'], ['Inbound', 'in_transit'], ['Not delivered', 'failed_attempt'],
      ['Driver\u2019s return', 'in_transit'], ['Inbound exception', 'in_transit'], ['Warehouse', 'in_transit'], ['System return', 'in_transit'],
      ['Delivered by driver to DPD ParcelShop', 'ready_for_pickup'], ['Delivery depot capacity issue', 'in_transit']] as const) {
      expect(statusMapAnswer({ carrier: 'yunexpress', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
    expect(statusMapAnswer({ carrier: 'yunexpress', providerCode: null, description: 'Consignee phone number changed, Flexdel' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage it had') });
  });

  it('takes the status from the latest code when the newest wording is new, without staging it', () => {
    const payload = fixture();
    const item = payload.ResultList[0];
    item.TrackInfo.LastTrackEvent.ProcessContent = 'Synthetic partner wording';
    item.TrackData.ProcessGroupList[0].ProcessDetailList[0].ProcessContent = 'Synthetic partner wording----Example facility';
    item.TrackInfo.LastTrackEvent.TrackingStatus = 20;
    const transit = parse(payload, NUMBER);
    expect(transit.status).toBe('in_transit');
    expect(transit.current_stage).toBeUndefined();
    expect(transit.events?.[0]!.stage).toBeUndefined();
    item.TrackInfo.LastTrackEvent.TrackingStatus = 60;
    expect(parse(payload, NUMBER).status).toBe('unknown');
  });

  it('leaves a relayed notice without a stage and the status to the scan before it', () => {
    const payload = fixture();
    const item = payload.ResultList[0];
    const [newest, previous] = [item.TrackData.ProcessGroupList[0].ProcessDetailList[0], item.TrackData.ProcessGroupList[1].ProcessDetailList[0]];
    newest.ProcessContent = 'REMINDER EMAIL SENT FAILED----Example facility';
    previous.ProcessContent = 'DELIVERING, WAIT FOR CONSIGNEE PICK UP----Example facility';
    item.TrackInfo.LastTrackEvent.ProcessContent = 'REMINDER EMAIL SENT FAILED';
    item.TrackInfo.LastTrackEvent.TrackingStatus = 20;
    const waiting = parse(payload, NUMBER);
    expect(waiting).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', last_status_text: 'REMINDER EMAIL SENT FAILED' });
    expect(waiting.events?.[0]!.stage).toBeUndefined();
    expect(waiting.events?.[1]!.stage).toBe('ready_for_pickup');
    // DPD's proof of the scan before it follows its delivery, under YunExpress's delivered code, and a failed attempt
    // too: it is no delivery of its own.
    newest.ProcessContent = 'POD available----Example facility';
    item.TrackInfo.LastTrackEvent.ProcessContent = 'POD available';
    previous.ProcessContent = 'Unfortunately we have not been able to deliver your parcel. New delivery date agreed upon.----Example facility';
    const missed = parse(payload, NUMBER);
    expect(missed.events?.[0]!.stage).toBeUndefined();
    expect(missed.current_stage).not.toBe('delivered');
    item.TrackInfo.LastTrackEvent.TrackingStatus = 50;
    previous.ProcessContent = 'Delivered.----Example facility';
    expect(parse(payload, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
  });

  it('rejects a projection that omits scans present in the raw history', () => {
    const payload = fixture();
    payload.ResultList[0].TrackData.ProcessGroupList.pop();
    expect(() => parse(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it.each(['date', 'description', 'group'])('rejects invalid latest %s instead of promoting older progress', (mode) => {
    const payload = fixture();
    const groups = payload.ResultList[0].TrackData.ProcessGroupList;
    if (mode === 'date') groups[0].ProcessDetailList[0].ProcessDate = '2026-02-30T12:00:00';
    if (mode === 'description') groups[0].ProcessDetailList[0].ProcessContent = '';
    if (mode === 'group') groups[0].ProcessDetailList = null;
    expect(() => parse(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('uses the final capture and propagates failures rather than replaying an older success', () => {
    const page = captured();
    page.capturedResponses.push({ ...page.capturedResponses[0]!, status: 403 });
    expect(() => parseCaptured(page, NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    page.capturedResponses.at(-1)!.status = 200;
    page.capturedResponses.at(-1)!.body = JSON.stringify({ ResultList: [] });
    expect(() => parseCaptured(page, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('separates a missing, truncated or failed capture from an explicit unknown parcel', () => {
    const page = captured();
    page.capturedResponses[0]!.truncated = true;
    expect(() => parseCaptured(page, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    page.capturedResponses[0]!.truncated = false;
    page.capturedResponses[0]!.body = 'invalid JSON';
    expect(() => parseCaptured(page, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    page.capturedResponses = [];
    expect(() => parseCaptured(page, NUMBER)).toThrow(expect.objectContaining({ kind: 'transport' }));
  });

  it('decodes an explicitly base64 encoded capture and proves each declared capability', () => {
    const page = captured();
    page.capturedResponses[0]!.body = Buffer.from(page.capturedResponses[0]!.body!).toString('base64');
    page.capturedResponses[0]!.base64Encoded = true;
    const result = parseCaptured(page, NUMBER);
    const delivered = fixture();
    const item = delivered.ResultList[0];
    item.Status = item.TrackInfo.TrackingStatus = item.TrackInfo.LastTrackEvent.TrackingStatus = 50;
    item.TrackInfo.TrackingNumber = 'GFUS01000000000001';
    item.TrackInfo.AdditionalNotes = '<a href="https://www.gofo.com/">GOFO</a>';
    item.TrackInfo.LastTrackEvent.ProcessContent = 'Delivered, Door/Yard. Please contact the sender.';
    item.TrackData.ProcessGroupList[0].ProcessDetailList[0].ProcessContent = 'Delivered, Door/Yard. Please contact the sender.----Example facility';
    const handed = parse(delivered, NUMBER);
    const checks: Record<string, boolean> = { history: Boolean(result.events?.length), location: Boolean(result.events?.some((event) => event.location)),
      delivered_at: Boolean(handed.delivered_at), delivery_partner: Boolean(handed.delivery_carrier && handed.delivery_tracking_number),
      delivery_note: Boolean(handed.delivery_note) };
    const metadata = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'));
    for (const capability of metadata.capabilities) expect(checks[capability], capability).toBe(true);
  });
});

describe('YunExpress browser execution', () => {
  it('selects configured local Chromium without an additional service attempt', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const launch = vi.spyOn(chromium, 'launch').mockRejectedValue(new Error('Synthetic browser launch failure'));
    try {
      const instance = adapter({ trawl: new TrawlClient('http://127.0.0.1:8191', fetcher), browserExecutablePath: '/synthetic/chromium',
        fetcher, env: {}, recorder });
      expect(instance.steps).toEqual(['browser', 'retry', 'trawl']);
      await expect(instance.track({ number: NUMBER })).rejects.toThrow('Synthetic browser launch failure');
      expect(launch).toHaveBeenCalledTimes(1);
      expect(fetcher).not.toHaveBeenCalled();
      expect(recorder.step).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ step: 'browser', outcome: 'error' }));
      expect(recorder.lookup).toHaveBeenCalledWith(expect.objectContaining({ attempts: 1, stepsAvailable: 2 }));
    } finally { launch.mockRestore(); }
  });

  it('gives local Chromium its 60 s limit out of a longer budget', async () => {
    const goto = vi.fn(async (url: string, options: { timeout: number }) => { void url; void options; return { status: () => 503 }; });
    const browser = { newPage: vi.fn(async () => ({ on: vi.fn(), goto })), close: vi.fn(async () => {}) };
    const launch = vi.spyOn(chromium, 'launch').mockResolvedValue(browser as never);
    try {
      await expect(new YunExpressTracker({ executablePath: '/synthetic/chromium' }).fetch(NUMBER, { budgetMs: 90_000 }))
        .rejects.toMatchObject({ kind: 'transport', message: 'YunExpress tracking page is unavailable' });
      expect(launch).toHaveBeenCalledOnce();
      const timeout = goto.mock.calls[0]![1].timeout;
      expect(timeout).toBeGreaterThan(50_000);
      expect(timeout).toBeLessThanOrEqual(60_000);
      expect(browser.close).toHaveBeenCalledOnce();
    } finally { launch.mockRestore(); }
  });

  it('opens one more local browser after the firewall refuses the API call, and only then', async () => {
    // A page whose API call gets each status in turn.
    const launching = (statuses: number[]) => {
      const browsers = statuses.map((status) => {
        let respond: ((response: unknown) => unknown) | undefined;
        const page = { on: vi.fn((event: string, listener: (response: unknown) => unknown) => { if (event === 'response') respond = listener; }),
          goto: vi.fn(async () => {
            await respond!({ url: () => API, status: () => status, headers: () => ({}), text: async () => '', body: async () => Buffer.from(captured().capturedResponses[0]!.body!),
              request: () => ({ method: () => 'POST', postDataJSON: () => ({ NumberList: [NUMBER] }) }) });
            return { status: () => 200 };
          }) };
        return { newPage: vi.fn(async () => page), close: vi.fn(async () => {}) };
      });
      const launch = vi.spyOn(chromium, 'launch');
      for (const browser of browsers) launch.mockResolvedValueOnce(browser as never);
      return launch;
    };
    const read = (recorder = NOOP_RECORDER) => new YunExpressTracker({ executablePath: '/synthetic/chromium', recorder }).fetch(NUMBER);
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const passed = launching([405, 200]);
    try {
      await expect(read(recorder)).resolves.toMatchObject({ current_stage: 'customs' });
      expect(passed).toHaveBeenCalledTimes(2);
      expect(recorder.step.mock.calls.map(([event]) => [event.step, event.outcome])).toEqual([['browser', 'challenge'], ['retry', 'ok']]);
    } finally { passed.mockRestore(); }
    const refused = launching([405, 405]);
    try {
      await expect(read()).rejects.toMatchObject({ kind: 'challenge', status: 405 });
      expect(refused).toHaveBeenCalledTimes(2);
    } finally { refused.mockRestore(); }
    const broken = launching([500]);
    try {
      await expect(read()).rejects.toMatchObject({ status: 500 });
      expect(broken).toHaveBeenCalledOnce();
    } finally { broken.mockRestore(); }
  });

  it('ends at once when the browser\'s own request to the tracker fails, without a second browser', async () => {
    const launch = vi.spyOn(chromium, 'launch').mockImplementation(async () => {
      let failed: ((request: unknown) => unknown) | undefined;
      const request = (url: string, method: string, errorText = 'net::ERR_FAILED') => ({ url: () => url, method: () => method, failure: () => ({ errorText }) });
      return { close: async () => {}, newPage: async () => ({ on: (event: string, listener: (request: unknown) => unknown) => { if (event === 'requestfailed') failed = listener; },
        goto: async () => {
          failed!(request('https://region1.analytics.example/collect', 'POST'));
          failed!(request(API, 'OPTIONS'));
          setTimeout(() => failed!(request(API, 'POST')), 5);
          return { status: () => 200 };
        } }) } as never;
    });
    try {
      const started = Date.now();
      await expect(new YunExpressTracker({ executablePath: '/synthetic/refused-chromium' }).fetch(NUMBER))
        .rejects.toMatchObject({ kind: 'transport', message: 'The browser\'s tracking request to YunExpress failed' });
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(launch).toHaveBeenCalledOnce();
    } finally { launch.mockRestore(); }
  });

  it('waits on when the page takes its request back to send it anew', async () => {
    const launch = vi.spyOn(chromium, 'launch').mockImplementation(async () => {
      const heard: Record<string, (value: unknown) => unknown> = {};
      const request = { url: () => API, method: () => 'POST', failure: () => ({ errorText: 'net::ERR_ABORTED' }), postDataJSON: () => ({ NumberList: [NUMBER] }) };
      return { close: async () => {}, newPage: async () => ({ on: (event: string, listener: (value: unknown) => unknown) => { heard[event] = listener; },
        goto: async () => {
          heard.requestfailed!(request);
          setTimeout(() => void heard.response!({ url: () => API, status: () => 200, headers: () => ({}), request: () => request, body: async () => Buffer.from(JSON.stringify(fixture())) }), 5);
          return { status: () => 200 };
        } }) } as never;
    });
    try {
      await expect(new YunExpressTracker({ executablePath: '/synthetic/page-sends-again' }).fetch(NUMBER)).resolves.toMatchObject({ status: 'in_transit' });
      expect(launch).toHaveBeenCalledOnce();
    } finally { launch.mockRestore(); }
  });

  it('reports the slide check the tracker asks every visitor for, without a second browser, and leaves the page for a while', async () => {
    const reply = { status: 400, body: JSON.stringify({ Code: '1003', Display: '未传验证码' }) };
    let answer = reply;
    const launch = vi.spyOn(chromium, 'launch').mockImplementation(async () => {
      let respond: ((response: unknown) => unknown) | undefined;
      return { close: async () => {}, newPage: async () => ({ on: (event: string, listener: (response: unknown) => unknown) => { if (event === 'response') respond = listener; },
        goto: async () => {
          await respond!({ url: () => API, status: () => answer.status, headers: () => ({}), text: async () => answer.body, body: async () => Buffer.from(answer.body),
            request: () => ({ method: () => 'POST', postDataJSON: () => ({ NumberList: [NUMBER] }) }) });
          return { status: () => 200 };
        } }) } as never;
    });
    const steps = vi.fn();
    const read = () => new YunExpressTracker({ executablePath: '/synthetic/checked-chromium', recorder: { ...NOOP_RECORDER, step: steps } }).fetch(NUMBER);
    const asked = { kind: 'challenge', status: 400, reason: 'verification_required', message: 'YunExpress asks every visitor for a slide check' };
    try {
      for (let index = 0; index < 3; index += 1) await expect(read()).rejects.toMatchObject(asked);
      expect(launch).toHaveBeenCalledTimes(3);
      // The rest: a lookup fails as the check does, without a browser or the firewall's second one.
      await expect(read()).rejects.toMatchObject({ kind: 'challenge' });
      expect(launch).toHaveBeenCalledTimes(3);
      expect(steps.mock.calls.map(([event]) => event.step)).toEqual(Array.from({ length: 4 }, () => 'browser'));
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + PAGE_REST_MS + 1);
      answer = { status: 200, body: captured().capturedResponses[0]!.body! };
      await expect(read()).resolves.toMatchObject({ current_stage: 'customs' });
      await expect(read()).resolves.toMatchObject({ current_stage: 'customs' });
      expect(launch).toHaveBeenCalledTimes(5);
    } finally { vi.restoreAllMocks(); }
  });

  it("tells the slide check from another HTTP 400 in the browser service's capture, and reads neither again", async () => {
    const refused = (body: string | null, base64Encoded = false) => ({ ...captured(), tier: 3,
      capturedResponses: [{ ...captured().capturedResponses[0]!, status: 400, body, base64Encoded }] });
    const check = JSON.stringify({ Code: '1004', Display: '验证码校验失败' });
    for (const page of [refused(check), refused(Buffer.from(check).toString('base64'), true)]) {
      expect(() => parseCaptured(page, NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge', reason: 'verification_required' }));
    }
    for (const body of [null, '', '<html></html>', JSON.stringify({ Code: '1002' }), 'null']) {
      expect(() => parseCaptured(refused(body), NUMBER)).toThrow(expect.objectContaining({ name: 'UpstreamHttpError', status: 400 }));
    }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(refused(check))));
    const tracker = new YunExpressTracker({ trawl: new TrawlClient('http://127.0.0.1:8192', fetcher) });
    await expect(tracker.fetch(NUMBER, { budgetMs: 30_000 })).rejects.toMatchObject({ kind: 'challenge', status: 400 });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('requests Trawl capture with a fresh page and bounded cancellation-aware timeout', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(captured())));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const instance = adapter({ trawl: new TrawlClient('http://127.0.0.1:8191', fetcher), browserExecutablePath: null, fetcher, env: {}, recorder });
    await expect(instance.track({ number: NUMBER }, { budgetMs: 10_000.5 })).resolves.toMatchObject({ current_stage: 'customs' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('http://127.0.0.1:8191/scrape');
    expect(JSON.parse(String(init?.body))).toMatchObject({ url: `https://www.yuntrack.com/parcelTracking?id=${NUMBER}`, skipHttp: true,
      maxTier: 3, captureResponses: [API], settleTimeout: 5_000 });
    expect(Number.isInteger(JSON.parse(String(init?.body)).maxTimeout)).toBe(true);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ step: 'trawl', outcome: 'ok' }));
  });

  it('reads again once when the firewall refuses a fresh tier 3 page, so tier 2 replays its session', async () => {
    const refused = { ...captured(), tier: 3, capturedResponses: [{ ...captured().capturedResponses[0]!, status: 405, body: null }] };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify(refused)))
      .mockResolvedValueOnce(new Response(JSON.stringify(captured())));
    const tracker = new YunExpressTracker({ trawl: new TrawlClient('http://127.0.0.1:8191', fetcher) });
    await expect(tracker.fetch(NUMBER, { budgetMs: 30_000 })).resolves.toMatchObject({ current_stage: 'customs' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]?.body)).maxTimeout).toBeLessThanOrEqual(25_000);
  });

  it('keeps a refusal from tier 2, or one that leaves too little time, without another read', async () => {
    const refusal = (tier: number) => ({ ...captured(), tier, capturedResponses: [{ ...captured().capturedResponses[0]!, status: 405, body: null }] });
    for (const [tier, budgetMs] of [[2, 30_000], [3, 7_000]] as const) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(refusal(tier))));
      const tracker = new YunExpressTracker({ trawl: new TrawlClient('http://127.0.0.1:8191', fetcher) });
      await expect(tracker.fetch(NUMBER, { budgetMs })).rejects.toMatchObject({ kind: 'challenge', status: 405 });
      expect(fetcher).toHaveBeenCalledOnce();
    }
  });

  it('does not fabricate a direct result when browser runtime is unavailable', async () => {
    await expect(new YunExpressTracker().fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
  });

  it("asks for the YT waybill an ETdropship label relabels", () => {
    expect(normalizeYunExpressNumber('et 1000 0000 0000 0017')).toBe('YT1000000000000017');
    expect(yunExpressTrackingUrl('ET1000000000000017')).toBe('https://www.yuntrack.com/parcelTracking?id=YT1000000000000017');
    expect(() => normalizeYunExpressNumber('ET100000000000017')).toThrow(InvalidInputError);
  });

  it('rejects unsupported input and pre-abort before contacting Trawl', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const tracker = new YunExpressTracker({ trawl: new TrawlClient('http://127.0.0.1:8191', fetcher) });
    await expect(tracker.fetch('bad&number')).rejects.toThrow(InvalidInputError);
    await expect(tracker.fetch('JM000000000000001')).rejects.toThrow(InvalidInputError);
    await expect(tracker.fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
