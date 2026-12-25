import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { parseHualeiTrack } from '../gzyl/hualei.js';
import { adapter, SxwTracker } from './adapter.js';
import carrier from './carrier.json' with { type: 'json' };
import { SXW, SXW_ORIGIN } from './parser.js';
import { statusMap, sxwEnglish } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = 'SXW999999999980';
const UNKNOWN = 'SXW999999999981';
const GOFO_NUMBER = 'GFUS99999999999980';
const ARAMEX_NZ_NUMBER = 'MX9999999980';
const READ_AT = Date.parse('2026-11-14T00:00:00Z');
const own = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const shared = (name: string) => readFileSync(new URL(`../gzyl/fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

it.each(['Inward MC - Automation Acceptance', 'Outward Mail Centre Automation Acceptance'])('maps the mail centre automation scan %s as onward transit', (wording) => {
  const payload = JSON.parse(own('track.json'));
  const shipment = payload[0].data[0];
  shipment.trackDetails[0].track_content = wording;
  expect(parseHualeiTrack(payload, NUMBER, SXW, READ_AT)?.events?.find((event) => event.description === wording))
    .toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
});

it('reads the declaration under way at customs as customs, in the English the platform gives it', () => {
  const payload = JSON.parse(own('track.json'));
  payload[0].data[0].trackDetails[0].track_content = '申报中';
  expect(parseHualeiTrack(payload, NUMBER, SXW, READ_AT)?.events?.find((event) => event.description === 'Customs declaration in progress'))
    .toMatchObject({ stage: 'customs', stage_source: 'carrier_map' });
});

it('drops "海关", Chinese for customs, as a customs row\'s place: a word, not a place', () => {
  const payload = JSON.parse(own('track.json'));
  Object.assign(payload[0].data[0].trackDetails[0], { track_content: '申报中', track_location: '海关' });
  const event = parseHualeiTrack(payload, NUMBER, SXW, READ_AT)?.events?.find((row) => row.description === 'Customs declaration in progress');
  expect(event).toMatchObject({ stage: 'customs' });
  expect(event?.location).toBeUndefined();
  // The row stored at that word is taken over by the same row without it, and only by that row.
  const policy = sameInstantIdentityPolicy('sxw-express', { supportsScanMatching: true });
  const stored = { stage: 'customs', description: 'Customs declaration in progress', location: '海关', providerCode: '' };
  expect(policy?.matches?.({ ...stored, location: '' }, stored)).toBe(true);
  expect(policy?.matches?.({ ...stored, location: '' }, { ...stored, location: '示例市' })).toBe(false);
  expect(policy?.matches?.({ ...stored, location: '', stage: 'in_transit' }, stored)).toBe(false);
});

it('reads a row worded "." as its place alone, which takes over the row stored with the mark', () => {
  const payload = JSON.parse(own('track.json'));
  const rows = payload[0].data[0].trackDetails;
  Object.assign(rows[0], { track_content: '.', track_location: 'EXAMPLETOWN' });
  const result = parseHualeiTrack(payload, NUMBER, SXW, READ_AT);
  expect(result?.events?.some((row) => row.description === '.')).toBe(false);
  const event = result?.events?.find((row) => row.description === 'EXAMPLETOWN');
  expect(event?.location).toBeUndefined();
  expect(result?.last_status_text).not.toBe('.');
  const policy = sameInstantIdentityPolicy('sxw-express', { supportsScanMatching: true });
  const stored = { stage: event!.stage!, description: '.', location: 'EXAMPLETOWN', providerCode: '' };
  expect(policy?.matches?.({ ...stored, description: 'EXAMPLETOWN', location: '' }, stored)).toBe(true);
  expect(policy?.matches?.({ ...stored, description: 'OTHERTOWN', location: '' }, stored)).toBe(false);
});

it('maps the processing and unloading it copies from DHL in Germany as onward transit', () => {
  for (const wording of ['The shipment has been processed in the parcel center of origin', 'Unloaded from movement / tour vehicle']) {
    expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe('in_transit');
  }
});

it('keeps a parcel in transit when the delivering partner\'s warehouse takes it in', () => {
  for (const wording of ['Arrived At Warehouse', 'Arrived at warehouse']) {
    expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe('in_transit');
  }
});

it("reads the last mile's pickup from the line after the import release as transit, and its sorting centre and depot", () => {
  for (const description of ['The parcel has been successfully picked up and is being prepared for transportation. Customer service',
    'The parcel is dispatched from the transit center to the next destination',
    'The parcel arrives at the distribution center and is prepared for transport to the next destination.',
    'Arrived at the sorting center', 'Departed from the sorting center', 'Arrived at the local depot', 'Processing at transit facility',
    'Departed Origin Hub', 'Arrived at Destination Hub', 'Received by the delivery company - (A-SCAN)']) {
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
  }
});

it("reads J&T Express Australia's round with its customer service line as out for delivery, and a British route before the round as transit", () => {
  for (const description of ['Your parcel is out for delivery. If you have any questions, please call customer service:, Thank you for your patience.',
    'Your parcel is out for delivery. If you have any questions, please call customer service: 0000 000 000, Thank you for your patience.']) {
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
  }
  expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: 'Scheduled for delivery' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
});

it("reads USPS's round with the window it is expected in, and its delivery at the front door", () => {
  for (const [description, stage] of [['Out for Delivery, Expected Delivery Between 10:00am and 2:00pm', 'out_for_delivery'],
    ['Out for Delivery, Expected Delivery by 9:00pm', 'out_for_delivery'], ['Delivered, Front Door/Porch', 'delivered']] as const) {
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
  }
});

it("reads J&T Express Australia's delivery with its customer service line as delivered, with its number or without", () => {
  for (const description of ['Your parcel has been delivered.If you have any questions,please call customer service:. We look forward to serving you again.',
    'Your parcel has been delivered.If you have any questions,please call customer service:0000 000 000. We look forward to serving you again.']) {
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'delivered' });
  }
});

it("reads New Zealand Post's depot and PostNord's transport as transit, and New Zealand Post's courier with the parcel as out for delivery", () => {
  for (const [description, stage] of [['Your parcel has been processed', 'in_transit'], ['The shipment item is under transportation.', 'in_transit'],
    ['Your item is with our courier for delivery. It should be with you today', 'out_for_delivery']] as const) {
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
  }
});

it("reads Early Bird's hand-over and its terminal, whatever terminal it names, as transit", () => {
  for (const description of ['Early Bird has received your package.', 'Your package has arrived at the terminal in Early Bird Example.',
    'Your package has arrived at the terminal in Early Bird Sampl?.']) {
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
  }
  expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: 'Your package has arrived at the terminal' })).toEqual({ kind: 'unknown' });
});

it("reads Packeta's branch and Bring's shop that have the parcel as ready to collect, and a terminal or depot as transit or unread", () => {
  for (const description of ['Packet has arrived at the final destination.', 'The parcel has arrived at Example Shop, Sample Street.',
    'The parcel has arrived at Pakkeboks Example.']) {
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'ready_for_pickup' });
  }
  for (const description of ['The parcel has arrived at the pickup terminal.', 'The parcel has arrived at Example Terminal.', 'The parcel has arrived at Example Sorting Center.']) {
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description }), description).toEqual({ kind: 'unknown' });
  }
});

it("reads Hermes's note that the parcel is on its way to it as transit, and keeps Australia Post's data row registered", () => {
  expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null,
    description: 'Die Sendung wird an Hermes weitergeleitet. Weitere Informationen folgen, sobald uns die Sendung erreicht hat.' }))
    .toEqual({ kind: 'mapped', stage: 'in_transit' });
  expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: 'shipping information received by australia post' }))
    .toEqual({ kind: 'mapped', stage: 'registered' });
});

it("leaves Australia Post's record of a customer's enquiry unstaged, on purpose", () => {
  expect(statusMap.stage(null, normalizeStatusWording('Customer enquiry lodged'))).toBeUndefined();
  expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: 'Customer enquiry lodged' })).toMatchObject({ kind: 'intentional_gap' });
});

it("leaves the delivering carrier's record of the sender's goods issue unstaged, so the parcel keeps its stage", () => {
  expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: 'Sender goods issue' })).toMatchObject({ kind: 'intentional_gap' });
  const payload = JSON.parse(own('track.json'));
  const before = parseHualeiTrack(payload, NUMBER, SXW, READ_AT);
  const rows = payload[0].data[0].trackDetails;
  rows.unshift({ ...rows[0], track_id: '2000099', track_content: 'Sender goods issue', track_date: '2026-11-12 23:00:00', track_createdate: '2026-11-13 05:00:00' });
  const after = parseHualeiTrack(payload, NUMBER, SXW, READ_AT);
  expect(after?.events?.[0]).toMatchObject({ description: 'Sender goods issue' });
  expect(after?.events?.[0]?.stage).toBeUndefined();
  expect(after?.current_stage).toBe(before?.current_stage);
});

it("reads InPost's driver's round with the hours it is due between as out for delivery, which the recipient's safe place keeps", () => {
  const payload = JSON.parse(own('track.json'));
  const rows = payload[0].data[0].trackDetails;
  const depot = { ...rows[0], track_location: 'EXAMPLE SERVICE CENTRE' };
  rows.unshift(
    { ...depot, track_id: '2000097', track_content: "We've updated your preferred safe place", track_date: '2026-11-13 10:40:00', track_createdate: '2026-11-13 10:45:00' },
    { ...depot, track_id: '2000098', track_content: 'Your parcel is with one of our drivers for delivery (due between 13:00 - 15:00)',
      track_date: '2026-11-13 09:30:00', track_createdate: '2026-11-13 09:35:00' },
  );
  const result = parseHualeiTrack(payload, NUMBER, SXW, READ_AT);
  expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
  expect(result?.events?.slice(0, 2).map((event) => [event.description, event.stage, event.stage_source])).toEqual([
    ["We've updated your preferred safe place", undefined, undefined],
    ['Your parcel is with one of our drivers for delivery (due between 13:00 - 15:00)', 'out_for_delivery', 'carrier_map']]);
  for (const description of ['Your parcel is with one of our drivers for delivery (due between 9:00 - 11:00)',
    'Your parcel is with one of our drivers for delivery (due between 13:00-15:00)']) {
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
  }
  expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: 'Your parcel is with one of our drivers for delivery (due soon)' }))
    .toEqual({ kind: 'unknown' });
  expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: "We've updated your preferred safe place" }))
    .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage/) });
});

it('reads the last-mile carrier\'s locker token as the parcel waiting for collection, not delivered', () => {
  expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: 'DELIVERED_TO_LOCKER' }))
    .toEqual({ kind: 'mapped', stage: 'ready_for_pickup' });
});

it('maps the rows it copies from J&T Express Mexico, whatever their towns, sites, courier and phone', () => {
  for (const [wording, stage] of [
    ['【Villa Dos】【CLC-Norte.pdv】?Recolección exitosa!. El mensajero de J&T asignado OTRO.pcp recolectó tu envío. Para mayor información, comunícate al: 5500000000', 'in_transit'],
    ['【Villa Dos】Tu envío ha salido de【CLC-Norte.pdv】con destino a【MEXICO.sc】', 'in_transit'],
    ['【Villa Uno】Tu envío ha llegado a【MEXICO.sc】', 'in_transit'],
    ['【Villa Uno】【SITE-Sur.pdv】El mensajero de J&T Express OTRO1-DPA.pcp está en camino a tu domicilio. Si requieres mayor información, contáctanos al 5500000000', 'out_for_delivery'],
    ['【Villa Tres】¡Envío entregado! La persona que recibió el envío【】. Si requieres mayor información, contáctanos al 5500000000', 'delivered'],
  ] as const) {
    expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
  }
});

it('reads a parcel that waits at PostNord\'s shop or DPD Poland\'s pickup station as ready to collect', () => {
  for (const [wording, stage] of [
    ['The parcel has arrived at Example Store Samplevej.', 'ready_for_pickup'],
    ['The parcel has arrived at the terminal.', undefined],
    ['The parcel has arrived at Example Terminal.', undefined],
    ['The parcel has arrived at our depot in Example.', undefined],
    ['The Parcel has been placed in the DPD Pickup Station, Pickup Point: Automat DPD Pickup, EXAMPLE', 'ready_for_pickup'],
    ['Parcel dispatched to be collected by pickup point', 'in_transit'],
    ['Parcel readdressed according to instructions, new parcel number: 00000000000000', 'in_transit'],
  ] as const) {
    expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
  }
});

it('stages iMile\'s rows as iMile\'s own map does, whatever the centre', () => {
  for (const [wording, stage] of [
    ['【Example regional】Dispatch task assigned to DA.', 'in_transit'],
    ['【Example DC Center】Parcel shipped to【Example regional】.', 'in_transit'],
    ['【Example regional】Delivered, Receiver Type:【Neighbors】.', 'delivered'],
    ['【EX Z】Delivered, Receiver Type:【】.', 'delivered'],
    // No entry of this map: iMile's own gives the stage.
    ['【Example regional】Back to DS.', 'failed_attempt'],
  ] as const) {
    expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
  }
});

it('maps the rows it copies from Speedaf, whatever its warehouses, sites, courier and phone', () => {
  for (const [wording, stage] of [
    ['[Sample warehouse] [InternationalLogistics] [InternationalLo] processing, order has been inbounded', 'in_transit'],
    ['[Sample warehouse] [Sample warehouse] processing assembling operation', 'in_transit'],
    ['[Sample warehouse] processing, order has been outbounded', 'in_transit'],
    ['Received in 【SAMPLE INT】，Pick-Up Courier is【Sample Picker】', 'in_transit'],
    ['Loaded at 【SAMPLE DC】; Departed for 【Sample Site】', 'in_transit'],
    ['【Sample Courier】in 【Sample Site】scanned for delivery; The delivery courier is 【Sample Courier】【0000000000】.', 'out_for_delivery'],
    ["Issue Parcel Reason【Recipient'S Phone Cannot Be Reached】", 'failed_attempt'],
  ] as const) {
    expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
  }
  expect(statusMap.stage(null, normalizeStatusWording('Issue Parcel Reason【Sample reason】'))).toBeUndefined();
});

describe('SXW Express numbers', () => {
  it('takes the universal providers’ names for the forwarder', () => {
    for (const name of ['SXW', 'SXW Wuliu', 'SXW Express', '胜兴旺', '深圳胜兴旺供应链管理有限公司']) {
      expect(carrierIdFromName(name), name).toBe('sxw-express');
    }
  });

  it('claims its own SXW waybills whole, and nothing shorter or longer', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'sxw-express', confidence: 'high', candidates: ['sxw-express'] });
    for (const number of ['SXW99999999998', 'SXW9999999999800', 'SXV999999999980']) {
      expect(detectCarrierMatch(number).candidates, number).not.toContain('sxw-express');
    }
  });
});

describe('SXW Express tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number and names GOFO’s number for the last leg', async () => {
    vi.useFakeTimers({ now: READ_AT, toFake: ['Date'] });
    try {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(own('track.json')));
      const result = await new SxwTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER.toLowerCase());
      expect(String(fetcher.mock.calls[0]![0])).toBe(`${SXW_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
      expect(result).toMatchObject({
        current_stage: 'in_transit', current_stage_source: 'carrier_map', destination_country: 'US',
        delivery_carrier: 'gofo', delivery_tracking_number: GOFO_NUMBER,
      });
      expect(result.events).toHaveLength(10);
      expect(result.events?.every((event) => event.stage)).toBe(true);
      expect(result.events?.at(-1)).toMatchObject({ stage: 'registered' });
      expect(JSON.stringify(result)).not.toContain('REF-0000-0001');
    } finally {
      vi.useRealTimers();
    }
  });

  it('names GOFO for its own number under a channel that names GOFO or no other carrier, whatever the destination', () => {
    // A synthetic record: SXW's number as the tracking number, GOFO's as the channel's transfer number.
    const record = (fields: Record<string, string>) => {
      const payload = JSON.parse(own('track.json'));
      Object.assign(payload[0].data[0], { trackingNumber: NUMBER, business_channeltransfercode: GOFO_NUMBER, ...fields });
      return parseHualeiTrack(payload, NUMBER, SXW, READ_AT)!;
    };
    for (const channel of ['', 'GOFO', 'GOFO Express', 'GOFO美国专线', '美国专线', 'US Line', 'SXW-US']) {
      expect(record({ channel_name: channel }), channel).toMatchObject({ delivery_carrier: 'gofo', delivery_tracking_number: GOFO_NUMBER });
    }
    expect(record({ consigneeCountry: 'DE' })).toMatchObject({ delivery_carrier: 'gofo', delivery_tracking_number: GOFO_NUMBER });
    // A channel naming another carrier, by the platform's table or a catalog name in its words, leaves the hand-off open.
    for (const channel of ['UPS', 'UPS红单', 'USPS Ground', 'Swiss Post', '瑞士邮政', 'China Post US Line']) {
      expect(record({ channel_name: channel }).delivery_carrier, channel).toBeUndefined();
    }
    // A number of another shape is no GOFO hand-off under any channel.
    expect(record({ channel_name: 'GOFO', business_channeltransfercode: '9400000000000000000000' }).delivery_carrier).toBeUndefined();
  });

  it('passes Aramex New Zealand’s number on once a row places the parcel abroad, Aramex knowing it only from customs on', () => {
    // A synthetic record shaped like a parcel to New Zealand: Aramex New Zealand's number as the tracking number.
    const payload = JSON.parse(own('track.json'));
    Object.assign(payload[0].data[0], { trackingNumber: ARAMEX_NZ_NUMBER, consigneeCountry: 'NZ' });
    expect(detectCarrierMatch(ARAMEX_NZ_NUMBER)).toMatchObject({ carrier: 'aramex-nz', confidence: 'high' });
    // Aramex stays the label's carrier, and SXW is asked while Aramex has nothing.
    expect(detectCarrierMatch(ARAMEX_NZ_NUMBER)).toMatchObject({ candidates: ['aramex-nz'], origins: ['sxw-express'] });
    for (const number of ['MX999999980', 'MX99999999980', 'MQ9999999980']) expect(detectCarrierMatch(number).origins, number).toBeUndefined();
    const onWay = parseHualeiTrack(payload, NUMBER, SXW, READ_AT)!;
    expect(onWay.events?.length).toBeGreaterThan(0);
    expect(onWay).not.toHaveProperty('delivery_tracking_number');
    expect(onWay).not.toHaveProperty('delivery_carrier');
    // The line's order row, placed by the destination's code alone, is not the parcel abroad.
    const ordered = structuredClone(payload);
    ordered[0].data[0].trackDetails.unshift({ ...ordered[0].data[0].trackDetails[0], track_date: '2026-11-13 09:00:00',
      track_createdate: '2026-11-13 09:00:00', track_content: 'Shipment order created', track_location: 'NZ' });
    expect(parseHualeiTrack(ordered, NUMBER, SXW, READ_AT)).not.toHaveProperty('delivery_tracking_number');
    for (const location of ['Auckland', 'NZ', 'CHRISTCHURCH, CANTERBURY, NZ']) {
      const landed = structuredClone(payload);
      landed[0].data[0].trackDetails.unshift({ ...landed[0].data[0].trackDetails[0], track_date: '2026-11-13 09:00:00',
        track_createdate: '2026-11-13 09:05:00', track_content: 'Cleared by customs', track_location: location });
      expect(parseHualeiTrack(landed, NUMBER, SXW, READ_AT), location).toMatchObject({ delivery_tracking_number: ARAMEX_NZ_NUMBER });
    }
  });

  it('lists a site’s receipt before what it did with the parcel at the same second, whatever order the reply has them in', () => {
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, content: string, kind = '') =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: date, track_content: content, track_location: 'Shenzhen', track_kind: kind });
    const rows = [
      row('2026-11-12 02:07:00', 'Parcel received at Shenzhen Sorting Centre.'), row('2026-11-12 02:07:00', 'Parcel processed at Shenzhen Sorting Centre.'),
      row('2026-11-11 14:58:00', 'Arrived at the receiving point', 'ARRIVAL'), row('2026-11-11 14:58:00', 'Goods leave the operation center', 'SHIPMENT'),
    ];
    const listed = (trackDetails: unknown[]) => {
      Object.assign(payload[0].data[0], { trackDetails });
      return parseHualeiTrack(payload, NUMBER, SXW, READ_AT)!.events!.map((event) => event.description);
    };
    const inOrder = ['Parcel processed at Shenzhen Sorting Centre.', 'Parcel received at Shenzhen Sorting Centre.',
      'Goods leave the operation center', 'Arrived at the receiving point'];
    expect(listed(rows)).toEqual(inOrder);
    expect(listed([rows[1], rows[0], rows[3], rows[2]])).toEqual(inOrder);
    // With another row at the second, the reply's order stands.
    expect(listed([rows[2], row('2026-11-11 14:58:00', 'Shipment is in transit to next facility'), rows[3]]))
      .toEqual(['Arrived at the receiving point', 'Shipment is in transit to next facility', 'Goods leave the operation center']);
  });

  it('keeps the wall clock of the rows from the destination, from the first one placed abroad', () => {
    // A synthetic record shaped like a parcel to the UK: SXW copies the partner's rows and Royal Mail's acceptance on UK time.
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, written: string, content: string, location: string) =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: written, track_content: content, track_location: location });
    Object.assign(payload[0].data[0], { consigneeCountry: 'GB', trackDetails: [
      row('2026-11-18 04:05:22', '2026-11-18 13:32:27', 'Royal Mail Acceptance', 'EXAMPLE MC'),
      row('2026-11-17 11:10:10', '2026-11-17 19:44:33', 'Departed from facility', 'EXAMPLETOWN, EXAMPLE, GB'),
      row('2026-11-16 20:25:00', '2026-11-17 06:50:37', 'International flight has arrived', 'GB'),
      row('2026-11-16 13:51:00', '2026-11-16 15:17:12', 'International flight has departed', ''),
      row('2026-11-15 16:02:44', '2026-11-15 17:48:42', 'Arrived at the origin international hub', 'EXAMPLECITY, CN'),
    ] });
    const result = parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-11-18T12:00:00Z'))!;
    expect(result.events?.map((event) => [event.time, event.local_time])).toEqual([
      [undefined, '2026-11-18T04:05:22'], [undefined, '2026-11-17T11:10:10'], [undefined, '2026-11-16T20:25:00'],
      ['2026-11-16T13:51:00+08:00', undefined], ['2026-11-15T16:02:44+08:00', undefined],
    ]);
    // Places then date them on the UK's clock, the acceptance by the leg it is on.
    expect(dateLocalClocks('sxw-express', result).events?.slice(0, 3).map((event) => event.time)).toEqual([
      '2026-11-18T04:05:22+00:00', '2026-11-17T11:10:10+00:00', '2026-11-16T20:25:00+00:00',
    ]);
  });

  it("keeps Beijing's clock after the line's order row placed by the destination's code alone", () => {
    // A synthetic record shaped like a parcel to Spain: SXW writes the delivery carrier's rows on Beijing's clock.
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, written: string, content: string, location: string) =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: written, track_content: content, track_location: location });
    Object.assign(payload[0].data[0], { consigneeCountry: 'ES', trackDetails: [
      row('2026-12-10 19:49:28', '2026-12-10 19:50:00', 'Your shipment has arrived at sorting center', 'Madrid'),
      row('2026-12-05 16:08:00', '2026-12-05 16:30:00', 'Parcel arrives at Airport, Parcel Arrival', ''),
      row('2026-11-29 05:06:38', '2026-11-29 05:10:00', 'Parcel received at Shenzhen Sorting Centre.', 'Shenzhen'),
      row('2026-11-28 23:20:28', '2026-11-28 23:20:28', 'Shipment order created', 'ES'),
      row('2026-11-28 23:20:26', '2026-11-28 23:20:26', 'Parcel Data Received', ''),
    ] });
    const result = parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-12-11T00:00:00Z'))!;
    expect(result.events?.map((event) => [event.time, event.local_time])).toEqual([
      ['2026-12-10T19:49:28+08:00', undefined], ['2026-12-05T16:08:00+08:00', undefined], ['2026-11-29T05:06:38+08:00', undefined],
      ['2026-11-28T23:20:28+08:00', undefined], ['2026-11-28T23:20:26+08:00', undefined],
    ]);
    // A scan placed by the code alone is the parcel abroad: the rows from it keep their wall clock.
    payload[0].data[0].trackDetails[1].track_location = 'ES';
    expect(parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-12-11T00:00:00Z'))!.events?.slice(0, 2).map((event) => event.local_time))
      .toEqual(['2026-12-10T19:49:28', '2026-12-05T16:08:00']);
  });

  it('keeps the wall clock of Australia Post\'s suburb-and-state rows and of a landing named by its airport', () => {
    // A synthetic record shaped like a parcel to Australia: no place there ends in a country code.
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, written: string, content: string, location: string) =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: written, track_content: content, track_location: location });
    Object.assign(payload[0].data[0], { consigneeCountry: 'AU', trackDetails: [
      // Written at 14:20 on Beijing's clock: 14:40 there would be a row written before it happened.
      row('2026-11-20 14:40:00', '2026-11-20 14:20:00', 'NOA-Notification of arrival from GHA', 'MEL'),
      row('2026-11-20 10:30:00', '2026-11-20 12:10:00', 'International flight has arrived', 'MEL'),
      row('2026-11-18 21:15:00', '2026-11-20 12:10:00', 'Shipping information approved by Australia Post', 'DANDENONG SOUTH VIC'),
      row('2026-11-18 20:40:00', '2026-11-19 11:10:00', 'International flight has departed', 'China'),
      row('2026-11-17 05:40:00', '2026-11-17 06:30:00', 'Arrived at the origin international hub', 'PVG'),
    ] });
    const result = parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-11-20T12:00:00Z'))!;
    expect(result.events?.map((event) => [event.time, event.local_time])).toEqual([
      // Australia Post's row came two and a half hours before the flight left China, whatever its digits.
      [undefined, '2026-11-20T14:40:00'], [undefined, '2026-11-20T10:30:00'], ['2026-11-18T20:40:00+08:00', undefined],
      ['2026-11-18T21:15:00+11:00', '2026-11-18T21:15:00'], ['2026-11-17T05:40:00+08:00', undefined],
    ]);
    // Places date the landing on Melbourne's clock; Australia Post's row is on the east coast's.
    expect(result.events?.[3]).toMatchObject({ time_zone: 'Australia/Sydney', time_zone_basis: 'destination', stage: 'registered' });
    expect(dateLocalClocks('sxw-express', result).events?.slice(0, 4).map((event) => event.time))
      .toEqual(['2026-11-20T14:40:00+11:00', '2026-11-20T10:30:00+11:00', '2026-11-18T20:40:00+08:00', '2026-11-18T21:15:00+11:00']);

    // To Brisbane: Australia Post's own row is at 20:15 there, which SXW copies at 21:15 on the east
    // coast's summer clock; the landing keeps Brisbane's clock.
    payload[0].data[0].trackDetails[0].track_location = 'BNE';
    payload[0].data[0].trackDetails[1].track_location = 'BNE';
    payload[0].data[0].trackDetails[2].track_location = 'UNDERWOOD QLD';
    const brisbane = dateLocalClocks('sxw-express', parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-11-20T12:00:00Z'))!);
    expect(brisbane.events?.slice(0, 4).map((event) => [event.time, event.time_zone])).toEqual([
      ['2026-11-20T14:40:00+10:00', 'Australia/Brisbane'], ['2026-11-20T10:30:00+10:00', 'Australia/Brisbane'],
      ['2026-11-18T20:40:00+08:00', undefined], ['2026-11-18T21:15:00+11:00', 'Australia/Sydney'],
    ]);
    // A suburb and state the gazetteer does not place in Australia is no row abroad.
    payload[0].data[0].trackDetails[2].track_location = 'EXAMPLE NOWHERE VIC';
    payload[0].data[0].trackDetails.splice(0, 2);
    expect(parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-11-20T12:00:00Z'))!.events?.[0]?.time).toBe('2026-11-18T21:15:00+08:00');
  });

  it("keeps J&T Express Australia's rows on Beijing's clock, as SXW writes them", () => {
    // A synthetic record shaped like a parcel J&T Australia delivers: its scan at 02:15:20 UTC comes at 10:15:20, Beijing's clock.
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, written: string, content: string, location: string) =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: written, track_content: content, track_location: location });
    Object.assign(payload[0].data[0], { consigneeCountry: 'AU', trackDetails: [
      row('2026-11-04 15:20:10', '2026-11-04 19:00:00',
        'Your parcel is out for delivery. If you have any questions, please call customer service:000000, Thank you for your patience.', ''),
      row('2026-11-04 11:05:30', '2026-11-04 14:00:00', 'The parcel is dispatched from the transit center to the next destination', ''),
      row('2026-11-04 10:15:20', '2026-11-04 14:00:00', 'The parcel has been successfully picked up and is being prepared for transportation. Customer service:000000', ''),
      row('2026-11-02 09:40:00', '2026-11-02 12:00:00', 'Released From Import Customs', 'SYD'),
      row('2026-11-01 01:00:00', '2026-11-01 08:00:00', 'Item Flight departure', 'China'),
    ] });
    const result = parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-11-05T00:00:00Z'))!;
    expect(result.events?.map((event) => [event.time, event.local_time])).toEqual([
      ['2026-11-04T15:20:10+08:00', undefined], ['2026-11-04T11:05:30+08:00', undefined], ['2026-11-04T10:15:20+08:00', undefined],
      [undefined, '2026-11-02T09:40:00'], ['2026-11-01T01:00:00+08:00', undefined],
    ]);
    // The round's sentence alone, which other carriers write too, is no sign of J&T Australia: it keeps its wall clock.
    payload[0].data[0].trackDetails.splice(1, 2);
    expect(parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-11-05T00:00:00Z'))!.events?.[0]?.local_time).toBe('2026-11-04T15:20:10');
  });

  it("keeps DPD Poland's rows on Beijing's clock, as SXW writes them", () => {
    // A synthetic record shaped like a parcel to Poland: DPD Poland's scan at 13:33:46 UTC comes at 21:33:46, Beijing's clock.
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, written: string, content: string, location: string) =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: written, track_content: content, track_location: location });
    Object.assign(payload[0].data[0], { consigneeCountry: 'PL', trackDetails: [
      row('2026-12-18 14:11:07', '2026-12-18 14:40:00', 'Parcel dispatched to be delivered', 'WAW'),
      row('2026-12-18 11:40:44', '2026-12-18 12:10:00', 'Parcel received by DPD depot', 'WAW'),
      row('2026-12-17 21:57:34', '2026-12-17 22:00:00', 'Parcel collected by courier', ''),
      row('2026-12-17 21:33:46', '2026-12-17 22:00:00', 'Parcel received by DPD depot', 'KRK'),
      row('2026-12-11 03:53:00', '2026-12-11 04:10:00', 'Parcel arrives at Airport, Parcel Arrival', ''),
      row('2026-12-02 21:55:52', '2026-12-02 21:55:52', 'Registered parcel data, parcel not dispatched yet', ''),
    ] });
    const result = parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-12-19T00:00:00Z'))!;
    expect(result.events?.map((event) => [event.time, event.local_time, event.stage])).toEqual([
      ['2026-12-18T14:11:07+08:00', undefined, 'out_for_delivery'], ['2026-12-18T11:40:44+08:00', undefined, 'in_transit'],
      ['2026-12-17T21:57:34+08:00', undefined, 'in_transit'], ['2026-12-17T21:33:46+08:00', undefined, 'in_transit'],
      ['2026-12-11T03:53:00+08:00', undefined, 'in_transit'], ['2026-12-02T21:55:52+08:00', undefined, 'registered'],
    ]);
    // Without DPD Poland's own words, a round's sentence another carrier could write keeps its wall clock.
    payload[0].data[0].trackDetails.splice(1, 5, row('2026-12-18 09:00:00', '2026-12-18 09:10:00', 'Arrived at the sorting center', 'WAW'));
    expect(parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-12-19T00:00:00Z'))!.events?.[0]?.local_time).toBe('2026-12-18T14:11:07');
  });

  it("keeps Hermes Germany's rows on Beijing's clock, by its sites", () => {
    // A synthetic record shaped like a parcel to Germany: Hermes delivers it at 13:44 UTC, and SXW's copy reads 21:44.
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, written: string, content: string, location: string) =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: written, track_content: content, track_location: location });
    Object.assign(payload[0].data[0], { consigneeCountry: 'DE', trackDetails: [
      row('2026-12-10 21:48:54', '2026-12-11 01:13:48', 'Shipment delivered: with signature', 'ZSB, Sampleburg, DE'),
      row('2026-12-10 10:30:55', '2026-12-10 17:13:16', 'Processed at hub', 'LC, Example am See, DE'),
      row('2026-12-07 12:56:00', '2026-12-07 14:19:19', 'Parcel arrives at Airport, Parcel Arrival', ''),
    ] });
    expect(parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-12-19T00:00:00Z'))!.events?.map((event) => [event.time, event.local_time])).toEqual([
      ['2026-12-10T21:48:54+08:00', undefined], ['2026-12-10T10:30:55+08:00', undefined], ['2026-12-07T12:56:00+08:00', undefined],
    ]);
  });

  it("dates GOFO's rows on GOFO's clock, which SXW takes for Eastern time", () => {
    // A synthetic record shaped like a parcel GOFO delivers: SXW's copy of each GOFO scan is three hours before GOFO's own.
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, written: string, content: string, location: string) =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: written, track_content: content, track_location: location });
    Object.assign(payload[0].data[0], { trackDetails: [
      row('2026-11-21 09:40:00', '2026-11-21 23:00:00', 'Loaded on Vehicle', 'Charlotte'),
      row('2026-11-20 22:10:00', '2026-11-21 08:00:00', 'Arrived at GOFO Regional Hub', 'Charlotte'),
      row('2026-11-19 23:20:00', '2026-11-20 11:30:00', 'Departed GOFO Regional Hub', 'Carteret'),
      row('2026-11-19 22:50:00', '2026-11-20 11:30:00', 'Loaded on Vehicle', ''),
      row('2026-11-19 21:30:00', '2026-11-20 11:30:00', 'Arrived at GOFO Regional Hub', 'Carteret'),
      row('2026-11-18 07:30:00', '2026-11-18 10:40:00', 'Parcel arrives at Airport, Parcel Arrival', ''),
    ] });
    const result = parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-11-22T00:00:00Z'))!;
    // 21:30 in Beijing is 08:30 in New York, GOFO's 08:30 in Los Angeles: 11:30 at Carteret. A row with no place stays on Pacific time.
    expect(result.events?.map((event) => [event.time, event.time_zone])).toEqual([
      ['2026-11-20T23:40:00-05:00', 'America/New_York'], ['2026-11-20T12:10:00-05:00', 'America/New_York'],
      ['2026-11-19T13:20:00-05:00', 'America/New_York'], ['2026-11-19T09:50:00-08:00', 'America/Los_Angeles'],
      ['2026-11-19T11:30:00-05:00', 'America/New_York'], ['2026-11-18T07:30:00+08:00', undefined],
    ]);
    expect(result.events?.[4]).toMatchObject({ local_time: '2026-11-19T11:30:00', time_zone_basis: 'carrier' });
  });

  it("dates GOFO Canada's rows at the wall clock SXW copies, Pacific time in British Columbia, and shows them on the station's zone", () => {
    // A synthetic record shaped like a parcel GOFO Canada delivers: SXW writes each scan at its station's wall clock,
    // British Columbia's on Pacific time, an hour behind Vancouver's clock since BC stays on UTC-7.
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, content: string, location: string) =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: '2026-11-28 08:30:00', track_content: content, track_location: location });
    Object.assign(payload[0].data[0], { consigneeCountry: 'CA', trackDetails: [
      row('2026-11-27 14:40:00', 'Delivered, Front Door. For Delivery Issues & Tracking Support, Contact GOFO at +1 000 000-', 'Victoria, British Columbia'),
      row('2026-11-27 09:10:00', 'Out for Delivery', 'Victoria, British Columbia'),
      row('2026-11-27 09:00:00', 'Arrived at GOFO Delivery Station', 'Victoria, British Columbia'),
      row('2026-11-26 21:30:00', 'Loaded on Vehicle', ''),
      row('2026-11-26 18:30:00', 'Arrived at GOFO Regional Hub', 'Mississauga, Ontario'),
      row('2026-11-24 07:30:00', 'Parcel arrives at Airport, Parcel Arrival', ''),
    ] });
    const result = parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-11-29T00:00:00Z'))!;
    // A row with no place takes the zone of the first station placed in Canada.
    expect(result.events?.map((event) => [event.time, event.time_zone, event.stage])).toEqual([
      ['2026-11-27T15:40:00-07:00', 'America/Vancouver', 'delivered'], ['2026-11-27T10:10:00-07:00', 'America/Vancouver', 'out_for_delivery'],
      ['2026-11-27T10:00:00-07:00', 'America/Vancouver', 'in_transit'], ['2026-11-26T21:30:00-05:00', 'America/Toronto', 'in_transit'],
      ['2026-11-26T18:30:00-05:00', 'America/Toronto', 'in_transit'], ['2026-11-24T07:30:00+08:00', undefined, 'in_transit'],
    ]);
    expect(result.events?.[0]).toMatchObject({ local_time: '2026-11-27T15:40:00', time_zone_basis: 'carrier', stage_source: 'carrier_map' });
  });

  it("dates DHL Paket's rows on Germany's clock from DHL's first parcel centre on, where DHL's own scans of the same steps fall", () => {
    // A synthetic record shaped like a parcel to Germany: SXW copies DHL's rows at DHL's wall clock, with no place
    // before them that puts the parcel abroad, so Beijing's clock would date each seven hours before DHL's own scan.
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, content: string, location: string) =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: '2026-11-21 08:00:00', track_content: content, track_location: location });
    Object.assign(payload[0].data[0], { consigneeCountry: 'DE', trackDetails: [
      row('2026-11-20 13:45:45', 'Delivery successful', ''),
      row('2026-11-20 08:51:59', 'The shipment has been loaded onto the delivery vehicle.', 'Example'),
      row('2026-11-20 05:58:35', 'The shipment has been processed in the delivery base.', 'Example'),
      row('2026-11-19 23:04:54', 'The shipment has been processed in the destination parcel center.', 'Example'),
      row('2026-11-19 12:51:00', 'The shipment has been processed in the parcel center of origin.', 'Example'),
      row('2026-11-19 04:00:06', 'Arrived At The Delivery Company', 'Germany'),
      row('2026-11-18 13:37:36', 'Released From Import Customs', 'Example International Airport - Netherlands'),
      row('2026-11-16 08:20:15', 'Item Flight departure', 'China'),
      row('2026-11-16 07:05:40', 'The instruction data for this shipment have been provided by the sender to DHL electronically', ''),
    ] });
    const result = parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-11-21T00:00:00Z'))!;
    expect(result.events?.map((event) => [event.time, event.time_zone])).toEqual([
      ['2026-11-20T13:45:45+01:00', 'Europe/Berlin'], ['2026-11-20T08:51:59+01:00', 'Europe/Berlin'],
      ['2026-11-20T05:58:35+01:00', 'Europe/Berlin'], ['2026-11-19T23:04:54+01:00', 'Europe/Berlin'],
      ['2026-11-19T12:51:00+01:00', 'Europe/Berlin'], ['2026-11-19T04:00:06+08:00', undefined], ['2026-11-18T13:37:36+08:00', undefined],
      // DHL's notice of the sender's data comes before the line's flight, on DHL's clock.
      ['2026-11-16T07:05:40+01:00', 'Europe/Berlin'], ['2026-11-16T08:20:15+08:00', undefined],
    ]);
    expect(result.events?.[0]).toMatchObject({ local_time: '2026-11-20T13:45:45', time_zone_basis: 'carrier', stage: 'delivered' });
  });

  it("keeps DHL Paket's rows on Beijing's clock on the line that passes a Sorting Centre in Shenzhen", () => {
    // A synthetic record shaped like that line's: on Germany's clock its round would start in the evening.
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, content: string, location: string) =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: '2026-11-21 08:00:00', track_content: content, track_location: location });
    Object.assign(payload[0].data[0], { consigneeCountry: 'DE', trackDetails: [
      row('2026-11-20 16:05:00', 'The shipment has been loaded onto the delivery vehicle.', ''),
      row('2026-11-20 03:15:00', 'The shipment has been processed in the parcel center of origin.', ''),
      row('2026-11-10 04:25:00', 'The shipment is in transit to DHL.', ''),
      row('2026-11-09 18:40:00', 'Parcel processed at Shenzhen Sorting Centre.', 'Shenzhen'),
    ] });
    const result = parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-11-21T00:00:00Z'))!;
    expect(result.events?.map((event) => event.time)).toEqual([
      '2026-11-20T16:05:00+08:00', '2026-11-20T03:15:00+08:00', '2026-11-10T04:25:00+08:00', '2026-11-09T18:40:00+08:00',
    ]);
  });

  it("keeps Royal Mail's receipt at a mail centre on Beijing's clock on that line, and its other rows there on the UK's", () => {
    // A synthetic record shaped like that line's: Royal Mail's own receipt is at the second Beijing's clock gives.
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, content: string, location: string) =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: '2026-11-21 08:00:00', track_content: content, track_location: location });
    const read = (first: string) => {
      Object.assign(payload[0].data[0], { consigneeCountry: 'GB', trackDetails: [
        row('2026-11-20 03:12:44', 'Inward MC - Automation Acceptance', 'Sampleford MC'),
        row('2026-11-19 19:21:33', 'SHIPMENT RECEIVED IN DEPOT', 'Exampleton MC'),
        row('2026-11-19 08:05:10', 'Departed from facility', 'EXAMPLETOWN, EXAMPLE, GB'),
        row('2026-11-09 18:40:00', first, 'Shenzhen'),
      ] });
      return dateLocalClocks('sxw-express', parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-11-21T00:00:00Z'))!).events!;
    };
    const events = read('Parcel processed at Shenzhen Sorting Centre.');
    expect(events.map((event) => event.time)).toEqual(['2026-11-20T03:12:44+00:00', '2026-11-19T19:21:33+08:00', '2026-11-19T08:05:10+00:00', '2026-11-09T18:40:00+08:00']);
    // On another line the receipt keeps the UK's wall clock.
    const other = read('Arrived at the receiving point');
    expect(other.map((event) => event.time)).toEqual(['2026-11-20T03:12:44+00:00', '2026-11-19T19:21:33+00:00', '2026-11-19T08:05:10+00:00', '2026-11-09T18:40:00+08:00']);
    // The row stored from it on the UK's clock shows the same wall clock, place and words, and is taken over.
    const [scan, stored] = [events[1]!, other[1]!];
    expect([scan.location, scan.description, scan.stage]).toEqual([stored.location, stored.description, stored.stage]);
    expect(sameInstantIdentityPolicy('sxw-express', { supportsScanMatching: true })).toMatchObject({ matchWallClock: true });
  });

  it("dates Swiss Post's rows without a place on Switzerland's clock, its notice of the posting before the line's flight", () => {
    // A synthetic record shaped like a parcel to Switzerland: SXW copies the rows at the wall clock Swiss Post gives them.
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, content: string, location: string) =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: '2026-12-16 08:00:00', track_content: content, track_location: location });
    Object.assign(payload[0].data[0], { consigneeCountry: 'CH', trackDetails: [
      row('2026-12-15 16:40:00', 'Sorting - forwarding', ''),
      row('2026-12-15 15:12:00', 'Completion of customs clearance process', ''),
      row('2026-12-15 11:05:00', 'Arrival in destination country', ''),
      row('2026-12-14 23:18:00', 'Shipment Departed From Original Country', 'Hongkong International Airport - China'),
      row('2026-12-13 05:53:00', 'Time at which your consignment was mailed', ''),
      row('2026-12-12 17:08:00', 'Released From Export Customs', 'Hongkong International Airport - China'),
    ] });
    expect(parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-12-16T08:00:00Z'))!.events?.map((event) => [event.time, event.stage])).toEqual([
      ['2026-12-15T16:40:00+01:00', 'in_transit'], ['2026-12-15T15:12:00+01:00', 'in_transit'], ['2026-12-15T11:05:00+01:00', 'in_transit'],
      ['2026-12-14T23:18:00+08:00', 'in_transit'], ['2026-12-13T05:53:00+01:00', 'in_transit'], ['2026-12-12T17:08:00+08:00', 'in_transit'],
    ]);
  });

  it("dates CNE's rows at an airport abroad on that airport's clock, before the parcel has arrived too", () => {
    // A synthetic record: CNE names the airports in full, and the flight on goes from one abroad.
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, content: string, location: string) =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: '2026-12-16 08:00:00', track_content: content, track_location: location });
    Object.assign(payload[0].data[0], { consigneeCountry: 'CH', trackDetails: [
      row('2026-12-13 05:55:00', 'Flight departed from transit airport', 'Doha Hamad International Airport'),
      row('2026-12-12 23:35:00', 'Arrived at transit airport', 'Doha Hamad International Airport'),
      row('2026-12-12 19:20:00', 'Flight departed', 'Hong Kong International Airport'),
      row('2026-12-11 12:00:00', 'Shipment in transit', 'Doha'),
    ] });
    const result = dateLocalClocks('sxw-express', parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-12-16T08:00:00Z'))!);
    expect(result.events?.map((event) => event.time)).toEqual([
      '2026-12-13T05:55:00+03:00', '2026-12-12T23:35:00+03:00', '2026-12-12T19:20:00+08:00', '2026-12-11T12:00:00+08:00',
    ]);
  });

  it("dates PostNord's rows in Sweden on Sweden's clock, and its rows in Denmark on Beijing's", () => {
    // Synthetic records: SXW copies the Swedish rows at PostNord's wall clock, and loses the letters it cannot write.
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, content: string, location: string) =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: '2026-12-16 08:00:00', track_content: content, track_location: location });
    const read = (country: string, rows: unknown[]) => {
      Object.assign(payload[0].data[0], { consigneeCountry: country, trackDetails: rows });
      return parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-12-16T08:00:00Z'))!.events?.map((event) => [event.time, event.stage]);
    };
    expect(read('SE', [
      row('2026-12-15 10:12:13', 'The shipment item has been loaded.', 'EXAMPLETOWN'),
      row('2026-12-15 04:05:27', 'Your item is being processed at our sorting center.', 'EX MPLE BREVTERMINAL'),
      row('2026-12-14 20:45:22', 'The shipment item is under transportation.', 'EX?MPLE BREVTERMINAL'),
      row('2026-12-11 12:00:00', 'Arrived At The Delivery Company', 'Sweden'),
    ])).toEqual([['2026-12-15T10:12:13+01:00', 'in_transit'], ['2026-12-15T04:05:27+01:00', 'in_transit'],
      ['2026-12-14T20:45:22+01:00', 'in_transit'], ['2026-12-11T12:00:00+08:00', 'in_transit']]);
    expect(read('DK', [row('2026-12-15 07:38:33', 'We have now received your parcel.', 'Exampleby')])).toEqual([['2026-12-15T07:38:33+08:00', 'in_transit']]);
    expect(read('DK', [row('2026-12-15 07:38:33', 'The shipment item is under transportation.', 'Exampleby')])).toEqual([['2026-12-15T07:38:33+08:00', 'in_transit']]);
  });

  it("dates Early Bird's rows from its hand-over on on Sweden's clock, and names it as the delivery carrier", () => {
    // A synthetic record: SXW copies Early Bird's rows at its wall clock, beside a number other Nordic carriers take too.
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, content: string, location = '') =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: '2026-12-19 08:00:00', track_content: content, track_location: location });
    const read = (rows: unknown[]) => {
      Object.assign(payload[0].data[0], { consigneeCountry: 'SE', trackingNumber: '00373402216000000004', trackDetails: rows });
      return parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-12-19T08:00:00Z'))!;
    };
    const delivered = read([
      row('2026-12-18 03:17:42', 'The package has been delivered to your mailbox.'),
      row('2026-12-17 20:31:05', 'Your package has arrived at the terminal in Ex mple?.'),
      row('2026-12-16 17:12:44', 'Early Bird has received your package.'),
      row('2026-12-16 10:00:00', 'Arrived At The Delivery Company', 'Sweden'),
    ]);
    expect(delivered.events?.map((event) => event.time)).toEqual([
      '2026-12-18T03:17:42+01:00', '2026-12-17T20:31:05+01:00', '2026-12-16T17:12:44+01:00', '2026-12-16T10:00:00+08:00',
    ]);
    expect(delivered).toMatchObject({ delivery_carrier: 'early-bird', delivery_tracking_number: '00373402216000000004' });
    expect(read([row('2026-12-16 10:00:00', 'Arrived At The Delivery Company', 'Sweden')]).delivery_carrier).toBeUndefined();
  });

  it("reads Emile's waybill row in UTC, a minute after the scan at the sorting centre in China", () => {
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, content: string, location: string) =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: '2026-12-08 08:00:00', track_content: content, track_location: location });
    Object.assign(payload[0].data[0], { consigneeCountry: 'CA', trackDetails: [
      row('2026-12-05 11:52:44', 'Item outbound in sorting center.', 'Example Warehouse-Operation Center'),
      row('2026-12-04 07:20:45', 'Item inbound in sorting center.', 'Example Warehouse-Operation Center'),
      row('2026-12-03 23:21:40', 'Waybill Generated for XY0000-00AB00', 'CA'),
      row('2026-12-03 22:18:01', 'The electronic cargo information has been received', ''),
    ] });
    expect(parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-12-08T08:00:00Z'))!.events?.map((event) => [event.time, event.stage])).toEqual([
      ['2026-12-05T11:52:44+08:00', 'in_transit'], ['2026-12-03T23:21:40Z', 'registered'], ['2026-12-04T07:20:45+08:00', 'in_transit'],
      ['2026-12-03T22:18:01+08:00', 'registered'],
    ]);
  });

  it("dates Aramex New Zealand's customs notices on the clock of the town, and the line's rows after them on Beijing's", () => {
    // A synthetic record shaped like a parcel to New Zealand, whose notice comes before the line's flight.
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, content: string, location: string) =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: '2026-12-18 08:00:00', track_content: content, track_location: location });
    Object.assign(payload[0].data[0], { consigneeCountry: 'NZ', trackDetails: [
      row('2026-12-15 11:26:09', 'Your parcel has cleared customs.', 'Auckland'),
      row('2026-12-14 08:30:00', 'International flight has arrived', 'NZ'),
      row('2026-12-13 20:10:00', 'International flight has departed', ''),
      row('2026-12-13 19:25:41', 'Your parcel has been lodged and is awaiting customs clearance. This is a mandatory procedure.', 'AU Auckland'),
      row('2026-12-13 16:05:12', 'Your parcel has been electronically submitted to New Zealand Customs Services.', 'Auckland'),
    ] });
    expect(parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-12-18T08:00:00Z'))!.events?.map((event) => event.time ?? `local ${event.local_time}`)).toEqual([
      'local 2026-12-15T11:26:09', 'local 2026-12-14T08:30:00', '2026-12-13T20:10:00+08:00', '2026-12-13T19:25:41+11:00', '2026-12-13T16:05:12+13:00',
    ]);
  });

  it("dates the flight's rows at Auckland's airport on Beijing's clock, as its departure from Hong Kong", () => {
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, content: string, location: string) =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: '2026-12-18 08:00:00', track_content: content, track_location: location });
    Object.assign(payload[0].data[0], { consigneeCountry: 'NZ', trackDetails: [
      row('2026-12-15 07:36:00', 'Your parcel has completed its international flight and will soon be processed for its arrival into the destination country', 'Auckland'),
      row('2026-12-15 02:36:00', 'Freight collected', 'AKL'),
      row('2026-12-14 15:33:00', 'Flight arrived', 'AKL'),
      row('2026-12-14 05:12:00', 'Flight departed', 'HKG'),
    ] });
    expect(parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-12-18T08:00:00Z'))!.events?.map((event) => event.time ?? `local ${event.local_time}`)).toEqual([
      'local 2026-12-15T07:36:00', '2026-12-15T02:36:00+08:00', '2026-12-14T15:33:00+08:00', 'local 2026-12-14T05:12:00',
    ]);
  });

  it('reads the rows after the shipper took the parcel back as the parcel sent again', () => {
    const payload = JSON.parse(own('track.json'));
    const row = (date: string, content: string, location: string) =>
      ({ ...payload[0].data[0].trackDetails[0], track_date: date, track_createdate: date, track_content: content, track_location: location });
    Object.assign(payload[0].data[0], { consigneeCountry: 'FI', trackDetails: [
      row('2026-11-12 09:00:00', 'Arrived at sort facility', 'EXAMPLETOWN, EXAMPLE, FI'),
      row('2026-11-11 14:00:00', 'International flight has departed', ''),
      row('2026-11-11 10:00:00', 'Arrived at origin facility', 'Mainland China, CN'),
      row('2026-11-10 10:00:00', 'Returned parcel has been recieved by shipper', 'Mainland China, CN'),
      row('2026-11-09 10:00:00', 'Arrived at origin facility', 'Mainland China, CN'),
    ] });
    const result = parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-11-13T00:00:00Z'))!;
    // Held back and sent again: an exception, so that no return holds over the journey after it.
    expect(result.events?.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'in_transit', 'exception', 'in_transit']);
    expect(result.current_stage).toBe('in_transit');
    // While nothing follows it, the shipper has the parcel back.
    Object.assign(payload[0].data[0], { trackDetails: payload[0].data[0].trackDetails.slice(3) });
    const back = parseHualeiTrack(payload, NUMBER, SXW, Date.parse('2026-11-13T00:00:00Z'))!;
    expect(back.events?.map((event) => event.stage)).toEqual(['returned', 'in_transit']);
    expect(back.current_stage).toBe('returned');
  });

  it('settles the interface’s no-row answer with the page', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(shared('no-track.json')))
      .mockResolvedValueOnce(reply(shared('page-unknown.html').replaceAll('NOTFOUND000001', UNKNOWN)));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${SXW_ORIGIN}/trackIndex.htm`);
  });

  it('maps every row it has written, and the app reads the map', () => {
    for (const entry of statuses.entries) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage ?? undefined);
    // A row with a mark and no words moves nothing; one with words stays for review.
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: '.' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/without words/) });
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: 'Locker【ABC01M】' }).kind).toBe('intentional_gap');
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: 'Sample wording' }).kind).toBe('unknown');
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: 'Parcel picked up' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: 'Parcel is leaving Airport, Parcel Leaving Port' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // Another line's rows: its first scan is the collection from SXW, after the parcel left SXW's operation centre.
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: 'Item has been collected' }))
      .toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: 'Item outbound in sorting center.' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: 'Synthetic wording' })).toEqual({ kind: 'unknown' });
    // The delivering carrier's waybill, whose reference can mix letters and digits.
    for (const description of ['Waybill Generated for AB-12345678', 'Waybill Generated for XY0000-00AB00']) {
      expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'registered' });
    }
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: 'Waybill Generated for sender' })).toEqual({ kind: 'unknown' });
    // USPS's rows on the line into the United States: its partner's pickup and its own acceptance come after SXW accepted the parcel.
    for (const description of ['Picked up by Shipping Partner', 'Accepted at USPS Facility']) {
      expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // The import release ends the customs stage, and a relabelling under another number moves the parcel on.
    for (const description of ['customs released - import', 'change tracking number and relabel']) {
      expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // The import inspection in other words, and a sorting failure with its reason in Chinese.
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: 'Customs Import Inspection' }))
      .toEqual({ kind: 'mapped', stage: 'customs' });
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: 'Sorting failed [4][分拣机欠费拦截]' }))
      .toEqual({ kind: 'mapped', stage: 'exception' });
    // A note between the sorting centre in China and the departure, and the last mile's record of the order after the
    // flight: neither waits at a pickup point or is new data.
    for (const description of ['Preparing for customer collection', 'Order received from the sender']) {
      expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // The line's processing centre before the flight, its place in brackets or after the step.
    for (const description of ['Parcel received in processing centre (Hong Kong)', 'Parcel received in processing centre (Example)',
      'The item is ready for shipment Hong Kong']) {
      expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // The platform's Chinese rows show the English its other tenants give them, which the map reads too.
    expect(sxwEnglish(null, normalizeStatusWording('到达收货点'))).toBe('Arrived at the receiving point');
    expect(statusMapAnswer({ carrier: 'sxw-express', providerCode: null, description: 'Goods leave the operation center' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it('links its plain-HTTP tracker', () => {
    expect(carrier.portal.url).toBe('http://www.sxwexpress.cn:8082/trackIndex.htm?documentCode={trackingNumber}');
    expect(carrier.portal).not.toHaveProperty('canaryUrl');
    expect(carrier.links).toEqual([{ domains: ['www.sxwexpress.cn'], pathPattern: '^/trackIndex\\.htm$', params: ['documentCode'] }]);
  });
});

it.each([
  'Item Flight departure', 'Initial landing', 'Connecting flights flight takeoff', 'Item Flight landing',
  'HKG-Notification of arrival from SZX', 'The goods have been picked up abroad', 'Released From Import Customs',
  'Shipment in transit to DHL', 'The shipment is in transit to DHL.', '【iMile Sample DC Center】Received.', '【iMile Sample DC Center】Shipment dispatched.', '【SMP Z】Arrived.',
  'Delivered to Hub', 'Package is received by J&T', 'Package is departing from 【Drop Point Sample Town 001】',
  'Package is arrived to 【Transit Center Sample_Gateway】',
  'Your parcel is currently in transit between our Example and EXA depots.', 'International inbound accepted', 'Your parcel has cleared customs.',
])('reads the flight, arrival, import and handover scan %s as transit', (wording) => {
  const payload = JSON.parse(own('track.json'));
  const shipment = payload[0].data[0];
  shipment.trackDetails[0].track_content = wording;
  expect(parseHualeiTrack(payload, NUMBER, SXW, READ_AT)?.events?.find((event) => event.description === wording))
    .toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
});
