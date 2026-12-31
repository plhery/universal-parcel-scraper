import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { noHistoryHandoff } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { InvalidInputError, NoHistoryError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, BESTFULFILL_API, BESTFULFILL_PAGE } from './adapter.js';
import { normalizeBestfulfillNumber, parseBestfulfill } from './parser.js';
import { bestfulfillStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import { viewerText } from '../../testing/viewerText.js';

const NUMBER = 'BEST00000000000001';
type Reply = { number: string; localNumber: string; destCountry: string; events: Record<string, string>[] };
const fixture = (): Reply => JSON.parse(readFileSync(new URL('./fixtures/found.json', import.meta.url), 'utf8')) as Reply;
const json = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const VISIT = 'v1.synthetic.visit';
const page = (props = `{\\"initialNumbers\\":[\\"${NUMBER}\\"],\\"trackToken\\":\\"${VISIT}\\"}`) =>
  new Response(`<!DOCTYPE html><html><body><script>self.__next_f.push([1,"4:[[\\"$\\",\\"$Lf\\",\\"\\",${props}]]\\n"])</script></body></html>`);
const replying = (response: () => Response, tracking: () => Response = page) => vi.fn<typeof fetch>()
  .mockImplementation(async (url) => (String(url).startsWith(BESTFULFILL_PAGE) ? tracking() : response()));
const MISSING = { error: 'tracking not found' };

describe('BestFulfill Packet numbers', () => {
  it('takes BEST and fourteen digits', () => {
    for (const raw of [NUMBER, 'best00000000000001', 'BEST 0000 0000 0000 01']) expect(normalizeBestfulfillNumber(raw), raw).toBe(NUMBER);
    for (const raw of ['BEST0000000000001', 'BEST000000000000001', 'BES000000000000001', '']) {
      expect(() => normalizeBestfulfillNumber(raw), raw).toThrow('BEST and fourteen digits');
    }
  });

  it('refuses another shape before asking', async () => {
    const fetcher = replying(() => json(fixture()));
    await expect(carrier(fetcher).track({ number: 'BEST1' })).rejects.toThrow(InvalidInputError);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('BestFulfill Packet tracking', () => {
  it('rejects an impossible scan day', () => {
    const reply = fixture();
    reply.events[0]!.time = '2026-02-31T10:30:00-05:00';
    expect(() => parseBestfulfill(reply, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads the token of the tracking page and asks the service for the number with it, once each', async () => {
    const fetcher = replying(() => json(fixture()));
    await carrier(fetcher).track({ number: NUMBER });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([`${BESTFULFILL_PAGE}?number=${NUMBER}`, `${BESTFULFILL_API}?number=${NUMBER}`]);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET' });
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ method: 'GET', headers: { 'X-Tracking-Token': VISIT } });
  });

  it('keeps a page without a token, a bot check and a moved page apart from a missing parcel, and does not ask the service', async () => {
    const cases: [() => Response, string][] = [
      [() => page('{\\"initialNumbers\\":[],\\"trackToken\\":\\"\\"}'), 'schema'],
      [() => page('{\\"initialNumbers\\":[]}'), 'schema'],
      [() => new Response('<html><head><title>Just a moment...</title></head></html>'), 'challenge'],
      [() => new Response('', { status: 302, headers: { Location: 'https://www.bestfulfillpacket.com/' } }), 'transport'],
      [() => new Response('<!DOCTYPE html><html><body>404</body></html>', { status: 404 }), 'transport'],
      [() => new Response('', { status: 429 }), 'rate_limited'],
    ];
    for (const [tracking, kind] of cases) {
      const fetcher = replying(() => json(fixture()), tracking);
      await expect(carrier(fetcher).track({ number: NUMBER }), kind).rejects.toMatchObject({ kind });
      expect(fetcher, kind).toHaveBeenCalledTimes(1);
    }
  });

  it('starts again from the page when the service cannot be reached', async () => {
    const fetcher = replying(() => json(fixture()));
    fetcher.mockImplementationOnce(async () => page()).mockImplementationOnce(async () => { throw new TypeError('fetch failed'); });
    await expect(carrier(fetcher).track({ number: NUMBER })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('reads the scans newest first, with their offsets, places with their ZIP code and the last-mile number', async () => {
    const result = await carrier(replying(() => json(fixture()))).track({ number: NUMBER });
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivered',
      last_update: '2026-01-12T13:03:18-05:00', delivered_at: '2026-01-12T13:03:18-05:00', destination_country: 'US', delivery_tracking_number: '9200000000000000000001',
    });
    const events = result.events ?? [];
    expect(events).toHaveLength(11);
    expect(events[0]).toEqual({ time: '2026-01-12T13:03:18-05:00', description: 'Delivered', location: 'SAMPLE TOWN, NY, 00000',
      provider_code: 'Delivered_Other', stage: 'delivered', stage_source: 'carrier_map' });
    // Scans of one instant show the later source milestone first.
    expect(events.slice(1, 3).map((event) => event.description)).toEqual(['Out for Delivery', 'Out for Delivery, Expected Delivery Between 11:15am and 1:15pm']);
    expect(events.at(-1)).toEqual({ time: '2026-01-05T07:25:20+00:00', description: 'order received',
      provider_code: 'InfoReceived_InfoReceived', stage: 'registered', stage_source: 'carrier_map' });
    expect(events.find((event) => event.description === 'PICK UP')).toMatchObject({ location: 'Sample Origin', stage: 'accepted' });
  });

  it('places no site in China in the destination, and nothing at the line\'s own name', () => {
    const at = (location: string) => parseBestfulfill({ ...fixture(), destCountry: 'GB', events: [{ time: '2026-01-07T08:32:40+08:00', location,
      content: 'Picked up', status: '' }] }, NUMBER).events![0]!;
    expect(at('HZ, GB')).toMatchObject({ location: 'HZ', stage: 'accepted' });
    expect(at('HZ, CN').location).toBe('HZ, CN');
    expect(at('Sample Town, GB').location).toBe('Sample Town, GB');
    expect(at('BESTFULFILL')).not.toHaveProperty('location');
  });

  it('leaves out the scans the service lists without words, and keeps a parcel that has others', () => {
    const reply = fixture();
    const scans = parseBestfulfill(reply, NUMBER).events!.length;
    reply.events.splice(4, 0, { time: '2026-01-07T03:55:12+08:00', location: '', content: '', status: 'InTransit_Other' });
    expect(parseBestfulfill(reply, NUMBER).events).toHaveLength(scans);
    expect(() => parseBestfulfill({ ...reply, events: [{ ...reply.events[4]!, content: ' ' }] }, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseBestfulfill({ ...reply, events: [{ time: '2026-01-07T03:55:12+08:00', status: 'InTransit_Other' }] }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads the slot a relayed USPS round promises while the parcel is out for delivery', () => {
    const reply = fixture();
    reply.events = reply.events.filter((event) => event.content !== 'Delivered');
    expect(parseBestfulfill(reply, NUMBER)).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-01-12 11:15–13:15' });
    expect(parseBestfulfill(reply, NUMBER)).not.toHaveProperty('expected_delivery_from');
    // Scans of one instant in the other order still give the round's slot.
    expect(parseBestfulfill({ ...reply, events: [...reply.events].reverse() }, NUMBER).expected_delivery).toBe('2026-01-12 11:15–13:15');
    // A round due by a time is its day.
    const by = reply.events.map((event) => (event.content?.startsWith('Out for Delivery, ')
      ? { ...event, content: 'Out for Delivery, Expected Delivery by 7:40pm' } : event));
    expect(parseBestfulfill({ ...reply, events: by }, NUMBER).expected_delivery).toBe('2026-01-12');
    // Once a later scan moves the parcel on, or it is delivered, the round promises nothing.
    const back = [...reply.events, { time: '2026-01-13T06:00:00-05:00', location: 'SAMPLE TOWN, NY 00000', content: 'Arrived at USPS Regional Facility', status: 'InTransit_Other' }];
    expect(parseBestfulfill({ ...reply, events: back }, NUMBER)).toMatchObject({ current_stage: 'in_transit', expected_delivery: null });
    expect(parseBestfulfill(fixture(), NUMBER).expected_delivery).toBeNull();
  });

  it('prefers the last-mile number the reply names', () => {
    const reply = { ...fixture(), localNumber: 'synthetic9200000000000000000002' };
    expect(parseBestfulfill(reply, NUMBER).delivery_tracking_number).toBe('SYNTHETIC9200000000000000000002');
  });

  it('reads customs done as transit, a customs hold as customs, and a delivery code only with a delivery\'s wording', () => {
    expect(bestfulfillStage('InTransit_CustomsProcessing', 'Export customs clearance completed')?.stage).toBe('in_transit');
    expect(bestfulfillStage('InTransit_CustomsProcessing', 'customs cleared')?.stage).toBe('in_transit');
    expect(bestfulfillStage('InTransit_CustomsProcessing', 'Synthetic import processing')).toEqual({ stage: 'customs', source: 'carrier_map' });
    expect(bestfulfillStage('Delivered_Other', 'Synthetic scan')?.stage).not.toBe('delivered');
    expect(bestfulfillStage(null, 'Synthetic scan')).toBeNull();
    // 4PX's rows, copied: the airline refuses the parcel, which goes back to its sender or leaves again after it is measured.
    expect(bestfulfillStage(null, 'Hand over to airline failed-Weight difference is too large')).toEqual({ stage: 'exception', source: 'carrier_map' });
    expect(bestfulfillStage('Returned', 'Return to customers.')).toEqual({ stage: 'returned', source: 'carrier_map' });
    expect(bestfulfillStage('InTransit_Other', 'Depart from facility to service provider.')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    for (const wording of ['Hand over to airline.', 'Departure from the original airport', 'Released from customs: customs cleared.']) {
      expect(bestfulfillStage('InTransit_Other', wording), wording).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    }
  });

  it('shows the feed\'s English for the scans it turns to Chinese, and reads the courier back to the sender as the return', () => {
    const scan = (time: string, content: string, status = '') => ({ time, location: '', content, status });
    const trail = [
      scan('2026-01-05T17:10:21+08:00', '下单成功，包裹待入库'), scan('2026-01-06T11:25:33+08:00', '递四方揽收', 'InTransit_PickedUp'),
      scan('2026-01-07T04:10:41+08:00', '库内异常-重量差异过大'), scan('2026-01-09T03:25:25+08:00', '退回客户', 'Returned'),
    ];
    const read = (...later: ReturnType<typeof scan>[]) => parseBestfulfill({ ...fixture(), events: [...trail, ...later] }, NUMBER);
    expect(read()).toMatchObject({ current_stage: 'returned', last_status_text: 'Return to customers.' });
    expect(read().events!.map((event) => [event.description, event.stage, event.stage_source])).toEqual([
      ['Return to customers.', 'returned', 'carrier_map'],
      ['Hand over to airline failed-Weight difference is too large', 'exception', 'carrier_map'],
      ['Shipment picked up.', 'accepted', 'carrier_map'],
      ['Parcel information received', 'registered', 'carrier_map'],
    ]);
    // The courier in China collects the parcel, carries it and has it signed for, all without a sub-status.
    const collected = scan('2026-01-09T20:43:25+08:00', '您的快件在【广东省示例市】已揽收');
    const signed = scan('2026-01-10T20:43:25+08:00', '您的快件已签收，签收人：本人签收');
    expect(read(collected)).toMatchObject({ status: 'exception', current_stage: 'returned' });
    expect(read(collected, scan('2026-01-10T02:43:25+08:00', 'Synthetic scan'), signed).events!.slice(0, 4).map((event) => event.stage))
      .toEqual(['returned', 'returned', 'returned', 'returned']);
    // A scan with a sub-status sends the parcel out again, and what follows reads by its own words.
    expect(read(scan('2026-01-10T08:00:00+08:00', 'Depart from facility to service provider.', 'InTransit_Other'))).toMatchObject({ current_stage: 'in_transit' });
    expect(read(scan('2026-01-10T08:00:00+08:00', 'Depart from facility to service provider.', 'InTransit_Other'), signed)).toMatchObject({ current_stage: 'delivered' });
    // Without a return the same scans are a parcel on its way.
    expect(parseBestfulfill({ ...fixture(), events: [...trail.slice(0, 2), collected] }, NUMBER)).toMatchObject({ current_stage: 'accepted' });
  });

  it('reads a scan the map does not know as unknown, not as a stage', () => {
    const reply = fixture();
    reply.events = [{ time: '2026-01-05T07:25:20+00:00', location: '', content: 'Synthetic scan', status: '' }];
    expect(parseBestfulfill(reply, NUMBER)).toMatchObject({ status: 'unknown', last_status_text: 'Synthetic scan' });
    expect(parseBestfulfill(reply, NUMBER).current_stage).toBeUndefined();
  });

  it('reads the service\'s own 404 as not found, and no scans as no history', async () => {
    await expect(carrier(replying(() => json(MISSING, { status: 404 }))).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(replying(() => json({ ...fixture(), events: [] }))).track({ number: NUMBER })).rejects.toThrow(NoHistoryError);
    await expect(carrier(replying(() => json({ ...fixture(), events: [] }))).track({ number: NUMBER })).rejects.toMatchObject({ reason: 'listed' });
  });

  it('keeps another number, a changed reply, a bot check, a moved service, a rate limit and an outage apart from a missing parcel', async () => {
    const scan = fixture();
    scan.events[0]!.time = '2026-01-05 07:25:20';
    const cases: [Response, string][] = [
      [json({ ...fixture(), number: 'BEST00000000000002' }), 'indeterminate'],
      [json({ ...fixture(), events: null }), 'schema'],
      [json(scan), 'schema'],
      [json('<html><body>not json</body></html>'), 'schema'],
      [json('<html><head><title>Just a moment...</title></head></html>'), 'challenge'],
      [json('<!DOCTYPE html><html><body>404</body></html>', { status: 404 }), 'transport'],
      [json({ error: 'Missing tracking number.' }, { status: 404 }), 'transport'],
      [json('', { status: 302, headers: { Location: 'https://www.bestfulfillpacket.com/' } }), 'transport'],
      [json('', { status: 429 }), 'rate_limited'],
      [json('{"error":"Internal Server Error"}', { status: 500 }), 'indeterminate'],
    ];
    for (const [response, kind] of cases) {
      await expect(carrier(replying(() => response.clone())).track({ number: NUMBER }), kind).rejects.toMatchObject({ kind });
    }
  });

  it('recognizes a number the service holds, and not one it does not', async () => {
    await expect(carrier(replying(() => json(fixture()))).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    await expect(carrier(replying(() => json(MISSING, { status: 404 }))).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('is named by its numbers, which no other carrier offers', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'bestfulfill', confidence: 'high', candidates: ['bestfulfill'] });
  });
});

describe('BestFulfill Packet status map', () => {
  it('stages every row it lists, and the app reads it', () => {
    for (const { code, wording, stage } of statuses.entries) expect(statusMap.stage(code ?? null, wording), wording).toBe(stage);
    expect(statusMapAnswer({ carrier: 'bestfulfill', providerCode: 'OutForDelivery_Other', description: 'Out for Delivery' }))
      .toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
  });

  it('reads WanbExpress’s sorting centre by its step, whatever the city, though all are filed as a pickup', () => {
    const steps = ['Parcel received at Sample City Sorting Centre.', 'Parcel processed at Sample City Sorting Centre.', 'Parcel departure in Sample City Sorting Centre.'];
    expect(steps.map((wording) => bestfulfillStage('InTransit_PickedUp', wording)?.stage)).toEqual(['accepted', 'in_transit', 'in_transit']);
    expect(bestfulfillStage(null, 'Parcel Data Received')).toEqual({ stage: 'registered', source: 'carrier_map' });
  });

  it('reads the last mile it files under an out-for-delivery sub-status by its wording', () => {
    const scan = (time: string, content: string, status: string, location = '') => ({ time, location, content, status });
    const reply = { ...fixture(), events: [
      scan('2026-01-05T14:04:32+08:00', 'Shipment picked up', 'InTransit_PickedUp', 'SAMPLE CITY'),
      scan('2026-01-09T18:25:00+01:00', 'International flight has arrived', 'InTransit_Other', 'AMS'),
      scan('2026-01-10T01:06:24+01:00', 'Depart from the destination distribution center.', 'InTransit_CustomsProcessing', 'AMS'),
      scan('2026-01-10T03:59:19+01:00', 'Arrived processing center', 'OutForDelivery_Other'),
    ] };
    expect(parseBestfulfill(reply, NUMBER)).toMatchObject({ current_stage: 'in_transit', expected_delivery: null });
    const cases = [
      ['【Sample Town】Tu envío ha llegado a【Sample.SC】', 'in_transit'],
      ['【Sample Town】Tu envío ha salido de【Sample.SC】con destino a【Other.SC】', 'in_transit'],
      ['【Sample Town】【SMP.pdv】¡Recolección exitosa!. El mensajero de J&T asignado Sample Courier recolectó tu envío.', 'in_transit'],
      ['【Sample Town】【SMP.pdv】El mensajero de J&T Express Sample-MLS.pcp está en camino a tu domicilio.', 'out_for_delivery'],
      ['Out for Delivery, Expected Delivery Between 11:15am and 1:15pm', 'out_for_delivery'],
      ['Item accepted from customs office', 'in_transit'],
    ] as const;
    for (const [wording, stage] of cases) {
      expect(bestfulfillStage('OutForDelivery_Other', wording), wording).toEqual({ stage, source: expect.any(String) });
      if (stage === 'in_transit') expect(statusMap.stage('OutForDelivery_Other', wording), wording).toBe('in_transit');
    }
    // SpeedX's facility, before its round, comes under the sub-status of a parcel on its way.
    expect(bestfulfillStage('InTransit_Other', 'Processing at Designated Facility')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
  });
});

it("reads 4PX's sentences as 4PX's map does, and the clearance agent's receipt after the release as transit", () => {
  const received = 'Customs clearance agent received the shipment in destination country.';
  const released = 'Released from customs: customs cleared.';
  const history = (...rows: string[]) => parseBestfulfill({ ...fixture(), events: rows.map((content, index) =>
    ({ time: `2026-01-1${index}T10:00:00-05:00`, location: '', content, status: 'InTransit_Other' })) }, NUMBER);
  expect(history(released, received)).toMatchObject({ current_stage: 'in_transit', last_status_text: received });
  expect(history(received)).toMatchObject({ current_stage: 'customs' });
  expect(history(received, released).events!.map((event) => event.stage)).toEqual(['in_transit', 'customs']);
  for (const [wording, stage] of [['Customs clearance succeeded', 'in_transit'], ['Returned from overseas', 'returned'],
    ['Hand over to airline failed-category restrictions: magnetic items', 'exception']] as const) {
    expect(bestfulfillStage('InTransit_Other', wording), wording).toEqual({ stage, source: 'carrier_map' });
  }
  // A code that says more than a sentence in transit keeps its say.
  for (const [code, stage] of [['InTransit_Other', 'in_transit'], ['AvailableForPickup_Other', 'ready_for_pickup'],
    ['DeliveryFailure_Other', 'failed_attempt'], ['Exception_Other', 'exception']] as const) {
    expect(bestfulfillStage(code, 'Arrived at post office'), code).toEqual({ stage, source: 'carrier_map' });
  }
});

it('keeps a distinct last-mile number when the history is empty', () => {
  const number = '1Z' + '9'.repeat(15) + '2';
  const parcel = { ...fixture(), localNumber: number, events: [] };
  let error: unknown;
  try { parseBestfulfill(parcel, NUMBER); } catch (caught) { error = caught; }
  expect(noHistoryHandoff('bestfulfill', NUMBER, error)).toMatchObject({ carrier: 'ups', number });
  for (const localNumber of [NUMBER, 'invalid!', 'X'.repeat(41)]) {
    expect(() => parseBestfulfill({ ...parcel, localNumber }, NUMBER))
      .toThrow(expect.not.objectContaining({ deliveryTrackingNumber: expect.any(String) }));
  }
});

it('says where the last-mile carrier left the parcel, to its owner alone', () => {
  const read = (content: string, status: string) => parseBestfulfill({ ...fixture(), events: [{ time: '2026-01-12T13:03:18-05:00', location: '', status, content }] }, NUMBER);
  const left = read('Delivered, Front Door/Porch', 'Delivered_Other');
  expect(left).toMatchObject({ current_stage: 'delivered', delivery_note: 'Front Door/Porch' });
  expect(viewerText({ ...left, events: [], last_status_text: null })).not.toContain('Porch');
  expect(read('Delivered', 'Delivered_Other')).not.toHaveProperty('delivery_note');
  expect(read('Out for Delivery', 'OutForDelivery_Other')).not.toHaveProperty('delivered_at');
});

it('names the courier of J&T Express Mexico\'s round, and nobody for a site\'s code', () => {
  const round = (courier: string) => parseBestfulfill({ ...fixture(), events: [{ time: '2026-01-12T09:03:18-06:00', location: '', status: 'OutForDelivery_Other',
    content: `【Sample Town】【SMP.pdv】El mensajero de J&T Express ${courier} está en camino a tu domicilio.` }] }, NUMBER);
  const named = round('Sample Rider (5500000000)');
  expect(named).toMatchObject({ current_stage: 'out_for_delivery', courier_name: 'Sample Rider', courier_phone: '5500000000' });
  expect(viewerText(named)).not.toMatch(/Sample Rider|5500000000/);
  expect(round('Sample-MLS.pcp')).not.toHaveProperty('courier_name');
});

it('keeps delivery first when the last milestones share an instant', () => {
  const value = fixture();
  value.events.at(-1)!.time = value.events.at(-2)!.time!;
  expect(parseBestfulfill(value, NUMBER).current_stage).toBe('delivered');
});
