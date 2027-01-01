import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { readLateRegistrations } from '../../core/result/registration.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { scanTemplate } from '../../core/status/templates.js';
import { readNewestStage } from '../../core/result/unstaged.js';
import { adapter, FourPxTracker, parse } from './adapter.js';
import { fourPxStatus, statusMap } from './status.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { viewerText } from '../../testing/viewerText.js';

const NUMBER = '4PX0000000000001CN';
const fixture = (name = 'delivered') => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
// A partner's pickup-shop record as 4PX relays it in place of a scan's wording.
const SHOP_RECORD = 'Shop;xx00001;example shop;xx;;exampletown;;example street 1;;;;0000_store_type;pudo_id;pudo_name;country_code;province;city;district;street;property_number;address_line_2;address_line_3;postcode';
/** The delivered fixture with a partner's rows on top, a minute apart, newest first. */
const inChina = (...rows: [string, string][]) => {
  const payload = fixture(), tracks = payload.data[0].tracks;
  payload.data[0].tracks = [...rows.map(([tkCode, tkDesc], index) => ({ ...tracks[0], tkCode, tkDesc,
    tkDateStr: tracks[0].tkDateStr.replace(/:\d\d:/, `:${59 - index}:`) })), ...tracks.slice(1)];
  return payload;
};
/** The delivered fixture whose newest scans went to a pickup shop after a missed delivery, as DPD relays them. */
function atShop() {
  const payload = fixture();
  const tracks = payload.data[0].tracks;
  payload.data[0].tracks = [
    { ...tracks[0], tkCode: 'FPX_D_SASPS', tkDesc: 'Takeover by pickup parcel shop_shop' },
    { ...tracks[0], tkCode: 'FPX_D_SASPS', tkDesc: 'Parcel was handed over to pickup parcel shop_shop', tkDateStr: '2026-03-28 14:27:03' },
    { ...tracks[0], tkCode: '', tkDesc: SHOP_RECORD, tkDateStr: '2026-03-28 13:25:03' },
    { ...tracks[0], tkCode: 'FPX_D_DDRH', tkDesc: 'Unfortunately, consignee not present. notification was left._nabn', tkDateStr: '2026-03-28 13:25:03' },
    ...tracks.slice(1),
  ];
  return payload;
}

it('reads a parcel CTT holds at its operations centre as waiting there, not as a failed delivery', () => {
  expect(fourPxStatus('FPX_D_FD', 'Item held at operations centre.')).toMatchObject({ stage: 'in_transit' });
  expect(fourPxStatus('FPX_D_FD', 'Delivery failed')).toMatchObject({ stage: 'failed_attempt' });
});

it("reads Matkahuolto's way to the pickup point by its words, not by the codes 4PX files them under", () => {
  for (const [code, description, stage] of [['FPX_D_OFD', 'Waiting to be loaded for parcel point', 'in_transit'],
    ['FPX_D_DIP', 'Loaded for delivery to parcel point', 'out_for_delivery'], ['FPX_O_RR', 'Received at parcel point', 'ready_for_pickup']] as const) {
    expect(fourPxStatus(code, description), description).toMatchObject({ stage, source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'four-px', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage });
  }
  expect(fourPxStatus('FPX_D_OFD', 'Out for delivery')).toMatchObject({ stage: 'out_for_delivery' });
  expect(fourPxStatus('FPX_O_RR', 'Consolidated')).toMatchObject({ stage: 'in_transit' });
});

it('reads a partner shipping label under the wording-dependent FPX_O_IRI code', () => {
  const wording = 'Shipping Label Created';
  const payload = fixture();
  const order = payload.data[0];
  order.tracks = [{ ...order.tracks[0], tkCode: 'FPX_O_IRI', tkDesc: wording }];
  expect(parse(payload, NUMBER).events?.[0]).toMatchObject({ stage: 'registered', stage_source: 'carrier_map' });
});

describe('4PX result projection', () => {
  it('confirms an LP reference only through matching shipment scans', async () => {
    const number = 'LP0000000000001CN';
    const value = fixture(); value.data[0].queryCode = number;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(value)));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance.recognize!(number, { budgetMs: 1000 })).resolves.toEqual({ known: true, lastActivityAt: '2026-03-28T18:30:03.000Z', finished: true });
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).queryCodes).toEqual([number]);
    await expect(instance.recognize!('INVALID')).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('asks with CN for an LP reference given without it', async () => {
    const value = fixture(); value.data[0].queryCode = 'LP1000000000001CN';
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(value)));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance.recognize!('lp1000000000001', { budgetMs: 1000 })).resolves.toMatchObject({ known: true });
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).queryCodes).toEqual(['LP1000000000001CN']);
    expect(detectCarrierMatch('LP1000000000001')).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['four-px'] });
    // Cainiao's own LP numbers open with 00: one a digit short is not completed.
    expect(detectCarrierMatch('LP0049244872544').candidates ?? []).not.toContain('four-px');
  });

  it('asks with 4PX for one of its numbers typed with the P and the X swapped', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(fixture())));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance.recognize!('4xp0000000000001cn', { budgetMs: 1000 })).resolves.toMatchObject({ known: true });
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).queryCodes).toEqual([NUMBER]);
    expect(detectCarrierMatch('4XP3001521662170CN')).toMatchObject({ carrier: 'four-px', confidence: 'high' });
    // Only 4PX's own layout is turned back: another 4XP reference is asked as typed.
    await expect(instance.recognize!('4XP00000000000001', { budgetMs: 1000 })).rejects.toThrow(/different or ambiguous/);
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body)).queryCodes).toEqual(['4XP00000000000001']);
  });

  it('suggests itself for the outbound order number of its warehouses, and asks with it as typed', async () => {
    const number = 'OC9999992612310001';
    for (const typed of [number, 'OC8000012607080004', 'oc 999999 261231 0001']) {
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['four-px'] });
    }
    // No such month or day, a digit short or over, and the warehouse's number for an arrival.
    for (const typed of ['OC9999992613310001', 'OC9999992612320001', 'OC999999261231001', 'OC99999926123100001', 'IC9999992612310001']) {
      expect(detectCarrierMatch(typed).candidates ?? [], typed).not.toContain('four-px');
    }
    const value = fixture(); value.data[0].queryCode = number;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(value)));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance.recognize!(number, { budgetMs: 1000 })).resolves.toMatchObject({ known: true });
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).queryCodes).toEqual([number]);
  });

  it('is the origin of the Singapore Post items it sends from China, which stay Singapore Post\'s', () => {
    for (const number of ['LT000000005SG', 'LF000000005SG']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'singapore-post', confidence: 'high', origins: ['four-px'] });
    }
    // Another class, a failing check digit or another country's post.
    for (const number of ['RT000000005SG', 'LT000000006SG', 'LT000000005CN']) expect(detectCarrierMatch(number).origins ?? [], number).not.toContain('four-px');
  });

  it('keeps wrong-identity recognition replies distinct from the explicit missing result', async () => {
    const number = 'LP0000000000001CN';
    const missing = fixture('not-found'); missing.data[0].queryCode = number;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify(missing)))
      .mockResolvedValueOnce(new Response(JSON.stringify(fixture())));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(instance.recognize!(number, { budgetMs: 1000 })).resolves.toEqual({ known: false });
    await expect(instance.recognize!(number, { budgetMs: 1000 })).rejects.toMatchObject({ kind: 'schema' });
  });
  it('binds the parcel and uses the displayed clock with its per-scan offset', () => {
    const result = normalizeCarrierResult(parse(fixture(), NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-03-28T14:30:03-04:00',
      delivered_at: '2026-03-28T14:30:03-04:00', destination_country: 'US', delivery_carrier: 'usps', delivery_tracking_number: '9400100000000000000006' });
    expect(result.events).toHaveLength(26);
    expect(result.events?.[1]!.stage).toBe('out_for_delivery');
    expect(result.events?.at(-1)).toMatchObject({ stage: 'registered', time: '2026-03-03T14:30:03+08:00' });
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    expect(result.timezone).toBeUndefined();
  });

  it('reads the release from customs after the arrival at the bonded warehouse of the same second', () => {
    const parsed = (...rows: Array<[code: string, wording: string, at: string]>) => {
      const payload = fixture();
      const last = payload.data[0].tracks.at(-1);
      payload.data[0].tracks = [...rows.map(([tkCode, tkDesc, tkDateStr]) => ({ ...last, tkCode, tkDesc, tkDateStr, tkLocation: '', tkTimezone: 'UTC+02:00' })), last];
      const { current_stage, last_status_text, events } = parse(payload, NUMBER);
      return { current_stage, last_status_text, codes: events!.slice(0, rows.length).map((event) => event.provider_code) };
    };
    const arrival = (at: string): [string, string, string] => ['FPX_I_PTCO', 'Arrival of package at customs bonded warehouse.', at];
    const release = (at: string): [string, string, string] => ['FPX_I_RCUK', 'Released from customs: customs cleared.', at];
    expect(parsed(arrival('2026-03-20 11:12:13'), release('2026-03-20 11:12:13')))
      .toEqual({ current_stage: 'in_transit', last_status_text: 'Released from customs: customs cleared.', codes: ['FPX_I_RCUK', 'FPX_I_PTCO'] });
    // At instants of their own, the rows stay as 4PX dates them.
    expect(parsed(arrival('2026-03-20 11:12:14'), release('2026-03-20 11:12:13')))
      .toMatchObject({ current_stage: 'customs', codes: ['FPX_I_PTCO', 'FPX_I_RCUK'] });
    expect(parsed(release('2026-03-20 15:00:00'), arrival('2026-03-20 11:12:13')))
      .toMatchObject({ current_stage: 'in_transit', codes: ['FPX_I_RCUK', 'FPX_I_PTCO'] });
  });

  it("reads the clearance agent's receipt as transit once customs has released the parcel, and as customs before", () => {
    const received = 'Customs clearance agent received the shipment in destnation country.';
    const parsed = (...rows: Array<[code: string, wording: string]>) => {
      const payload = fixture();
      const last = payload.data[0].tracks.at(-1);
      payload.data[0].tracks = [...rows.map(([tkCode, tkDesc], index) => ({ ...last, tkCode, tkDesc, tkDateStr: `2026-03-20 1${8 - index}:00:00`, tkLocation: '', tkTimezone: 'UTC+02:00' })), last];
      const { current_stage, last_status_text, events } = parse(payload, NUMBER);
      return { current_stage, last_status_text, stages: events!.slice(0, rows.length).map((event) => event.stage) };
    };
    const agent: [string, string] = ['FPX_M_CRSD', received], release: [string, string] = ['FPX_I_RCUK', 'Released from customs: customs cleared.'];
    expect(parsed(agent, release)).toEqual({ current_stage: 'in_transit', last_status_text: received, stages: ['in_transit', 'in_transit'] });
    // Two receipts in a row, and the airport terminal's under the same code.
    expect(parsed(agent, ['FPX_M_CRSD', 'Collected from airport terminal'], release).stages).toEqual(['in_transit', 'in_transit', 'in_transit']);
    expect(parsed(agent)).toMatchObject({ current_stage: 'customs', stages: ['customs'] });
    expect(parsed(release, agent).stages).toEqual(['in_transit', 'customs']);
    // Customs took the parcel up again after its release.
    expect(parsed(agent, ['FPX_I_CC', 'Customs inspection.'], release).stages).toEqual(['customs', 'customs', 'in_transit']);
    // Under a code the map doesn't list, whose scan has no stage.
    expect(parsed(agent, ['FPX_I_XX', 'The shipment is held by customs.'], release).stages).toEqual(['customs', undefined, 'in_transit']);
    expect(parsed(agent, ['FPX_I_XX', 'Arrived at the warehouse.'], release).stages).toEqual(['in_transit', undefined, 'in_transit']);
    expect(scanTemplate('four-px', { providerCode: 'FPX_M_CRSD', description: received, stage: 'in_transit' })?.id).toBe('customs_warehouse');
    expect(scanTemplate('four-px', { providerCode: 'FPX_M_CRSD', description: received, stage: 'customs' })?.id).not.toBe('customs_warehouse');
    expect(scanTemplate('four-px', { providerCode: 'FPX_Q_AAEC', description: 'Submitted to export customs', stage: 'customs' })?.id).toBe('export_customs');
  });

  it('retains clock uncertainty and provider order when an offset is absent', () => {
    const payload = fixture();
    payload.data[0].tracks[0].tkTimezone = null;
    const result = parse(payload, NUMBER);
    expect(result.last_update).toBeNull();
    expect(result.events?.[0]).toMatchObject({ local_time: '2026-03-28T14:30:03' });
    expect(result.events?.[0]!.time).toBeUndefined();
    expect(result.delivered_at).toBeUndefined();
  });

  it('reads Swiss Post\'s relayed notice of a letter soon handed over on the sender\'s Beijing clock, as Swiss Post does', () => {
    const payload = fixture();
    const tracks = payload.data[0].tracks;
    const notice = { ...tracks.at(-5), tkCode: 'FPX_O_IR', tkDesc: 'Your shipment will shortly be handed over to the swiss post',
      tkLocation: '', tkDateStr: '2026-12-02 02:19:25', tkTimezone: 'UTC+01:00' };
    payload.data[0].tracks = [notice, ...tracks];
    const events = parse(payload, NUMBER).events!;
    expect(events.find((event) => event.description?.startsWith('Your shipment will shortly'))?.time).toBe('2026-12-02T02:19:25+08:00');
    // Another partner's relayed step keeps the zone it is labelled with.
    payload.data[0].tracks = [{ ...notice, tkDesc: 'Your shipment will shortly be handed over to the postman' }, ...tracks];
    expect(parse(payload, NUMBER).events!.find((event) => event.description?.startsWith('Your shipment will shortly'))?.time)
      .toBe('2026-12-02T02:19:25+01:00');
  });

  it('reads the order data sent to a partner on the facility\'s clock, not the partner\'s zone it is labelled with', () => {
    const payload = fixture();
    const tracks = payload.data[0].tracks;
    const transmitted = { ...tracks.at(-5), tkCode: 'FPX_O_IR', tkDesc: 'Order information has been transmitted to dpd.',
      tkDateStr: '2026-03-08 14:30:06', tkTimezone: 'UTC+02:00' };
    payload.data[0].tracks = [...tracks.slice(0, -5), transmitted, ...tracks.slice(-5)];
    const events = parse(payload, NUMBER).events!;
    expect(events.find((event) => event.description?.startsWith('Order information'))?.time).toBe('2026-03-08T14:30:06+08:00');
    // So is the wait at the origin facility for the line haul.
    const waiting = { ...transmitted, tkCode: 'FPX_O_NM', tkDesc: 'Waiting for pick up', tkDateStr: '2026-03-08 14:30:09', tkTimezone: 'UTC+03:00' };
    payload.data[0].tracks = [...tracks.slice(0, -5), waiting, transmitted, ...tracks.slice(-5)];
    expect(parse(payload, NUMBER).events!.find((event) => event.provider_code === 'FPX_O_NM')?.time).toBe('2026-03-08T14:30:09+08:00');
    payload.data[0].tracks = [...tracks.slice(0, -5), transmitted, ...tracks.slice(-5)];
    // A partner's own label keeps its zone, and without a facility scan so does the transmission.
    expect(events.find((event) => event.provider_code === 'FPX_O_IRI')?.time).toBe('2026-03-04T14:30:03-04:00');
    payload.data[0].tracks = payload.data[0].tracks.filter((raw: { tkCode: string }) => !raw.tkCode.startsWith('FPX_C_'));
    expect(parse(payload, NUMBER).events!.find((event) => event.description?.startsWith('Order information'))?.time)
      .toBe('2026-03-08T14:30:06+02:00');
  });

  it("reads 4PX's zoneless record of a return back from abroad on the facility's clock, not the destination's", () => {
    const payload = fixture();
    payload.data[0].tracks.unshift({ ...payload.data[0].tracks[0], tkCode: 'FPX_O_RTOC', tkDesc: 'Returned from overseas',
      tkDateStr: '2026-04-07 10:27:00', tkTimezone: null, tkLocation: '' });
    expect(parse(payload, NUMBER).events![0]).toMatchObject({ time: '2026-04-07T10:27:00+08:00', stage: 'returned' });
    // Without a facility scan it keeps its wall clock.
    payload.data[0].tracks = payload.data[0].tracks.filter((raw: { tkCode: string }) => !raw.tkCode.startsWith('FPX_C_'));
    expect(parse(payload, NUMBER).events![0]).toMatchObject({ local_time: '2026-04-07T10:27:00' });
  });

  it('reads the courier that carries a parcel 4PX handed back to its client as the return, until 4PX sends it out again', () => {
    const payload = fixture();
    const base = payload.data[0].tracks[0];
    const row = (tkCode: string, tkDesc: string, tkDateStr: string) => ({ ...base, tkCode, tkDesc, tkDateStr, tkTimezone: 'UTC+08:00', tkLocation: '' });
    const back = [
      row('FPX_R_RPD', '您的快件已投递，收件人：前台。', '2026-04-11 10:00:00'),
      row('FPX_O_REA', '您的快件离开【示例市】，已发往【示例区】', '2026-04-10 09:00:00'),
      row('FPX_R_LP', '您的快件在【示例市】已揽收，揽收人示例【示例市】', '2026-04-09 09:00:00'),
    ];
    const handed = row('FPX_C_BTC', 'Return to customers.', '2026-04-08 16:00:00');
    const refused = row('FPX_C_CRM', 'Hand over to airline failed-category restrictions: magnetic items', '2026-04-06 05:00:00');
    Object.assign(payload.data[0], { serverCode: 'YT0000000000001', channelContact: null });
    const read = (...tracks: unknown[]) => {
      payload.data[0].tracks = tracks;
      return parse(payload, NUMBER);
    };
    const returned = read(...back, handed, refused);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned', current_stage_source: 'carrier_map' });
    expect(returned.events!.map(({ stage }) => stage)).toEqual(['returned', 'returned', 'returned', 'returned', 'exception']);
    for (const field of ['delivered_at', 'delivery_carrier', 'delivery_tracking_number', 'courier_name']) expect(returned).not.toHaveProperty(field);
    // Its round reads as the round to the sender, whatever centre and courier the sentence names, and its centres as centres.
    const text = (description: string, stage: 'returned' | 'out_for_delivery') => scanTemplate('four-px', { providerCode: 'FPX_O_REA', description, stage })?.id;
    const round = '【示例市】您的快件已到达示例网点，正在为您派件，快递员示例';
    expect(text(round, 'returned')).toBe('out_for_delivery_to_sender');
    expect(text(round, 'out_for_delivery')).toBe('out_for_delivery');
    expect(text('您的快件离开【示例市】，已发往【示例区】', 'returned')).toBe('departed_facility');
    // Its pickup is already the sender's.
    expect(read(back[2], handed, refused)).toMatchObject({ current_stage: 'returned' });
    // Another scan of 4PX's sends the parcel out again, with the courier's number.
    const again = read(row('FPX_C_ADFF', 'Depart from facility to service provider', '2026-04-12 10:00:00'), ...back, handed, refused);
    expect(again).toMatchObject({ current_stage: 'in_transit', delivery_tracking_number: 'YT0000000000001' });
    // Without the hand-over the return's codes say so by themselves: the pickup starts the way back, the delivery is the sender's.
    expect(read(back[0], back[2], refused).events!.map(({ stage }) => stage)).toEqual(['returned', 'exception', 'exception']);
  });

  it("reads 4PX's milestones on the facility's clock when even its departure from the origin carries the destination's zone", () => {
    const payload = fixture();
    const facility = payload.data[0].tracks.filter((raw: { tkCode: string }) => raw.tkCode.startsWith('FPX_C_'));
    const row = (tkCode: string, tkDesc: string, tkDateStr: string, tkTimezone: string, tkLocation = '') =>
      ({ ...facility[0], tkCode, tkDesc, tkDateStr, tkTimezone, tkLocation });
    const relay = row('FPX_O_RR', 'Arrived at delivery depot', '2026-03-14 10:11:12', 'UTC+03:00', 'RIYADH');
    const lastMile = row('FPX_O_RR', 'Last mile pick up', '2026-03-13 02:40:00', 'UTC+03:00', 'RIYADH');
    const arrived = row('FPX_M_ATA', 'Flight arrived', '2026-03-12 03:20:00', 'UTC+03:00');
    const departed = row('FPX_M_DFOA', 'Flight departed', '2026-03-11 17:40:00', 'UTC+03:00');
    const picked = row('FPX_O_DW', 'Shipment picked', '2026-03-10 21:00:00', 'UTC+03:00', 'HongKong');
    payload.data[0].ctEndCode = 'SA';
    const read = (...tracks: unknown[]) => {
      payload.data[0].tracks = [...tracks, ...facility];
      return Object.fromEntries(parse(payload, NUMBER).events!.map((event) => [event.description, event.time]));
    };
    expect(read(relay, lastMile, arrived, departed, picked)).toMatchObject({
      // At a town in Saudi Arabia the row starts from the courier's clock there, taken for UTC.
      'Last mile pick up': '2026-03-12T18:40:00+03:00', 'Flight arrived': '2026-03-12T03:20:00+08:00',
      'Flight departed': '2026-03-11T17:40:00+08:00', 'Shipment picked': '2026-03-10T21:00:00+08:00',
      // A partner's scan with its seconds keeps the zone it comes with.
      'Arrived at delivery depot': '2026-03-14T10:11:12+03:00',
    });
    // So do the flight's rows without a code: its estimated departure comes before the departure.
    expect(read(row('', 'Estimated time of arrival', '2026-03-12 02:50:00', 'UTC+03:00'), departed,
      row('', 'Estimated time of departure', '2026-03-11 17:30:00', 'UTC+03:00'), row('', 'Goods have been loaded', '2026-03-11 09:00:00', 'UTC+03:00')))
      .toMatchObject({ 'Estimated time of arrival': '2026-03-12T02:50:00+08:00', 'Estimated time of departure': '2026-03-11T17:30:00+08:00',
        'Goods have been loaded': '2026-03-11T09:00:00+08:00' });
    // A row placed at the origin is enough, and so is the departure alone.
    expect(read(lastMile, picked)['Last mile pick up']).toBe('2026-03-12T18:40:00+03:00');
    expect(read(lastMile, departed)['Last mile pick up']).toBe('2026-03-12T18:40:00+03:00');
    // At a place it does not know, or in another country, the row stays on the facility's clock.
    expect(read({ ...lastMile, tkLocation: 'Example City' }, departed)['Last mile pick up']).toBe('2026-03-13T02:40:00+08:00');
    payload.data[0].ctEndCode = 'AE';
    expect(read(lastMile, departed)['Last mile pick up']).toBe('2026-03-13T02:40:00+08:00');
    payload.data[0].ctEndCode = 'SA';
    // A departure on the facility's zone leaves an arrival on the destination's clock.
    expect(read(lastMile, arrived, { ...departed, tkTimezone: 'UTC+08:00' })).toMatchObject({
      'Last mile pick up': '2026-03-13T02:40:00+03:00', 'Flight arrived': '2026-03-12T03:20:00+03:00' });
  });

  it("reads 4PX's copies of La Poste's arrival and transit in France as UTC, not on the Paris offset they are labelled with", () => {
    const payload = fixture();
    payload.data[0].ctEndCode = 'FR';
    const tracks = payload.data[0].tracks;
    const copy = (tkCode: string, tkDesc: string, tkDateStr: string) => ({ ...tracks.at(-5), tkCode, tkDesc, tkDateStr, tkTimezone: 'UTC+02:00' });
    payload.data[0].tracks = [
      copy('FPX_D_SD', 'Out for delivery', '2026-03-23 08:23:40'),
      copy('FPX_D_HQ', 'Transport to delivery centre', '2026-03-22 08:16:04'),
      copy('FPX_D_HQ', 'Transport to delivery centre', '2026-03-21 23:40:00'),
      copy('FPX_M_IT', 'Handled by local carrier', '2026-03-21 21:40:13'),
      copy('FPX_O_RR', 'Arrived at destination', '2026-03-21 13:49:55'),
      ...tracks.slice(-5),
    ];
    const times = () => parse(payload, NUMBER).events!.slice(0, 5).map((event) => event.time);
    // La Poste's copies keep its seconds; the transport row to the minute and the round's copy show Paris's clock.
    expect(times()).toEqual(['2026-03-23T08:23:40+02:00', '2026-03-22T08:16:04Z', '2026-03-21T23:40:00+01:00',
      '2026-03-21T21:40:13Z', '2026-03-21T13:49:55Z']);
    // Also where a departure from China under Paris's offset puts 4PX's own rows to the minute on the facility's clock.
    payload.data[0].tracks.splice(5, 0, copy('FPX_M_ATA', 'Arrival to the destination airport', '2026-03-20 21:02:00'),
      copy('FPX_M_DFOA', 'Departure from the original airport', '2026-03-20 09:41:00'));
    const facility = payload.data[0].tracks.find((track: { tkCode: string }) => track.tkCode.startsWith('FPX_C_')).tkTimezone.slice(3);
    expect(parse(payload, NUMBER).events!.slice(2, 7).map((event) => event.time)).toEqual(['2026-03-21T23:40:00+01:00',
      '2026-03-21T21:40:13Z', '2026-03-21T13:49:55Z', `2026-03-20T21:02:00${facility}`, `2026-03-20T09:41:00${facility}`]);
    payload.data[0].tracks.splice(5, 2);
    payload.data[0].ctEndCode = 'DE';
    expect(times()[1]).toBe('2026-03-22T08:16:04+02:00');
  });

  it("reads Asendia Hong Kong's label and manifest as UTC, not on the destination's offset they are labelled with", () => {
    const payload = fixture();
    const tracks = payload.data[0].tracks;
    const asendia = (tkDesc: string, tkDateStr: string) => ({ ...tracks.at(-5), tkCode: 'FPX_O_IR', tkDesc, tkDateStr,
      tkTimezone: 'UTC+02:00', tkLocation: 'Asendia Hong Kong' });
    payload.data[0].tracks = [...tracks.slice(0, -7), asendia('Manifest created', '2026-03-09 08:55:20'), ...tracks.slice(-7, -5),
      asendia('Label creation', '2026-03-08 06:30:03'), ...tracks.slice(-5)];
    const events = parse(payload, NUMBER).events!;
    // The label is made as the facility measures the parcel, at 14:30:03 +08:00.
    expect(events.filter((event) => event.location === 'Asendia Hong Kong').map((event) => event.time))
      .toEqual(['2026-03-09T08:55:20Z', '2026-03-08T06:30:03Z']);
    expect(events.find((event) => event.description === 'Label creation')?.stage).toBe('registered');
  });

  it("leaves out NZ Post's internal record, so the scan before it stays the last status", () => {
    const payload = fixture();
    const tracks = payload.data[0].tracks;
    payload.data[0].tracks = [{ ...tracks[0], tkCode: 'FPX_M_IT', tkDesc: 'Cbin internal code only', tkLocation: 'EXAMPLE DEPOT (AKL)' },
      { ...tracks[1], tkCode: '', tkDesc: 'Redel item has been sent for redelivery', tkLocation: 'EXAMPLE DEPOT (AKL)' }, ...tracks.slice(2)];
    const result = parse(payload, NUMBER);
    expect(result.last_status_text).toBe('Redel item has been sent for redelivery');
    expect(result.events!.some((event) => /internal code only/i.test(event.description ?? ''))).toBe(false);
  });

  it("keeps the stage before a partner's word that it has the item's data", () => {
    expect(statusMapAnswer({ carrier: 'four-px', providerCode: null, description: 'Information about the item received.' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
  });

  it("leaves out a partner's placeholder and GLS Spain's filed proof of delivery, unless the history holds nothing else", () => {
    for (const tkDesc of ['Common pracel status', 'Pod anotado en dst']) {
      const payload = fixture();
      const tracks = payload.data[0].tracks;
      payload.data[0].tracks = [{ ...tracks[0], tkCode: '', tkDesc }, ...tracks.slice(1)];
      const result = parse(payload, NUMBER);
      expect(result.events!.some((event) => event.description === tkDesc), tkDesc).toBe(false);
      expect(result.last_status_text, tkDesc).toBe(result.events![0]!.description);
      payload.data[0].tracks = [{ ...tracks[0], tkCode: '', tkDesc }];
      expect(parse(payload, NUMBER).events!.map((event) => event.description), tkDesc).toEqual([tkDesc]);
    }
  });

  it("reads NZ Post's parcel held at its depot until the recipient calls as a problem, though 4PX files it as in transit", () => {
    const payload = fixture();
    const tracks = payload.data[0].tracks;
    payload.data[0].tracks = [{ ...tracks[0], tkCode: 'FPX_M_IT', tkDesc: 'Hldfr8 item has been held in the depot. please contact your local branch',
      tkLocation: 'EXAMPLE BRANCH (AKL)' }, ...tracks.slice(1)];
    expect(parse(payload, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(fourPxStatus('FPX_M_IT', 'Your parcel is in transit to delivery depot')).toMatchObject({ stage: 'in_transit' });
    // Its event code goes from the words, and the map reads them alike.
    const shown = normalizeCarrierResult(parse(payload, NUMBER));
    expect(shown.last_status_text).toBe('Item has been held in the depot. please contact your local branch');
    expect(fourPxStatus('FPX_M_IT', shown.last_status_text!)).toMatchObject({ stage: 'exception' });
  });

  it("names a US partner's postcode once where 4PX writes it twice", () => {
    const payload = fixture();
    const tracks = payload.data[0].tracks;
    payload.data[0].tracks = [{ ...tracks[0], tkCode: '', tkDesc: 'Arrived at gofo regional hub', tkLocation: 'Example Town,CA,90058 90058' },
      { ...tracks[1], tkLocation: 'Example Town,TX, 75001' }, ...tracks.slice(2)];
    expect(parse(payload, NUMBER).events!.slice(0, 2).map((event) => event.location)).toEqual(['Example Town,CA,90058', 'Example Town,TX, 75001']);
  });

  it("leaves out a partner's scan listed again with UTC digits under the same offset", () => {
    const payload = fixture();
    const tracks = payload.data[0].tracks;
    // A partner's order made as the facility measures the parcel at 14:30:03 +08:00, on its clock and in UTC digits.
    const order = (tkDateStr: string) => ({ ...tracks.at(-6), tkCode: '', tkDesc: 'Order creation, order submitted, pending to receive.',
      tkDateStr, tkTimezone: 'UTC+11:00', tkLocation: '' });
    payload.data[0].tracks = [...tracks.slice(0, 20), order('2026-03-08 17:30:04'), ...tracks.slice(20, 23), order('2026-03-08 06:30:04'),
      ...tracks.slice(23)];
    const orders = () => parse(payload, NUMBER).events!.filter((event) => event.description?.startsWith('Order creation'))
      .map((event) => event.time);
    expect(orders()).toEqual(['2026-03-08T17:30:04+11:00']);
    // Without its twin, a scan keeps the offset it is labelled with.
    payload.data[0].tracks.splice(20, 1);
    expect(orders()).toEqual(['2026-03-08T06:30:04+11:00']);
  });

  describe('a fixed summer offset kept in winter', () => {
    const read = (country: string, rows: Array<[code: string, description: string, clock: string, zone: string, location?: string]>) => {
      const payload = fixture();
      const [track] = payload.data[0].tracks;
      Object.assign(payload.data[0], { ctEndCode: country, tracks: rows.map(([tkCode, tkDesc, tkDateStr, tkTimezone, tkLocation = '']) => ({
        ...track, tkCode, tkDesc, tkDateStr, tkTimezone: `UTC${tkTimezone}`, tkLocation })) });
      return parse(payload, NUMBER).events!.map((event) => event.time);
    };

    it("gives Canada Post's rows their town's clock, and its notices Ottawa's", () => {
      expect(read('CA', [
        ['FPX_S_OK', 'Delivered', '2026-12-07 09:27:41', '-04:00', 'NOWHERE IN THE GAZETTEER,CA'],
        ['FPX_O_RR', 'Item processed', '2026-12-04 19:50:55', '-04:00', 'MONTRÉAL,CA'],
        ['FPX_O_RR', 'Item processed', '2026-12-04 16:16:50', '-04:00', 'BURNABY,CA'],
        ['FPX_O_RR', 'Item arrived', '2026-12-03 16:16:50', '-04:00', 'HALIFAX,CA'],
        ['FPX_O_RR', 'Item in transit', '2026-12-03 10:00:50', '-07:00', 'BURNABY,CA'],
        ['FPX_O_IR', 'Electronic information submitted by shipper', '2026-12-02 02:21:15', '-04:00', 'BURNABY,CA'],
        ['FPX_O_RR', 'Item processed', '2026-07-02 02:21:15', '-04:00', 'MONTRÉAL,CA'],
      ])).toEqual(['2026-12-07T09:27:41-05:00', '2026-12-04T19:50:55-05:00', expect.stringMatching(/^2026-12-04T16:16:50-0[78]:00$/),
        '2026-12-03T16:16:50-04:00', '2026-12-03T10:00:50-07:00', '2026-12-02T02:21:15-05:00', '2026-07-02T02:21:15-04:00']);
      // In summer the label is Montréal's own clock, and a row without a known town takes it rather than a farther one's.
      expect(read('CA', [
        ['FPX_S_OK', 'Delivered', '2026-07-07 09:27:41', '-04:00', 'NOWHERE IN THE GAZETTEER,CA'],
        ['FPX_O_RR', 'Item processed', '2026-07-04 19:50:55', '-04:00', 'MONTRÉAL,CA'],
        ['FPX_O_RR', 'Item processed', '2026-07-03 16:16:50', '-04:00', 'BURNABY,CA'],
      ])).toEqual(['2026-07-07T09:27:41-04:00', '2026-07-04T19:50:55-04:00', '2026-07-03T16:16:50-07:00']);
    });

    it("gives a European partner's rows and the arrival airport's the winter clock there", () => {
      expect(read('GB', [
        ['FPX_S_OK', 'This parcel has been delivered to the customers letterbox', '2026-11-27 12:35:28', '+01:00'],
        ['FPX_D_AOPC', 'Arrive at overseas processing center', '2026-11-24 04:09:53', '+01:00', 'LGG'],
        // A hub in Belgium names no place either.
        ['FPX_M_ATA', 'Arrival to the destination airport', '2026-11-23 12:54:00', '+01:00'],
      ])).toEqual(['2026-11-27T12:35:28+00:00', '2026-11-24T04:09:53+01:00', '2026-11-23T12:54:00+01:00']);
      expect(read('FR', [
        ['FPX_O_MSCAN', 'The shipment is in transit to dhl', '2026-12-09 23:14:50', '+02:00'],
        ['FPX_D_STPP', 'In transit, cargo is handed over to delivery network.', '2026-12-07 14:58:39', '+02:00'],
        ['FPX_D_AOPC', 'Arrive at overseas processing center', '2026-12-07 14:26:54', '+02:00', 'CDG'],
        ['FPX_D_AOPC', 'Arrive at overseas processing center', '2026-07-07 14:26:54', '+02:00', 'CDG'],
      ])).toEqual(['2026-12-09T23:14:50+01:00', '2026-12-07T14:58:39+01:00', '2026-12-07T14:26:54+01:00', '2026-07-07T14:26:54+02:00']);
    });
  });

  describe('a partner\'s digits under an offset that is not theirs', () => {
    const rows = (order: Record<string, unknown>, scans: Array<[code: string, description: string, clock: string, zone: string, location?: string]>) => {
      const payload = fixture();
      const [track] = payload.data[0].tracks;
      Object.assign(payload.data[0], order, { tracks: scans.map(([tkCode, tkDesc, tkDateStr, tkTimezone, tkLocation = '']) => ({
        ...track, tkCode, tkDesc, tkDateStr, tkTimezone, tkLocation })) });
      return dateLocalClocks('four-px', normalizeCarrierResult(parse(payload, NUMBER))).events!
        .map((event) => new Date(event.time!).toISOString().slice(0, 16));
    };

    it("reads USPS's step between two facilities on the clock of the one the item left", () => {
      expect(rows({ ctEndCode: 'US' }, [
        ['FPX_O_RR', 'Arrived at usps facility', '2026-12-10 01:09:00', 'UTC-07:00', 'DENVER, CO 80217'],
        ['FPX_M_IT', 'In transit to next facility', '2026-12-09 18:52:00', 'UTC-05:00'],
        ['FPX_O_RR', 'Departed usps facility', '2026-12-09 05:03:00', 'UTC-08:00', 'LOS ANGELES, CA 90052'],
      ])).toEqual(['2026-12-10T08:09', '2026-12-10T02:52', '2026-12-09T13:03']);
    });

    it("reads the destination post's scans Singapore Post relays on that country's clock", () => {
      const scans: Parameters<typeof rows>[1] = [
        ['FPX_D_APC', 'Arrival at processing center', '2026-12-10 12:20:00', ''],
        ['FPX_O_RR', 'Arrival at destination', '2026-12-09 17:25:00', 'UTC+08:00'],
        ['FPX_O_RR', 'Despatched to overseas', '2026-12-08 09:37:00', 'UTC+08:00', 'INBOM'],
        ['FPX_M_DFOA', 'Linehaul departure', '2026-12-07 07:48:00', ''],
        ['FPX_C_ADFF', 'Depart from facility to service provider.', '2026-12-05 16:27:53', 'UTC+08:00', 'Nancheng'],
      ];
      const order = { ctEndCode: 'IN', serverCode: 'LT000000005SG' };
      expect(rows(order, scans)).toEqual(['2026-12-10T06:50', '2026-12-09T11:55', '2026-12-08T01:37', '2026-12-06T23:48', '2026-12-05T08:27']);
      // On another line the label is the scan's own clock.
      expect(rows({ ...order, serverCode: null }, scans)[1]).toBe('2026-12-09T09:25');
    });
  });

  it("keeps a partner's label made at its own office on that place's clock, unlike the wait at 4PX's facility", () => {
    const payload = fixture();
    const [track, ...rest] = payload.data[0].tracks;
    const row = (tkDesc: string, tkLocation: string) => ({ ...track, tkCode: 'FPX_O_NM', tkDesc, tkLocation, tkDateStr: '2026-03-12 11:03:00', tkTimezone: 'UTC-05:00' });
    payload.data[0].tracks = [row('Shipping label created', 'CHICAGO, IL 60007'), row('Waiting for pick up', ''), ...rest];
    expect(parse(payload, NUMBER).events!.slice(0, 2).map((event) => event.time)).toEqual(['2026-03-12T11:03:00-05:00', '2026-03-12T11:03:00+08:00']);
  });

  it('reads a scan whose zone is named rather than offset', () => {
    const payload = fixture();
    payload.data[0].tracks[0].tkTimezone = 'UTCAmerica/Vancouver';
    expect(parse(payload, NUMBER)).toMatchObject({ last_update: '2026-03-28T14:30:03-07:00', delivered_at: '2026-03-28T14:30:03-07:00' });
    payload.data[0].tracks[0].tkTimezone = 'UTCExample/Nowhere';
    const result = parse(payload, NUMBER);
    expect(result.events?.[0]).toMatchObject({ local_time: '2026-03-28T14:30:03' });
    expect(result.last_update).toBeNull(); expect(result.delivered_at).toBeUndefined();
    payload.data[0].tracks[0].tkTimezone = 'UTC 08:00';
    expect(() => parse(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('requires an exact unique identity rather than trusting the first parcel', () => {
    const payload = fixture();
    payload.data[0].queryCode = '4PX0000000000002CN';
    expect(() => parse(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    payload.data[0].queryCode = NUMBER;
    payload.data.push(payload.data[0]);
    expect(() => parse(payload, NUMBER)).toThrow('ambiguous');
  });

  it('recognizes only the explicit missing-item signature', () => {
    expect(() => parse(fixture('not-found'), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const payload = fixture();
    payload.data[0].tracks = [];
    expect(() => parse(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    payload.data[0].status = 7;
    payload.data[0].tracks = null;
    expect(() => parse(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse({ result: 0, data: [] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('rejects multi-package summaries and invalid scans rather than promoting an older event', () => {
    const payload = fixture();
    payload.data[0].mutiPackage = true;
    expect(() => parse(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    payload.data[0].mutiPackage = false;
    payload.data[0].tracks[0].tkDateStr = '2026-02-30 10:00:00';
    expect(() => parse(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    payload.data[0].tracks[0].tkDateStr = '2026-03-01 10:00:00';
    payload.data[0].tracks[0].tkDesc = '';
    expect(() => parse(payload, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('leaves new event codes unmapped and deduplicates repeated scans', () => {
    const payload = fixture();
    payload.data[0].tracks[0].tkCode = 'FPX_NEW';
    payload.data[0].tracks.push(payload.data[0].tracks[0]);
    const result = parse(payload, NUMBER);
    expect(result).toMatchObject({ status: 'unknown', events: expect.any(Array) });
    expect(result.current_stage).toBeUndefined();
    expect(result.events?.[0]!.stage).toBeUndefined();
    expect(result.events).toHaveLength(26);
  });

  it('keeps the package number of a routing barcode without the ZIP code before it', () => {
    const payload = fixture();
    const result = (value: unknown) => normalizeCarrierResult(parse(value, NUMBER));
    expect(JSON.stringify(result(payload))).not.toContain('42000001');
    payload.data[0].serverCode = '4200000000000000000000000000000001';
    expect(result(payload)).toMatchObject({ delivery_carrier: 'usps' });
    expect(result(payload).delivery_tracking_number).toBeUndefined();
    payload.data[0].serverCode = 'ZZ000000005GB';
    expect(result(payload).delivery_tracking_number).toBe('ZZ000000005GB');
  });

  it('names a last-mile provider only when the catalog knows it and its website agrees', () => {
    const payload = fixture(); const card = payload.data[0].channelContact;
    card.contact = '【服务商】Royal Mail\n【联系方式】\nPRIVATE_CONTACT'; card.website = 'http://www.royalmail.com/';
    expect(parse(payload, NUMBER).delivery_carrier).toBe('royal-mail');
    card.website = 'www.royalmail.com';
    expect(parse(payload, NUMBER).delivery_carrier).toBe('royal-mail');
    for (const [contact, website] of [['【服务商】Royal Mail', 'https://www.usps.com/'], ['【服务商】Example Parcels', 'https://example.invalid/'],
      ['PRIVATE_CONTACT', 'https://www.usps.com/']]) {
      card.contact = contact; card.website = website;
      expect(parse(payload, NUMBER).delivery_carrier).toBeUndefined();
    }
    payload.data[0].channelContact = null;
    expect(parse(payload, NUMBER).delivery_carrier).toBeUndefined();
  });

  it('names the owner of a partner number it answers without a contact card', () => {
    const payload = fixture(); const item = payload.data[0];
    const dhl = 'CJ999999987DE';
    Object.assign(item, { queryCode: dhl, serverCode: dhl, channelContact: null, ctStartCode: 'DE', ctEndCode: 'FR' });
    expect(parse(payload, dhl)).toMatchObject({ delivery_carrier: 'dhl', destination_country: 'FR' });
    expect(parse(payload, dhl).delivery_tracking_number).toBeUndefined();
    expect(parse(payload, dhl).canonical_tracking_number).toBe(NUMBER);
    for (const shipperCode of [dhl, null, 'OLS0000000000001']) {
      expect(parse({ ...payload, data: [{ ...item, shipperCode }] }, dhl)).not.toHaveProperty('canonical_tracking_number');
    }
    expect(deliveryHandoff('four-px', dhl, parse(payload, dhl))).toMatchObject({ carrier: 'dhl', number: dhl });
    // A postal item leaving from another country, and 4PX's own number, name no owner.
    item.ctStartCode = 'CN';
    expect(parse(payload, dhl).delivery_carrier).toBeUndefined();
    Object.assign(item, { queryCode: NUMBER, serverCode: NUMBER, ctStartCode: 'DE' });
    expect(parse(payload, NUMBER).delivery_carrier).toBeUndefined();
  });

  it('names Emile as the provider of a Canadian parcel', () => {
    const payload = fixture(); const card = payload.data[0].channelContact;
    card.contact = '【服务商】Emile\n【联系方式】\nPRIVATE_CONTACT'; card.website = 'https://www.emileps.com/';
    payload.data[0].serverCode = 'EM000000000001CA';
    expect(parse(payload, NUMBER)).toMatchObject({ delivery_carrier: 'emile', delivery_tracking_number: 'EM000000000001CA' });
  });

  it.each([
    ['FPX_D_FD', 'Delivery attempt unsuccessful', 'exception', 'failed_attempt', 'carrier_map'],
    ['FPX_D_FDIA', 'Delivery attempt (incorrect address)', 'exception', 'failed_attempt', 'carrier_map'],
    ['FPX_M_PRTS', 'Returned (incorrect address)', 'exception', 'exception', 'carrier_map'],
    ['FPX_O_RTOC', 'Returned from overseas', 'exception', 'returned', 'carrier_map'],
    ['FPX_F_ST', 'Shipment in transit', 'in_transit', 'in_transit', 'carrier_map'],
    ['FPX_D_AOPC', 'Arrive in transit center', 'in_transit', 'in_transit', 'carrier_map'],
    ['FPX_M_PT', 'Pending transportation', 'in_transit', 'in_transit', 'carrier_map'],
    ['FPX_D_DFD', 'Out from national sorting center', 'in_transit', 'in_transit', 'carrier_map'],
    ['FPX_O_DW', 'Departed from sorting center', 'in_transit', 'in_transit', 'carrier_map'],
    ['FPX_O_RC', 'Arrived at departure transport hub', 'in_transit', 'in_transit', 'carrier_map'],
    ['FPX_Q_ECC', 'Export customs clearance complete', 'in_transit', 'in_transit', 'carrier_map'],
    // China Post's rows on a line it flies: export customs, an office, and the exchange office sending the item back.
    ['FPX_Q_UEPC', '送交出口海关', 'in_transit', 'customs', 'carrier_map'],
    ['FPX_Q_AAEC', 'Submitted to export customs', 'in_transit', 'customs', 'carrier_map'],
    ['', '邮件到达【示例市国际交换站】', 'in_transit', 'in_transit', 'carrier_map'],
    ['', '【示例市国际交换站】退回', 'exception', 'exception', 'carrier_map'],
    ['FPX_C_WD', 'Hand over to airline failed-weight difference is too large', 'exception', 'exception', 'carrier_map'],
    ['FPX_C_CRLD', 'Hand over to airline failed-category restrictions: liquid', 'exception', 'exception', 'carrier_map'],
    ['FPX_C_SPQS', '4px received shipment.', 'in_transit', 'accepted', 'carrier_map'],
    ['FPX_O_IR', 'Waybill generated', 'pending', 'registered', 'carrier_map'],
    ['FPX_O_IR', 'Waybill generated for EM000000000001CA', 'pending', 'registered', 'carrier_map'],
    ['FPX_O_IR', 'The shipment item has arrived at the country of destination.', 'in_transit', 'in_transit', 'carrier_map'],
    ['FPX_O_IRI', 'Picked up by shipping partner, usps awaiting item', 'in_transit', 'accepted', 'wording:language'],
    // A US partner's pickup, arrival and departure for USPS under FPX_O_IRD, written before the flight: on the way.
    ['FPX_O_IRD', 'Picked up by shipping partner', 'in_transit', 'in_transit', 'carrier_map'],
    ['FPX_O_IRD', 'Arrived shipping partner facility', 'in_transit', 'in_transit', 'carrier_map'],
    ['FPX_O_IRD', 'Departed shipping partner facility', 'in_transit', 'in_transit', 'carrier_map'],
    ['FPX_O_IR', 'Order data transmitted', 'pending', 'registered', 'carrier_map'],
    ['FPX_O_IR', 'Package information is created in the system', 'pending', 'registered', 'carrier_map'],
    // iMile's order and its hand-over to iMile's regional centre, which 4PX relays with and without a code.
    ['FPX_O_IR', 'Order Submited.', 'pending', 'registered', 'carrier_map'],
    ['', 'Shipment delivered to iMile RDC or lastmile vendor', 'in_transit', 'in_transit', 'carrier_map'],
    ['', 'Arrived at sorting center', 'in_transit', 'in_transit', 'carrier_map'],
    ['', 'Departed GOFO regional hub', 'in_transit', 'in_transit', 'carrier_map'],
    ['', 'Ready for transit to last mile operator', 'in_transit', 'in_transit', 'carrier_map'],
    ['FPX_I_CP', 'Customs clearance in progress.', 'in_transit', 'customs', 'carrier_map'],
    ['FPX_D_SASPS', 'Parcel was handed over to pickup parcel shop_shop', 'out_for_delivery', 'ready_for_pickup', 'carrier_map'],
    // Ecoscooting's hand-over at the point, before the shop checks the parcel in.
    ['FPX_D_SASPS', 'Your package has been processed by the courier. we will notify you when it is ready for pickup at the point.', 'out_for_delivery', 'out_for_delivery', 'carrier_map'],
    ['FPX_D_SD', 'In transit', 'in_transit', 'in_transit', 'carrier_map'],
    ['FPX_D_SD', 'Scheduled for delivery', 'out_for_delivery', 'out_for_delivery', 'carrier_map'],
    // The line into China, from its Hong Kong warehouse to the courier's round.
    ['FPX_O_IR', '  您的订单信息已收到', 'pending', 'registered', 'carrier_map'],
    ['', '中国香港仓库  您的订单信息已收到', 'pending', 'registered', 'carrier_map'],
    ['FPX_F_AF', '中国香港仓库  您的包裹已揽收入库，等待出库中', 'in_transit', 'accepted', 'carrier_map'],
    ['FPX_C_INS', '中国香港仓库  库内查验完成', 'in_transit', 'in_transit', 'carrier_map'],
    ['FPX_C_PP', 'Picking the operating point', 'pending', 'registered', 'carrier_map'],
    ['FPX_M_GXLS', '干线物流服务商已提货，您的包裹正在安排干线运输', 'in_transit', 'in_transit', 'carrier_map'],
    ['FPX_M_LD', '香港  您的包裹干线陆运已出发', 'in_transit', 'in_transit', 'carrier_map'],
    ['FPX_M_LA', '您的包裹干线陆运已到达', 'in_transit', 'in_transit', 'carrier_map'],
    ['FPX_D_OFD', '【示例市】示例公司 快递员 正在为您派送', 'out_for_delivery', 'out_for_delivery', 'carrier_map'],
    // Sagawa's round in Japan, under a code no source documents.
    ['FPX_D_FAD', '配達中', 'out_for_delivery', 'out_for_delivery', 'carrier_map'],
    // A Swedish partner's facility, depot and round, in English.
    ['', 'Your parcel is on our premises', 'in_transit', 'in_transit', 'carrier_map'],
    ['', 'Your parcel arrived at our delivery depot', 'in_transit', 'in_transit', 'carrier_map'],
    ['FPX_D_FAD', 'Your parcel is out for delivery', 'out_for_delivery', 'out_for_delivery', 'carrier_map'],
  ])('reads %s "%s" as %s', (code, description, status, stage, source) => {
    const payload = fixture(); Object.assign(payload.data[0].tracks[0], { tkCode: code, tkDesc: description });
    const result = parse(payload, NUMBER);
    expect(result).toMatchObject({ status, current_stage: stage, current_stage_source: source });
    expect(result.events?.[0]).toMatchObject({ stage, stage_source: source });
  });

  it.each(['FPX_S_OK', 'FPX_S_OKSC'])("reads who signed from GLS Spain's delivery wording without the identity document, and a GLS point's signature under %s as the parcel waiting there", (pointCode) => {
    const relayed = (rows: [string, string][]) => {
      const payload = fixture();
      const tracks = payload.data[0].tracks;
      payload.data[0].tracks = [...rows.map(([tkCode, tkDesc]) => ({ ...tracks[0], tkCode, tkDesc })), ...tracks.slice(1)];
      return normalizeCarrierResult(parse(payload, NUMBER));
    };
    const home = relayed([['FPX_S_OK', 'ENTREGADO CON TIPO DE FIRMA (MANUSCRITA) DNI:PRIVATE1 NOMBRE:EXAMPLE PERSON']]);
    expect(home).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'ENTREGADO CON TIPO DE FIRMA (MANUSCRITA)',
      signed_by: 'EXAMPLE PERSON' });
    expect(home.pickup_point ?? null).toBeNull();
    const point = relayed([[pointCode, 'Entregado con tipo de firma (sin firma) DNI: NOMBRE:PS 000001 - PS Example Shop'],
      ['FPX_D_FD', 'Ausente (anotado 28/03/2026 14:30:03) -- example note'], ['', 'Facilitada solución por el cliente -- example note']]);
    expect(point).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', pickup_point: 'PS Example Shop',
      last_status_text: 'Entregado con tipo de firma (sin firma)' });
    expect(point.delivered_at ?? null).toBeNull();
    expect(point.signed_by ?? null).toBeNull();
    expect(point.events?.slice(0, 3).map(({ description, stage }) => [description, stage])).toEqual([
      ['Entregado con tipo de firma (sin firma)', 'ready_for_pickup'], ['Ausente (anotado 28/03/2026 14:30:03) -- example note', 'failed_attempt'],
      ['Facilitada solución por el cliente -- example note', undefined]]);
    expect(JSON.stringify([home, point])).not.toContain('PRIVATE');
  });

  it("names the courier of a round in China, not one of an earlier round or of a parcel that went back", () => {
    const relayed = (...rows: [string, string][]) => normalizeCarrierResult(parse(inChina(...rows), NUMBER));
    const round: [string, string] = ['FPX_D_OFD', '【示例市】示例公司 快递员 李示例(13800000000) 正在为您派送'];
    const onRound = relayed(round);
    expect(onRound).toMatchObject({ current_stage: 'out_for_delivery', courier_name: '李示例', courier_phone: '13800000000' });
    expect(viewerText(onRound)).not.toMatch(/李示例|13800000000/);
    expect(relayed(['FPX_S_OK', '快件已签收'], round)).toMatchObject({ current_stage: 'delivered', courier_name: '李示例' });
    expect(relayed(['FPX_D_SD', 'In transit'], round).courier_name ?? null).toBeNull();
    expect(relayed(['FPX_O_RTOC', 'Returned to sender'], round).courier_name ?? null).toBeNull();
  });

  it('drops a partner\'s qualifier from its wording and reads its pickup-shop record as the pickup point', () => {
    const result = parse(atShop(), NUMBER);
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Takeover by pickup parcel shop',
      pickup_point: 'example shop, exampletown' });
    expect(result.events?.slice(0, 3).map((event) => [event.description, event.stage])).toEqual([
      ['Takeover by pickup parcel shop', 'ready_for_pickup'],
      ['Parcel was handed over to pickup parcel shop', 'ready_for_pickup'],
      ['Unfortunately, consignee not present. notification was left.', 'failed_attempt'],
    ]);
    expect(result.events?.some((event) => event.description?.includes(';'))).toBe(false);
  });

  it('tells neither the point a parcel has not reached or has left nor who signed for an earlier delivery', () => {
    const payload = atShop();
    const [taken, handed, record, missed, ...before] = payload.data[0].tracks;
    const row = (tkCode: string, tkDesc: string) => ({ ...missed, tkCode, tkDesc, tkDateStr: '2026-03-28 16:00:00' });
    const read = (...tracks: unknown[]) => {
      payload.data[0].tracks = [...tracks, ...before];
      return normalizeCarrierResult(parse(payload, NUMBER));
    };
    const depot = row('', 'Your parcel arrived at our delivery depot'), round = row('FPX_D_FAD', 'Your parcel is out for delivery');
    const signed = row('FPX_S_OK', 'ENTREGADO DNI:PRIVATE1 NOMBRE:EXAMPLE PERSON'), delivered = row('FPX_S_OK', 'ENTREGADO');
    const point = 'example shop, exampletown';
    // Named at the missed delivery, before the parcel is there; then waiting, by way of the depot too, and collected.
    expect(read(record, missed)).toMatchObject({ current_stage: 'failed_attempt' });
    expect(read(record, missed)).not.toHaveProperty('pickup_point');
    expect(read(taken, handed, depot, record, missed).pickup_point).toBe(point);
    expect(read(delivered, taken, record, missed).pickup_point).toBe(point);
    expect(read(row('', 'Facilitada solución por el cliente'), taken, record, missed).pickup_point).toBe(point);
    // Sent on from there, on another round, and delivered or waiting elsewhere after that.
    for (const left of [[depot], [round], [delivered, depot], [{ ...taken, tkDateStr: '2026-03-29 10:00:00' }, depot]]) {
      expect(read(...left, taken, record, missed), left[0]!.tkDesc).not.toHaveProperty('pickup_point');
    }
    expect(read(signed).signed_by).toBe('EXAMPLE PERSON');
    for (const next of [depot, round, missed]) {
      expect(read(delivered, next, signed), next.tkDesc).toMatchObject({ current_stage: 'delivered' });
      expect(read(delivered, next, signed), next.tkDesc).not.toHaveProperty('signed_by');
    }
  });

  it('never shows a pickup-shop record as a scan, even as the newest uncoded one', () => {
    const newest = (tkDesc: string) => {
      const payload = fixture();
      const tracks = payload.data[0].tracks;
      payload.data[0].tracks = [{ ...tracks[0], tkCode: '', tkDesc, tkLocation: '', tkDateStr: '2026-03-29 09:00:00' }, ...tracks];
      return parse(payload, NUMBER);
    };
    const latest = parse(fixture(), NUMBER);
    for (const [record, point] of [
      [SHOP_RECORD.replace(/^Shop;/, 'shop;'), 'example shop, exampletown'],
      // The field names in capitals; and a record without a shop name, which names no pickup point either.
      ['shop;xx00001;example shop;xx;;exampletown;;;;;;0000_STORE_TYPE;PUDO_ID;PUDO_NAME;COUNTRY_CODE;PROVINCE;CITY', 'example shop, exampletown'],
      ['shop;xx00001;xx;;exampletown_store_type;pudo_id;country_code;province;city', undefined],
    ] as const) {
      const result = newest(record);
      expect(result.events, record).toEqual(latest.events);
      expect(result.last_status_text, record).toBe(latest.last_status_text);
      expect(result.pickup_point, record).toBe(point);
      expect(JSON.stringify(result), record).not.toMatch(/store_type|pudo_|xx00001/i);
    }
  });

  it("keeps a delivered headline after a line haul's info receipt", () => {
    const payload = fixture();
    const tracks = payload.data[0].tracks;
    payload.data[0].tracks = [{ ...tracks[0], tkCode: 'FPX_O_IR', tkDesc: 'Shipment info received', tkDateStr: '2026-03-29 09:00:00' }, ...tracks];
    expect(parse(payload, NUMBER).events?.[0]).toMatchObject({ stage: 'registered', stage_source: 'carrier_map' });
    const result = readLateRegistrations(normalizeCarrierResult(parse(payload, NUMBER)));
    expect(result.events?.[0]).toMatchObject({ description: 'Shipment info received', stage: 'registered' });
    expect(result.current_stage).toBe('delivered');
  });

  it('leaves a relayed step unstaged when its wording says nothing', () => {
    const payload = fixture(); Object.assign(payload.data[0].tracks[0], { tkCode: 'FPX_O_IR', tkDesc: 'Task assigned' });
    const result = parse(payload, NUMBER);
    expect(result.status).toBe('unknown'); expect(result.current_stage).toBeUndefined(); expect(result.events?.[0]?.stage).toBeUndefined();
  });

  it('stages the transit scans a partner relays without a code, and only those', () => {
    for (const [tkDesc, expected] of [['Your shipment has arrived at the transit destination', 'in_transit'],
      ['Your shipment has departed from the transit origin', 'in_transit'], ['Order creation, order submitted, pending to receive.', 'registered'],
      ['Export customs clearance started', 'in_transit'], ['Task assigned', undefined]] as const) {
      const payload = fixture(); Object.assign(payload.data[0].tracks[0], { tkCode: '', tkDesc });
      expect(parse(payload, NUMBER).events?.[0]?.stage, tkDesc).toBe(expected);
    }
    expect(statusMap.stage(null, 'your shipment has arrived at the transit destination')).toBe('in_transit');
    expect(statusMap.stage('FPX_NEW', 'your shipment has arrived at the transit destination')).toBeUndefined();
    expect(statusMap.stage('FPX_S_OK', 'delivered, in/at mailbox')).toBe('delivered');
    expect(statusMap.stage('FPX_D_HWTJ', 'package returned to gofo facility')).toBe('in_transit');
    expect(statusMap.stage('FPX_O_IR', 'waybill generated')).toBe('registered');
    expect(statusMap.stage('FPX_O_IR', 'waybill generated for em000000000001ca')).toBe('registered');
    expect(statusMap.stage('FPX_O_IR', 'waybill generated for the sender, picked up')).toBeUndefined();
    expect(statusMap.stage('FPX_O_IR', 'label creation')).toBe('registered');
    expect(statusMap.stage('FPX_O_IR', 'manifest created')).toBe('in_transit');
    expect(statusMap.stage('FPX_O_IR', 'parcel arrival notified')).toBe('registered');
    expect(statusMap.stage('FPX_O_IR', 'shipment info received')).toBe('registered');
    expect(statusMap.stage('FPX_O_IR', 'order submitted.')).toBe('registered');
    expect(statusMap.stage('FPX_O_IR', 'package information is created in the system')).toBe('registered');
    // Landmark Global's pre-advice for bpost and its parcel ready for transport, in 4PX's words.
    expect(statusMap.stage('FPX_O_IR', 'item deposited to local postal operator')).toBe('registered');
    expect(statusMap.stage('FPX_O_IR', 'your international parcel is ready to be handled by bpost')).toBe('in_transit');
    // Landmark Global's own words for its parcel ready for transport and its arrival at a facility.
    expect(statusMap.stage('FPX_O_IR', 'shipment ready for transport')).toBe('in_transit');
    expect(statusMap.stage('FPX_O_IR', 'arrival at facilities')).toBe('in_transit');
    expect(statusMap.stage('FPX_O_IRD', 'picked up by shipping partner')).toBe('in_transit');
    expect(statusMap.stage('FPX_O_IRD', 'synthetic partner step')).toBeUndefined();
    expect(statusMap.stage(null, 'goods have been loaded')).toBe('in_transit');
    // J&T Malaysia's scans, with the centre or the branch they name.
    expect(statusMap.stage(null, 'package is received by j&t')).toBe('in_transit');
    expect(statusMap.stage(null, 'package is arrived to transit center sample_gateway')).toBe('in_transit');
    expect(statusMap.stage(null, 'package is departing from drop point sample 100')).toBe('in_transit');
    expect(statusMap.stage(null, 'package is arrived to drop point')).toBeUndefined();
    expect(statusMap.stage(null, 'shipment info received')).toBe('registered');
    expect(statusMap.stage(null, 'export customs clearance started')).toBe('in_transit');
    expect(statusMap.stage(null, '货物电子信息已经收到')).toBe('registered');
    // Colissimo's label for the last mile, before the pickup, as 4PX writes it ("bient?t") and as Colissimo does.
    expect(statusMap.stage(null, normalizeStatusWording('Votre Colissimo va bient?t nous être confié ! Il est en cours de préparation chez votre expéditeur.'))).toBe('registered');
    expect(statusMap.stage(null, normalizeStatusWording('Votre Colissimo va bientôt nous être confié ! Il est en cours de préparation chez votre expéditeur.'))).toBe('registered');
    // A partner's pre-advice, before the parcel reaches it; a code or other words leave it to the shared rules.
    expect(statusMap.stage(null, normalizeStatusWording('Shipment received in Example systems (not arrive in Sampleland)'))).toBe('registered');
    expect(statusMap.stage('FPX_NEW', normalizeStatusWording('Shipment received in Example systems (not arrive in Sampleland)'))).toBeUndefined();
    // Under FPX_D_TDS it is the same pre-advice, and that code's other words are not read as one.
    expect(statusMap.stage('FPX_D_TDS', normalizeStatusWording('Shipment received in Example systems (not arrive in Sampleland)'))).toBe('registered');
    expect(fourPxStatus('FPX_D_TDS', 'Shipment received in Example systems (not arrive in Sampleland)')).toMatchObject({ stage: 'registered', source: 'carrier_map' });
    expect(statusMap.stage('FPX_D_TDS', 'synthetic wording')).toBeUndefined();
    // The airport's customs house releasing the cargo to the clearance agent: the clearance goes on.
    expect(fourPxStatus('FPX_I_PTCW', 'Released by custom house')).toMatchObject({ stage: 'customs', source: 'carrier_map' });
    expect(statusMap.stage(null, normalizeStatusWording('Shipment received in Example warehouse'))).toBeUndefined();
    expect(statusMap.stage('FPX_NEW', 'manifest created')).toBeUndefined();
  });

  it("reads iMile's rows after its station's name as iMile's own map does", () => {
    const track = (tkCode: string, tkDesc: string, tkDateStr: string) => ({ ...fixture().data[0].tracks[0], tkCode, tkDesc, tkDateStr });
    const stages = (...tracks: unknown[]) => {
      const payload = fixture();
      payload.data[0].tracks = [...tracks, ...payload.data[0].tracks.slice(-1)];
      const result = parse(payload, NUMBER);
      return { current: result.current_stage, events: result.events?.slice(0, tracks.length).map(({ stage, stage_source }) => [stage, stage_source]) };
    };
    const back = track('FPX_O_RR', '【Sample Station】 back to ds.', '2026-03-29 20:00:00');
    const round = track('FPX_D_SD', '【Sample Station】shipment out for delivery.', '2026-03-29 08:00:00');
    // The evening before the round, its driver is given the parcel: not out yet.
    const assigned = track('FPX_D_SD', '【Sample Station】dispatch task assigned to da.', '2026-03-28 21:00:00');
    const arrived = track('FPX_O_RR', '【Sample Station】arrived.', '2026-03-28 20:00:00');
    expect(stages(back, round, assigned, arrived)).toEqual({ current: 'failed_attempt', events: [['failed_attempt', 'carrier_map'],
      ['out_for_delivery', 'carrier_map'], ['in_transit', 'carrier_map'], ['in_transit', 'carrier_map']] });
    // A hub sending the parcel on to the delivery station.
    expect(stages(track('FPX_D_SD', '【Sample Station】shipment dispatched.', '2026-03-28 06:00:00')))
      .toEqual({ current: 'in_transit', events: [['in_transit', 'carrier_map']] });
    // After the attempt it is that attempt told again, and with no round before it no attempt at all.
    const missed = track('FPX_D_BH', 'Your shipment delivery attempt failed [parcel cannot be delivered outside business hours]', '2026-03-29 18:00:00');
    expect(stages(back, missed, round).events?.slice(0, 2)).toEqual([['failed_attempt', 'none'], ['failed_attempt', 'carrier_map']]);
    expect(stages(back, arrived)).toEqual({ current: 'in_transit', events: [['in_transit', 'carrier_map'], ['in_transit', 'carrier_map']] });
    // Shown in words, the map reads it alike.
    expect(fourPxStatus('FPX_O_RR', '【Sample Station】 Back at the delivery station.')).toMatchObject({ stage: 'failed_attempt' });
  });

  it("keeps the stage before Correios's rows relayed while the parcel is still in China", () => {
    const payload = fixture();
    const track = (code: string) => payload.data[0].tracks.find((raw: { tkCode: string }) => raw.tkCode === code);
    const declared = 'Informações enviadas para análise da autoridade aduaneira/órgãos anuentes';
    payload.data[0].tracks = [
      { ...track('FPX_C_ADFF'), tkCode: 'FPX_O_OUT', tkDesc: 'Objeto postado', tkDateStr: '2026-03-12 23:25:42', tkTimezone: 'UTC-03:00' },
      { ...track('FPX_C_ADFF'), tkCode: 'FPX_I_DR', tkDesc: declared, tkDateStr: '2026-03-11 05:09:00', tkTimezone: 'UTC-03:00' },
      track('FPX_C_ADFF'), track('FPX_C_AAF'), track('FPX_L_RPIF')];
    // Left without a stage: the map's notes say each keeps the stage of the scan before it, and the parcel reads by that scan.
    const result = readNewestStage(normalizeCarrierResult(parse(payload, NUMBER)));
    expect(result.events?.slice(0, 3).map((event) => [event.provider_code, event.stage])).toEqual([
      ['FPX_O_OUT', undefined], ['FPX_I_DR', undefined], ['FPX_C_ADFF', 'in_transit']]);
    expect(result.current_stage).toBe('in_transit');
    for (const [providerCode, description] of [['FPX_I_DR', declared], ['FPX_O_OUT', 'Objeto postado']] as const) {
      expect(statusMapAnswer({ carrier: 'four-px', providerCode, description }), providerCode)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
    }
  });

  it("keeps the stage before a flight's estimates relayed without a code, and reads the loading as transit", () => {
    const payload = fixture();
    const track = (code: string) => payload.data[0].tracks.find((raw: { tkCode: string }) => raw.tkCode === code);
    payload.data[0].tracks = [
      { ...track('FPX_C_ADFF'), tkCode: '', tkDesc: 'Estimated time of arrival', tkDateStr: '2026-03-12 20:00:00' },
      { ...track('FPX_C_ADFF'), tkCode: '', tkDesc: 'Estimated time of departure', tkDateStr: '2026-03-12 00:10:00' },
      { ...track('FPX_C_ADFF'), tkCode: '', tkDesc: 'Goods have been loaded', tkDateStr: '2026-03-11 13:00:00' },
      track('FPX_C_ADFF'), track('FPX_C_AAF'), track('FPX_L_RPIF')];
    const events = parse(payload, NUMBER).events!;
    expect(events.slice(0, 3).map((event) => [event.description, event.stage, event.stage_source])).toEqual([
      ['Estimated time of arrival', undefined, undefined], ['Estimated time of departure', undefined, undefined],
      ['Goods have been loaded', 'in_transit', 'carrier_map']]);
    for (const description of ['Estimated time of departure', 'Estimated time of arrival']) {
      expect(statusMapAnswer({ carrier: 'four-px', providerCode: null, description }), description)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/a forecast, not a movement/) });
    }
    // Under a code, the same words are not the line's notice.
    expect(statusMapAnswer({ carrier: 'four-px', providerCode: 'FPX_NEW', description: 'Estimated time of arrival' })).toEqual({ kind: 'unknown' });
  });

  it("reads a partner's failed delivery with the recipient unavailable as a failed attempt", () => {
    const payload = fixture(); Object.assign(payload.data[0].tracks[0], { tkCode: 'FPX_D_FDNC', tkDesc: 'Delivery failed-cnee unavaiable' });
    expect(parse(payload, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', current_stage_source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'four-px', providerCode: 'FPX_D_FDNC', description: 'Delivery failed-sample reason' }))
      .toEqual({ kind: 'mapped', stage: 'failed_attempt' });
  });

  it("reads Emile's round that found the business closed, its problem, its delays and its delivery as Emile's own map does", () => {
    for (const [tkCode, tkDesc, stage, emile] of [['FPX_D_FDNR', 'Delivery exception.business closed', 'failed_attempt', 'DELIVERY EXCEPTION (BUSINESS CLOSED)'],
      ['', 'Delivery exception', 'exception', 'DELIVERY EXCEPTION'],
      ['', 'Delivery may be delayed due.parcel delayed', 'in_transit', 'DELIVERY MAY BE DELAYED DUE (Parcel delayed)'],
      ['', 'Delivery may be delayed due.processing', 'in_transit', 'DELIVERY MAY BE DELAYED DUE (Processing)'],
      ['FPX_S_OKCC', 'Delivered.receiver picked up', 'delivered', 'DELIVERED (Receiver picked up)']] as const) {
      const payload = fixture(); Object.assign(payload.data[0].tracks[0], { tkCode, tkDesc });
      expect(parse(payload, NUMBER).events?.[0], tkDesc).toMatchObject({ stage, stage_source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'four-px', providerCode: tkCode || null, description: tkDesc }), tkDesc).toEqual({ kind: 'mapped', stage });
      expect(statusMapAnswer({ carrier: 'emile', providerCode: null, description: emile }), emile).toEqual({ kind: 'mapped', stage });
    }
  });

  it("reads Ecoscooting's last mile relayed without a code, and DHL's way to DHL under FPX_O_TD", () => {
    for (const [tkDesc, stage] of [['Your shipment has been processed at sorting center and ready for shipping', 'in_transit'],
      ['Your shipment has been accepted by delivery carrier', 'in_transit'], ['Your shipment is out for delivery', 'out_for_delivery'],
      ['Your shipment delivery attempt failed [Sample reason]', 'failed_attempt']] as const) {
      const payload = fixture(); Object.assign(payload.data[0].tracks[0], { tkCode: '', tkDesc });
      expect(parse(payload, NUMBER).events?.[0]?.stage, tkDesc).toBe(stage);
      expect(statusMapAnswer({ carrier: 'four-px', providerCode: null, description: tkDesc }), tkDesc).toEqual({ kind: 'mapped', stage });
    }
    expect(statusMap.stage(null, 'your shipment delivery attempt failed')).toBeUndefined();
    expect(statusMap.stage('FPX_O_TD', 'the shipment is in transit to dhl')).toBe('in_transit');
    // The closing full stop comes and goes, under a code and without one; a code's own meaning still counts for other words.
    for (const [code, wording] of [['FPX_O_TD', 'the shipment is in transit to dhl.'], ['FPX_O_MSCAN', 'the shipment is in transit to dhl.'], [null, 'the shipment is in transit to dhl.'],
      ['FPX_D_SD', 'in transit.']] as const) expect(statusMap.stage(code, wording), `${code}: ${wording}`).toBe('in_transit');
    expect(fourPxStatus('FPX_O_TD', 'The shipment is in transit to dhl.')).toMatchObject({ stage: 'in_transit', source: 'carrier_map' });
    expect(statusMap.stage('FPX_D_SD', 'synthetic round.')).toBe('out_for_delivery');
    for (const [description, stage] of [['Parcel arrival notified.', 'registered'], ['Order processed by shipper.', 'registered'], ['Order submitted', 'registered'],
      ['Picked up by shipping partner.', 'in_transit']] as const) expect(fourPxStatus('FPX_O_IR', description), description).toMatchObject({ stage, source: 'carrier_map' });
    expect(statusMap.stage('FPX_O_TD', 'synthetic partner step')).toBeUndefined();
    expect(statusMapAnswer({ carrier: 'four-px', providerCode: null, description: 'Customs data received – Shipment on route to destination country' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
  });

  it("reads GLS Spain's and Evri's rows by what they say, and leaves GLS Spain's desk work without a stage", () => {
    for (const [tkCode, tkDesc, stage] of [['FPX_O_IR', 'Grabado', 'registered'], ['FPX_D_SD', 'En plataforma de destino', 'in_transit'],
      ['FPX_D_FAD', 'En reparto', 'out_for_delivery'], ['FPX_D_FAD', 'Ausente (anotado 28/03/2026 14:30:03) --', 'failed_attempt'],
      ['FPX_O_IRD', 'Accepted by evri gateway', 'in_transit'], ['FPX_O_IRO', 'Collected by evri', 'in_transit'],
      // The sender's processing, before the pickup, and Colissimo's sites in France.
      ['FPX_O_IR', 'Order processed by shipper', 'registered'], ['FPX_M_TD', 'Votre colis est en transit sur nos plateformes logistiques.', 'in_transit'],
      ['', 'Votre colissimo est en cours de traitement sur le site de tri local.', 'in_transit'],
      // Česká pošta's reminder that the parcel still waits at its post office.
      ['', 'Sms alert for the addressee - forthcoming end of collection time.', 'ready_for_pickup']] as const) {
      const payload = fixture(); Object.assign(payload.data[0].tracks[0], { tkCode, tkDesc });
      expect(parse(payload, NUMBER).events?.[0], tkDesc).toMatchObject({ stage, stage_source: 'carrier_map' });
      expect(statusMapAnswer({ carrier: 'four-px', providerCode: tkCode, description: tkDesc }), tkDesc).toEqual({ kind: 'mapped', stage });
    }
    for (const description of ['Retener a espera de solucion', 'Solucionada por usuario', 'Facilitada solución por el cliente -- example note', 'Pod anotado en dst',
      // Česká pošta's message to the recipient, relayed without a code.
      'Sms alert for the addressee - consignment delivery date.']) {
      expect(statusMapAnswer({ carrier: 'four-px', providerCode: null, description }), description)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
    }
    expect(statusMap.stage('FPX_D_FAD', 'ausentes')).toBeUndefined();
  });

  it('reads a pickup listed after the facility sent the parcel to the partner as the partner collecting it', () => {
    const payload = fixture();
    const track = (code: string) => payload.data[0].tracks.find((raw: { tkCode: string }) => raw.tkCode === code);
    // 4PX's own pickup from the seller, before its facility measures the parcel, stays the acceptance.
    expect(parse(payload, NUMBER).events?.find((event) => event.provider_code === 'FPX_C_SPLS')?.stage).toBe('accepted');
    payload.data[0].tracks = [{ ...track('FPX_C_SPLS'), tkDateStr: '2026-03-10 01:57:00' }, track('FPX_C_ADFF'), track('FPX_C_AAF'), track('FPX_L_RPIF')];
    const result = parse(payload, NUMBER);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map' });
    expect(result.events?.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'in_transit', 'registered']);
  });

  it('proves the declared capabilities using the synthetic response', () => {
    const result = parse(fixture(), NUMBER);
    const partnerNumber = 'CJ999999987DE';
    const payload = fixture(); Object.assign(payload.data[0], { queryCode: partnerNumber, serverCode: partnerNumber });
    const byPartner = parse(payload, partnerNumber);
    const checks: Record<string, boolean> = { history: Boolean(result.events?.length), location: Boolean(result.events?.some((event) => event.location)), delivered_at: Boolean(result.delivered_at),
      provider_code: Boolean(result.events?.every((event) => event.provider_code)), delivery_partner: Boolean(result.delivery_carrier),
      delivery_tracking_number: Boolean(result.delivery_tracking_number), pickup_point: Boolean(parse(atShop(), NUMBER).pickup_point),
      canonical_tracking_number: Boolean(byPartner.canonical_tracking_number),
      signed_by: Boolean(parse(inChina(['FPX_S_OK', 'ENTREGADO CON TIPO DE FIRMA (MANUSCRITA) DNI: NOMBRE:EXAMPLE PERSON']), NUMBER).signed_by) };
    const { courier_name, courier_phone } = parse(inChina(['FPX_D_OFD', '快递员 李示例(13800000000) 正在为您派送']), NUMBER);
    Object.assign(checks, { courier_name: Boolean(courier_name), courier_phone: Boolean(courier_phone) });
    const metadata = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'));
    for (const capability of metadata.capabilities) expect(checks[capability], capability).toBe(true);
  });
});

describe('4PX retrieval', () => {
  it('makes one fresh anonymous bounded request and records the direct step', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(fixture())));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder });
    await instance.track({ number: '4px 0000000000001 cn' });
    await instance.track({ number: NUMBER });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://track.4px.com/track/v2/front/listTrackV3');
    expect(JSON.parse(String(init?.body))).toEqual({ queryCodes: [NUMBER], language: 'en-us', translateLanguage: '' });
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store' });
    expect(new Headers(init?.headers).has('Cookie')).toBe(false);
    expect(new Headers(init?.headers).has('Authorization')).toBe(false);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'four-px', step: 'direct', outcome: 'ok' }));
  });

  it.each([[404, 'transport'], [410, 'transport'], [403, 'challenge'], [429, 'rate_limited'], [503, 'maintenance']])('classifies HTTP %s separately from a missing parcel', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('failure', { status: Number(status) }));
    await expect(new FourPxTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('enforces size and budget limits and propagates cancellation', async () => {
    const huge = vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(1_000_001)));
    await expect(new FourPxTracker({ fetcher: huge }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
    const slow = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      await new Promise<void>((resolve) => init?.signal?.addEventListener('abort', () => resolve(), { once: true }));
      init?.signal?.throwIfAborted();
      return new Response('{}');
    });
    await expect(new FourPxTracker({ fetcher: slow }).fetch(NUMBER, { budgetMs: 10.5 })).rejects.toMatchObject({ kind: 'transport' });
    const unused = vi.fn<typeof fetch>();
    await expect(new FourPxTracker({ fetcher: unused }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    await expect(new FourPxTracker({ fetcher: unused }).fetch('bad&query=number')).rejects.toThrow(InvalidInputError);
    // The adapter refuses it before its lookup starts, so an ended signal does not hide it.
    await expect(adapter({ fetcher: unused, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER })
      .track({ number: 'bad&query=number' }, { signal: AbortSignal.abort() })).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(unused).not.toHaveBeenCalled();
  });
});
