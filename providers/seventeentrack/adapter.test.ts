// @vitest-environment node
import { DateTime } from 'luxon';
import { readFileSync } from 'node:fs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { carrierErrorKind, NoHistoryError } from '../../core/errors/index.js';
import { hasPrivateDeliveryDetails } from '../../core/status/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/index.js';
import { universalCarrierHints } from '../shared/hints.js';
import { adapter, parse17TrackResponse, SeventeenTrackTracker } from './adapter.js';

const number = 'ZZ12345678900';
const API = 'https://t.17track.net/track/restapi';
interface Payload { meta: { code: number }; shipments: Record<string, unknown>[] }
const delivered = JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8')) as Payload;
const history = (value = number): Payload => ({ ...delivered, shipments: [{ ...delivered.shipments[0], number: value }] });
const noHistory = (value = number): Payload => ({ meta: { code: 200 }, shipments: [{ number: value, code: 400, shipment: null }] });
const postalHistory = (events: Record<string, unknown>[], status = 'Expired'): Payload => ({
  meta: { code: 200 }, shipments: [{ number, code: 200, shipment: {
    latest_status: { status, sub_status: `${status}_Other` },
    tracking: { providers: [{ provider: { key: 3011, name: 'China Post' }, events }] },
  } }],
});
const postalScan = (sub_status: string, description = '邮件运输中') => ({
  time_iso: '2026-09-20T12:22:00+08:00', time_utc: '2026-09-20T04:22:00Z',
  time_raw: { date: '2026-09-20', time: '12:22:00', timezone: null }, description, stage: null, sub_status,
});
const thrown = (run: () => unknown): unknown => {
  try { run(); } catch (error) { return error; }
  return null;
};

const captured = (data: unknown, overrides: Record<string, unknown> = {}) => new Response(JSON.stringify({
  url: `https://t.17track.net/en#nums=${number}`, html: '<html></html>', statusCode: 200, tier: 3,
  capturedResponses: [{ url: API, body: JSON.stringify(data), status: 200, truncated: false, base64Encoded: false }],
  ...overrides,
}));

function tracker(fetcher: typeof fetch, trawlUrl = 'http://browser.test') {
  return new SeventeenTrackTracker({ trawl: new TrawlClient(trawlUrl, fetcher) });
}

describe('17TRACK result parsing', () => {
  it.each(['Not delivered to sender', 'Will be delivered back to sender', 'May have been delivered to the sender',
    "Wasn't delivered back to shipper", 'To be delivered to the shipper', 'Being delivered back to sender', 'Will not be delivered to sender'])(
    'does not complete sender delivery from %s without a provider status', description => {
      const result = parse17TrackResponse(postalHistory([postalScan('', description)]), number);
      expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', events: [{ stage: 'exception' }] });
      expect(result.delivered_at).toBeUndefined();
    },
  );

  it.each(['Delivered back to sender', 'Delivered to the shipper', 'Has been delivered back to the sender',
    'The item was not delivered and has been returned to sender'])(
    'keeps affirmative completed sender delivery from %s without a provider status', description => {
      const result = parse17TrackResponse(postalHistory([postalScan('', description)]), number);
      expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', events: [{ stage: 'returned' }] });
    },
  );
  it("keeps the carrier's delivery estimate 17TRACK relays as days, not its own forecast or one on a delivered parcel", () => {
    const scan = (sub_status: string, description: string, time_iso: string) => ({ time_iso, description, stage: null, sub_status });
    const moving = scan('InTransit_Arrival', 'Arrived at facility', '2026-10-20T08:15:00-06:00');
    const reply = (estimate: unknown, events: unknown[] = [moving]): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, time_metrics: { days_of_transit: 3, estimated_delivery_date: estimate },
        tracking: { providers: [{ provider: { key: 100003, name: 'Example Express' }, events }] } } }] });
    const estimate = (value: unknown) => {
      const { expected_delivery, expected_delivery_from } = parse17TrackResponse(reply(value), number);
      return { expected_delivery, expected_delivery_from };
    };
    // A range on the carrier's clock keeps its days; one day stays one day, its placeholder time dropped.
    expect(estimate({ source: 'Official', from: '2026-11-05T08:00:00-06:00', to: '2026-11-07T20:00:00-06:00' }))
      .toEqual({ expected_delivery: '2026-11-07', expected_delivery_from: '2026-11-05' });
    expect(estimate({ source: 'Official', from: '2026-11-05T00:00:00-06:00', to: '2026-11-05T00:00:00-06:00' }))
      .toEqual({ expected_delivery: '2026-11-05', expected_delivery_from: undefined });
    expect(estimate({ source: 'Official', from: null, to: '2026-11-06' })).toEqual({ expected_delivery: '2026-11-06', expected_delivery_from: undefined });
    // 17TRACK's own forecast from similar parcels, an unnamed source, a bound alone or an unreadable one is no carrier date.
    for (const value of [{ source: '17TRACK', from: '2026-11-05T00:00:00-06:00', to: '2026-11-07T00:00:00-06:00' },
      { source: null, from: '2026-11-05', to: '2026-11-07' }, { source: 'Official', from: '2026-11-05', to: null },
      { source: 'Official', from: null, to: 'soon' }, { source: 'Official', from: '2026-11-08', to: '2026-11-07' }, null]) {
      expect(estimate(value)).toEqual({ expected_delivery: null, expected_delivery_from: undefined });
    }
    // Once the parcel is delivered or back with its sender, the carrier's estimate no longer holds.
    const official = { source: 'Official', from: '2026-11-05', to: '2026-11-07' };
    for (const done of [scan('Delivered_Other', 'Delivered', '2026-10-22T10:00:00-06:00'), scan('Exception_Returned', 'Returned to sender', '2026-10-22T10:00:00-06:00')]) {
      expect(parse17TrackResponse(reply(official, [done, moving]), number)).toMatchObject({ expected_delivery: null });
      expect(parse17TrackResponse(reply(official, [done, moving]), number)).not.toHaveProperty('expected_delivery_from');
    }
  });
  it("tells the country the parcel goes to, where 17TRACK names one", () => {
    const to = (address: Record<string, unknown> | null) => {
      const base = history().shipments[0]!;
      return parse17TrackResponse({ meta: { code: 200 }, shipments: [{ ...base, shipment: { ...base.shipment as Record<string, unknown>,
        shipping_info: { shipper_address: { country: 'CN' }, recipient_address: address } } }] }, number).destination_country;
    };
    expect(to({ country: 'MX', city: null, postal_code: null })).toBe('MX');
    for (const none of [null, {}, { country: null }, { country: 'Mexico' }]) expect(to(none)).toBeUndefined();
  });
  it('reads the country the parcel goes to in a scan of its arrival there, where 17TRACK names none', () => {
    const to = (scans: [string, string][], recipient: string | null = null) => parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country: recipient } },
        tracking: { providers: [{ provider: { key: 100003, name: 'Example Express' }, events: scans.map(([description, location], index) => (
          { time_iso: `2026-10-2${9 - index}T08:15:00+08:00`, description, location, stage: null, sub_status: 'InTransit_Other' })) }] } } }] }, number).destination_country;
    for (const wording of ['Arrive in the destination country', 'Arrive at the destination country', 'Arriving at the destination country', 'The goods have arrived at the destination country',
      'Arrived at the designated destination,', 'Arrived at regional destination facility']) {
      expect(to([['Customs inspection', 'NL'], [wording, 'NL'], ['Shipment departed from airport', 'Shenzhen']]), wording).toBe('NL');
    }
    expect(to([['Arrive in the destination country', 'NL']], 'BE')).toBe('BE');
    // An airport is a gateway to the rest of Europe, not so in the United States.
    expect(to([['Arrive at the destination international airport', 'US']])).toBe('US');
    expect(to([['Arrive at the destination international airport', 'NL']])).toBeUndefined();
    // The line's hub, which the parcel left for another country, is no destination.
    expect(to([['Out for delivery', 'Berlin, DE'], ['Arrived at the delivery depot', 'Berlin, DE'], ['Arrive in the destination country', 'BE']])).toBeUndefined();
    expect(to([['Out for delivery', 'Utrecht, NL'], ['Arrive in the destination country', 'NL'], ['Handed over to the airline', 'Liege, BE']])).toBe('NL');
    expect(to([['Out for delivery', 'Los Angeles, CA'], ['Arrive in the destination country', 'US']])).toBe('US');
    // A town, another step's country, or two countries say nothing certain.
    for (const scans of [[['Arrive in the destination country', 'Schiphol']], [['Send it to the next stop', 'NL']],
      [['Arrive in the destination country', 'CN'], ['Arrive in the destination country', 'NL']]] as [string, string][][]) expect(to(scans)).toBeUndefined();
  });
  it("reads a forwarder's warehouse taking the parcel in as its acceptance, under the generic transit code", () => {
    expect(parse17TrackResponse(postalHistory([postalScan('InTransit_Other', 'The package has arrived at the warehouse and scanning is complete')]), number).events?.[0])
      .toMatchObject({ stage: 'accepted' });
  });
  it("tells the weight in kilograms and the carrier's service, where 17TRACK has them", () => {
    const facts = (misc: Record<string, unknown> | null) => {
      const base = history().shipments[0]!;
      const { weight_kg, service_name } = parse17TrackResponse({ meta: { code: 200 },
        shipments: [{ ...base, shipment: { ...base.shipment as Record<string, unknown>, misc_info: misc } }] }, number);
      return [weight_kg, service_name];
    };
    expect(facts({ weight_raw: '1.85 LB', weight_kg: '0.84', service_type: 'Expedited Parcels' })).toEqual([0.84, 'Expedited Parcels']);
    // A weight without its unit is not turned into kilograms.
    for (const none of [null, {}, { weight_raw: '400', weight_kg: null, service_type: '' }, { weight_kg: 'n/a', service_type: '12' }]) {
      expect(facts(none)).toEqual([undefined, undefined]);
    }
  });
  it("keeps the last mile's number 17TRACK lists, with the carrier it names or whose high rule alone claims it", () => {
    const local = (misc: Record<string, unknown>, recipient?: string): Payload => {
      const base = history().shipments[0]!;
      const shipment = base.shipment as Record<string, unknown>;
      return { meta: { code: 200 }, shipments: [{ ...base, shipment: { ...shipment, misc_info: misc,
        ...(recipient ? { shipping_info: { recipient_address: { country: recipient } } } : {}) } }] };
    };
    const code = '5PZZ0000000A1';
    expect(parse17TrackResponse(local({ local_number: code, local_provider: null, local_key: 0 }), number))
      .toMatchObject({ delivery_carrier: 'poste-italiane', delivery_tracking_number: code });
    expect(parse17TrackResponse(local({ local_number: '5pzz 0000000a1', local_key: 9071 }, 'IT'), number))
      .toMatchObject({ delivery_carrier: 'poste-italiane', delivery_tracking_number: code });
    // A carrier named whose rule does not claim the number, a recipient outside the only carrier's
    // countries, the number asked and a number several carriers' rules fit name none.
    const none: [Record<string, unknown>, string?][] = [[{ local_number: code, local_key: 100072 }],
      [{ local_number: code, local_provider: 'Colissimo' }], [{ local_number: code }, 'FR'], [{ local_number: number }],
      [{ local_number: `ZZ${'12345'.repeat(2)}` }], [{ local_number: null }]];
    for (const [misc, recipient] of none) {
      const result = parse17TrackResponse(local(misc, recipient), number);
      expect([result.delivery_carrier, result.delivery_tracking_number]).toEqual([undefined, undefined]);
    }
  });

  it("gives China Post's notice of a longer delivery time no stage, though 17TRACK files it under generic transit", () => {
    const notice = '受台风天气影响，邮件时限可能有所延长，我们正全力协调资源加快处理，请您耐心等待，由此给您带来的不便敬请谅解';
    const result = parse17TrackResponse(postalHistory([postalScan('InTransit_Other', notice)]), number);
    expect(result.events?.[0]).toMatchObject({ description: 'Delivery may take longer because of bad weather', stage: 'pending', stage_source: 'none' });
    expect(statusMapAnswer({ carrier: 'unknown', providerCode: 'InTransit_Other', description: result.events![0]!.description! }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/not a scan/) });
    expect(parse17TrackResponse(postalHistory([postalScan('InTransit_Other')]), number).events?.[0]).toMatchObject({ stage: 'in_transit' });
  });
  it("reads the last mile's receipt 17TRACK files as local pickup in transit, unless its wording says more", () => {
    const received = parse17TrackResponse(postalHistory([postalScan('InTransit_LocalPickedUp', 'El paquete ha sido recibido.')]), number);
    expect(received.events?.[0]).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map', provider_code: 'InTransit_LocalPickedUp' });
    const round = parse17TrackResponse(postalHistory([postalScan('InTransit_LocalPickedUp', 'Out for delivery')]), number);
    expect(round.events?.[0]).toMatchObject({ stage: 'out_for_delivery' });
  });
  it("gives DPD Poland's notices to the recipient no stage, though 17TRACK files them under the round's code", () => {
    const result = parse17TrackResponse(postalHistory([postalScan('OutForDelivery_Other', 'Mail notification')]), number);
    expect(result.events?.[0]).toMatchObject({ description: 'Mail notification', stage: 'pending', stage_source: 'none' });
  });

  it("reads China Post's customs step filed under the delivery round's code by its wording", () => {
    for (const [description, stage] of [['Import allowed by destination customs', 'in_transit'], ['Held by import customs abroad for inspection', 'customs']] as const) {
      expect(parse17TrackResponse(postalHistory([postalScan('OutForDelivery_Other', description)]), number).events?.[0], description)
        .toMatchObject({ description, stage });
    }
    expect(parse17TrackResponse(postalHistory([postalScan('OutForDelivery_Other', 'Out for delivery')]), number).events?.[0])
      .toMatchObject({ stage: 'out_for_delivery' });
  });

  it("reads China Post's unanswered round filed under the delivery round's code as the failed attempt it tells", () => {
    for (const description of ['收件人详细地址待确认，待10月18日与收件人再次联系，如有疑问请电联快递员，服务热线11183。', '投递失败，待再次派送']) {
      expect(parse17TrackResponse(postalHistory([postalScan('OutForDelivery_Other', description)]), number).events?.[0], description)
        .toMatchObject({ stage: 'failed_attempt', stage_source: 'wording:language' });
      expect(statusMapAnswer({ carrier: 'unknown', providerCode: 'OutForDelivery_Other', description }), description).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    }
    expect(parse17TrackResponse(postalHistory([postalScan('OutForDelivery_Other', '邮件正在派送中，请耐心等待，保持电话畅通，准备签收')]), number).events?.[0])
      .toMatchObject({ stage: 'out_for_delivery' });
  });

  it("reads JD Logistics's rows filed under the round's code by what they say: delivered, put off or not out yet", () => {
    const fresh = '【生鲜快件提醒】您的生鲜快件';
    for (const [description, stage] of [
      [`${fresh}已送达，签收后第一时间开箱验视并放入冰箱储存。快递员：示例，联系电话：00000000000`, 'delivered'],
      ['快递员未成功联系上您，最新的派送时间是【2030-01-06 19:00】。如需更改时间，请及时联系快递员：示例00000000000 ，感谢您的配合！', 'in_transit'],
      ['已与收件人约定新的派送时间（2030-01-06 20:00），待再次派送，快递员电话：00000000000', 'in_transit'],
      ['收件人地址休假停止办公，预计下次派送时间：2030-01-07 17:00，快递员：示例，联系电话：00000000000', 'failed_attempt'],
      ['您的快件已到达【示例站】，电话：00000000000', 'in_transit'], ['您的快件已到达【示例站】', 'in_transit'],
      ['示例集货分拣中心分拣中心已收箱，箱号BC0000000000', 'in_transit'],
      ['您的快件已到达【示例校园服务站】，联系电话：00000000000，请凭取件码及时取件', 'ready_for_pickup'],
      // The round itself, whose advice names the signature to come, and the courier's call before the door.
      [`${fresh}正在派送中，请当面签收，签收后第一时间开箱验视并放入冰箱储存。（快递员：示例，联系电话：00000000000）`, 'out_for_delivery'],
      ['快递员已于09:24:34电话联系您，此单为生鲜快件，后续会依据电话沟通内容进行操作', 'out_for_delivery'],
      ['您的快件已到达【示例中转仓】，仓库正在验收中，分拣完成后将为您送货进村', 'out_for_delivery'],
    ] as const) {
      expect(parse17TrackResponse(postalHistory([postalScan('OutForDelivery_Other', description)]), number).events?.[0], description).toMatchObject({ stage });
      expect(statusMapAnswer({ carrier: 'unknown', providerCode: 'OutForDelivery_Other', description }), description).toEqual({ kind: 'mapped', stage });
    }
  });

  it("reads Israel Post's missed round in Hebrew, filed under the round's code, as the failed attempt", () => {
    for (const description of ['התבצע נסיון מסירה .', 'מחלקת דוורים לדוגמה, לדוגמה - הושארה הודעה והפריט יועבר למסירה ביחידת הדואר',
      'מחלקת דוורים לדוגמה, לדוגמה - הושארה הודעה/נשלח מסרון לנמען והפריט יועבר למסירה ביחידת הדואר']) {
      expect(parse17TrackResponse(postalHistory([postalScan('OutForDelivery_Other', description)]), number).events?.[0], description)
        .toMatchObject({ stage: 'failed_attempt', stage_source: 'wording:language' });
      expect(statusMapAnswer({ carrier: 'unknown', providerCode: 'OutForDelivery_Other', description }), description).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    }
    // The courier with the item is the round.
    expect(parse17TrackResponse(postalHistory([postalScan('OutForDelivery_Other', 'קו עסקים מוקד שליחים לדוגמה, הועבר לשליח')]), number).events?.[0])
      .toMatchObject({ stage: 'out_for_delivery' });
  });

  it("reads the attempt that ended a round as the failed attempt, filed under the round's code or as the pickup point", () => {
    for (const [code, description] of [['AvailableForPickup_Other', 'Delivery attempted, not delivered'],
      ['OutForDelivery_Other', 'No access to the premises or housing estate closed']] as const) {
      expect(parse17TrackResponse(postalHistory([postalScan(code, description)]), number).events?.[0], description)
        .toMatchObject({ stage: 'failed_attempt', stage_source: 'wording:language' });
      expect(statusMapAnswer({ carrier: 'unknown', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    }
  });

  it("reads the item waiting at Israel Post's unit or in a locker, filed under the round's code or as transit, as ready for pickup", () => {
    for (const description of ['סניף לדוגמה, לדוגמה - הגיע ליחידה לשם מסירתו לנמען', 'מרכז מסירה לדוגמה (בית עסק) , לדוגמה - נשלח מסרון הגעה ליחידה',
      'Drop at locker/drop at storage']) {
      for (const code of ['OutForDelivery_Other', 'InTransit_Other', 'InTransit_TransportArrived']) {
        expect(parse17TrackResponse(postalHistory([postalScan(code, description)]), number).events?.[0], `${code} ${description}`)
          .toMatchObject({ stage: 'ready_for_pickup', stage_source: 'wording:language' });
        expect(statusMapAnswer({ carrier: 'unknown', providerCode: code, description }), `${code} ${description}`).toEqual({ kind: 'mapped', stage: 'ready_for_pickup' });
      }
    }
  });

  it("reads JD Logistics's collection still to come as no pickup yet, though 17TRACK files it as one or in transit", () => {
    for (const [code, description] of [['InTransit_PickedUp', '正在为您寻找更合适的快递员，如有疑问请联系【示例站】'], ['InTransit_Other', '您的快件将由司机示例上门取件，联系电话：10000000000'],
      ['InTransit_Other', '寄件人正在准备货物，预计下次取件时间：2026-05-04 23:00-2026-05-05 00:00']] as const) {
      expect(parse17TrackResponse(postalHistory([postalScan(code, description)]), number).events?.[0], description)
        .toMatchObject({ stage: 'registered', stage_source: 'wording:language' });
      expect(statusMapAnswer({ carrier: 'unknown', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage: 'registered' });
    }
    expect(parse17TrackResponse(postalHistory([postalScan('InTransit_PickedUp', '京东快递已收取快件')]), number).events?.[0]).toMatchObject({ stage: 'accepted' });
  });

  it("reads legs between offices filed under the delivery round's code by their wording", () => {
    for (const description of ['In transport', 'Arrival at inward office of exchange (Poland)', 'Send it to the next stop',
      'Item has left OE for domestic channels (OE)', 'המשלוח שוחרר מפיקוח המכס והועבר להמשך טיפול',
      'מחלקת דוורים לדוגמה, לדוגמה - יועבר למסירה ביחידת הדואר']) {
      expect(parse17TrackResponse(postalHistory([postalScan('OutForDelivery_Other', description)]), number).events?.[0], description)
        .toMatchObject({ description, stage: 'in_transit' });
    }
    expect(parse17TrackResponse(postalHistory([postalScan('OutForDelivery_Other', 'In transport to the addressee')]), number).events?.[0])
      .toMatchObject({ stage: 'out_for_delivery' });
  });

  it("reads TipTop's hand-over to the local post and that post's hub and depot, filed under the round's code, in transit", () => {
    for (const description of ['Delivered to the local post office for delivery', 'We’re processing your parcel at our hub',
      "Your parcel is at the delivery depot and we'll let you know when it's out for delivery"]) {
      expect(parse17TrackResponse(postalHistory([postalScan('OutForDelivery_Other', description)]), number).events?.[0], description)
        .toMatchObject({ description, stage: 'in_transit', stage_source: 'wording:language' });
      expect(statusMapAnswer({ carrier: 'unknown', providerCode: 'OutForDelivery_Other', description }), description)
        .toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // Filed under the delivery's code, the hand-over to the post is no delivery to the recipient either.
    expect(parse17TrackResponse(postalHistory([postalScan('Delivered_Other', 'Delivered to the local post office for delivery')]), number).events?.[0])
      .toMatchObject({ stage: 'in_transit' });
  });

  it('reads a leg of the journey in transit, whatever main status 17TRACK carried over to it from the scan before', () => {
    // First Line's airline problem is filed as a failed delivery, and so are the flight's scans after it.
    const flight = parse17TrackResponse(postalHistory([postalScan('DeliveryFailure_Other', 'Airline Handover Exception'),
      postalScan('DeliveryFailure_Other', 'Departed from Origin Airport'), postalScan('DeliveryFailure_Other', 'Arrived at Destination Airport'),
      postalScan('DeliveryFailure_Other', 'In transit')]), number).events ?? [];
    expect(flight.map(({ description, stage }) => [description, stage]).sort()).toEqual([['Airline Handover Exception', 'exception'],
      ['Arrived at Destination Airport', 'in_transit'], ['Departed from Origin Airport', 'in_transit'], ['In transit', 'in_transit']]);
    for (const [code, description] of [['OutForDelivery_Other', 'Arrive in the destination country'], ['OutForDelivery_Other', '境外进口海关放行'],
      ['OutForDelivery_Other', 'Processing at Designated Facility(中文:Processing at Designated Facility)'], ['OutForDelivery_Other', 'ARRIVE TRANSITHUB'],
      ['OutForDelivery_Other', 'Delay in transit(中文:Delay in transit)'], ['OutForDelivery_Other', 'The package is in transit'],
      ['DeliveryFailure_Other', 'Shipment ready to be delivered on the next working day'], ['DeliveryFailure_NoBody', 'Your shipment is on its way to DHL ServicePoint'],
      ['AvailableForPickup_Other', 'Arrived at Post Office'], ['AvailableForPickup_Other', 'Arrived at delivery office'],
      ['AvailableForPickup_Other', 'Processing at delivery Post Office'], ['AvailableForPickup_Other', 'Receive item at delivery office (Inb)'],
      ['AvailableForPickup_Other', '您的包裹即将到达商家仓库，正在验收中'], ['Delivered_Other', '您的包裹已到达【示例仓】，仓库正在验收中，请耐心等待'],
      ['Delivered_Other', '您的包裹【示例路99号国际集运仓】已验收成功，将由集运仓换单发往目的地。如遇物流问题，请联系快递员'], ['Delivered_Other', 'Arrived at Post Office'],
      ['Delivered_Other', '您的包裹【示例中转仓】已验收成功，将由中转仓换单发往目的地。如遇物流问题，请联系快递员'],
      ['Delivered_Other', '您的包裹已送达【示例中转仓】，将由中转仓换单发往目的地，如有疑问请电联网点【示例网点】，咨询电话：【000-00000000】'],
      ['Delivered_Other', '您的包裹已由【示例分部】发出，正在发往下一站，如有疑问请联系000'],
      ['Delivered_Other', '您的包裏运输中，正在发往【示例仓】，由该仓发往目的地。如遇物流问题，请联系快递员'],
      ['AvailableForPickup_Other', 'Arrival at processing center'], ['Delivered_Other', 'Arriving at Sample Town, and wait for delivery']] as const) {
      expect(parse17TrackResponse(postalHistory([postalScan(code, description)]), number).events?.[0], description)
        .toMatchObject({ stage: 'in_transit', stage_source: 'wording:language' });
      expect(statusMapAnswer({ carrier: 'unknown', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // The code still stages what its wording leaves open, and a real failure, round or delivery.
    for (const [code, description, stage] of [['DeliveryFailure_Other', 'Delivery exception', 'failed_attempt'], ['OutForDelivery_Other', 'Shipment Data Processed', 'out_for_delivery'],
      ['AvailableForPickup_Other', 'Item arrival at collection point for pick-up', 'ready_for_pickup'], ['Delivered_Other', 'Delivered to Agent, Left with Individual', 'delivered'],
      // A warehouse that signs for a parcel and does not say it sends it on is the parcel's address.
      ['Delivered_Other', '您的快件已送达至【转运仓】', 'delivered'], ['Delivered_Other', '您的包裹已送达【示例中转仓】，如有疑问请电联网点【示例网点】', 'delivered'],
      ['Delivered_Other', '您的快件已签收，签收人：【海外中转仓】', 'delivered'], ['Delivered_Other', '包裹已按址投递！收件人是【中转仓同事签收】', 'delivered']] as const) {
      expect(parse17TrackResponse(postalHistory([postalScan(code, description)]), number).events?.[0], description).toMatchObject({ stage });
    }
  });

  it('reads the round, the failed delivery and the cancelled order a scan names under generic transit', () => {
    for (const [description, stage] of [['The shipment has been loaded onto the delivery vehicle. Delivery is expected to take place today.', 'out_for_delivery'],
      ['In consegna, in data', 'out_for_delivery'], ['In consegna, consegna non andata a buon fine per destinatario assente', 'failed_attempt'],
      ['Order cancellation. Refunded', 'exception'], ['Order cancellation. Refunded(中文:订单取消。已退款)', 'exception']] as const) {
      expect(parse17TrackResponse(postalHistory([postalScan('InTransit_Other', description)]), number).events?.[0], description)
        .toMatchObject({ stage, stage_source: 'wording:language' });
    }
    // A forwarder's vehicle loaded between two centres, and a later leg's pick-up, stay in transit.
    for (const description of ['Loaded on Vehicle', 'Exceptional Parcel Returned']) {
      expect(parse17TrackResponse(postalHistory([postalScan('InTransit_Other', description)]), number).events?.[0], description).toMatchObject({ stage: 'in_transit' });
    }
  });

  it("reads Qiaojie International Logistics's facility scans filed under the delivery round's code in transit", () => {
    for (const description of ['Parcel received by Transit Facility.', 'Parcel departed from Transit Facility.',
      'Parcel received by Destination Facility.', 'Parcel departed from Facility.']) {
      expect(parse17TrackResponse(postalHistory([postalScan('OutForDelivery_Other', description)]), number).events?.[0], description)
        .toMatchObject({ description, stage: 'in_transit', stage_source: 'wording:language' });
    }
    // Its round and a delivery stay as 17TRACK files them, and so does a scan worded as the round from a facility.
    for (const [description, code, stage] of [['Parcel is out for delivery', 'OutForDelivery_Other', 'out_for_delivery'],
      ['Parcel departed from facility for delivery', 'OutForDelivery_Other', 'out_for_delivery'],
      ['Parcel has been delivered.(Other secured locations)', 'Delivered_Other', 'delivered']] as const) {
      expect(parse17TrackResponse(postalHistory([postalScan(code, description)]), number).events?.[0], description).toMatchObject({ stage });
    }
  });

  it("reads a leg after the return began, which 17TRACK files under the return's code, in transit once a scan told the return", () => {
    const scan = (utc: string, description: string) => ({ time_iso: utc.replace('Z', '+00:00'), time_utc: utc,
      time_raw: { date: utc.slice(0, 10), time: utc.slice(11, 19), timezone: '+00:00' }, description, stage: null, sub_status: 'Exception_Returning' });
    const returning = (events: Record<string, unknown>[]): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'Exception', sub_status: 'Exception_Returning' },
      tracking: { providers: [{ provider: { key: 100001, name: 'Example Post' }, events }] } } }] });
    const arrived = 'The shipment has arrived at the parcel center';
    const result = parse17TrackResponse(returning([
      scan('2026-11-20T19:04:00Z', arrived),
      scan('2026-11-14T09:25:00Z', 'Due to an address error, the shipment could not be delivered. The shipment is being returned to sender.'),
      scan('2026-11-11T19:48:00Z', arrived),
    ]), number);
    expect(result.events?.map((event) => event.stage)).toEqual(['in_transit', 'exception', 'exception']);
    expect(result.events?.[0]).toMatchObject({ stage_source: 'wording:language', provider_code: 'Exception_Returning' });
    // Without a scan that tells the return, the code is the only sign of it.
    expect(parse17TrackResponse(returning([scan('2026-11-20T19:04:00Z', arrived)]), number).events?.[0]).toMatchObject({ stage: 'exception' });
    // The app's map sees one scan, not the rest of the answer, so it leaves the leg's stage to the answer.
    expect(statusMapAnswer({ carrier: 'unknown', providerCode: 'Exception_Returning', description: arrived })).toMatchObject({ kind: 'intentional_gap' });
    expect(statusMapAnswer({ carrier: 'unknown', providerCode: 'Exception_Returning', description: 'The shipment is being returned to sender.' }))
      .toEqual({ kind: 'mapped', stage: 'exception' });
  });

  it("reads Deppon's handing to the courier who delivers today, filed under generic transit, as out for delivery", () => {
    const description = '快件交给示例（电话:***********），今日将为您派送，可联系快递员将包裹放置指定地点';
    expect(parse17TrackResponse(postalHistory([postalScan('InTransit_Other', description)]), number)).toMatchObject({
      current_stage: 'out_for_delivery', events: [{ stage: 'out_for_delivery', provider_code: 'InTransit_Other' }] });
  });

  it("reads J&T China's courier collecting the parcel for an outlet, filed under generic transit, as the acceptance", () => {
    // Synthetic, in the shape of J&T China's line: the outlet, the courier's name, then its phone.
    const description = '【示例网点】的示例已取件,物流问题请联系：0000-0000000为您解决';
    expect(parse17TrackResponse(postalHistory([postalScan('InTransit_Other', description)]), number)).toMatchObject({
      current_stage: 'accepted', events: [{ stage: 'accepted', provider_code: 'InTransit_Other' }] });
    // A parcel waiting at a point for its recipient to collect is not the courier's collection.
    expect(parse17TrackResponse(postalHistory([postalScan('InTransit_Other', '您的快件已存放至【示例驿站】，请及时取件')]), number)
      .current_stage).not.toBe('accepted');
  });

  it("reads a Chinese parcel kept at a station or locker, filed under the round's or the delivery's code, as waiting for collection", () => {
    // Synthetic: J&T China's wording when its courier's round ends at a Cainiao station.
    const description = '快件已由示例快递员送达菜鸟驿站暂存，取件地址：示例路1号，请及时取件。';
    for (const [code, stage, status] of [['OutForDelivery_Other', 'OutForDelivery', 'OutForDelivery'], ['Delivered_Other', 'Delivered', 'Delivered']] as const) {
      expect(parse17TrackResponse(postalHistory([{ ...postalScan(code, description), stage }], status), number)).toMatchObject({
        events: [{ stage: 'ready_for_pickup', provider_code: code }] });
    }
    // Synthetic: J&T China's reminder that the point keeps a parcel still waiting, filed under the delivery's code.
    const waiting = '您的包裹已等候多时，暂由【代收点】为您代为保管，记得早点来【示例驿站】取它回家吧!';
    expect(parse17TrackResponse(postalHistory([{ ...postalScan('Delivered_Other', waiting), stage: 'Delivered' }], 'Delivered'), number))
      .toMatchObject({ events: [{ stage: 'ready_for_pickup', provider_code: 'Delivered_Other' }] });
    // The round on its way to the station, and the recipient's collection with the code, keep their codes' stages.
    expect(parse17TrackResponse(postalHistory([postalScan('OutForDelivery_Other', '【示例网点】的快递员【示例】正在派送至菜鸟驿站')]), number))
      .toMatchObject({ events: [{ stage: 'out_for_delivery' }] });
    expect(parse17TrackResponse(postalHistory([postalScan('Delivered_Other', '您的快件已签收，签收人凭取件码签收')], 'Delivered'), number))
      .toMatchObject({ events: [{ stage: 'delivered' }] });
  });

  it("reads InPost's UK receipt, filed under generic transit, as the acceptance", () => {
    for (const description of ['We have your parcel. Please check back for updates', 'We have your parcel']) {
      for (const stage of [null, 'InTransit']) {
        expect(parse17TrackResponse(postalHistory([{ ...postalScan('InTransit_Other', description), stage }]), number)).toMatchObject({
          current_stage: 'accepted', events: [{ stage: 'accepted', provider_code: 'InTransit_Other' }] });
      }
    }
    // DPD UK's longer sentence is its depot on the way.
    expect(parse17TrackResponse(postalHistory([postalScan('InTransit_Other', "We have your parcel and it's on its way to our depot")]), number)
      .current_stage).toBe('in_transit');
  });

  it("reads Swiss Post's vehicle loading as the round, as the shared rules read any operator's, and leaves future wording in transit", () => {
    const payload = postalHistory([postalScan('InTransit_Other', 'Loading into delivery vehicle')]);
    const shipment = payload.shipments[0]!.shipment as { tracking: { providers: Array<{ provider: { name: string }; events: unknown[] }> } };
    shipment.tracking.providers[0]!.provider = { name: 'Swiss Post' };
    expect(parse17TrackResponse(payload, number)).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery',
      events: [{ stage: 'out_for_delivery', provider_code: 'InTransit_Other' }] });
    shipment.tracking.providers[0]!.provider = { name: 'Other postal operator' };
    expect(parse17TrackResponse(payload, number).current_stage).toBe('out_for_delivery');
    shipment.tracking.providers[0]!.provider = { name: 'Swiss Post' };
    shipment.tracking.providers[0]!.events = [postalScan('InTransit_Other', 'Will be loaded into delivery vehicle')];
    expect(parse17TrackResponse(payload, number).current_stage).toBe('in_transit');
  });
  it("reads Swiss Post's Registered as the sender's data, and leaves other operators' to the shared rules", () => {
    const payload = postalHistory([postalScan('InTransit_Other', 'Registered')]);
    const shipment = payload.shipments[0]!.shipment as { tracking: { providers: Array<{ provider: { name: string }; events: unknown[] }> } };
    shipment.tracking.providers[0]!.provider = { name: 'Swiss Post' };
    expect(parse17TrackResponse(payload, number)).toMatchObject({ current_stage: 'registered',
      events: [{ stage: 'registered', provider_code: 'InTransit_Other' }] });
    shipment.tracking.providers[0]!.provider = { name: 'Ukrposhta' };
    expect(parse17TrackResponse(payload, number).current_stage).toBe('in_transit');
  });

  it('reads an order ready for the courier to collect as registered, not ready for the recipient', () => {
    const description = 'Order information has been received and ready for pickup';
    expect(parse17TrackResponse(postalHistory([postalScan('InTransit_Other', description)]), number)).toMatchObject({
      current_stage: 'registered', events: [{ stage: 'registered', provider_code: 'InTransit_Other' }] });
    expect(parse17TrackResponse(postalHistory([postalScan('AvailableForPickup_Other', 'Ready for pickup at the post office')]), number))
      .toMatchObject({ current_stage: 'ready_for_pickup' });
  });

  it('lets information received yield to a scan 17TRACK files under it', () => {
    expect(parse17TrackResponse(postalHistory([postalScan('InfoReceived', 'Objeto recebido na unidade de exportação no país de origem')]), number))
      .toMatchObject({ current_stage: 'in_transit', events: [{ stage: 'in_transit', provider_code: 'InfoReceived' }] });
    expect(parse17TrackResponse(postalHistory([postalScan('InfoReceived', 'Objeto postado')]), number))
      .toMatchObject({ current_stage: 'accepted', events: [{ stage: 'accepted', provider_code: 'InfoReceived' }] });
    // USPS's shipping partner moving the item, as 17TRACK words it.
    const partner = 'Departed Shipping Partner Facility -> Your item departed a shipping partner facility at 6:00 pm on November 18, 2026 in EXAMPLE CITY, KY 12345. A delivery date will be provided when USPS receives the package.';
    expect(parse17TrackResponse(postalHistory([postalScan('InfoReceived', partner)]), number))
      .toMatchObject({ current_stage: 'in_transit', events: [{ stage: 'in_transit', provider_code: 'InfoReceived' }] });
    expect(parse17TrackResponse(postalHistory([postalScan('InfoReceived', 'Picked Up by Shipping Partner, EXAMPLE CITY, KY 12345')]), number))
      .toMatchObject({ current_stage: 'accepted', events: [{ stage: 'accepted', provider_code: 'InfoReceived' }] });
    // The arrival at a facility in the partner feed WhatsShip relays.
    expect(parse17TrackResponse(postalHistory([postalScan('InfoReceived', 'Shipment arrived at facility')]), number))
      .toMatchObject({ current_stage: 'in_transit', events: [{ stage: 'in_transit', provider_code: 'InfoReceived' }] });
    // A notice keeps the code's stage, also where the shared rules read customs or movement in it.
    for (const description of ['Shipment information received', 'Order processed', 'Pre-advice received, customs declaration generated',
      'Shipping Label Created, USPS Awaiting Item -> A shipping label has been prepared for your item in EXAMPLE CITY, KY 12345.']) {
      expect(parse17TrackResponse(postalHistory([postalScan('InfoReceived', description)]), number))
        .toMatchObject({ current_stage: 'registered', events: [{ stage: 'registered', provider_code: 'InfoReceived' }] });
    }
  });

  it("keeps the courier's name and phone in YTO's wording and leaves its hotline out, as YTO's own result does", () => {
    const scan = (time: string, sub_status: string, description: string) => ({
      time_iso: `2026-11-03T${time}+08:00`, time_utc: null, time_raw: { date: '2026-11-03', time, timezone: null },
      description, location: '', stage: null, sub_status });
    const hotline = '【物流问题请致电（专属热线:10000）更快解决】';
    const payload = postalHistory([
      scan('22:29:58', 'InTransit_Other', '您的快件离开【示例转运中心】，已发往【其他转运中心】。预计【11月05日】到达【其他市】，请您放心！'),
      scan('22:26:23', 'InTransit_Other', `您的快件已经到达【示例转运中心】${hotline}`),
      scan('18:21:50', 'InTransit_Other', '您的快件离开【示例市】，已发往【示例转运中心】'),
      scan('18:20:35', 'InTransit_PickedUp', `您的快件在【示例市】已揽收，揽收人: 示例（13000000000）${hotline}`),
      scan('18:00:00', 'InTransit_Other', '快递员示例（13000000000）正在为您揽件'),
    ], 'InTransit');
    const providers = (payload.shipments[0]!.shipment as { tracking: { providers: { provider: unknown }[] } }).tracking.providers;
    providers[0]!.provider = { key: 190157, name: 'YTO Express' };
    const result = parse17TrackResponse(payload, number);
    expect(result.events?.map((event) => [event.description, event.stage])).toEqual([
      ['您的快件离开【示例转运中心】，已发往【其他转运中心】。预计【11月05日】到达【其他市】，请您放心！', 'in_transit'],
      ['您的快件已经到达【示例转运中心】', 'in_transit'],
      ['您的快件离开【示例市】，已发往【示例转运中心】', 'in_transit'],
      ['您的快件在【示例市】已揽收，揽收人: 示例（13000000000）', 'accepted'],
      ['快递员示例（13000000000）正在为您揽件', 'in_transit'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/热线|致电/u);
  });

  it("writes XDP's scans as other providers do, so the two copies of a scan meet, and leaves out the emails XDP sends", () => {
    const scan = (time: string, description: string) => ({
      time_iso: `2026-11-06T${time}+00:00`, time_utc: null, time_raw: { date: '2026-11-06', time, timezone: null },
      description, location: 'Sample Depot', stage: null, sub_status: 'InfoReceived' });
    const payload = postalHistory([
      scan('07:00:00', 'NOT COLLECTED EMAIL, Manifested but not collected email sent to Sample'),
      scan('01:54:00', 'PRINT, --'),
      scan('01:54:00', 'CREATE, --'),
    ], 'InfoReceived');
    const providers = (payload.shipments[0]!.shipment as { tracking: { providers: { provider: unknown }[] } }).tracking.providers;
    providers[0]!.provider = { key: 100167, name: 'XDP EXPRESS' };
    expect(parse17TrackResponse(payload, number).events?.map((event) => [event.description, event.stage])).toEqual([
      ['PRINT', 'registered'],
      ['CREATE', 'registered'],
    ]);
  });

  it("gives Chronopost's scans their label at their office, as Chronopost does, without the scan's extra fields", () => {
    const scan = (time: string, subStatus: string, description: string, location?: string) => ({
      time_iso: `2026-11-17T${time}+01:00`, time_utc: `2026-11-17T${time}+01:00`, time_raw: { date: '2026-11-17', time, timezone: '+01:00' },
      description, ...(location ? { location } : {}), stage: null, sub_status: subStatus });
    const payload = postalHistory([
      scan('20:31:00', 'InTransit_Other', 'SAMPLE HUB, Shipment in transit'),
      scan('17:36:00', 'InTransit_TransportArrived', 'SAMPLE HUB, Parcel at departure site, Comment : Example, in transit', 'SAMPLE HUB, Parcel at departure site'),
      scan('11:17:00', 'InTransit_Other', 'EXAMPLE CEDEX, Parcel handed over from Pickup point to the driver, Delivery point : Example Shop',
        'EXAMPLE CEDEX, Parcel handed over from Pickup point to the driver'),
      scan('09:00:00', 'InfoReceived', 'Sample site, Shipment being prepared, Partner number : GEO/00000000000000A',
        'Sample site, Shipment being prepared'),
      // Anything else keeps 17TRACK's words.
      scan('08:00:00', 'InfoReceived', 'Shipment details received', 'SAMPLE, Other place'),
    ], 'InTransit');
    const providers = (payload.shipments[0]!.shipment as { tracking: { providers: { provider: unknown }[] } }).tracking.providers;
    providers[0]!.provider = { key: 100273, name: 'Chronopost' };
    const result = parse17TrackResponse(payload, number);
    expect(result.events?.map((event) => [event.description, event.location ?? ''])).toEqual([
      ['Shipment in transit', 'SAMPLE HUB'],
      ['Parcel at departure site', 'SAMPLE HUB'],
      ['Parcel handed over from Pickup point to the driver', 'EXAMPLE CEDEX'],
      ['Shipment being prepared', 'Sample site'],
      ['Shipment details received', 'SAMPLE, Other place'],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/GEO\/|Example Shop|Comment/);
  });

  it("reads Quick Fort's rows as Quick Fort does, with a delivery's street", () => {
    const scan = (time: string, subStatus: string, description: string) => ({
      time_iso: `2026-11-17T${time}+08:00`, time_utc: `2026-11-17T${time}+08:00`, time_raw: { date: '2026-11-17', time, timezone: '+08:00' },
      description, stage: null, sub_status: subStatus });
    const payload = postalHistory([
      scan('20:31:00', 'Delivered_Other', 'Sampleton,Example,ES,00000,Delivered Example Street 8'),
      scan('17:36:00', 'OutForDelivery_Other', 'Out for delivery in Springfield,00000 Sampleton,ES'),
      scan('08:00:00', 'InTransit_Other', 'The shipment has left the airport.'),
    ], 'Delivered');
    const providers = (payload.shipments[0]!.shipment as { tracking: { providers: { provider: unknown }[] } }).tracking.providers;
    providers[0]!.provider = { key: 192084, name: 'Quick Fort' };
    const result = parse17TrackResponse(payload, number);
    expect(result.events?.map((event) => [event.description, event.location ?? ''])).toEqual([
      ['Delivered Example Street 8', 'Sampleton, Example, 00000, ES'],
      ['Out for delivery', 'Springfield, Sampleton, 00000, ES'],
      ['The shipment has left the airport.', ''],
    ]);
  });

  it('reads an exact voided label as a problem despite the generic transit code', () => {
    const label = { ...postalScan('InfoReceived', 'Shipping Label Created'),
      time_iso: '2026-09-19T12:22:00+08:00', time_utc: '2026-09-19T04:22:00Z' };
    for (const description of ['Parcel Void', 'PARCEL VOIDED', 'Shipping label has been voided.']) {
      expect(parse17TrackResponse(postalHistory([postalScan('InTransit_Other', description), label]), number)).toMatchObject({
        status: 'exception', current_stage: 'exception', last_status_text: description,
        events: [{ stage: 'exception', provider_code: 'InTransit_Other' }, { stage: 'registered', provider_code: 'InfoReceived' }] });
    }
    // A relabel is a new label, not a cancelled shipment.
    expect(parse17TrackResponse(postalHistory([postalScan('InTransit_Other', 'Label voided, new label created')]), number))
      .toMatchObject({ status: 'pending', current_stage: 'registered' });
  });

  it.each(['Returning to sender', 'Return to sender', 'Will be returned to sender',
    'To be returned to the sender', 'Being returned to sender', 'Will soon be returned to sender',
    'Not yet returned to sender', 'Could not be returned to sender', 'Cannot be returned to sender',
    'Will not be returned to sender', "Hasn't been returned to sender", 'Hasn’t yet been returned to the sender',
    "Won't be returned to sender", "Wasn't returned to sender", 'May be returned to sender',
    'Should be returned to sender', 'Might have been returned to sender', 'Will have been returned to sender',
    'Could already have been returned to sender', 'Return initiated'])(
    'does not complete a return from generic transit and %s', description => {
      const result = parse17TrackResponse(postalHistory([postalScan('InTransit_Other', description)]), number);
      expect(result).toMatchObject({ status: 'exception', current_stage: 'exception' });
      expect(result.events?.[0]?.stage).toBe('exception');
      expect(result.delivered_at).toBeUndefined();
    },
  );

  it.each(['Returned to sender', 'Has been returned to the sender', 'Has already been returned to sender',
    'The item was not delivered and has been returned to sender'])(
    'preserves completed sender return from generic transit and %s', description => {
      const result = parse17TrackResponse(postalHistory([postalScan('InTransit_Other', description)]), number);
      expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', events: [{ stage: 'returned' }] });
    },
  );

  it('reads a delay 17TRACK files under an exception code as transit', () => {
    const notice = 'Awaiting Delivery -> We now anticipate delivery of your package the next business day. We apologize for the delay.';
    const result = parse17TrackResponse(postalHistory([postalScan('Exception_Delayed', notice)]), number);
    expect(result.events?.[0]).toMatchObject({ stage: 'in_transit', provider_code: 'Exception_Delayed' });
    expect(result.current_stage).toBe('in_transit');
  });

  it.each([
    ['InTransit_TransportArrived', '飞机进港', 'in_transit', 'Plane has landed'],
    ['InTransit_Other', '航空公司接收', 'in_transit', 'Received by airline'],
    ['InTransit_PickedUp', '中国邮政已收取邮件', 'accepted', 'China Post has received the mail'],
    ['InTransit_CustomsProcessing', '送交出口海关', 'customs', 'Presented to export customs'],
    ['InTransit_CustomsReleased', '出口海关/放行', 'in_transit', 'Export customs release'],
    ['InTransit_Other', 'Export customs/release [Example City]', 'in_transit', 'Export customs/release [Example City]'],
    ['InTransit_CustomsRequiringInformation', '等待清关资料', 'customs', '等待清关资料'],
    ['Exception_Delayed', '运输延误', 'in_transit', '运输延误'],
    ['Exception_Returning', '退回中', 'exception', '退回中'],
    ['Exception_Returned', '已退回', 'returned', 'Returned'],
    ['OutForDelivery_Other', '正在投递', 'out_for_delivery', '正在投递'],
    ['Delivered_Other', '已妥投', 'delivered', '已妥投'],
  ])('uses %s with a null stage independently of scan language', (code, description, stage, shown) => {
    const result = parse17TrackResponse(postalHistory([postalScan(code, description)]), number);
    expect(result.current_stage).toBe(stage);
    expect(result.events?.[0]).toMatchObject({ stage, provider_code: code,
      reporting_carrier: 'China Post', reporting_carrier_key: 3011,
      time_provenance: 'provider_inferred', provider_time_iso: '2026-09-20T12:22:00+08:00' });
    // China Post's labels show in English where it is known; others keep their Chinese.
    expect(result.events?.[0]?.description).toBe(shown);
  });

  it('reads a parcel that waits at a station for its sender as a return under way, not as returned', () => {
    const waiting = '您的快件已到达[示例驿站]示例超市，请您及时取件，如有取件码问题，请联系站点';
    const result = parse17TrackResponse(postalHistory([postalScan('Exception_Returned', waiting),
      { ...postalScan('Exception_Returning', '您的快件已被【示例市】安排退回，退回原因：发件人要求退回'), time_iso: '2026-09-19T12:22:00+08:00', time_utc: '2026-09-19T04:22:00Z' }]), number);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(result.events?.[0]).toMatchObject({ stage: 'exception', stage_source: 'carrier_map', provider_code: 'Exception_Returned' });
  });

  it('credits the stage a code gives to the map, beside a stage name the wording rules do not read', () => {
    const result = parse17TrackResponse(postalHistory([{ ...postalScan('InTransit_PickedUp', '中国邮政已收取邮件'), stage: 'PickedUp' }]), number);
    expect(result.events?.[0]).toMatchObject({ stage: 'accepted', stage_source: 'carrier_map' });
  });

  it("reads DHL eCommerce Poland's sending terminal as the acceptance, whatever transit code it is filed under", () => {
    const result = parse17TrackResponse(postalHistory([
      { ...postalScan('InTransit_TransportArrived', 'Shipment under processing in sorting depot'), stage: 'InTransit' },
      { ...postalScan('InTransit_Other', 'Shipment accepted at DHL shipping terminal'), stage: 'InTransit' },
    ]), number);
    expect(result.events?.map((scan) => scan.stage)).toEqual(['in_transit', 'accepted']);
  });

  it('reads an acceptance 17TRACK files under generic transit as the acceptance, until the parcel moved', () => {
    const reply = (key: number, name: string, events: Record<string, unknown>[]): Payload => ({ meta: { code: 200 }, shipments: [{ number,
      code: 200, shipment: { latest_status: { status: 'InTransit', sub_status: 'InTransit_Other' },
        tracking: { providers: [{ provider: { key, name }, events }] } } }] });
    const scan = (time_iso: string, sub_status: string | null, description: string, location = '', stage: string | null = null) =>
      ({ time_iso, time_utc: null, description, location, stage, sub_status });
    const label = scan('2026-11-25T08:00:00-05:00', 'InfoReceived', 'Pre-Shipment Info Sent to USPS, USPS Awaiting Item');
    const possession = 'USPS in possession of item -> USPS is now in possession of your item as of 10:10 am on November 27, 2026 in SAMPLE TOWN, NC 00000.';
    // The parcel's only scan after its label, under generic transit or under 17TRACK's stage name alone: USPS's
    // own answer reads it as the acceptance.
    for (const [code, stage] of [['InTransit_Other', null], ['', 'InTransit']] as const) {
      const result = parse17TrackResponse(reply(21051, 'USPS', [scan('2026-11-27T10:10:00-05:00', code, possession, 'SAMPLE TOWN, NC 00000', stage), label]), number);
      expect(result).toMatchObject({ current_stage: 'accepted', events: [{ stage: 'accepted' }, { stage: 'registered' }] });
    }
    // After the parcel moved, such wording is a later leg's pick-up: still in transit.
    const later = parse17TrackResponse(reply(109999, 'Example Express', [scan('2026-11-29T09:00:00-05:00', 'InTransit_Other', 'Picked up', 'SAMPLE TOWN, NC'),
      scan('2026-11-28T09:00:00-05:00', 'InTransit_Departure', 'Departed hub', 'SAMPLE CITY, TN'),
      scan('2026-11-27T09:00:00-05:00', 'InTransit_PickedUp', 'Picked up', 'SAMPLE CITY, TN')]), number);
    expect(later.events?.map((event) => event.stage)).toEqual(['in_transit', 'in_transit', 'accepted']);
    // Shouwu's warehouse taking the parcel in and done with it, which 17TRACK files under transport arrived and generic
    // transit, are the acceptance, as Shouwu's own map reads them; another operator's same words keep 17TRACK's codes.
    const warehouse = [scan('2026-12-02T20:15:06+08:00', 'InTransit_Other', 'Package processing completed', 'CN,SWE Sample Sort Facility'),
      scan('2026-12-02T12:22:16+08:00', 'InTransit_TransportArrived', 'Arrival processing center', 'CN,SWE Sample Sort Facility'),
      scan('2026-11-30T11:26:33+08:00', 'InfoReceived', 'Shipment information received', 'CN')];
    expect(parse17TrackResponse(reply(190436, 'SWE', warehouse), number)).toMatchObject({ current_stage: 'accepted', current_stage_source: 'carrier_map',
      events: [{ stage: 'accepted' }, { stage: 'accepted' }, { stage: 'registered' }] });
    expect(parse17TrackResponse(reply(109999, 'Example Express', warehouse), number).events?.map((event) => event.stage))
      .toEqual(['in_transit', 'in_transit', 'registered']);
  });

  it("reads Poste Italiane's movements by Poste's own map, under the page's milestone and a round's code kept after the round", () => {
    const scan = (time_iso: string, sub_status: string, description: string, location: string) => ({ time_iso, sub_status, description, location, stage: null });
    const reply = (key: number, name: string, events: unknown[]): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'OutForDelivery' }, tracking: { providers: [{ provider: { key, name }, events }] } } }] });
    const movements = [
      scan('2026-12-05T08:16:00+01:00', 'OutForDelivery_Other', 'In transito, la spedizione è in attesa di istruzioni da parte del mittente per dati del destinatario errati', 'ESEMPIO (RM)'),
      scan('2026-12-04T17:46:00+01:00', 'OutForDelivery_Other', 'In transito, la spedizione è in transito', 'ESEMPIO (RM)'),
      scan('2026-12-04T09:21:00+01:00', 'OutForDelivery_Other', 'In consegna', 'ESEMPIO (RM)'),
      scan('2026-12-03T10:05:00+01:00', 'InfoReceived', "Presa in carico, la spedizione è stata presa in carico da un nostro operatore presso l'Ufficio Postale", 'ESEMPIO (MI)'),
      scan('2026-12-03T10:01:00+01:00', 'InTransit_PickedUp', 'Presa in carico', 'ESEMPIO (MI)')];
    expect(parse17TrackResponse(reply(9071, 'Poste Italiane', movements), number)).toMatchObject({ current_stage: 'exception', current_stage_source: 'carrier_map',
      events: [{ stage: 'exception' }, { stage: 'in_transit' }, { stage: 'out_for_delivery' }, { stage: 'accepted' }, { stage: 'accepted' }] });
    // Another operator's same words keep 17TRACK's code.
    expect(parse17TrackResponse(reply(109999, 'Example Express', movements.slice(1, 2)), number)).toMatchObject({ events: [{ stage: 'out_for_delivery' }] });
  });

  it("keeps the return's codes on Poste Italiane's movements, and begins registered mail's fragments with the milestone", () => {
    const stages = (...rows: Array<[string, string]>) => parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key: 9071, name: 'Poste Italiane' }, events:
        rows.map(([sub_status, description], index) => ({ time_iso: `2026-12-0${9 - index}T09:00:00+01:00`, sub_status, description, location: 'ESEMPIO (RM)', stage: null })) }] } } }] }, number)
      .events!.map(({ stage }) => stage);
    // Poste words the way back, and the sender's delivery, as the way out: only the code tells them apart.
    expect(stages(['Exception_Returned', 'Consegnata, la spedizione è stata consegnata'], ['Exception_Returning', 'In transito, la spedizione è in transito'],
      ['Exception_Returning', 'Resa al mittente'], ['InTransit_Other', 'In transito, la spedizione è in transito'])).toEqual(['returned', 'exception', 'exception', 'in_transit']);
    expect(stages(['Delivered_Other', 'Consegnata, in data'], ['OutForDelivery_Other', 'In consegna, in data'], ['InTransit_Other', 'In consegna, in data'], ['InTransit_Other', 'In transito, in data']))
      .toEqual(['delivered', 'out_for_delivery', 'out_for_delivery', 'in_transit']);
    // On its way to the point, which the shared rules read as waiting there.
    expect(stages(['InTransit_Other', 'In transito, a breve disponibile per il ritiro'])).toEqual(['in_transit']);
  });

  it("reads DobroPost's record of a parcel its customer announced as registered, with or without a code", () => {
    const announced = 'Виртуальная посылка';
    const result = parse17TrackResponse(postalHistory([postalScan('', announced)]), number);
    expect(result.events?.[0]).toMatchObject({ stage: 'registered', stage_source: 'wording:provider' });
    expect(statusMapAnswer({ carrier: 'unknown', providerCode: null, description: announced }))
      .toEqual({ kind: 'mapped', stage: 'registered' });
  });

  it("reads the place China Post's feed gives after a status, and no place for a status alone", () => {
    const located = (location: string) => parse17TrackResponse(
      postalHistory([{ ...postalScan('InTransit_Other', 'In transit'), location }]), number).events?.[0]?.location;
    expect(located('Departure from【深圳】')).toBe('深圳');
    expect(located('Received by Carrier 【深圳】')).toBe('深圳');
    expect(located('In Transit【深圳】, 快件在该国内转运中')).toBe('深圳');
    expect(located('Arriyal at Processing Center【Example City 99999】')).toBe('Example City 99999');
    expect(located('Dispatching【Example City X9X9X9】')).toBe('Example City, X9X9X9');
    expect(located('Delivered【Example Town Zz9 9zz】')).toBe('Example Town, ZZ9 9ZZ');
    // A delivery at a British postcode alone is there.
    expect(located('ZZ9 9ZZ DELIVERED')).toBe('ZZ9 9ZZ');
    expect(located('Arrival at【US】')).toBe('US');
    expect(located('Arrival at Example Land Airport')).toBe('Example Land');
    // "Destination country", given an arrival in place of a country's code, names no place.
    for (const status of ['Departure from Airport', 'Arrival at Destination Airport', 'Export Customs Clearance Completed',
      'Out For Delivery', 'In Transit', '99999 DELIVERED', '99999-9999 DELIVERED', '9999 PA DELIVERED', 'Delivered【99/999】', 'Departure from Processing Center【Example Ci',
      '目的国', 'Arrival at【目的国】', '--', 'ONLINE']) {
      expect(located(status), status).toBeUndefined();
    }
    for (const location of ['Example Transit Hub', 'Arrival Hall, Example City', 'EXAMPLE CITY, CA 99999', 'Example City 99999999']) expect(located(location)).toBe(location);
    // China Post's office code after a town goes.
    expect(located('示例市 99999999')).toBe('示例市');
  });

  it("shows China Post's labels in English, a partner's scan abroad too, with the place as the location", () => {
    const shown = (code: string, description: string, location: string | null = null) => parse17TrackResponse(
      postalHistory([{ ...postalScan(code, description), location }]), number).events?.[0];
    expect(shown('OutForDelivery_Other', '出门投递【ZZ Dispatching【Example Ci】', 'Dispatching【Example City X9X9X9】'))
      .toMatchObject({ description: 'Out for delivery', location: 'Example City, X9X9X9', stage: 'out_for_delivery' });
    expect(shown('InTransit_Other', '邮件到达处理中心【ZZ Arriyal at Processin】', 'Arriyal at Processing Center【Example City】'))
      .toMatchObject({ description: 'Arrival at processing center', location: 'Example City', stage: 'in_transit' });
    expect(shown('InTransit_Other', '邮件离开【示例市国际营业部】，正在发往【示例中心】', '示例市 00000000'))
      .toMatchObject({ description: 'Departed for the next office', location: '示例市', stage: 'in_transit' });
    expect(shown('InTransit_CustomsReleased', '出口清关完成【Customs Clearance Completed【示例市】】', 'Customs Clearance Completed【示例市】'))
      .toMatchObject({ description: 'Export customs clearance completed', location: '示例市', stage: 'in_transit' });
    expect(shown('InTransit_Other', '承运商接收')).toMatchObject({ description: 'Received by carrier', stage: 'in_transit' });
    // The destination post's arrival at the delivery point, which 17TRACK leaves in Chinese among English rows.
    expect(shown('InTransit_Other', '邮件到达投递点【ZZ XX Example Town X9X】', 'Example Town'))
      .toMatchObject({ description: 'Arrived at the delivery point', location: 'Example Town', stage: 'in_transit' });
    // The estimate of the next arrival keeps its date, and the place it is at.
    expect(shown('InTransit_Other', '预计【01月02日】到达【示例市】，两地距离1000km，将在【01月02日上午】更新邮件状态，请您放心。', '示例市 00000000'))
      .toMatchObject({ description: 'Expected to arrive at the next stop on January 2', location: '示例市', stage: 'in_transit' });
    // A state label with a name in 【】 and no location: the name becomes the location, unless it names no place.
    expect(shown('InTransit_Other', '启运【示例】')).toMatchObject({ description: 'Departure', location: '示例', stage: 'in_transit' });
    expect(shown('InTransit_Other', '启运【Example Hub】', 'EXH')).toMatchObject({ description: 'Departure', location: 'EXH' });
    expect(shown('InTransit_Other', '启运【目的国】')).not.toHaveProperty('location');
    // A partner's scan abroad at a location that names no place is in the country its label gives before its English.
    expect(shown('InTransit_Other', '邮件离开处理中心【FR Departure from Proc】', 'Departure from Processing Center【99/999】'))
      .toMatchObject({ description: 'Departure from processing center', location: 'FR' });
    expect(shown('InTransit_Other', '邮件离开处理中心【ZZ Departure from Proc】', 'Departure from Processing Center【99/999】'))
      .not.toHaveProperty('location');
    // A step where the place belongs is the row's where its label says no more than that the item arrived.
    expect(shown('InTransit_Other', '抵达【US】', 'Arrived 澳大利亚 Import declaration in progress'))
      .toMatchObject({ description: 'Import declaration in progress', location: 'US', stage: 'customs' });
    expect(shown('InTransit_CustomsReleased', '目的国清关完成【澳大利亚 Customs Clearance Completed】', '澳大利亚 Customs Clearance Completed'))
      .toMatchObject({ description: 'Import customs clearance completed', location: 'Australia', stage: 'in_transit' });
    // A label without known English keeps China Post's wording.
    expect(shown('InTransit_Other', '邮件运输中')).toMatchObject({ description: '邮件运输中', stage: 'in_transit' });
    // Another carrier's leg keeps its own wording.
    const other = parse17TrackResponse({ ...postalHistory([]), shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'InTransit' },
      tracking: { providers: [{ provider: { key: 190000, name: 'Example Forwarder' }, events: [postalScan('InTransit_Other', '承运商接收')] }] },
    } }] }, number);
    expect(other.events?.[0]?.description).toBe('承运商接收');
    // JHGJ's leg relays China Post's labels, its place after them in 【】 and an express item's (快件) wording.
    const relayed = parse17TrackResponse({ ...postalHistory([]), shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'InTransit' },
      tracking: { providers: [{ provider: { key: 192049, name: 'JHGJ' }, events: [
        postalScan('InTransit_Other', '启运【Example Airport】'), postalScan('InTransit_Other', '快件到达处理中心【Example City】'),
        postalScan('InTransit_Other', '邮件已完成分拣，准备发出【示例市】'), postalScan('InTransit_PickedUp', '示例处理中心已收寄【示例市】'),
        postalScan('InTransit_Other', '邮件运输中【示例市】'),
      ] }] },
    } }] }, number);
    expect(relayed.events?.map((event) => [event.description, event.location])).toEqual([
      ['Departure', 'Example Airport'], ['Arrival at processing center', 'Example City'], ['Sorted and ready to leave', '示例市'],
      ['Accepted', '示例市'], ['邮件运输中【示例市】', undefined],
    ]);
  });

  it("reads the quotes and ampersands of a row the carrier escaped for HTML", () => {
    const [event] = parse17TrackResponse(postalHistory([postalScan('OutForDelivery_Other', '【EXAMPLETOWN】A J&amp;T courier is delivering the recipient&#039;s parcel')]), number).events!;
    expect(event).toMatchObject({ description: "【EXAMPLETOWN】A J&T courier is delivering the recipient's parcel", stage: 'out_for_delivery' });
  });

  it('takes the place Pengyou writes in brackets after its wording for the location', () => {
    const leg = (key: number, ...events: object[]) => parse17TrackResponse({ ...postalHistory([]), shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'InTransit' },
      tracking: { providers: [{ provider: { key, name: 'Example' }, events }] },
    } }] }, number).events?.map((event) => [event.description, event.location]);
    expect(leg(191878,
      postalScan('InTransit_Other', 'Example Processing Center has received it [Example City]'),
      postalScan('InTransit_Other', 'Export customs/release [Example City]'),
      postalScan('InTransit_Other', 'Airline received【Example Port】'),
      postalScan('InTransit_Other', 'Departure【Example International Airport】'),
      postalScan('InTransit_Other', 'Arrive at Airport'),
      postalScan('InTransit_Other', 'Arrive at Airport [--]'),
      { ...postalScan('InTransit_Other', 'Departure【Example Port】'), location: 'EXP' },
    )).toEqual([
      ['Example Processing Center has received it', 'Example City'], ['Export customs/release', 'Example City'],
      ['Airline received', 'Example Port'], ['Departure', 'Example International Airport'],
      ['Arrive at Airport', undefined], ['Arrive at Airport [--]', undefined], ['Departure【Example Port】', 'EXP'],
    ]);
    // Another leg keeps its wording whole.
    expect(leg(190000, postalScan('InTransit_Other', 'Airline received【Example Port】')))
      .toEqual([['Airline received【Example Port】', undefined]]);
  });

  it("takes the site JD Logistics's and YTO's sentences name for the location, never the next stop", () => {
    const leg = (key: number, ...events: object[]) => parse17TrackResponse({ ...postalHistory([]), shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'InTransit' },
      tracking: { providers: [{ provider: { key, name: 'Example' }, events }] },
    } }] }, number).events?.map((event) => [event.description, event.location]);
    const left = '您的快件已离开【样本站】，正在发往下一站【示例分拣中心】的路上';
    expect(leg(191121,
      postalScan('InTransit_Other', '您的快件已到达【示例分拣中心】'),
      postalScan('InTransit_Other', left),
      postalScan('InTransit_Other', '开始长途运输，距离下一站【示例分拣中心】12KM。'),
      { ...postalScan('InTransit_Other', '您的快件已到达【样本站】'), location: 'Example City' },
    )).toEqual([['您的快件已到达【示例分拣中心】', '示例分拣中心'], [left, '样本站'],
      ['开始长途运输，距离下一站【示例分拣中心】12KM。', undefined], ['您的快件已到达【样本站】', 'Example City']]);
    const sent = '您的快件离开【样本转运中心】，已发往【示例转运中心】';
    expect(leg(190157, postalScan('InTransit_Other', sent), postalScan('InTransit_Other', '您的快件已经到达【示例转运中心】')))
      .toEqual([[sent, '样本转运中心'], ['您的快件已经到达【示例转运中心】', '示例转运中心']]);
    // Another leg's sentence is not read for a place.
    expect(leg(190000, postalScan('InTransit_Other', '您的快件已到达【示例分拣中心】'))).toEqual([['您的快件已到达【示例分拣中心】', undefined]]);
  });

  it("reads JCEX's places 17TRACK gives with their row's offset, without the offset or a postcode", () => {
    const located = (location: string) => parse17TrackResponse({ ...postalHistory([]), shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'InTransit' },
      tracking: { providers: [{ provider: { key: 190120, name: 'JCEX' }, events: [{ ...postalScan('InTransit_Other', 'In transit'), location }] }] },
    } }] }, number).events?.[0]?.location;
    expect(located('Example Town;CA;;-07:00')).toBe('Example Town, CA');
    expect(located('Example Town;CA;99999;-07:00')).toBe('Example Town, CA');
    // Or as a town, its state and country, then the postcode.
    expect(located('Example Town,CA,US,99999')).toBe('Example Town,CA,US');
    expect(located('Example Town,CA,US')).toBe('Example Town,CA,US');
    // The destination JCEX files a row under is no place under a clock it never keeps: a row in China at +08:00.
    expect(located('US-07:00')).toBe('US');
    expect(located('US+08:00')).toBeUndefined();
    expect(located('The carrier')).toBeUndefined();
  });

  it("reads China Post's US places 17TRACK relays as the facility's town and state", () => {
    const located = (location: string) => parse17TrackResponse(postalHistory([{ ...postalScan('InTransit_Other', 'In transit'), location }]), number)
      .events?.[0]?.location;
    expect(located('Example Town, NC, Example Town 99999')).toBe('Example Town, NC');
    // The town before the ZIP code can be another's.
    expect(located('Example Town, NC, Sample City 99999')).toBe('Example Town, NC');
    expect(located('Example Town, NC 99999')).toBe('Example Town, NC 99999');
    // Only a US state's code.
    expect(located('Example Town, ZZ, Example Town 99999')).toBe('Example Town, ZZ, Example Town 99999');
  });

  it('does not convert stale tracking or unknown codes into shipment progress', () => {
    expect(parse17TrackResponse(postalHistory([postalScan('Future_Unknown', 'Example notice')]), number).current_stage).toBe('pending');
    expect(parse17TrackResponse(postalHistory([postalScan('InTransit_Other')]), number).status).toBe('in_transit');
    expect(parse17TrackResponse(postalHistory([postalScan('Delivered_Other', 'Not delivered')]), number).current_stage).toBe('failed_attempt');
    expect(parse17TrackResponse(postalHistory([postalScan('Delivered_Other', 'Delivered to local carrier')]), number).current_stage).toBe('in_transit');
    expect(parse17TrackResponse(postalHistory([postalScan('InTransit_Other', 'Returned to sender')]), number).current_stage).toBe('returned');
  });

  it('keeps dated history when explanatory rows have no dates, without inventing timestamps', () => {
    const result = parse17TrackResponse(postalHistory([
      { ...postalScan('InTransit_Other'), time_iso: null, time_utc: null, time_raw: { date: null, time: null, timezone: null } },
      { ...postalScan('Delivered_Other', 'Delivered'), time_raw: { timezone: '+08:00' } },
    ]), number);
    expect(result).toMatchObject({ current_stage: 'delivered', undated_event_count: 1 });
    expect(result.events).toHaveLength(1);
    expect(result.events?.[0]?.time_provenance).toBe('carrier_reported');
    expect(() => parse17TrackResponse(postalHistory([{ ...postalScan('InTransit_Other'), time_utc: 'broken' }]), number))
      .toThrow('invalid tracking event');
  });

  it('keeps the day of a row the carrier dates by its day alone, on any leg, instead of a midnight', () => {
    const reply = (key: number, name: string, events: Record<string, unknown>[]): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key, name }, events }] } } }] });
    const created = (time: string | null, timezone: string | null, sub_status = 'InfoReceived', description = 'Creation date') => ({
      time_iso: '2026-10-26T00:00:00+01:00', time_utc: '2026-10-25T23:00:00Z', time_raw: { date: '2026-10-26', time, timezone },
      description, location: null, stage: null, sub_status });
    // Swiss Post's creation date: a raw clock with no time, or information received at midnight.
    for (const row of [created(null, '+01:00'), created('', '+01:00'), created('00:00:00', '+01:00'), created(null, null, 'InTransit_Other', 'Sorted')]) {
      const [event] = parse17TrackResponse(reply(19251, 'Swiss Post', [row]), number).events ?? [];
      expect(event).toMatchObject({ local_time: '2026-10-26', provider_time_iso: '2026-10-26T00:00:00+01:00' });
      expect(event?.time).toBeUndefined();
    }
    // GLS Italy's "created by the sender", which its own page dates by its day, under an offset 17TRACK adds.
    const gls = parse17TrackResponse(reply(100024, 'GLS (IT)', [created('00:00:00', null, 'InfoReceived',
      'La spedizione e\' stata creata dal mittente, attendiamo che ci venga affidata.')]), number);
    expect(gls.events?.map((event) => event.time ?? event.local_time)).toEqual(['2026-10-26']);
    // A scan at midnight, and information received at another time, keep their clock.
    expect(parse17TrackResponse(reply(19251, 'Swiss Post', [created('00:00:00', '+01:00', 'InTransit_Other', 'Sorted')]), number)
      .events?.[0]?.time).toBe('2026-10-25T23:00:00.000Z');
    expect(parse17TrackResponse(reply(19251, 'Swiss Post', [{ ...created('00:00:01', '+01:00'), time_iso: '2026-10-26T00:00:01+01:00',
      time_utc: '2026-10-25T23:00:01Z' }]), number).events?.[0]?.time).toBe('2026-10-25T23:00:01.000Z');
  });

  it('counts a scan 17TRACK dates with a placeholder because its raw clock has no date', () => {
    const placeholder = { ...postalScan('OutForDelivery_Other', 'Parcel out for delivery'), time_iso: '01.01.2000, 00:00', time_utc: null,
      time_raw: { date: null, time: null, timezone: null } };
    const result = parse17TrackResponse(postalHistory([postalScan('Delivered_Other', 'Parcel delivered'), placeholder, placeholder]), number);
    expect(result).toMatchObject({ current_stage: 'delivered', undated_event_count: 2 });
    expect(result.events).toHaveLength(1);
    // A placeholder beside a raw date is not one 17TRACK left undated.
    expect(() => parse17TrackResponse(postalHistory([{ ...placeholder, time_raw: { date: '2026-09-20', time: null, timezone: null } }]), number))
      .toThrow('invalid tracking event');
  });

  it('reads DHL Express scans on their facility\'s clock, not on the one offset 17TRACK gives the parcel', () => {
    // Public shape: every scan stamped with the destination's offset, the facility's clock in time_raw.
    const scan = (date: string, time: string, location: string, description = 'Processed') => ({
      time_iso: `${date}T${time}+02:00`, time_utc: `${date}T${time}Z`, time_raw: { date, time, timezone: null },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (events: Record<string, unknown>[], name = 'DHL Express'): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key: 100001, name }, events }] } } }] });
    const result = parse17TrackResponse(reply([
      scan('2026-10-05', '09:13:00', 'EXAMPLE CITY - ITALY'),
      scan('2026-10-04', '17:34:00', 'EXAMPLE CITY - HONG KONG SAR, CHINA'),
      scan('2026-10-04', '11:13:00', 'EXAMPLE CITY - CHINA, PEOPLES REPUBLIC'),
      scan('2026-10-04', '09:20:00', 'EXAMPLE CITY - THE PEOPLE\'S REPUBLIC OF CHINA'),
      scan('2026-10-03', '18:00:00', 'EXAMPLE CITY - EXAMPLELAND'),
    ]), number);
    expect(result.events?.map((event) => event.time)).toEqual([
      '2026-10-05T07:13:00.000Z', '2026-10-04T09:34:00.000Z', '2026-10-04T03:13:00.000Z', '2026-10-04T01:20:00.000Z']);
    // The provider's own reading stays on the scan; a facility it cannot place is counted, not dated.
    expect(result.undated_event_count).toBe(1);
    expect(result.events?.[0]).toMatchObject({ provider_time_iso: '2026-10-05T09:13:00+02:00', time_provenance: 'provider_inferred' });
    // Unplaced as the latest scan, the reply cannot say where the parcel is.
    expect(carrierErrorKind(thrown(() => parse17TrackResponse(reply([
      scan('2026-10-05', '09:13:00', 'EXAMPLE CITY - EXAMPLELAND'), scan('2026-10-04', '09:20:00', 'EXAMPLE CITY - ITALY'),
    ]), number)))).toBe('indeterminate');
    // Another carrier's scans keep 17TRACK's reading: the clock and offset it shows.
    expect(parse17TrackResponse(reply([scan('2026-10-04', '17:34:00', 'EXAMPLE CITY - HONG KONG SAR, CHINA')], 'Example Parcel Co'), number)
      .events?.[0]?.time).toBe('2026-10-04T15:34:00.000Z');
  });

  it('reads Asendia USA\'s offset-less clock as the UTC A1 dates its scans in, not as US Eastern time', () => {
    const scan = (key: number) => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key, name: 'Asendia USA' }, events: [{
        time_iso: '2026-05-07T16:20:00-04:00', time_utc: '2026-05-07T20:20:00Z', time_raw: { date: '2026-05-07', time: '16:20:00', timezone: null },
        description: 'Arrived at destination', location: 'EXAMPLE CITY, Switzerland', stage: null, sub_status: 'InTransit_Other' }] }] } } }] });
    expect(parse17TrackResponse(scan(100016), number).events?.[0]).toMatchObject({ time: '2026-05-07T16:20:00.000Z',
      provider_time_iso: '2026-05-07T16:20:00-04:00', time_provenance: 'provider_inferred' });
    // UTC needs no zone named.
    expect(parse17TrackResponse(scan(100016), number).events?.[0]?.time_zone).toBeUndefined();
    // Straightship's page states UTC too.
    expect(parse17TrackResponse(scan(100262), number).events?.[0]?.time).toBe('2026-05-07T16:20:00.000Z');
    // Another feed of the same name keeps 17TRACK's reading.
    expect(parse17TrackResponse(scan(100999), number).events?.[0]?.time).toBe('2026-05-07T20:20:00.000Z');
  });

  it('reads J&T\'s scans in Saudi Arabia, shown at their Beijing digits under +03:00, at their hour in Riyadh', () => {
    const reply = (key: number, offset: string) => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key, name: 'J&T Express (SA)', country: 'SA' }, events: [{
        time_iso: `2026-05-08T02:20:00${offset}`, time_utc: null, time_raw: { date: '2026-05-08', time: '02:20:00', timezone: null },
        description: 'Departed', location: 'Sample City', stage: null, sub_status: 'InTransit_Other' }] }] } } }] });
    expect(parse17TrackResponse(reply(100402, '+03:00'), number).events?.[0]).toMatchObject({ time: '2026-05-07T18:20:00.000Z',
      time_zone: 'Asia/Riyadh', time_zone_basis: 'carrier', provider_time_iso: '2026-05-08T02:20:00+03:00', time_provenance: 'provider_inferred' });
    // Under Beijing's own offset, or from another feed, 17TRACK's reading stays.
    expect(parse17TrackResponse(reply(100402, '+08:00'), number).events?.[0]?.time).toBe('2026-05-07T18:20:00.000Z');
    expect(parse17TrackResponse(reply(100999, '+03:00'), number).events?.[0]?.time).toBe('2026-05-07T23:20:00.000Z');
  });

  it('reads Shiprocket\'s rows in India on India\'s clock, not as US Eastern time, and others as wall times', () => {
    const row = (time: string, location: string | null, timezone: string | null = null) => ({
      time_iso: `2026-05-07T${time}${timezone ?? '-04:00'}`, time_utc: null, time_raw: { date: '2026-05-07', time, timezone },
      description: 'In Transit - Trip Arrived', location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (key: number, events: unknown[]) => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key, name: 'Shiprocket' }, events }] } } }] });
    const parsed = parse17TrackResponse(reply(100662, [row('18:10:00', 'EXAMPLE CITY'), row('16:22:51', 'Example_Hub_D (Delhi)'),
      row('12:46:17', 'Example_Hub (Haryana)'), row('10:16:04', null), row('09:00:00', 'Example_Hub (Delhi)', '+05:30')]), number);
    expect(parsed.events?.map((event) => event.time ?? event.local_time).sort()).toEqual(['2026-05-07T03:30:00.000Z',
      '2026-05-07T07:16:17.000Z', '2026-05-07T10:16:04', '2026-05-07T10:52:51.000Z', '2026-05-07T18:10:00']);
    expect(parsed.events?.find((event) => event.location?.includes('Hub_D'))).toMatchObject({ time: '2026-05-07T10:52:51.000Z',
      provider_time_iso: '2026-05-07T16:22:51-04:00', time_provenance: 'provider_inferred' });
    expect(parsed.undated_event_count).toBeUndefined();
    // Another feed of the same name keeps 17TRACK's reading.
    expect(parse17TrackResponse(reply(100999, [row('16:22:51', 'Example_Hub_D (Delhi)')]), number).events?.[0]?.time)
      .toBe('2026-05-07T20:22:51.000Z');
  });

  it('reads Anjun Express\'s rows on the clock of the place they name, not under the -04:00 17TRACK adds', () => {
    const row = (time: string, location: string | null) => ({
      time_iso: `2026-11-09T${time}-04:00`, time_utc: null, time_raw: { date: '2026-11-09', time, timezone: null },
      description: 'O pacote chegou ao centro de trânsito', location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (key: number, events: unknown[]) => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key, name: 'Anjunexpress', country: 'BR' }, events }] } } }] });
    const parsed = parse17TrackResponse(reply(191915, [row('21:09:46', 'São Paulo / SP'), row('18:00:00', 'Manaus / AM'),
      row('15:31:26', 'Example Town / GO'), row('15:00:00', null)]), number);
    // A town the place reader does not know is read on its state's clock: Goiás keeps Brasília's.
    expect(parsed.events?.map((event) => event.time ?? event.local_time).sort()).toEqual(['2026-11-09T15:00:00',
      '2026-11-09T18:31:26.000Z', '2026-11-09T22:00:00.000Z', '2026-11-10T00:09:46.000Z']);
    expect(parsed.events?.find((event) => event.time === '2026-11-10T00:09:46.000Z')).toMatchObject({ time_zone: 'America/Sao_Paulo',
      time_zone_basis: 'place', provider_time_iso: '2026-11-09T21:09:46-04:00', time_provenance: 'provider_inferred' });
    expect(parsed.undated_event_count).toBeUndefined();
    // Another feed keeps 17TRACK's reading.
    expect(parse17TrackResponse(reply(100999, [row('21:09:46', 'São Paulo / SP')]), number).events?.[0]?.time).toBe('2026-11-10T01:09:46.000Z');
  });

  it('reads Neighbour Express\'s rows on the clock of the province they name, not under the +00:00 17TRACK adds', () => {
    const row = (time: string, location: string | null) => ({
      time_iso: `2026-11-22T${time}+00:00`, time_utc: `2026-11-22T${time}Z`, time_raw: { date: '2026-11-22', time, timezone: null },
      description: 'shipment data generated in NE system', location, stage: null, sub_status: 'InfoReceived' });
    const reply = (key: number, events: unknown[]) => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InfoReceived' }, tracking: { providers: [{ provider: { key, name: 'Neighbour Express', country: 'CA' }, events }] } } }] });
    const parsed = parse17TrackResponse(reply(100864, [row('13:20:24', 'Canada/ON/Example Town'), row('09:00:00', 'Canada/NS/Sample'), row('08:00:00', null)]), number);
    // Neighbour Express's own service dates the first at 13:20:24 at UTC-05:00.
    expect(parsed.events?.map((event) => event.time ?? event.local_time)).toEqual(['2026-11-22T18:20:24.000Z', '2026-11-22T13:00:00.000Z', '2026-11-22T08:00:00']);
    expect(parsed.events?.[0]).toMatchObject({ time_zone: 'America/Toronto', time_zone_basis: 'place' });
    expect(parsed.undated_event_count).toBeUndefined();
    // Another feed keeps 17TRACK's reading.
    expect(parse17TrackResponse(reply(100999, [row('13:20:24', 'Canada/ON/Example Town')]), number).events?.[0]?.time).toBe('2026-11-22T13:20:24.000Z');
  });

  it('reads Purolator\'s rows on the clock of the place they name, not under the -06:00 17TRACK adds', () => {
    const row = (time: string, location: string) => ({
      time_iso: `2026-11-10T${time}-06:00`, time_utc: null, time_raw: { date: '2026-11-10', time, timezone: null },
      description: 'Arrived at sort facility', location, stage: null, sub_status: 'InTransit_TransportArrived' });
    const reply = (key: number, events: unknown[]) => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key, name: 'Purolator', country: 'CA' }, events }] } } }] });
    const rows = [row('15:00:00', 'TORONTO, ON, CA'), row('14:00:00', 'HALIFAX, NS, CA'), row('10:00:00', 'EXAMPLE TOWN, ON, CA'), row('09:00:00', 'PUROLATOR, CA')];
    const parsed = parse17TrackResponse(reply(100042, rows), number);
    expect(parsed.events?.map((event) => [event.time ?? event.local_time, event.time_zone])).toEqual([
      ['2026-11-10T20:00:00.000Z', 'America/Toronto'], ['2026-11-10T18:00:00.000Z', 'America/Halifax'],
      ['2026-11-10T15:00:00.000Z', 'America/Toronto'], ['2026-11-10T09:00:00', undefined]]);
    expect(parsed.undated_event_count).toBeUndefined();
    // Another feed keeps 17TRACK's reading.
    expect(parse17TrackResponse(reply(100999, rows), number).events?.[0]?.time).toBe('2026-11-10T21:00:00.000Z');
  });

  it('reads Alibaba.com Logistics\' rows abroad on the clock of their place, not under the +08:00 17TRACK adds', () => {
    const row = (day: string, time: string, location: string, description: string) => ({
      time_iso: `2026-03-${day}T${time}+08:00`, time_utc: null, time_raw: { date: `2026-03-${day}`, time, timezone: null },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (key: number, events: unknown[]) => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key, name: 'Alibaba.com Logistics', country: 'CN' }, events }] } } }] });
    const rows = [
      row('20', '08:00:00', 'LE THILLAY PFC 95500', '末端承运商已提取，待送达'),
      row('19', '10:00:00', 'FR', '目的地清关完成'),
      row('18', '09:00:00', 'US', '货物等待中转'),
      row('17', '20:00:00', 'NL', '航班到达'),
      row('17', '12:00:00', 'HK', '航班起飞'),
      row('15', '18:00:00', 'FR', 'LINE_DELIVER_MAINLINE_SUCCESS'),
      row('14', '09:00:00', '深圳', 'ARRIVAL_WAREHOUSE'),
      row('13', '09:00:00', 'ONLINE', 'PAY_ONLINE'),
    ];
    const parsed = parse17TrackResponse(reply(191193, rows), number);
    expect(parsed.events?.map((event) => [event.time ?? event.local_time, event.time_zone])).toEqual([
      ['2026-03-20T07:00:00.000Z', 'Europe/Paris'], ['2026-03-19T09:00:00.000Z', 'Europe/Paris'], ['2026-03-18T09:00:00', undefined],
      ['2026-03-17T19:00:00.000Z', 'Europe/Amsterdam'], ['2026-03-17T04:00:00.000Z', undefined], ['2026-03-15T10:00:00.000Z', undefined],
      ['2026-03-14T01:00:00.000Z', undefined]]);
    // The payment made online is the shipper's bill, not a scan.
    expect(parsed.events?.some((event) => /pay_online|paid online/i.test(event.description ?? ''))).toBe(false);
    // Another feed keeps 17TRACK's reading.
    expect(parse17TrackResponse(reply(100999, rows), number).events?.[0]?.time).toBe('2026-03-20T00:00:00.000Z');
  });

  it('dates DPD China\'s rows by their place, as its adapter does, not under the +08:00 17TRACK adds', () => {
    const row = (day: string, time: string, description: string, location: string) => ({
      time_iso: `2026-11-${day}T${time}+08:00`, time_utc: null, time_raw: { date: `2026-11-${day}`, time, timezone: null },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (key: number, events: unknown[]) => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, shipping_info: { shipper_address: { country: 'CN' }, recipient_address: { country: 'ES' } },
        tracking: { providers: [{ provider: { key, name: 'DPD (CN)', country: 'CN' }, events }] } } }] });
    const rows = [row('20', '08:07:30', 'Out for Delivery Scan', 'Spain'), row('18', '15:55:45', 'Hub scan', 'Germany'),
      row('09', '19:10:30', 'Order Created', 'ShenZhen')];
    const parsed = parse17TrackResponse(reply(101032, rows), number);
    expect(parsed.events?.map((event) => [event.time, event.time_zone])).toEqual([
      ['2026-11-20T07:07:30.000Z', 'Europe/Madrid'], ['2026-11-18T14:55:45.000Z', 'Europe/Berlin'], ['2026-11-09T11:10:30.000Z', 'Asia/Shanghai']]);
    // Another feed keeps 17TRACK's reading.
    expect(parse17TrackResponse(reply(100999, rows), number).events?.[0]?.time).toBe('2026-11-20T00:07:30.000Z');
  });

  it('dates DPD Group\'s rows on Germany\'s clock or their country\'s, not under the +00:00 17TRACK adds, and reads the goods issue as registered', () => {
    const row = (time: string, description: string, location: string, sub_status: string) => ({ time_iso: `2026-11-20T${time}+00:00`, time_utc: null,
      time_raw: { date: '2026-11-20', time, timezone: null }, description, location, stage: null, sub_status });
    const reply = (key: number) => ({ meta: { code: 200 }, shipments: [{ number, code: 200, shipment: { latest_status: { status: 'InTransit' },
      tracking: { providers: [{ provider: { key, name: 'DPD Group', country: null }, events: [
        row('21:10:00', 'Parcel on its way', 'BT1 1AA Sampletown GB', 'InTransit_Other'), row('19:20:00', 'Parcel on its way', '01234 Sampletown ES', 'InTransit_Other'),
        row('16:44:00', 'Goods issue at sender.', 'DPD data centre', 'InTransit_Other'),
        row('15:29:00', 'Order information has been transmitted to DPD.', 'DPD data centre', 'InfoReceived')] }] } } }] });
    const parsed = parse17TrackResponse(reply(101108), number);
    expect(parsed.events?.map((event) => [event.time, event.time_zone, event.time_zone_basis, event.stage])).toEqual([
      ['2026-11-20T21:10:00.000Z', 'Europe/London', 'place', 'in_transit'], ['2026-11-20T18:20:00.000Z', 'Europe/Madrid', 'place', 'in_transit'],
      ['2026-11-20T15:44:00.000Z', 'Europe/Berlin', 'carrier', 'registered'], ['2026-11-20T14:29:00.000Z', 'Europe/Berlin', 'carrier', 'registered']]);
    // Another feed keeps 17TRACK's reading.
    expect(parse17TrackResponse(reply(100999), number).events?.[3]?.time).toBe('2026-11-20T15:29:00.000Z');
  });

  it('dates Kaz Post\'s rows on Kazakhstan\'s +05:00, as Kazpost\'s adapter does, not under the +06:00 17TRACK adds', () => {
    const row = (day: string, time: string, description: string, location: string) => ({
      time_iso: `2026-12-${day}T${time}+06:00`, time_utc: null, time_raw: { date: `2026-12-${day}`, time, timezone: null },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (key: number, events: unknown[]) => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country: 'KZ' } },
        tracking: { providers: [{ provider: { key, name: 'Kaz Post', country: 'KZ' }, events }] } } }] });
    const rows = [row('12', '15:50:49', 'Сұрыптау орталығына келді', 'Восточно-Казахстанская Область, Город областного значения Усть-Каменогорск'),
      row('07', '18:41:42', 'Кедендік ресімдеуден өтті', 'Алматинская Область, Илийский Район')];
    const parsed = parse17TrackResponse(reply(11011, rows), number);
    // Kazpost's own tracker gives the customs release at 18:41:42 Almaty time, UTC+05:00.
    expect(parsed.events?.map((event) => [event.time, event.time_zone])).toEqual([
      ['2026-12-12T10:50:49.000Z', 'Asia/Almaty'], ['2026-12-07T13:41:42.000Z', 'Asia/Almaty']]);
    // Another feed keeps 17TRACK's reading.
    expect(parse17TrackResponse(reply(100999, rows), number).events?.[1]?.time).toBe('2026-12-07T12:41:42.000Z');
  });

  it('reads 17FEIA\'s truck rows on the clocks its adapter gives them, not on the +08:00 label 17TRACK marks its own', () => {
    const row = (day: string, time: string, description: string, timezone: string | null = '+08:00', location: string | null = null) => ({
      time_iso: `2026-12-${day}T${time}+08:00`, time_utc: null, time_raw: { date: `2026-12-${day}`, time, timezone },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (key: number, events: unknown[]) => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country: 'ES' } },
        tracking: { providers: [{ provider: { key, name: '17FEIA', country: 'CN' }, events }] } } }] });
    const rows = [row('13', '07:10:00', 'Entered the EU.'), row('10', '10:22:41', 'Arrived at EU border, queuing for entry; estimated entry on:'),
      row('07', '17:05:00', 'Arrived in Belarus'), row('04', '20:16:00', 'Arrived in Russia'), row('02', '13:58:00', 'Arrived in Kazakhstan'),
      row('02', '08:47:00', 'Truck has departed the country.'), row('02', '06:13:52', 'Warehouse receipt.', null, 'ShangHai')];
    const parsed = parse17TrackResponse(reply(190164, rows), number);
    expect(parsed.events?.map((event) => [event.description, event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['Entered the EU.', '2026-12-12T23:10:00.000Z', 'Asia/Shanghai', 'carrier'],
      ['Arrived at EU border, queuing for entry; estimated entry on:', '2026-12-10T02:22:41.000Z', 'Asia/Shanghai', 'carrier'],
      ['Arrived in Belarus', '2026-12-07T14:05:00.000Z', 'Europe/Minsk', 'place'],
      ['Arrived in Russia', '2026-12-04T17:16:00.000Z', 'Europe/Moscow', 'place'],
      ['Arrived in Kazakhstan', '2026-12-02T08:58:00.000Z', 'Asia/Almaty', 'place'],
      ['Truck has departed the country.', '2026-12-02T00:47:00.000Z', 'Asia/Shanghai', 'neighbour'],
      ['Warehouse receipt.', '2026-12-01T22:13:52.000Z', 'Asia/Shanghai', 'carrier']]);
    // The copy keeps 17TRACK's label beside it, which no longer dates it, so a consumer does not take it as the carrier's.
    expect(parsed.events?.[4]).toMatchObject({ provider_time_iso: '2026-12-02T13:58:00+08:00', time_provenance: 'carrier_reported' });
    // Another feed keeps 17TRACK's reading.
    expect(parse17TrackResponse(reply(100999, rows), number).events?.[4]?.time).toBe('2026-12-02T05:58:00.000Z');
  });

  it('reads SkyPostal\'s flight, landing and customs entry on Miami\'s clock, and the steps told in the country under its offset', () => {
    const row = (day: string, time: string, description: string, timezone = '-03:00', location = 'BR') => ({
      time_iso: `2026-11-${day}T${time}${timezone}`, time_utc: null, time_raw: { date: `2026-11-${day}`, time, timezone },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (key: number, events: unknown[]) => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key, name: 'SkyPostal', country: 'US' }, events }] } } }] });
    const times = (key: number, events: unknown[]) => parse17TrackResponse(reply(key, events), number).events
      ?.map((event) => [event.description, event.time, event.time_zone]);
    const rows = [row('16', '09:30:00', 'OUT FOR DELIVERY'), row('11', '08:20:00', 'TENDERED TO LOCAL CARRIER'),
      row('10', '16:00:00', 'DELIVERED TO LAST MILE PROVIDER'), row('10', '12:40:00', 'CUSTOMS CLEARED'),
      row('10', '07:15:00', 'CUSTOMS ENTRY'), row('10', '04:30:00', 'ARRIVED IN COUNTRY'), row('09', '20:10:00', 'FLIGHT DEPARTED', '-05:00', 'US')];
    expect(times(100149, rows)).toEqual([
      ['OUT FOR DELIVERY', '2026-11-16T12:30:00.000Z', undefined],
      ['TENDERED TO LOCAL CARRIER', '2026-11-11T11:20:00.000Z', undefined],
      ['DELIVERED TO LAST MILE PROVIDER', '2026-11-10T19:00:00.000Z', undefined],
      ['CUSTOMS CLEARED', '2026-11-10T15:40:00.000Z', undefined],
      ['CUSTOMS ENTRY', '2026-11-10T12:15:00.000Z', 'America/New_York'],
      ['ARRIVED IN COUNTRY', '2026-11-10T09:30:00.000Z', 'America/New_York'],
      ['FLIGHT DEPARTED', '2026-11-10T01:10:00.000Z', 'America/New_York']]);
    expect(parse17TrackResponse(reply(100149, rows), number).events?.[4]).toMatchObject({ time_zone_basis: 'carrier', provider_time_iso: '2026-11-10T07:15:00-03:00' });
    // Another feed keeps 17TRACK's reading.
    expect(times(100999, [row('10', '07:15:00', 'CUSTOMS ENTRY')])).toEqual([['CUSTOMS ENTRY', '2026-11-10T10:15:00.000Z', undefined]]);
  });

  it('reads Quick Rabbit\'s rows on Madrid\'s clock, not under the -04:00 17TRACK adds', () => {
    const row = (date: string, time: string, timezone: string | null = null) => ({
      time_iso: `${date}T${time}${timezone ?? '-04:00'}`, time_utc: null, time_raw: { date, time, timezone },
      description: 'Delivered', location: null, stage: null, sub_status: 'Delivered_Other' });
    const reply = (key: number, events: unknown[]) => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'Delivered' }, tracking: { providers: [{ provider: { key, name: 'QUICK RABBIT' }, events }] } } }] });
    const parsed = parse17TrackResponse(reply(101309, [row('2026-10-25', '23:07:00'), row('2026-10-23', '01:11:36')]), number);
    expect(parsed.events?.map((event) => event.time)).toEqual(['2026-10-25T22:07:00.000Z', '2026-10-22T23:11:36.000Z']);
    expect(parsed.events?.[0]).toMatchObject({ provider_time_iso: '2026-10-25T23:07:00-04:00', time_provenance: 'provider_inferred' });
    // Another feed keeps 17TRACK's reading.
    expect(parse17TrackResponse(reply(100999, [row('2026-10-25', '23:07:00')]), number).events?.[0]?.time).toBe('2026-10-26T03:07:00.000Z');
  });

  it('reads Venipak\'s rows on Vilnius\'s clock, not under the +01:00 17TRACK adds', () => {
    const row = (date: string, time: string, description: string) => ({
      time_iso: `${date}T${time}+01:00`, time_utc: null, time_raw: { date, time, timezone: null },
      description, location: null, stage: null, sub_status: 'InTransit_Other' });
    const reply = (key: number, events: unknown[]) => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key, name: 'Venipak' }, events }] } } }] });
    const rows = [row('2026-12-11', '08:40:00', 'The parcel is out for delivery'), row('2026-07-10', '16:30:00', 'At terminal, EXAMPLE')];
    expect(parse17TrackResponse(reply(100218, rows), number).events?.map((event) => [event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-12-11T06:40:00.000Z', 'Europe/Vilnius', 'carrier'], ['2026-07-10T13:30:00.000Z', 'Europe/Vilnius', 'carrier']]);
    // Another feed keeps 17TRACK's reading.
    expect(parse17TrackResponse(reply(100999, rows), number).events?.[0]?.time).toBe('2026-12-11T07:40:00.000Z');
  });

  it('reads CTT\'s rows at a CTT Express agency, and the acceptance as it takes the parcel in, on Madrid\'s clock', () => {
    const row = (date: string, time: string, description: string, location: string | null) => ({
      time_iso: `${date}T${time}+00:00`, time_utc: null, time_raw: { date, time, timezone: null },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (key: number, events: unknown[]) => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, shipping_info: { shipper_address: { country: 'ES' }, recipient_address: { country: 'PT' } },
        tracking: { providers: [{ provider: { key, name: 'CTT', country: 'PT' }, events }] } } }] });
    const times = (key: number, events: unknown[]) => parse17TrackResponse(reply(key, events), number).events?.map((event) => event.time);
    expect(times(16101, [row('2026-10-28', '03:07:47', 'Em trânsito, Chegou ao centro operacional', 'C.O. EXAMPLE'),
      row('2026-10-27', '11:12:57', 'Em trânsito, Chegou ao centro operacional', '009999 - (PL) EXAMPLE AGENCY'),
      row('2026-10-27', '11:12:56', 'Aceite, O envio foi aceite. O processo de envio foi iniciado', null),
      row('2026-10-27', '09:13:40', 'Informação recebida, A informação sobre o envio foi recebida.', null)]))
      .toEqual(['2026-10-28T03:07:47.000Z', '2026-10-27T10:12:57.000Z', '2026-10-27T10:12:56.000Z', '2026-10-27T09:13:40.000Z']);
    // In summer too, where 17TRACK labels the row with the offset Portugal keeps on the day it looks.
    expect(times(16101, [row('2026-10-22', '16:27:53', 'Em trânsito, Chegou ao centro operacional', '009999 - (PL) EXAMPLE AGENCY'),
      row('2026-10-22', '16:27:52', 'Aceite, O envio foi aceite. O processo de envio foi iniciado', null)]))
      .toEqual(['2026-10-22T14:27:53.000Z', '2026-10-22T14:27:52.000Z']);
    expect(times(16101, [row('2026-11-11', '15:02:47', 'Arrived', 'Las Palmas'), row('2026-11-11', '15:02:46', 'Accepted', null)]))
      .toEqual(['2026-11-11T15:02:47.000Z', '2026-11-11T15:02:46.000Z']);
    // Each names the zone it is read on: the agency's from its place, the acceptance's borrowed from the agency's scan.
    expect(parse17TrackResponse(reply(16101, [row('2026-10-22', '16:27:53', 'Em trânsito, Chegou ao centro operacional', '009999 - (PL) EXAMPLE AGENCY'),
      row('2026-10-22', '16:27:52', 'Aceite, O envio foi aceite. O processo de envio foi iniciado', null)]), number).events
      ?.map(({ time_zone, time_zone_basis }) => [time_zone, time_zone_basis])).toEqual([['Europe/Madrid', 'place'], ['Europe/Madrid', 'neighbour']]);
    // Another feed keeps 17TRACK's reading.
    expect(times(100999, [row('2026-10-27', '11:12:57', 'In transit', '009999 - (PL) EXAMPLE AGENCY')])).toEqual(['2026-10-27T11:12:57.000Z']);
  });

  it('reads Huiyi Logistics\' rows in China on Beijing\'s clock, not as their "+00:00", and keeps the others\' wall clocks', () => {
    const row = (time: string, location: string) => ({
      time_iso: `2026-05-07T${time}+00:00`, time_utc: `2026-05-07T${time}Z`, time_raw: { date: '2026-05-07', time, timezone: '+00:00' },
      description: 'In Transit', location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (key: number, events: unknown[]) => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key, name: 'HYWL' }, events }] } } }] });
    const parsed = parse17TrackResponse(reply(192109, [row('22:43:31', 'Example Town, 00000'), row('19:43:31', 'Hong Kong International Hub'),
      row('15:51:00', 'Shenzhen 00000000'), row('10:43:31', '深圳')]), number);
    expect(parsed.events?.map((event) => event.time)).toEqual([undefined, '2026-05-07T11:43:31.000Z',
      '2026-05-07T07:51:00.000Z', '2026-05-07T02:43:31.000Z']);
    expect(parsed.events?.[0]?.local_time).toBe('2026-05-07T22:43:31');
    expect(parsed.events?.[0]?.time_zone).toBeUndefined();
    expect(parsed.events?.[1]).toMatchObject({ time_zone: 'Asia/Shanghai', time_zone_basis: 'place' });
    expect(parsed.undated_event_count).toBeUndefined();
    // Another feed keeps 17TRACK's reading.
    expect(parse17TrackResponse(reply(100999, [row('15:51:00', 'Shenzhen')]), number).events?.[0]?.time).toBe('2026-05-07T15:51:00.000Z');
  });

  it("keeps the wall clocks of FIRST LINE's rows at the destination, which 17TRACK labels with Beijing's +08:00", () => {
    // So read, an arrival at a Paris airport came seven hours early, before the customs scans that follow it.
    const row = (date: string, time: string, description: string, location: string) => ({
      time_iso: `${date}T${time}+08:00`, time_utc: null, time_raw: { date, time, timezone: null },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (key: number, name: string, events: unknown[]): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key, name, country: 'CN' }, events }] } } }] });
    const parsed = parse17TrackResponse(reply(191047, '1ST', [
      row('2026-05-12', '13:20:00', 'The package has been transferred to the service provider', 'CDG'),
      row('2026-05-12', '08:05:00', 'The package is being submitted for customs clearance', 'CDG'),
      row('2026-05-11', '19:40:00', 'Arrived at destination airport', 'CDG'),
      row('2026-05-09', '21:10:00', 'Hand over to airline', 'Hong Kong'),
      row('2026-05-06', '22:15:30', 'Barcode scanning', 'SHENZHEN'),
      row('2026-05-04', '16:45:12', 'Forecast has been received', ''),
    ]), number);
    expect(parsed.events?.map((event) => [event.time ?? `local ${event.local_time}`, event.time_zone])).toEqual([
      ['local 2026-05-12T13:20:00', undefined], ['local 2026-05-12T08:05:00', undefined], ['local 2026-05-11T19:40:00', undefined],
      ['2026-05-09T13:10:00.000Z', undefined], ['2026-05-06T14:15:30.000Z', undefined], ['2026-05-04T08:45:12.000Z', undefined]]);
    expect(parsed.undated_event_count).toBeUndefined();
    // 3PE Express's agents type their remarks in China, also at the country ahead.
    expect(parse17TrackResponse(reply(191047, '1ST', [
      row('2026-05-12', '11:05:00', '已提到货物，当地下一个工作日移交服务商', 'US'), row('2026-05-11', '09:05:00', 'Import Scan', 'US'),
    ]), number).events?.map((event) => event.time ?? `local ${event.local_time}`)).toEqual(['2026-05-12T03:05:00.000Z', 'local 2026-05-11T09:05:00']);
    // Another feed keeps 17TRACK's reading.
    expect(parse17TrackResponse(reply(100999, 'Example', [row('2026-05-11', '19:40:00', 'Arrived at destination airport', 'CDG')]), number)
      .events?.[0]?.time).toBe('2026-05-11T11:40:00.000Z');
  });

  it("keeps the wall clocks of OCK's rows abroad, which 17TRACK labels UTC, and its reading of the rows in China", () => {
    // So read, the departure from Korea came three hours after the landing in the United States that followed it.
    const row = (iso: string, description: string, location: string) => ({
      time_iso: iso, time_utc: null, time_raw: { date: iso.slice(0, 10), time: iso.slice(11, 19), timezone: null },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const parsed = parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key: 191596, name: 'OCK', country: 'CN' }, events: [
        row('2026-05-14T01:07:00+00:00', 'Next stop destination airport', 'KR'),
        row('2026-05-13T22:00:00+00:00', 'Arrived at destination airport', 'US'),
        row('2026-05-12T15:04:00+00:00', 'Arrived at the International airport', 'KR'),
        row('2026-05-10T14:27:00+08:00', 'Export customs declaration completed', 'ShenZhen'),
        row('2026-05-01T18:54:59+08:00', 'Packaged', ''),
      ] }] } } }] }, number);
    expect(parsed.events?.map((event) => event.time ?? `local ${event.local_time}`)).toEqual([
      'local 2026-05-14T01:07:00', 'local 2026-05-13T22:00:00', 'local 2026-05-12T15:04:00',
      '2026-05-10T06:27:00.000Z', '2026-05-01T10:54:59.000Z']);
  });

  it("keeps the wall clocks of Piggy Express's rows, which 17TRACK labels +08:00, and writes their places as its adapter does", () => {
    // So read, a morning's scan came on the evening before it, and "DE" was Germany.
    const row = (date: string, time: string, description: string, location: string) => ({
      time_iso: `${date}T${time}+08:00`, time_utc: null, time_raw: { date, time, timezone: null },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const parsed = parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key: 100425, name: 'PiggyExpress', country: 'US' }, events: [
        row('2026-05-12', '09:25:00', 'The parcel is arriving', 'DE,EXAMPLE CITY,00000-0000'),
        row('2026-05-08', '10:30:00', 'Arrived Regional Destination Facility', 'DE'),
      ] }] } } }] }, number);
    expect(parsed.events?.map((event) => [event.local_time, event.time, event.location, event.stage])).toEqual([
      ['2026-05-12T09:25:00', undefined, 'EXAMPLE CITY, DE, US', 'in_transit'], ['2026-05-08T10:30:00', undefined, 'DE, US', 'in_transit']]);
  });

  it("keeps the wall clocks of CNE's rows at an airport abroad, which 17TRACK labels with Beijing's +08:00", () => {
    // So read, the arrival at Amsterdam came nine hours after the flight left the transit airport.
    const row = (date: string, time: string, description: string, location: string) => ({
      time_iso: `${date}T${time}+08:00`, time_utc: null, time_raw: { date, time, timezone: null },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const parsed = parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key: 190208, name: 'CNE', country: 'CN' }, events: [
        row('2026-05-14', '10:20:00', 'Arrived at destination', 'Netherlands'),
        row('2026-05-13', '14:30:00', 'Arrived at Import Airport', 'Schiphol International Airport - Netherlands'),
        row('2026-05-13', '05:30:00', 'Shipment Depart From Transit Airport', ''),
        row('2026-05-12', '03:30:00', 'Shipment Departed From Original Country', 'CN.Shanghai Pudong Airport - China'),
        row('2026-05-10', '23:15:00', 'Depart From Local Facility', 'CN.CNE East China Sort Facility'),
      ] }] } } }] }, number);
    expect(parsed.events?.map((event) => event.time ?? `local ${event.local_time}`)).toEqual([
      '2026-05-14T02:20:00.000Z', 'local 2026-05-13T14:30:00', '2026-05-12T21:30:00.000Z',
      '2026-05-11T19:30:00.000Z', '2026-05-10T15:15:00.000Z']);
  });

  it("reads JiaYou's rows in Canada on their own clocks, which 17TRACK labels with Beijing's +08:00", () => {
    // So read, UniUni's receipt came fifteen hours early, before the flight had landed.
    const row = (date: string, time: string, description: string, location = '', sub_status = 'InTransit_Other') => ({
      time_iso: `${date}T${time}+08:00`, time_utc: null, time_raw: { date, time, timezone: null }, description, location, stage: null, sub_status });
    const parsed = parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key: 190274, name: 'JIAYOU EXP', country: 'CN' }, events: [
        row('2026-05-14', '09:10:00', 'Parcel received by UniUni', 'Delta BC Canada'),
        row('2026-05-13', '16:20:00', 'Your parcel has been released by customs', 'Vancouver'),
        row('2026-05-13', '03:40:00', 'Your parcel has arrived at the destination airport', 'Canada'),
        row('2026-05-12', '11:05:00', "Your parcel's electronic customs clearance data has been approved by CBSA", 'Canada'),
        row('2026-05-11', '21:15:00', 'The package has been sorted and sent from the warehouse', 'Dongguan'),
        row('2026-05-09', '20:30:08', 'shipping information received. your parcel is on its way to uniuni for delivery to you', '', 'InfoReceived'),
        row('2026-05-10', '08:30:00', 'Parcel data received', '', 'InfoReceived'),
      ] }] } } }] }, number);
    expect(parsed.events?.map((event) => [event.time ?? `local ${event.local_time}`, event.stage])).toEqual([
      ['2026-05-14T16:10:00.000Z', 'in_transit'], ['2026-05-13T23:20:00.000Z', 'in_transit'], ['local 2026-05-13T03:40:00', 'in_transit'],
      ['2026-05-12T18:05:00.000Z', 'in_transit'], ['2026-05-11T13:15:00.000Z', 'in_transit'],
      ['2026-05-10T00:30:08.000Z', 'pending'], ['2026-05-10T00:30:00.000Z', 'registered']]);
    expect(parsed.current_stage).toBe('in_transit');
  });

  it("leaves UniUni's notice on JiaYou's copy without a stage, so it never takes a parcel under way back to registered", () => {
    const row = (date: string, time: string, description: string, location: string, sub_status = 'InTransit_Other') => ({
      time_iso: `${date}T${time}+08:00`, time_utc: null, time_raw: { date, time, timezone: null }, description, location, stage: null, sub_status });
    const read = (day: string) => parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key: 190274, name: 'JIAYOU EXP', country: 'CN' }, events: [
        row('2026-05-12', '07:48:00', 'Your parcel is being sent to destination airport', 'China'),
        row(day, '06:35:13', 'Shipping information received. Your parcel is on its way to UniUni for delivery to you', 'UNI DATA CENTER', 'InfoReceived'),
        row('2026-05-11', '05:49:00', 'Your package has completed export customs clearance', 'China'),
      ] }] } } }] }, number);
    // On UTC the notice is the newest scan, hours after the flight's.
    expect(read('2026-05-12')).toMatchObject({ current_stage: 'in_transit', last_update: '2026-05-12T06:35:13.000Z' });
    // A day the calendar lacks refuses the reply, as any row's does.
    expect(() => read('2026-02-30')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it("keeps the wall clocks of Suhu's rows at the destination, which 17TRACK labels with Beijing's +08:00", () => {
    // So read, the Amsterdam scans came seven hours early; the rows in China keep 17TRACK's reading.
    const row = (date: string, time: string, description: string, location: string) => ({
      time_iso: `${date}T${time}+08:00`, time_utc: null, time_raw: { date, time, timezone: null },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const parsed = parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key: 191030, name: 'suhu supply chain', country: 'CN' }, events: [
        row('2026-05-12', '12:35:00', 'Delivery to local courier', 'AMS'),
        row('2026-05-11', '07:45:00', 'The flight arrived at the destination port', 'AMS'),
        row('2026-05-10', '18:42:00', 'Handover to airline', 'China'),
        row('2026-05-09', '22:08:45', 'Domestic sorting center outbound', 'DONGGUAN'),
        row('2026-05-08', '05:00:45', 'Shipment data received.', 'CN'),
      ] }] } } }] }, number);
    expect(parsed.events?.map((event) => event.time ?? `local ${event.local_time}`)).toEqual([
      'local 2026-05-12T12:35:00', 'local 2026-05-11T07:45:00',
      '2026-05-10T10:42:00.000Z', '2026-05-09T14:08:45.000Z', '2026-05-07T21:00:45.000Z']);
  });

  it("keeps the wall clocks of Shouwu's rows abroad, but iMile's and the notes written in China", () => {
    const row = (date: string, time: string, description: string, location: string) => ({
      time_iso: `${date}T${time}+08:00`, time_utc: null, time_raw: { date, time, timezone: '+08:00' },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const parsed = parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key: 190436, name: 'SWE', country: 'CN' }, events: [
        row('2026-05-15', '07:30:00', '【ROM 10】Shipment out for delivery.', 'IT'),
        row('2026-05-13', '12:02:00', 'Custom clearance completed', 'AMS'),
        row('2026-05-12', '07:41:00', 'Arrived at airport of Destination', 'AMS'),
        row('2026-05-12', '03:42:00', 'Departed from export airport', 'Shanghai, China'),
        row('2026-05-11', '20:48:30', 'Arrival processing center', 'CN,SWE Sample Sort Facility'),
      ] }] } } }] }, number);
    expect(parsed.events?.map((event) => event.time ?? `local ${event.local_time}`)).toEqual([
      '2026-05-14T23:30:00.000Z', 'local 2026-05-13T12:02:00', 'local 2026-05-12T07:41:00',
      '2026-05-11T19:42:00.000Z', '2026-05-11T12:48:30.000Z']);
  });

  it("reads Suhu's rows without a place on the destination's clock from the landing on, as Suhu's own answer is dated", () => {
    // 17TRACK labels them with Beijing's +08:00: so read, Poste Italiane's first scan came seven hours early.
    const row = (date: string, time: string, description: string, location = '') => ({
      time_iso: `${date}T${time}+08:00`, time_utc: null, time_raw: { date, time, timezone: null },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const times = (recipient?: string) => parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'InTransit' }, ...(recipient ? { shipping_info: { recipient_address: { country: recipient } } } : {}),
      tracking: { providers: [{ provider: { key: 191030, name: 'suhu supply chain', country: 'CN' }, events: [
        row('2026-11-20', '18:40:00', 'First parcel scan along Poste Italiane’s logistic network'),
        row('2026-11-18', '16:12:00', 'Delivery to local courier'),
        row('2026-11-17', '08:15:00', 'The flight arrived at the destination port'),
        row('2026-11-16', '23:30:00', 'Flight departed from origin country'),
        row('2026-11-16', '10:00:00', 'Handover to airline'),
        row('2026-11-14', '21:45:10', 'Domestic sorting center outbound', 'DONGGUAN'),
      ] }] } } }] }, number).events?.map((event) => [event.time, event.time_zone]);
    const china = [['2026-11-16T15:30:00.000Z', undefined], ['2026-11-16T02:00:00.000Z', undefined], ['2026-11-14T13:45:10.000Z', undefined]];
    expect(times('IT')).toEqual([['2026-11-20T17:40:00.000Z', 'Europe/Rome'], ['2026-11-18T15:12:00.000Z', 'Europe/Rome'],
      ['2026-11-17T07:15:00.000Z', 'Europe/Rome'], ...china]);
    // Without the destination, they keep 17TRACK's reading.
    expect(times()).toEqual([['2026-11-20T10:40:00.000Z', undefined], ['2026-11-18T08:12:00.000Z', undefined],
      ['2026-11-17T00:15:00.000Z', undefined], ...china]);
  });

  it("reads HuaHan's copies of a local carrier's scans abroad on their place's clock, and its own rows as labeled", () => {
    // 17TRACK labels the leg's wall clocks +08:00: so read, an American courier's scans came half a day early.
    const row = (date: string, time: string, description: string, location: string) => ({
      time_iso: `${date}T${time}+08:00`, time_utc: null, time_raw: { date, time, timezone: null },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (key: number, events: unknown[], country = 'US'): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country } },
        tracking: { providers: [{ provider: { key, name: 'HuaHan Logistics', country: 'CN' }, events }] } } }] });
    const parsed = parse17TrackResponse(reply(190003, [
      row('2026-11-24', '16:43:00', 'Parcel is out for delivery.', 'Newark,NJ,07101,US'),
      row('2026-11-23', '22:42:00', 'Parcel departed from Facility.', 'Chicago,IL,60601,US'),
      row('2026-11-21', '10:00:00', 'Parcel received by local Facility.', 'US'),
      row('2026-11-13', '19:19:00', 'Shipment information received', ''),
    ]), number);
    expect(parsed.events?.map((event) => [event.time ?? `local ${event.local_time}`, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-11-24T21:43:00.000Z', 'America/New_York', 'place'],
      ['2026-11-24T04:42:00.000Z', 'America/Chicago', 'place'],
      // The United States alone keeps several clocks: the wall clock stays.
      ['local 2026-11-21T10:00:00', undefined, undefined],
      ['2026-11-13T11:19:00.000Z', undefined, undefined],
    ]);
    // Another feed keeps 17TRACK's reading.
    expect(parse17TrackResponse(reply(100999, [row('2026-11-23', '22:42:00', 'Arrived', 'Chicago,IL,60601,US')]), number).events?.[0]?.time)
      .toBe('2026-11-23T14:42:00.000Z');
    // HuaHan's own arrival at the destination airport is on Beijing's clock, wherever the airport: 17TRACK's reading stays.
    expect(parse17TrackResponse(reply(190003, [row('2026-11-20', '14:29:24', 'Arrived at destination airport', 'NL')], 'NL'), number).events?.[0]?.time)
      .toBe('2026-11-20T06:29:24.000Z');
    // So does a row its place's clock dates after the read, as the start of a clearance an hour ago on Beijing's.
    const lately = DateTime.now().setZone('Asia/Shanghai').minus({ hours: 1 }).startOf('second');
    expect(parse17TrackResponse(reply(190003, [row(lately.toFormat('yyyy-MM-dd'), lately.toFormat('HH:mm:ss'), 'Import Customs clearance started', 'HU')],
      'HU'), number).events?.[0]?.time).toBe(lately.toUTC().toISO());
    // USPS's sentence states the facility's clock; HuaHan relays the row on Beijing's, which the facility's clock put thirteen hours late.
    const sentence = row('2026-12-05', '00:48:00', 'Arrived at USPS Facility -> Your item arrived at our USPS facility in COLUMBUS OH DISTRIBUTION CENTER '
      + '43000 on December 4, 2026 at 11:48 am. The item is currently in transit to the next facility.', 'COLUMBUS OH DISTRIBUTION CENTER, US');
    expect(parse17TrackResponse(reply(190003, [sentence]), number).events?.map((event) => [event.time, event.time_zone, event.time_zone_basis]))
      .toEqual([['2026-12-04T16:48:00.000Z', 'America/New_York', 'place']]);
    // CTT Express's notice, relayed without a place on Madrid's clock, as HuaHan's adapter reads it: minutes after the arrival in China.
    expect(parse17TrackResponse(reply(190003, [
      row('2026-11-26', '11:49:00', 'Pendiente de recepción en CTT Express', ''),
      row('2026-11-26', '18:47:51', 'Arrived at origin facility', 'Example'),
    ]), number).events?.map((event) => [event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-11-26T10:49:00.000Z', 'Europe/Madrid', 'carrier'],
      ['2026-11-26T10:47:51.000Z', undefined, undefined],
    ]);
    // The delivering carrier's rows after the hand-off name no place: the destination's clock, as HuaHan's adapter reads them.
    expect(parse17TrackResponse(reply(190003, [
      row('2026-12-10', '07:20:00', 'Arrived in your region', ''),
      row('2026-12-09', '23:30:00', 'Processed at the sorting center', ''),
      row('2026-12-08', '14:44:40', 'Has been given to local carrier', 'NL'),
      row('2026-11-25', '09:30:37', 'Shipment information received', ''),
    ], 'NL'), number).events?.map((event) => [event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-12-10T06:20:00.000Z', 'Europe/Amsterdam', 'destination'],
      ['2026-12-09T22:30:00.000Z', 'Europe/Amsterdam', 'destination'],
      ['2026-12-08T13:44:40.000Z', 'Europe/Amsterdam', 'place'],
      ['2026-11-25T01:30:37.000Z', undefined, undefined],
    ]);
  });

  it("keeps 17TRACK's instant for USPS's rows HuaHan relays, and their wording over the delivery's code", () => {
    // HuaHan relays USPS's feed on Beijing's clock under +08:00, and 17TRACK files its last rows under the delivery.
    const row = (clock: string, description: string, location: string, sub_status = 'InTransit_Other') => ({
      time_iso: `${clock}+08:00`, time_utc: null, time_raw: { date: clock.slice(0, 10), time: clock.slice(11), timezone: null },
      description, location, stage: null, sub_status });
    const reply = (events: unknown[]): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'Delivered' }, shipping_info: { recipient_address: { country: 'US' } },
        tracking: { providers: [{ provider: { key: 190003, name: 'HuaHan Logistics', country: 'CN' }, events }] } } }] });
    const town = 'FRANKFORT, KY, US';
    const hub = 'LOUISVILLE KY DISTRIBUTION CENTER, US';
    const parsed = parse17TrackResponse(reply([
      row('2026-12-06T04:08:00', 'Delivered, In/At Mailbox -> Your item was delivered in or at the mailbox at 3:08 pm on December 5, 2026 in FRANKFORT, KY.',
        town, 'Delivered_Other'),
      row('2026-12-05T20:52:00', 'Out for Delivery', town, 'Delivered_Other'),
      row('2026-12-05T20:41:00', 'Arrived at Post Office', town, 'Delivered_Other'),
      row('2026-12-05T19:25:00', 'Arrived at USPS Facility', town, 'Delivered_Other'),
      row('2026-12-05T18:17:00', 'Departed USPS Facility', hub, 'InTransit_TransportDeparted'),
      row('2026-12-05T18:17:00', 'Departed USPS Facility -> Your item departed our USPS facility in LOUISVILLE KY DISTRIBUTION CENTER on December 5, 2026 '
        + 'at 5:17 am. The item is currently in transit to the next facility.', hub),
      row('2026-12-05T06:39:00', 'Accepted at USPS Facility -> Your item has been accepted at the origin facility at 5:39 pm on December 4, 2026 in '
        + 'LOUISVILLE KY DISTRIBUTION CENTER', hub),
    ]), number);
    // Each bare row came at its sentence's instant, which the facility's clock put thirteen hours late.
    expect(parsed.events?.map((event) => [event.time, event.time_zone, event.stage])).toEqual([
      ['2026-12-05T20:08:00.000Z', 'America/New_York', 'delivered'],
      ['2026-12-05T12:52:00.000Z', 'America/New_York', 'out_for_delivery'],
      ['2026-12-05T12:41:00.000Z', 'America/New_York', 'in_transit'],
      ['2026-12-05T11:25:00.000Z', 'America/New_York', 'in_transit'],
      ['2026-12-05T10:17:00.000Z', 'America/New_York', 'in_transit'],
      ['2026-12-05T10:17:00.000Z', 'America/New_York', 'in_transit'],
      ['2026-12-04T22:39:00.000Z', 'America/New_York', 'accepted'],
    ]);
    // Without a USPS label in the history, a partner's round stays on its place's clock.
    expect(parse17TrackResponse(reply([row('2026-12-05T07:52:00', 'Out for Delivery', town)]), number).events?.[0]?.time)
      .toBe('2026-12-05T12:52:00.000Z');
  });

  it("reads GLS's drop at a ParcelShop, which 17TRACK files under the delivery's code, as waiting for pickup", () => {
    const row = (time: string, description: string, sub_status: string) => ({
      time_iso: `${time}+01:00`, time_utc: null, time_raw: { date: time.slice(0, 10), time: time.slice(11), timezone: '+01:00' },
      description, location: '', stage: sub_status.split('_')[0], sub_status });
    const reply = (events: unknown[], key = 100005, name = 'GLS'): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'Delivered' }, tracking: { providers: [{ provider: { key, name, country: 'DE' }, events }] } } }] });
    const parsed = parse17TrackResponse(reply([
      row('2026-12-04T08:31:00', 'The parcel has been delivered at the ParcelShop. Please check "Shipment Information" section to find the address.',
        'Delivered_Other'),
      row('2026-12-04T04:59:00', 'The parcel is expected to be delivered during the day.', 'OutForDelivery_Other'),
    ]), number);
    expect(parsed.events?.map((event) => [event.stage, event.stage_source])).toEqual([
      ['ready_for_pickup', 'wording:language'], ['out_for_delivery', 'carrier_map']]);
    expect(parsed).toMatchObject({ current_stage: 'ready_for_pickup' });
    // A delivery to the recipient, or USPS's to the parcel locker of the recipient's address, stays the delivery.
    for (const description of ['The parcel has been delivered.', 'Delivered, Parcel Locker -> Your item was delivered to a parcel locker at 8:14 am '
      + 'on November 24, 2026 in SAMPLETOWN, OR.']) {
      expect(parse17TrackResponse(reply([row('2026-12-04T08:31:00', description, 'Delivered_Other')], 21051, 'USPS'), number).events?.[0]?.stage, description)
        .toBe('delivered');
    }
  });

  it("reads JS Express's copy of USPS's feed to the second on UTC, whatever offset it states, and USPS's legs in transit", () => {
    // 17TRACK keeps the destination's offset JS Express states: so read, USPS's arrival came after 17TRACK relayed it.
    const row = (time: string, description: string, location: string, sub_status = 'OutForDelivery_Other') => ({
      time_iso: `2026-11-30T${time}-05:00`, time_utc: null, time_raw: { date: '2026-11-30', time, timezone: '-05:00' },
      description, location, stage: null, sub_status });
    const reply = (key: number): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country: 'US' } },
        tracking: { providers: [{ provider: { key, name: 'JS', country: 'CN' }, events: [
          row('17:46:07', 'Arrived at USPS Facility', 'Sample City US Distribution Center'),
          row('16:45:47', 'In Transit to Next Facility', ''),
          row('15:52:56', 'Departed USPS Facility', 'Example City US Distribution Center', 'InTransit_Other'),
        ] }] } } }] });
    expect(parse17TrackResponse(reply(190199), number).events?.map((event) => [event.time, event.stage])).toEqual([
      ['2026-11-30T17:46:07.000Z', 'in_transit'], ['2026-11-30T16:45:47.000Z', 'in_transit'], ['2026-11-30T15:52:56.000Z', 'in_transit']]);
    // Another feed keeps the offset.
    expect(parse17TrackResponse(reply(100999), number).events?.[0]?.time).toBe('2026-11-30T22:46:07.000Z');
  });

  it("reads USPS's step with its forecast in JS Express's copy on UTC, and leaves out the customs step its scans contradict", () => {
    const row = (stamp: string, description: string, location: string, timezone: string, sub_status = 'InTransit_Other') => {
      const [date, time] = stamp.split('T');
      return { time_iso: `${stamp}${timezone}`, time_utc: null, time_raw: { date, time, timezone }, description, location, stage: null, sub_status };
    };
    const reply = (events: unknown[]): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country: 'US' } },
        tracking: { providers: [{ provider: { key: 190199, name: 'JS', country: 'CN' }, events }] } } }] });
    const count = row('2026-11-20T01:10:00', 'The cargo tally in the supervised warehouse is in progress.', '', '+08:00');
    const landed = row('2026-11-16T12:20:30', 'NOA-Notification of arrival from GHA', 'LAX', '-08:00');
    expect(parse17TrackResponse(reply([
      row('2026-11-23T17:10:00', 'In Transit, Arriving On Time', '', '-05:00'),
      row('2026-11-23T12:30:15', 'Departed USPS Facility', 'EXAMPLE IL DISTRIBUTION CENTER', '-06:00'),
      count,
      row('2026-11-17T09:10:00', 'Released From Import Customs', 'LAX', '-08:00', 'InTransit_CustomsReleased'),
      landed,
    ]), number).events?.map((event) => event.time)).toEqual([
      '2026-11-23T17:10:00.000Z', '2026-11-23T12:30:15.000Z', '2026-11-17T17:10:00.000Z', '2026-11-16T20:20:30.000Z']);
    // Before the release nothing contradicts the count.
    expect(parse17TrackResponse(reply([count, landed]), number).events).toHaveLength(2);
  });

  it("reads JS Express's copies of Emile's scans on Toronto's clock, whatever depot they name or offset they state", () => {
    // Emile's feed states Toronto's offset for each scan: on Vancouver's clock, a round in Victoria came after the lookup.
    const row = (time: string, description: string, location: string) => ({
      time_iso: `2026-12-08T${time}+08:00`, time_utc: null, time_raw: { date: '2026-12-08', time, timezone: '+08:00' },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const reply: Payload = { meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country: 'CA' } },
        tracking: { providers: [{ provider: { key: 190199, name: 'JS', country: 'CN' }, events: [
          row('13:08:35', 'OUT FOR DELIVERY', 'Victoria'),
          row('13:08:10', 'OUTBOUND SCANNED', 'Victoria'),
        ] }] } } }] };
    expect(parse17TrackResponse(reply, number).events?.map((event) => event.time)).toEqual([
      '2026-12-08T18:08:35.000Z', '2026-12-08T18:08:10.000Z']);
  });

  it("reads JS Express's rows at an airport on the airport's clock, and any leg's labelled with its summer offset in winter", () => {
    const row = (date: string, time: string, offset: string, location: string, description = 'Item Flight landing') => ({
      time_iso: `${date}T${time}${offset}`, time_utc: null, time_raw: { date, time, timezone: offset },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const times = (key: number, rows: unknown[]) => parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country: 'US' } },
        tracking: { providers: [{ provider: { key, name: 'JS', country: 'CN' }, events: rows }] } } }] }, number)
      .events?.map((event) => [event.time, event.time_zone, event.time_zone_basis]);
    expect(times(190199, [
      row('2026-12-16', '10:20:00', '-04:00', 'JFK'), row('2026-12-15', '10:20:00', '-05:00', 'ORD'), row('2026-12-14', '10:20:00', '+07:00', 'SIN'),
      row('2026-07-14', '10:20:00', '-04:00', 'JFK')])).toEqual([
      ['2026-12-16T15:20:00.000Z', 'America/New_York', 'place'], ['2026-12-15T16:20:00.000Z', 'America/Chicago', 'place'],
      ['2026-12-14T02:20:00.000Z', 'Asia/Singapore', 'place'], ['2026-07-14T14:20:00.000Z', 'America/New_York', 'place']]);
    // At a town, only an offset the town does not keep that day is set aside. GOFO's site codes are no airports'.
    expect(times(190199, [row('2026-12-13', '11:07:44', '-04:00', 'MISSISSAUGA'), row('2026-12-12', '11:07:44', '-05:00', 'MISSISSAUGA'),
      row('2026-12-11', '09:00:00', '+01:00', 'MSL', 'Arrived at GOFO Regional Agency')])?.map(([time]) => time)).toEqual([
      '2026-12-13T16:07:44.000Z', '2026-12-12T16:07:44.000Z', '2026-12-11T08:00:00.000Z']);
    // At "US" alone, New York's summer offset in winter is set aside too; its winter one, and any at another country, is kept.
    expect(times(190199, [row('2026-12-13', '11:07:44', '-04:00', 'US', 'Package received by carrier. Origin scan'),
      row('2026-12-12', '11:07:44', '-05:00', 'US'), row('2026-12-11', '11:07:44', '+02:00', 'FR'), row('2026-12-10', '11:07:44', '+08:00', 'US'),
      row('2026-07-14', '11:07:44', '-04:00', 'US')])?.map(([time]) => time)).toEqual(['2026-12-13T16:07:44.000Z',
      '2026-12-12T16:07:44.000Z', '2026-12-11T09:07:44.000Z', '2026-12-10T03:07:44.000Z', '2026-07-14T15:07:44.000Z']);
    // Another leg keeps an offset that is not the airport's own, as a line on Beijing's clock states.
    expect(times(192088, [row('2026-12-08', '23:10:00', '-04:00', 'JFK'), row('2026-12-07', '12:57:06', '+08:00', 'JFK'),
      row('2026-12-06', '12:00:00', '-04:00', 'New York')])?.map(([time]) => time)).toEqual([
      '2026-12-09T04:10:00.000Z', '2026-12-07T04:57:06.000Z', '2026-12-06T16:00:00.000Z']);
  });

  it("reads JS Express's sea-line notes on Beijing's clock and by its map, whatever round code and offset 17TRACK gives them", () => {
    // 17TRACK files each row from the warehouse on under the delivery round's code, labelled +01:00: so read, the rail
    // leg's arrival came after 17TRACK relayed it, and the order hours after its electronic notice.
    const row = (date: string, time: string, description: string, location: string) => ({
      time_iso: `${date}T${time}+01:00`, time_utc: null, time_raw: { date, time, timezone: '+01:00' },
      description, location, stage: null, sub_status: 'OutForDelivery_Other' });
    const reply = (events: unknown[]): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country: 'US' } },
        tracking: { providers: [{ provider: { key: 190199, name: 'JS', country: 'CN' }, events }] } } }] });
    expect(parse17TrackResponse(reply([
      row('2026-12-14', '14:45:03', '当地时间2026/12/13号铁路运输已到站。', ''),
      row('2026-12-03', '10:27:44', '已于当地2026/12/02到港。', 'LAX,US'),
      row('2026-11-25', '09:02:58', '官网最新更新预计美国时间2026/12/02到港。', ''),
      row('2026-11-19', '10:23:14', '于2026/11/18已开船，预计到达时间2026/12/02，实际以官网更新为准。', 'CNNBO,CN'),
      row('2026-10-31', '15:24:51', '上海仓 已收货', ''),
      row('2026-10-31', '13:15:23', '已下单', ''),
    ]), number).events?.map((event) => [event.time, event.stage, event.stage_source])).toEqual([
      ['2026-12-14T06:45:03.000Z', 'in_transit', 'carrier_map'],
      ['2026-12-03T02:27:44.000Z', 'in_transit', 'carrier_map'],
      // The line's forecast moves nothing.
      ['2026-11-25T01:02:58.000Z', 'pending', 'none'],
      ['2026-11-19T02:23:14.000Z', 'in_transit', 'carrier_map'],
      ['2026-10-31T07:24:51.000Z', 'in_transit', 'carrier_map'],
      ['2026-10-31T05:15:23.000Z', 'registered', 'carrier_map'],
    ]);
    // The destination courier's round keeps its stage; a step JS Express's map does not know is in transit.
    const round = (description: string) => parse17TrackResponse(reply([row('2026-12-16', '09:00:00', description, 'Chicago,IL')]), number)
      .events?.[0]?.stage;
    expect(round('OUT FOR DELIVERY')).toBe('out_for_delivery');
    expect(round('Package handed to an unknown partner')).toBe('in_transit');
    // The line's delivery to the booked warehouse ends it, on Beijing's clock.
    expect(parse17TrackResponse(reply([row('2026-11-27', '09:14:30', '已送仓，POD已上传，请及时下载~', 'LAX,US')]), number)
      .events?.map((event) => [event.time, event.stage])).toEqual([['2026-11-27T01:14:30.000Z', 'delivered']]);
    // The providers' map, which cannot tell the line apart, reads its notes by JS Express's map too, never as the round,
    // and its forecasts as gaps.
    const answer = (description: string) => statusMapAnswer({ carrier: 'unknown', providerCode: 'OutForDelivery_Other', description });
    for (const description of ['已于当地2026/12/02到港。', '于2026/11/18已开船，预计到达时间2026/12/02，实际以官网更新为准。']) {
      expect(answer(description), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    for (const description of ['官网最新更新：预计2026/11/15开船。', '官网最新更新预计美国时间2026/12/02到港。']) {
      expect(answer(description).kind, description).toBe('intentional_gap');
    }
  });

  it("reads the export clearance of JS Express's copy as its own map does, on the way, and the destination's customs as customs", () => {
    const stages = (key: number, sub_status: string) => parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country: 'US' } },
        tracking: { providers: [{ provider: { key, name: 'JS', country: 'CN' }, events: [
          { time_iso: '2026-12-10T09:00:00+08:00', time_utc: '2026-12-10T01:00:00Z', time_raw: null, description: 'Import customs inspection', stage: null, sub_status },
          { time_iso: '2026-12-03T04:00:00+08:00', time_utc: '2026-12-02T20:00:00Z', time_raw: null, description: 'Start domestic customs clearance', stage: null, sub_status },
        ] }] } } }] }, number).events?.map((event) => [event.stage, event.stage_source]);
    for (const code of ['InTransit_Other', 'InTransit_CustomsProcessing']) {
      expect(stages(190199, code)?.map(([stage]) => stage), code).toEqual(['customs', 'in_transit']);
      expect(stages(190199, code)?.[1], code).toEqual(['in_transit', 'carrier_map']);
      // Another line's "domestic" can be the destination's.
      expect(stages(190094, code)?.map(([stage]) => stage), code).toEqual(['customs', 'customs']);
    }
  });

  it("reads Juxi Express's copies of a local carrier's scans abroad on their place's clock, and its own rows as labeled", () => {
    // 17TRACK labels the leg's wall clocks +08:00: so read, USPS's departure from Chicago came ten hours before USPS's own acceptance there.
    const row = (date: string, time: string, description: string, location: string) => ({
      time_iso: `${date}T${time}+08:00`, time_utc: null, time_raw: { date, time, timezone: null },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (key: number, country: string, events: unknown[]): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country } },
        tracking: { providers: [{ provider: { key, name: 'SHJX', country: 'CN' }, events }] } } }] });
    const parsed = parse17TrackResponse(reply(190384, 'US', [
      row('2026-11-08', '11:14:15', 'Arrived at GOFO Regional Hub', 'Miami,FL'),
      row('2026-11-05', '10:00:00', 'In Transit to Next Facility', 'US'),
      row('2026-11-04', '20:59:32', 'DEPARTED USPS FACILITY', 'US CHICAGO IL DISTRIBUTION CENTER'),
      row('2026-11-04', '09:15:08', 'Delivered to local carrier', ''),
      row('2026-11-03', '06:28:04', 'Customs clearance to release', 'Customs clearance to release'),
      row('2026-10-30', '15:16:55', 'Item inbound in sorting center.', 'shanghai'),
    ]), number);
    expect(parsed.events?.map((event) => [event.time ?? `local ${event.local_time}`, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-11-08T16:14:15.000Z', 'America/New_York', 'place'],
      // The United States alone keeps several clocks: the wall clock stays.
      ['local 2026-11-05T10:00:00', undefined, undefined],
      ['2026-11-05T02:59:32.000Z', 'America/Chicago', 'place'],
      ['2026-11-04T01:15:08.000Z', undefined, undefined],
      ['2026-11-02T22:28:04.000Z', undefined, undefined],
      ['2026-10-30T07:16:55.000Z', undefined, undefined],
    ]);
    expect(parsed.undated_event_count).toBeUndefined();
    expect(parse17TrackResponse(reply(190384, 'GB', [row('2026-11-08', '07:27:13', 'SHIPMENT RECEIVED IN DEPOT', 'GB NORTH WEST MIDLANDS MC'),
      row('2026-10-26', '06:33:00', 'Parcel arrived at branch', 'FR'), row('2026-11-09', '14:26:00', 'Item was released by Customs', 'MISSISSAUGA,ON'),
      row('2026-11-06', '09:09:22', 'Sorted for delivery', 'Zürich Briefzentrum')]), number).events?.map((event) => event.time))
      .toEqual(['2026-11-09T19:26:00.000Z', '2026-11-08T07:27:13.000Z', '2026-11-06T08:09:22.000Z', '2026-10-26T05:33:00.000Z']);
    // The customs row at Kennedy, on the line to Canada, is on UTC: it follows Mississauga's by seconds.
    expect(parse17TrackResponse(reply(190384, 'CA', [row('2026-11-09', '19:26:05', 'Customs Clearance Completed', 'KENNEDY CA'),
      row('2026-11-09', '14:26:00', 'Customs Clearance Completed', 'MISSISSAUGA CA')]), number).events?.map((event) => [event.time, event.time_zone]))
      .toEqual([['2026-11-09T19:26:05.000Z', undefined], ['2026-11-09T19:26:00.000Z', 'America/Toronto']]);
    // A Royal Mail office the gazetteer does not know is on Britain's clock too.
    expect(parse17TrackResponse(reply(190384, 'GB', [row('2026-11-09', '07:33:10', 'OUT FOR DELIVERY', 'GB SAMPLEWAITE DO')]), number).events?.[0])
      .toMatchObject({ time: '2026-11-09T07:33:10.000Z', time_zone: 'Europe/London' });
    // A delivery with no place is the delivering post's, on the destination's clock: on Beijing's it came seven hours
    // before the post's arrival at the delivery point. Where the destination keeps several clocks its wall clock stays.
    expect(parse17TrackResponse(reply(190384, 'CH', [row('2026-11-09', '10:39:40', 'Delivered', ''),
      row('2026-11-09', '10:10:26', 'Arrival at the collection/delivery point', 'Zürich Briefzentrum')]), number).events?.map((event) => event.time))
      .toEqual(['2026-11-09T09:39:40.000Z', '2026-11-09T09:10:26.000Z']);
    expect(parse17TrackResponse(reply(190384, 'US', [row('2026-11-09', '10:39:40', 'Delivered', '')]), number).events?.[0]?.local_time)
      .toBe('2026-11-09T10:39:40');
    // So is the delivering carrier's announcement of the parcel: GOFO's own tracker dates it at that wall clock in Italy.
    expect(parse17TrackResponse(reply(190384, 'IT', [row('2026-11-09', '09:19:09', 'Your package is being prepared by the sender and will be handed over to us soon', ''),
      row('2026-11-05', '08:50:45', 'The electronic information of the goods has been received', '')]), number).events
      ?.map((event) => [event.time, event.time_zone])).toEqual([['2026-11-09T08:19:09.000Z', 'Europe/Rome'], ['2026-11-05T00:50:45.000Z', undefined]]);
    // And its "Loaded on Vehicle", which it does not place: on Beijing's clock it came before the arrival at the hub the truck leaves.
    expect(parse17TrackResponse(reply(190384, 'US', [row('2026-11-09', '16:47:52', 'Loaded on Vehicle', ''),
      row('2026-11-09', '09:24:40', 'Arrived at GOFO Regional Hub', 'Melrose Park')]), number).events?.map((event) => event.local_time ?? event.time))
      .toEqual(['2026-11-09T16:47:52', '2026-11-09T15:24:40.000Z']);
    // A hand-over to a warehouse is no delivery: a row of Juxi's own, as labeled.
    expect(parse17TrackResponse(reply(190384, 'CH', [row('2026-11-09', '10:39:40', 'Delivered to warehouse', '')]), number).events?.[0]?.time)
      .toBe('2026-11-09T02:39:40.000Z');
    // Juxi's own station rows abroad name their place by a region's and a country's codes: as labeled.
    expect(parse17TrackResponse(reply(190384, 'US', [row('2026-11-09', '10:39:40', 'Parcel received by XYZ01.', 'GA, US')]), number).events?.[0]?.time)
      .toBe('2026-11-09T02:39:40.000Z');
    // So are its milestones at the destination's airport and customs, placed by the country's code alone: on New York's
    // clock the flight landed 28 hours after its take-off from Shanghai, while a local carrier's row there keeps its wall clock.
    expect(parse17TrackResponse(reply(190384, 'US', [row('2026-11-11', '09:58:31', 'Customs clearance in progress', 'US'),
      row('2026-11-11', '00:17:12', "The goods have arrived at the destination country's airport", 'US'),
      row('2026-11-10', '09:02:42', 'Departed on time from the originating airport', 'PVG'),
      row('2026-11-12', '10:00:00', 'In Transit to Next Facility', 'US')]), number).events
      ?.map((event) => event.time ?? `local ${event.local_time}`)).toEqual([
      'local 2026-11-12T10:00:00', '2026-11-11T01:58:31.000Z', '2026-11-10T16:17:12.000Z', '2026-11-10T01:02:42.000Z']);
    // And a flight's schedule, under the destination airport's codes: Toronto's clock put it after the check that returned it.
    expect(parse17TrackResponse(reply(190384, 'CA', [row('2026-11-12', '08:39:00', 'Airport shipment pickup', 'TORONTO CA'),
      row('2026-11-10', '09:30:06', 'Estimated Time of Arrival11/11 02:00', 'YYZ YYZ CA')]), number).events?.map((event) => event.time))
      .toEqual(['2026-11-12T13:39:00.000Z', '2026-11-10T01:30:06.000Z']);
    // The delivering carrier's own feed, bare of Juxi's Chinese copy and placed by a state's code and a ZIP code, comes at its
    // instant: its copy of a scan Juxi keyed in at the facility's wall clock meets it to the second, on the place's clock.
    expect(parse17TrackResponse(reply(190384, 'US', [
      row('2026-12-18', '13:29:59', 'Processing at Designated Facility', 'Example Town, IL 60601'),
      row('2026-12-17', '23:29:59', 'Processing at Designated Facility(中文:Processing at Designated Facility)', 'Example Town, IL 60601'),
      row('2026-12-15', '19:10:00', 'Out for Delivery', 'EXAMPLETOWN,PA 18015'),
      row('2026-12-12', '06:14:00', 'Arrived at USPS Regional Origin Facility', 'Pittsburgh, PA'),
    ]), number).events?.map((event) => [event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-12-18T05:29:59.000Z', 'America/Chicago', 'place'],
      ['2026-12-18T05:29:59.000Z', 'America/Chicago', 'place'],
      ['2026-12-15T11:10:00.000Z', 'America/New_York', 'place'],
      ['2026-12-11T22:14:00.000Z', 'America/New_York', 'place'],
    ]);
    // So do UniUni's rows, told by their "Parcel …" at a town, a state, for some a ZIP code, and US; the rows Juxi keys in beside them stay on the place's clock.
    expect(parse17TrackResponse(reply(190384, 'US', [
      row('2026-12-19', '05:20:00', 'Parcel has been delivered', 'Bellflower,CA,US'),
      row('2026-12-19', '00:10:00', 'Parcel is out for delivery', 'Bellflower,CA,90706,US'),
      row('2026-12-17', '09:30:00', 'Arrived at Facility(中文:Arrived at Facility)', 'Bellflower, CA 90706'),
    ]), number).events?.map((event) => [event.time, event.time_zone, event.time_zone_basis])).toEqual([
      ['2026-12-18T21:20:00.000Z', 'America/Los_Angeles', 'place'],
      ['2026-12-18T16:10:00.000Z', 'America/Los_Angeles', 'place'],
      ['2026-12-17T17:30:00.000Z', 'America/Los_Angeles', 'place'],
    ]);
    // Another feed keeps 17TRACK's reading.
    expect(parse17TrackResponse(reply(100999, 'US', [row('2026-11-08', '11:14:15', 'Arrived', 'Miami,FL')]), number).events?.[0]?.time)
      .toBe('2026-11-08T03:14:15.000Z');
  });

  it("reads Correios Brazil's copies of the sending post's scans abroad on that country's clock, and its own rows as labeled", () => {
    // 17TRACK shows the sending post's wall clock under Brasília's offset: so read, the posting came eleven hours after China Post's acceptance.
    const row = (date: string, time: string, description: string, location: string, sub_status = 'InTransit_Other') => ({
      time_iso: `${date}T${time}-03:00`, time_utc: null, time_raw: { date, time, timezone: '-03:00' }, description, location, stage: null, sub_status });
    const parsed = parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'InTransit' },
      tracking: { providers: [{ provider: { key: 2151, name: 'Correios Brazil', country: 'BR' }, events: [
        row('2026-10-30', '09:12:00', 'Objeto em transferência - por favor aguarde', 'CURITIBA - PR'),
        row('2026-10-24', '06:40:00', 'Objeto em transferência - por favor aguarde', 'US'),
        row('2026-10-22', '20:15:00', 'Objeto recebido na unidade de exportação no país de origem', 'CN', 'InfoReceived'),
        row('2026-10-22', '11:35:00', 'Objeto postado', 'CN', 'InfoReceived'),
      ] }] },
    } }] }, number);
    expect(parsed.events?.map((event) => [event.time ?? `local ${event.local_time}`, event.time_zone, event.time_zone_basis])).toEqual([
      // Correios's own row in Brazil keeps the offset it states.
      ['2026-10-30T12:12:00.000Z', undefined, undefined],
      // The United States keeps several clocks: the wall clock stays.
      ['local 2026-10-24T06:40:00', undefined, undefined],
      ['2026-10-22T12:15:00.000Z', 'Asia/Shanghai', 'place'],
      ['2026-10-22T03:35:00.000Z', 'Asia/Shanghai', 'place'],
    ]);
    // Another carrier's row in China keeps 17TRACK's reading.
    const other = parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'InTransit' },
      tracking: { providers: [{ provider: { key: 100999, name: 'Example' }, events: [row('2026-10-22', '11:35:00', 'Posted', 'CN')] }] },
    } }] }, number);
    expect(other.events?.[0]?.time).toBe('2026-10-22T14:35:00.000Z');
  });

  it("reads PostNL's UTC records on UTC and its copies of the destination's scans on its clock, Aramex's rows on their country's and SDH's American towns on their state's", () => {
    const row = (offset: string, date: string, time: string, description: string, location: string, sub_status = 'InTransit_Other') => ({
      time_iso: `${date}T${time}${offset}`, time_utc: null, time_raw: { date, time, timezone: null }, description, location, stage: null, sub_status });
    const reply = (provider: Record<string, unknown>, events: unknown[]): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider, events }] } } }] });
    const clocks = (payload: Payload) => parse17TrackResponse(payload, number).events
      ?.map((event) => [event.time ?? `local ${event.local_time}`, event.time_zone, event.time_zone_basis]);

    // PostNL's customs clearance, wherever it is, and its label record without a place keep UTC; 17TRACK labels them with Amsterdam's
    // offset, which is right for the pre-declaration's receipt since August 2026.
    expect(clocks(reply({ key: 14044, name: 'PostNL International Mail', country: 'NL' }, [
      row('+01:00', '2026-11-03', '10:20:00', 'Item is cleared by customs', 'Netherlands'),
      row('+01:00', '2026-11-02', '15:30:00', 'Pre-declaration of the item has been received by customs', ''),
      row('+01:00', '2026-11-01', '09:10:00', 'The shipping label has been created', '', 'InfoReceived'),
      // A record with a place, or another wording, keeps 17TRACK's reading.
      row('+01:00', '2026-11-01', '08:10:00', 'The shipping label has been created', 'Sample City', 'InfoReceived'),
    ]))).toEqual([
      ['2026-11-03T10:20:00.000Z', undefined, undefined],
      ['2026-11-02T14:30:00.000Z', undefined, undefined],
      ['2026-11-01T09:10:00.000Z', undefined, undefined],
      ['2026-11-01T07:10:00.000Z', undefined, undefined],
    ]);

    // PostNL International Mail's copies of the destination post's scans show that post's wall clock.
    const bound = (country: string, events: unknown[]): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country } },
      tracking: { providers: [{ provider: { key: 14044, name: 'PostNL International Mail', country: 'NL' }, events }] } } }] });
    const destination = [
      row('+01:00', '2026-12-14', '09:52:00', 'The item is released by customs', ''),
      row('+01:00', '2026-12-14', '09:52:00', 'The item is at customs', ''),
      row('+01:00', '2026-12-14', '09:24:00', 'The item has been processed in the country of destination', ''),
      // PostNL's own scan keeps 17TRACK's reading.
      row('+01:00', '2026-12-05', '11:00:00', 'The item is ready for shipment', ''),
    ];
    expect(clocks(bound('RU', destination))).toEqual([
      ['2026-12-14T06:52:00.000Z', 'Europe/Moscow', 'destination'],
      ['2026-12-14T06:52:00.000Z', 'Europe/Moscow', 'destination'],
      ['2026-12-14T06:24:00.000Z', 'Europe/Moscow', 'destination'],
      ['2026-12-05T10:00:00.000Z', undefined, undefined],
    ]);
    // So do its arrival in the country, its local sorting centre and its round.
    expect(clocks(bound('SV', [
      row('+01:00', '2026-11-19', '09:20:00', 'The item is out for delivery', ''),
      row('+01:00', '2026-11-18', '07:52:00', 'The item is at the local sorting centre', ''),
      row('+01:00', '2026-11-16', '10:41:00', 'The item has arrived in the country of destination', ''),
      row('+01:00', '2026-11-16', '10:41:00', 'The consignment has arrived in the country of destination', ''),
    ]))).toEqual([
      ['2026-11-19T15:20:00.000Z', 'America/El_Salvador', 'destination'],
      ['2026-11-18T13:52:00.000Z', 'America/El_Salvador', 'destination'],
      ['2026-11-16T16:41:00.000Z', 'America/El_Salvador', 'destination'],
      ['2026-11-16T16:41:00.000Z', 'America/El_Salvador', 'destination'],
    ]);
    // A destination on several clocks keeps 17TRACK's reading.
    expect(clocks(bound('US', destination.slice(2, 3)))).toEqual([['2026-12-14T08:24:00.000Z', undefined, undefined]]);

    // Aramex's portal shows the same digits at the scan's place; 17TRACK labels them with the Emirates' +04:00.
    expect(clocks(reply({ key: 100006, name: 'Aramex', country: 'SA' }, [
      row('+04:00', '2026-11-20', '17:30:00', 'The shipment has been received at our Aramex origin office', 'ZA'),
      row('+04:00', '2026-11-19', '10:00:00', 'Shipment collected from the shipper', 'Sample City, United Arab Emirates', 'InTransit_PickedUp'),
      // A country on several clocks keeps 17TRACK's reading.
      row('+04:00', '2026-11-18', '09:00:00', 'Shipper generated a new shipment label', 'AU', 'InfoReceived'),
    ]))).toEqual([
      ['2026-11-20T15:30:00.000Z', 'Africa/Johannesburg', 'place'],
      ['2026-11-19T06:00:00.000Z', 'Asia/Dubai', 'place'],
      ['2026-11-18T05:00:00.000Z', undefined, undefined],
    ]);

    // SDH relays SpeedX's label at its town, on that town's clock, under the platform's +08:00.
    expect(clocks(reply({ key: 190744, name: 'SDH', country: 'CN' }, [
      row('+08:00', '2026-11-25', '04:10:00', 'arrived at airport of destination', 'JFK'),
      row('+08:00', '2026-11-22', '07:20:00', 'Cargo leaving the operation center', 'CHINA'),
      row('+08:00', '2026-11-21', '15:40:00', 'Shipping Label Created', 'Example City, NJ 7001', 'InfoReceived'),
    ]))).toEqual([
      ['2026-11-24T20:10:00.000Z', undefined, undefined],
      ['2026-11-21T23:20:00.000Z', undefined, undefined],
      ['2026-11-21T20:40:00.000Z', 'America/New_York', 'place'],
    ]);
    // Another carrier's row at an American town keeps 17TRACK's reading.
    expect(clocks(reply({ key: 100999, name: 'Example', country: 'CN' }, [
      row('+08:00', '2026-11-21', '15:40:00', 'Shipping Label Created', 'Example City, NJ 7001', 'InfoReceived'),
    ]))?.[0]?.[0]).toBe('2026-11-21T07:40:00.000Z');

    // Rongding relays USPS's scans at USPS's wall clocks, placed with the country after them, under the line's +08:00.
    expect(clocks(reply({ key: 191621, name: 'RUNDING', country: 'CN' }, [
      row('+08:00', '2026-11-24', '17:03:25', 'Arrived at USPS Facility', 'DENVER CO DISTRIBUTION CENTER,US', 'InTransit_TransportArrived'),
      row('+08:00', '2026-11-23', '14:58:21', 'Arrived at USPS Facility', 'CHICAGO IL LOGISTICS CENTER,US', 'InTransit_TransportArrived'),
      row('+08:00', '2026-11-23', '13:35:06', 'Accepted at USPS Facility', 'EXAMPLE CITY,IL,00000,US'),
      // The line's own rows at the gateway, placed by the country alone, keep 17TRACK's reading.
      row('+08:00', '2026-11-18', '21:13:51', 'Flight arrived', 'US'),
    ]))).toEqual([
      ['2026-11-25T00:03:25.000Z', 'America/Denver', 'place'],
      ['2026-11-23T20:58:21.000Z', 'America/Chicago', 'place'],
      ['2026-11-23T19:35:06.000Z', 'America/Chicago', 'place'],
      ['2026-11-18T13:13:51.000Z', undefined, undefined],
    ]);
  });

  it("reads DHL Paket's rows abroad on their country's clock, as DHL's adapter does, where DHL puts Germany's offset on them", () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-16T09:00:00Z') });
    onTestFinished(() => { vi.useRealTimers(); });
    // DHL shows its partner's wall clock abroad under Germany's offset; 17TRACK places DHL's rows by the country's code.
    const row = (offset: string, date: string, time: string, description: string, location: string, timezone: string | null = null) => ({
      time_iso: `${date}T${time}${offset}`, time_utc: null, time_raw: { date, time, timezone }, description, location, stage: null, sub_status: 'InTransit_Other' });
    const clocks = (events: unknown[], key = 7041) => parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key, name: 'DHL Paket', country: 'DE' }, events }] } } }] }, number)
      .events?.map((event) => [event.time ?? `local ${event.local_time}`, event.time_zone, event.time_zone_basis]);
    expect(clocks([
      row('+01:00', '2026-12-15', '09:19:00', 'The shipment has been loaded onto the delivery vehicle', 'PT'),
      row('+01:00', '2026-12-15', '04:20:00', 'The shipment has arrived in the destination country/destination area.', 'Portugal'),
      // DHL's own scan in Germany keeps 17TRACK's reading.
      row('+01:00', '2026-12-13', '22:36:00', 'The international shipment has been processed in the export parcel center', 'DE'),
      // So does the recipient's order: it names the address's country, but DHL logs it in Germany.
      row('+01:00', '2026-12-12', '19:33:00', 'The receipient required some changes to delivery', 'PT'),
      // And a row placed by a town, or under another offset.
      row('+01:00', '2026-12-11', '10:00:00', 'The shipment has been processed in the parcel center', 'Sample Town, PT'),
      row('+00:00', '2026-12-10', '10:00:00', 'The shipment has been processed in the parcel center', 'PT', '+00:00'),
    ])).toEqual([
      ['2026-12-15T09:19:00.000Z', 'Europe/Lisbon', 'place'],
      ['2026-12-15T04:20:00.000Z', 'Europe/Lisbon', 'place'],
      ['2026-12-13T21:36:00.000Z', undefined, undefined],
      ['2026-12-12T18:33:00.000Z', undefined, undefined],
      ['2026-12-11T09:00:00.000Z', undefined, undefined],
      ['2026-12-10T10:00:00.000Z', undefined, undefined],
    ]);
    // A summer row 17TRACK labels with Germany's winter offset, or DHL with its summer one, is on its country's summer clock.
    expect(clocks([row('+01:00', '2026-07-10', '10:00:00', 'The shipment has been loaded onto the delivery vehicle', 'PT'),
      row('+02:00', '2026-07-09', '10:00:00', 'The shipment has arrived in the destination country/destination area.', 'PT', '+02:00')]))
      .toEqual([['2026-07-10T09:00:00.000Z', 'Europe/Lisbon', 'place'], ['2026-07-09T09:00:00.000Z', 'Europe/Lisbon', 'place']]);
    // A country of several clocks keeps the wall clock alone; another leg keeps 17TRACK's reading.
    expect(clocks([row('+01:00', '2026-12-15', '09:19:00', 'The shipment has been loaded onto the delivery vehicle', 'CA')]))
      .toEqual([['local 2026-12-15T09:19:00', undefined, undefined]]);
    expect(clocks([row('+01:00', '2026-12-15', '09:19:00', 'The shipment has been loaded onto the delivery vehicle', 'PT')], 100999))
      .toEqual([['2026-12-15T08:19:00.000Z', undefined, undefined]]);
  });

  it('reads DAI Post\'s scans on their country\'s clock, not on the one offset 17TRACK gives the parcel', () => {
    // Public shape: every scan stamped with one offset, the scan's local clock in time_raw, its town and country code.
    const row = (date: string, time: string, location: string, description = 'Parcel arrived in trans-shipment country.') => ({
      time_iso: `${date}T${time}+01:00`, time_utc: null, time_raw: { date, time, timezone: null },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (key: number, events: unknown[]): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key, name: 'DAI Post', country: 'AU' }, events }] } } }] });
    const parsed = parse17TrackResponse(reply(100790, [
      row('2026-10-10', '10:19:06', 'Example Town, SG'),
      row('2026-10-09', '23:40:00', 'Example Town, NZ'),
      row('2026-10-08', '21:19:03', 'Example Town, GB', 'Your parcel is in the air and is heading your way.'),
      row('2026-10-07', '18:00:00', 'Example Town, GB', 'We’ve received your delivery details. We’ll let you know as soon as your parcel is in our hands.'),
    ]), number);
    expect(parsed.events?.map((event) => event.time)).toEqual([
      '2026-10-10T02:19:06.000Z', '2026-10-09T10:40:00.000Z', '2026-10-08T20:19:03.000Z']);
    expect(parsed.events?.[0]).toMatchObject({ provider_time_iso: '2026-10-10T10:19:06+01:00', time_provenance: 'provider_inferred' });
    // The label data's clock is no hub's, so it is counted, not dated.
    expect(parsed.undated_event_count).toBe(1);
    // A latest scan in Australia, on one of several clocks, leaves the reply unable to say where the parcel is.
    const error = thrown(() => parse17TrackResponse(reply(100790, [
      row('2026-10-11', '15:06:00', 'Example Town, Brisbane, AU'), row('2026-10-10', '10:19:06', 'Example Town, SG')]), number));
    expect(carrierErrorKind(error)).toBe('indeterminate');
    expect(String(error)).toContain('cannot place the latest DAI Post scan');
    // Another feed keeps 17TRACK's reading.
    expect(parse17TrackResponse(reply(100999, [row('2026-10-11', '15:06:00', 'Example Town, Brisbane, AU')]), number).events?.[0]?.time)
      .toBe('2026-10-11T14:06:00.000Z');
  });

  it('reads USPS\'s scans in their state\'s zone, not on the offset 17TRACK guesses for it', () => {
    // Public shape: USPS's wall clock in time_raw with no zone, and the offset 17TRACK guessed from the state.
    const row = (date: string, time: string, offset: string, location: string | null, description = 'Arrived at USPS Regional Facility') => {
      const at = DateTime.fromISO(`${date}T${time}${offset}`, { setZone: true });
      return { time_iso: at.toISO({ suppressMilliseconds: true }), time_utc: at.toUTC().toISO({ suppressMilliseconds: true }),
        time_raw: { date, time, timezone: null }, description, location, stage: null, sub_status: 'InTransit_Other' };
    };
    const reply = (key: number, events: unknown[], name = 'USPS', country = 'US'): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key, name, country }, events }] } } }] });
    const indiana = row('2026-05-07', '20:16:00', '-05:00', 'EXAMPLE CITY IN DISTRIBUTION CENTER');
    const parsed = parse17TrackResponse(reply(21051, [
      row('2026-05-08', '09:00:00', '-05:00', null, 'In Transit to Next Facility'),
      indiana,
      row('2026-05-06', '16:35:00', '-07:00', 'EXAMPLE CITY AZ DISTRIBUTION CENTER'),
      row('2026-05-06', '15:20:00', '-07:00', 'EXAMPLE CITY, AZ 00000', 'Accepted at USPS Origin Facility'),
    ]), number);
    // Indiana keeps Eastern time; a row with no place keeps USPS's wall clock, as USPS's adapter gives it.
    expect(parsed.events?.map((event) => event.time ?? event.local_time)).toEqual([
      '2026-05-08T09:00:00', '2026-05-08T00:16:00.000Z', '2026-05-06T23:35:00.000Z', '2026-05-06T22:20:00.000Z']);
    expect(parsed.events?.[0]).toMatchObject({ provider_time_iso: '2026-05-08T09:00:00-05:00' });
    expect(parsed.events?.[0]?.time).toBeUndefined();
    // So does a row placed in the country alone.
    const country = parse17TrackResponse(reply(21051, [row('2026-05-08', '09:00:00', '-06:00', 'US')]), number).events?.[0];
    expect(country).toMatchObject({ local_time: '2026-05-08T09:00:00', provider_time_iso: '2026-05-08T09:00:00-06:00' });
    expect(country?.time).toBeUndefined();
    // A place that names no state keeps 17TRACK's reading.
    expect(parse17TrackResponse(reply(21051, [row('2026-05-08', '09:00:00', '-05:00', 'EXAMPLE FACILITY')]), number).events?.[0]?.time)
      .toBe('2026-05-08T14:00:00.000Z');
    // Unless the gazetteer finds a town in it, whose clock dates it as USPS's own copy is dated: 17TRACK labels a
    // Houston processing center with Eastern time.
    expect(parse17TrackResponse(reply(21051, [row('2026-11-11', '08:29:00', '-05:00', 'SOUTH HOUSTON PROCESSING CENTER', 'Arrived at USPS Facility')]),
      number).events?.[0]).toMatchObject({ time: '2026-11-11T14:29:00.000Z', time_zone: 'America/Chicago', time_zone_basis: 'place' });
    expect(parsed.events?.[1]).toMatchObject({ provider_time_iso: '2026-05-07T20:16:00-05:00', time_provenance: 'provider_inferred' });
    expect(parsed.undated_event_count).toBeUndefined();
    // UPS's facility scan of a Ground Saver parcel in USPS's feed is on Eastern time, which its number says; a Mail Innovations parcel's,
    // whose history has an arrival at a facility, and another partner's are on their place's clock.
    const partner = row('2026-05-04', '06:20:00', '-07:00', 'EXAMPLE CITY, AZ 00000', 'Departed Shipping Partner Facility, USPS Awaiting Item');
    const upsNumber = '92612900000000000000000007';
    expect(parse17TrackResponse({ ...reply(21051, [partner]), shipments: [{ ...(reply(21051, [partner]).shipments)[0],
      number: upsNumber }] }, upsNumber).events?.[0]).toMatchObject({ time: '2026-05-04T10:20:00.000Z', time_zone: 'America/New_York', time_zone_basis: 'carrier' });
    expect(parse17TrackResponse(reply(21051, [partner]), number).events?.[0])
      .toMatchObject({ time: '2026-05-04T13:20:00.000Z', time_zone: 'America/Phoenix', time_zone_basis: 'place' });
    const arrival = row('2026-05-04', '01:35:00', '-07:00', 'EXAMPLE CITY, AZ 00000', 'Arrived Shipping Partner Facility, USPS Awaiting Item');
    expect(parse17TrackResponse({ ...reply(21051, [partner, arrival]), shipments: [{ ...(reply(21051, [partner, arrival]).shipments)[0],
      number: upsNumber }] }, upsNumber).events?.map((scan) => scan.time)).toEqual(['2026-05-04T13:20:00.000Z', '2026-05-04T08:35:00.000Z']);
    // The label of the service that writes at UTC-4 is read there, which its Mailer ID says.
    const label = row('2026-12-04', '06:20:00', '-08:00', 'EXAMPLE CITY, CA 00000', 'Shipping Label Created, USPS Awaiting Item');
    const labelNumber = '9200090416420000000005';
    expect(parse17TrackResponse({ ...reply(21051, [label]), shipments: [{ ...(reply(21051, [label]).shipments)[0],
      number: labelNumber }] }, labelNumber).events?.[0]).toMatchObject({ time: '2026-12-04T10:20:00.000Z', time_zone: 'Etc/GMT+4', time_zone_basis: 'carrier' });
    // Another feed keeps 17TRACK's reading.
    expect(parse17TrackResponse(reply(100999, [indiana]), number).events?.[0]?.time).toBe('2026-05-08T01:16:00.000Z');
    // A row to the second that names USPS's zone keeps it, wherever the place is.
    const zoned = { ...row('2026-05-07', '20:16:09', '-04:00', 'US'), time_raw: { date: '2026-05-07', time: '20:16:09', timezone: '-04:00' } };
    expect(parse17TrackResponse(reply(21051, [zoned]), number).events?.[0])
      .toMatchObject({ time: '2026-05-08T00:16:09.000Z', time_provenance: 'carrier_reported' });
    // A row placed abroad is on that country's clock, as USPS's adapter reads it, not under 17TRACK's US offset:
    // the origin post's acceptance in China and a town there. USPS's "JAMAICA" alone is its service centre at JFK.
    // A country of several clocks gives none, and the row keeps its wall clock.
    expect(parse17TrackResponse(reply(21051, [
      row('2026-11-03', '08:49:00', '-05:00', 'FUZHOU, CHINA', 'Processed Through Facility'),
      row('2026-11-02', '19:04:00', '-05:00', 'CHINA', 'Acceptance'),
    ]), number).events?.map((event) => event.time)).toEqual(['2026-11-03T00:49:00.000Z', '2026-11-02T11:04:00.000Z']);
    expect(parse17TrackResponse(reply(21051, [row('2026-07-09', '16:05:00', '-04:00', 'JAMAICA', 'Processed Through USPS Facility')]), number)
      .events?.[0]?.time).toBe('2026-07-09T20:05:00.000Z');
    for (const [place, wording, instant] of [
      ['Perth, WA, AUSTRALIA', 'Processed Through Facility', '04:00'],
      ['CHINA', 'Shipping Label Created', '04:00'],
      // Canada Post's scans, in the country alone, are on Eastern time.
      ['CANADA', 'Customs Clearance Processing Complete', '17:00'],
    ] as const) {
      const scan = row('2026-11-03', '12:00:00', '-05:00', place, wording);
      expect(parse17TrackResponse(reply(21051, [scan]), number).events?.[0]?.time).toBe(`2026-11-03T${instant}:00.000Z`);
    }
    // A label nothing places keeps its wall clock alone, as a scan nothing places does.
    const unplaced = parse17TrackResponse(reply(21051, [row('2026-11-03', '12:00:00', '-05:00', '', 'Shipping Label Created')]), number).events?.[0];
    expect(unplaced).toMatchObject({ local_time: '2026-11-03T12:00:00' });
    expect(unplaced?.time).toBeUndefined();
    const australia = parse17TrackResponse(reply(21051, [row('2026-11-02', '19:04:00', '-05:00', 'AUSTRALIA', 'Acceptance')]), number).events?.[0];
    expect(australia).toMatchObject({ local_time: '2026-11-02T19:04:00' });
    expect(australia?.time).toBeUndefined();
    // A place that gives only its ZIP code is read in that ZIP code's state.
    expect(parse17TrackResponse(reply(21051, [row('2026-05-06', '14:03:00', '-05:00', '94000')]), number).events?.[0]?.time)
      .toBe('2026-05-06T21:03:00.000Z');
    // A processing center names its state before its kind, as USPS's own page dates it.
    expect(parse17TrackResponse(reply(21051, [row('2026-11-05', '23:15:00', '-05:00', 'EXAMPLE CITY LA PROCESSING CENTER', 'Departed USPS Facility')]),
      number).events?.[0]?.time).toBe('2026-11-06T05:15:00.000Z');
    // A step USPS dates by its day alone keeps its day, whether 17TRACK writes no clock or midnight.
    const printed = row('2026-05-06', '00:00:00', '-04:00', 'EXAMPLE CITY, NY 00000', 'Shipping Label Printed at Post Office');
    for (const label of [printed, { ...printed, time_raw: { date: '2026-05-06', time: null, timezone: null } }]) {
      const [event] = parse17TrackResponse(reply(21051, [label]), number).events ?? [];
      expect(event).toMatchObject({ description: 'Shipping Label Printed at Post Office', local_time: '2026-05-06',
        provider_time_iso: '2026-05-06T00:00:00-04:00' });
      expect(event?.time).toBeUndefined();
    }
    // Another feed's midnight is its own.
    expect(parse17TrackResponse(reply(100999, [printed]), number).events?.[0]?.time).toBe('2026-05-06T04:00:00.000Z');
    // BRT's delivery round, which its page dates by its day alone, keeps its day; its other scans their clock.
    const round = row('2026-10-22', '00:00:00', '+02:00', 'EXAMPLE CITY (000)', 'FOR DELIVERY');
    const brt = parse17TrackResponse(reply(199997, [round, row('2026-10-22', '00:00:00', '+02:00', 'EXAMPLE CITY (000)', 'DEPARTED')], 'BRT (IT)', 'IT'), number);
    expect(brt.events?.map((event) => event.time ?? event.local_time)).toEqual(['2026-10-22', '2026-10-21T22:00:00.000Z']);
    // FedEx's pickup, which FedEx dates by its day alone, keeps its day; a scan at midnight its clock.
    const pickup = { ...row('2026-10-30', '00:00:00', '-04:00', 'EXAMPLE CITY, CA, US', 'Picked up'), time_raw: { date: '2026-10-30', time: '00:00:00', timezone: null } };
    const sorted = { ...pickup, description: 'Arrived at FedEx location' };
    expect(parse17TrackResponse(reply(100003, [pickup, sorted]), number).events?.map((event) => event.time ?? event.local_time))
      .toEqual(['2026-10-30T04:00:00.000Z', '2026-10-30']);
  });

  it('reads a USPS label its mailer wrote on UTC, which its facility\'s zone would date after the read', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-03T05:00:00Z') });
    onTestFinished(() => { vi.useRealTimers(); });
    // Public shape: the label's wall clock in time_raw with no zone, under the offset 17TRACK guessed from the state.
    const row = (description: string, sub_status: string) => ({ time_iso: '2026-11-03T04:40:00-08:00', time_utc: '2026-11-03T12:40:00Z',
      time_raw: { date: '2026-11-03', time: '04:40:00', timezone: null }, description, location: 'EXAMPLE CITY, CA 00000', stage: null, sub_status });
    const reply = (events: unknown[]): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InfoReceived' }, tracking: { providers: [{ provider: { key: 21051, name: 'USPS', country: 'US' }, events }] } } }] });
    const label = row('Shipping Label Created, USPS Awaiting Item', 'InfoReceived');
    expect(parse17TrackResponse(reply([label]), number).events?.[0]?.time).toBe('2026-11-03T04:40:00.000Z');
    // Another row stays on its facility's clock, and so does the label once that clock no longer dates it ahead.
    expect(parse17TrackResponse(reply([row('Arrived at USPS Regional Facility', 'InTransit_Other')]), number).events?.[0]?.time)
      .toBe('2026-11-03T12:40:00.000Z');
    vi.setSystemTime(new Date('2026-11-03T13:00:00Z'));
    expect(parse17TrackResponse(reply([label]), number).events?.[0]?.time).toBe('2026-11-03T12:40:00.000Z');
    // A label worded alone keeps its facility's clock too.
    expect(parse17TrackResponse(reply([row('Shipping Label Created', 'InfoReceived')]), number).events?.[0]?.time).toBe('2026-11-03T12:40:00.000Z');
  });

  it('leaves out the EN ROUTE row DHL eCommerce US stamps with each request', () => {
    const row = (time: string, description: string, location: string | null) => ({ time_iso: `2026-10-29T${time}-04:00`, time_utc: null,
      time_raw: { date: '2026-10-29', time, timezone: '-04:00' }, description, location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (key: number, events: unknown[]): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key, name: 'DHL eCommerce US', country: 'US' }, events }] } } }] });
    const rows = [row('07:31:46', 'EN ROUTE', null), row('06:10:00', 'EN ROUTE', 'EXAMPLE CITY, US'), row('05:00:00', 'PROCESSED', null)];
    expect(parse17TrackResponse(reply(7047, rows), number).events?.map((event) => event.description)).toEqual(['EN ROUTE', 'PROCESSED']);
    // Another feed's EN ROUTE stays.
    expect(parse17TrackResponse(reply(100999, rows), number).events).toHaveLength(3);
  });

  it('reads Correos de Chile\'s scans on Santiago\'s clock, in summer time too', () => {
    // Public shape: Correos de Chile's wall clock in time_raw with no zone, under 17TRACK's -04:00.
    const row = (date: string, time: string, location: string | null) => ({ time_iso: `${date}T${time}-04:00`, time_utc: null,
      time_raw: { date, time, timezone: null }, description: 'En tránsito', location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (key: number, events: unknown[]): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key, name: 'Correos Chile', country: 'CL' }, events }] } } }] });
    const parsed = parse17TrackResponse(reply(3101, [row('2026-09-11', '10:43:00', 'EXAMPLE TOWN'), row('2026-06-02', '09:15:00', null)]), number);
    expect(parsed.events?.map((event) => event.time)).toEqual(['2026-09-11T13:43:00.000Z', '2026-06-02T13:15:00.000Z']);
    expect(parsed.events?.[0]).toMatchObject({ provider_time_iso: '2026-09-11T10:43:00-04:00', time_provenance: 'provider_inferred' });
    // Another feed keeps 17TRACK's reading.
    expect(parse17TrackResponse(reply(100999, [row('2026-09-11', '10:43:00', null)]), number).events?.[0]?.time).toBe('2026-09-11T14:43:00.000Z');
  });

  it('reads Poland Post\'s clock at the scan\'s own date, and a partner\'s scan after the departure on the recipient\'s', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-25T09:00:00Z') });
    onTestFinished(() => { vi.useRealTimers(); });
    // Public shape: Poland Post's wall clocks in time_raw with no zone, under the +01:00 17TRACK put on July scans in late October.
    const row = (date: string, time: string, description: string) => ({ time_iso: `${date}T${time}+01:00`, time_utc: null,
      time_raw: { date, time, timezone: null }, description, location: null, stage: null, sub_status: 'InTransit_Other' });
    const reply = (key: number, country?: string): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'InTransit' }, ...(country ? { shipping_info: { recipient_address: { country } } } : {}),
      tracking: { providers: [{ provider: { key, name: 'Poland Post', country: 'PL' }, events: [
        row('2026-07-20', '14:25:00', 'Customs service'),
        row('2026-07-08', '10:02:20', 'Departure from Poland'),
        row('2026-07-06', '17:11:32', 'Posting/collection'),
      ] }] } } }] });
    // July is Poland's summer, +02:00; the customs scan abroad is Japan's +09:00.
    expect(parse17TrackResponse(reply(16081, 'JP'), number).events?.map((event) => event.time)).toEqual(['2026-07-20T05:25:00.000Z',
      '2026-07-08T08:02:20.000Z', '2026-07-06T15:11:32.000Z']);
    expect(parse17TrackResponse(reply(16081, 'JP'), number).events?.map((event) => event.time_zone_basis))
      .toEqual(['destination', 'carrier', 'carrier']);
    // With no recipient country, or one on several clocks, the scan abroad keeps 17TRACK's reading.
    for (const country of [undefined, 'ES']) {
      expect(parse17TrackResponse(reply(16081, country), number).events?.map((event) => event.time)).toEqual(['2026-07-20T13:25:00.000Z',
        '2026-07-08T08:02:20.000Z', '2026-07-06T15:11:32.000Z']);
    }
    // Another feed relays no partner: its scan abroad is only read on Poland's clock at its own date.
    expect(parse17TrackResponse(reply(100999, 'JP'), number).events?.[0]?.time).toBe('2026-07-20T12:25:00.000Z');
  });

  it('reads the sending post\'s scans on Poland Post\'s leg of an item from abroad on that post\'s clock, until the arrival in Poland', () => {
    const row = (date: string, time: string, description: string, location: string | null = null) => ({ time_iso: `${date}T${time}+01:00`, time_utc: null,
      time_raw: { date, time, timezone: null }, description, location, stage: null, sub_status: 'InTransit_Other' });
    const times = (item: string) => parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number: item, code: 200, shipment: {
      latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country: 'PL' } },
      tracking: { providers: [{ provider: { key: 16081, name: 'Poland Post', country: 'PL' }, events: [
        row('2026-02-13', '08:00:58', 'In transport'),
        row('2026-02-12', '18:44:19', 'Arrival at inward office of exchange (Poland)', 'Warszawa'),
        row('2026-02-04', '16:04:00', 'Item departure'),
        row('2026-02-02', '17:01:00', 'Posting/collection'),
      ] }] } } }] }, item).events?.map((event) => [event.time, event.time_zone]);
    const poland = [['2026-02-13T07:00:58.000Z', 'Europe/Warsaw'], ['2026-02-12T17:44:19.000Z', 'Europe/Warsaw']];
    expect(times('RR123456785CN')).toEqual([...poland, ['2026-02-04T08:04:00.000Z', 'Asia/Shanghai'], ['2026-02-02T09:01:00.000Z', 'Asia/Shanghai']]);
    // An item Poland Post numbered was posted there.
    expect(times('RR123456785PL')).toEqual([...poland, ['2026-02-04T15:04:00.000Z', 'Europe/Warsaw'], ['2026-02-02T16:01:00.000Z', 'Europe/Warsaw']]);
  });

  it('reads the scans FIC relays from its partner carrier on the recipient\'s clock, and its own in Britain on London\'s', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-26T09:00:00Z') });
    onTestFinished(() => { vi.useRealTimers(); });
    // Public shape: wall clocks in time_raw with no zone, under London's offset on the day 17TRACK looks.
    const row = (time: string, description: string, location: string | null = null) => ({ time_iso: `2026-10-22T${time}+00:00`,
      time_utc: null, time_raw: { date: '2026-10-22', time, timezone: null }, description, location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (key: number, country?: string): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'InTransit' }, ...(country ? { shipping_info: { recipient_address: { country } } } : {}),
      tracking: { providers: [{ provider: { key, name: 'FedEx International Connect', country: 'GB' }, events: [
        row('07:30:41', 'DEPARTED SITE', 'READING, GB'),
        row('06:12:00', 'IN TRANSIT'),
        row('06:10:00', 'RECEIVED BY PARTNER CARRIER'),
        row('02:05:12', 'SHIPMENT MANIFESTED FOR DEPARTURE'),
      ] }] } } }] });
    // A partner in Hungary keeps Central European summer time; FIC's own scans keep London's.
    expect(parse17TrackResponse(reply(100222, 'HU'), number).events?.map((event) => event.time)).toEqual(['2026-10-22T06:30:41.000Z',
      '2026-10-22T04:12:00.000Z', '2026-10-22T04:10:00.000Z', '2026-10-22T01:05:12.000Z']);
    // With no recipient country, or one on several clocks, the partner's scans keep 17TRACK's reading, and so does another feed.
    for (const [key, country] of [[100222, undefined], [100222, 'US'], [100999, 'HU']] as const) {
      expect(parse17TrackResponse(reply(key, country), number).events?.map((event) => event.time)).toEqual(['2026-10-22T06:30:41.000Z',
        '2026-10-22T05:12:00.000Z', '2026-10-22T05:10:00.000Z', '2026-10-22T01:05:12.000Z']);
    }
  });

  it('reads a clock 17TRACK labelled with its zone\'s offset on the day it looks at the scan\'s own date', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-25T09:00:00Z') });
    onTestFinished(() => { vi.useRealTimers(); });
    // Public shape: BRT's wall clocks in time_raw with no zone, under the +01:00 17TRACK put on July scans in late October.
    const row = (date: string, time: string, offset = '+01:00', timezone: string | null = null) => ({ time_iso: `${date}T${time}${offset}`,
      time_utc: null, time_raw: { date, time, timezone }, description: 'DEPARTED', location: null, stage: null, sub_status: 'InTransit_Other' });
    const reply = (key: number, country: string, events: unknown[]): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key, name: 'Example', country }, events }] } } }] });
    const times = (payload: Payload) => parse17TrackResponse(payload, number).events?.map((event) => event.time);
    // July is Italy's summer, +02:00; a scan since the change keeps +01:00, and one 17TRACK labelled +02:00 kept its label.
    expect(times(reply(199997, 'IT', [row('2026-10-26', '08:10:00'), row('2026-07-24', '13:42:00'), row('2026-07-23', '21:00:00', '+02:00')])))
      .toEqual(['2026-10-26T07:10:00.000Z', '2026-07-24T11:42:00.000Z', '2026-07-23T19:00:00.000Z']);
    // Only the scan read again names the zone, the carrier's; the labels kept name none.
    expect(parse17TrackResponse(reply(199997, 'IT', [row('2026-10-26', '08:10:00'), row('2026-07-24', '13:42:00')]), number).events
      ?.map(({ time_zone, time_zone_basis }) => [time_zone, time_zone_basis])).toEqual([[undefined, undefined], ['Europe/Rome', 'carrier']]);
    // A zone the carrier stated stays.
    expect(times(reply(199997, 'IT', [row('2026-07-24', '13:42:00', '+01:00', '+01:00')]))).toEqual(['2026-07-24T12:42:00.000Z']);
    // GLS's leg names Great Britain, but 17TRACK labels it on Central European time.
    expect(times(reply(100005, 'GB', [row('2026-09-30', '16:50:00')]))).toEqual(['2026-09-30T14:50:00.000Z']);
    // Great Britain keeps +00:00 now, so +01:00 there is no label on its clock, and stays.
    expect(times(reply(100999, 'GB', [row('2026-01-12', '10:00:00')]))).toEqual(['2026-01-12T09:00:00.000Z']);
    // In summer a winter scan labelled with summer's offset is read the same way.
    vi.setSystemTime(new Date('2027-07-01T09:00:00Z'));
    expect(times(reply(100007, 'DE', [row('2027-01-12', '10:00:00', '+02:00')]))).toEqual(['2027-01-12T09:00:00.000Z']);
  });

  it('reads NZ Post\'s clock at the scan\'s own date, abroad too when nothing names a country', () => {
    const row = (date: string, time: string, offset: string, description: string) => ({
      time_iso: `${date}T${time}${offset}`, time_utc: null, time_raw: { date, time, timezone: null },
      description, location: null, stage: null, sub_status: 'InTransit_Other' });
    const reply = (requested: string) => ({ meta: { code: 200 }, shipments: [{ number: requested, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key: 14061, name: 'NZ Post (New Zealand Post)' }, events: [
        row('2026-08-14', '12:47:00', '+13:00', 'Held for clearance, Your item is currently being held for clearance'),
        row('2026-08-08', '11:13:00', '+13:00', 'In transit with airline, Your item is being transported by the airline'),
        row('2026-08-06', '13:55:10', '+13:00', 'International departure, Your item has been processed'),
        row('2026-08-05', '15:59:44', '+13:00', 'Label created'),
      ] }] } } }] });
    const outbound = parse17TrackResponse(reply('ZZ123456785NZ'), 'ZZ123456785NZ');
    // August is New Zealand's winter, +12:00, whatever offset 17TRACK put on it in October. The scan
    // abroad, in no country the reply names, keeps that reading as the last guess.
    expect(outbound.events?.map(e => e.time ?? e.local_time)).toEqual(['2026-08-14T00:47:00.000Z',
      '2026-08-07T23:13:00.000Z', '2026-08-06T01:55:10.000Z', '2026-08-05T03:59:44.000Z']);
    expect(outbound.events?.[0]).toMatchObject({ description: 'Held for clearance, Your item is currently being held for clearance',
      provider_time_iso: '2026-08-14T12:47:00+13:00' });
    // An item coming into New Zealand is scanned there throughout.
    expect(parse17TrackResponse(reply('ZZ123456785CH'), 'ZZ123456785CH').events?.[0]?.time).toBe('2026-08-14T00:47:00.000Z');
  });

  it('reads a scan NZ Post dates abroad in a country it borrows, and China Post\'s mirror of NZ Post on Auckland\'s clock', () => {
    const number = 'ZZ123456785NZ';
    const row = (date: string, time: string, offset: string, description: string, location: string | null = null) => ({
      time_iso: `${date}T${time}${offset}`, time_utc: null, time_raw: { date, time, timezone: null },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const nzLeg = (airline: string | null) => ({ provider: { key: 14061, name: 'NZ Post (New Zealand Post)', country: 'NZ' }, events: [
      row('2026-08-14', '12:47:00', '+13:00', 'Held for clearance, Your item is currently being held for clearance'),
      row('2026-08-08', '11:13:00', '+13:00', 'In transit with airline, Your item is being transported by the airline', airline),
      row('2026-08-06', '13:55:10', '+13:00', 'International departure, Your item has been processed'),
    ] });
    const chinaPostLeg = (country: string) => ({ provider: { key: 3011, name: 'China Post', country }, events: [
      row('2026-08-06', '06:09:00', '+08:00', '到达境外出口互换局'),
    ] });
    const reply = (providers: unknown[], recipient: string | null = null, requested = number) => ({ meta: { code: 200 },
      shipments: [{ number: requested, code: 200, shipment: { latest_status: { status: 'InTransit' },
        shipping_info: { shipper_address: { country: 'NZ' }, recipient_address: { country: recipient } }, tracking: { providers } } }] });
    const held = (payload: unknown, requested = number) => parse17TrackResponse(payload, requested).events
      ?.find(e => e.description?.startsWith('Held')) ?? null;
    // The recipient's country, China, lends its clock: 12:47 in Guangzhou.
    expect(held(reply([nzLeg(null)], 'CN'))).toMatchObject({ time: '2026-08-14T04:47:00.000Z', time_zone: 'Asia/Shanghai', time_zone_basis: 'destination' });
    // So does the post whose leg follows NZ Post's, and its mirror of NZ Post's exchange scan is Auckland's 06:09.
    const relayed = parse17TrackResponse(reply([chinaPostLeg('CN'), nzLeg(null)]), number);
    expect(relayed.events?.find(e => e.description === 'Held for clearance, Your item is currently being held for clearance')?.time)
      .toBe('2026-08-14T04:47:00.000Z');
    expect(relayed.events?.find(e => e.description === "Arrival at the origin post's office of exchange")).toMatchObject({ time: '2026-08-05T18:09:00.000Z',
      time_zone: 'Pacific/Auckland', time_zone_basis: 'place' });
    // China Post's copy of an acceptance abroad is on the clock of the country it brackets, or on its wall clock alone.
    const accepted = (wording: string, item: string) => parse17TrackResponse(reply([{ provider: { key: 3011, name: 'China Post', country: 'CN' }, events: [
      { ...row('2026-08-04', '13:56:00', '+08:00', wording), sub_status: 'InTransit_PickedUp' }] }], 'CN', item), item).events?.[0];
    expect(accepted('【日本】已收件', 'ZZ123456785JP')).toMatchObject({ description: 'Accepted', stage: 'accepted', location: '日本',
      time: '2026-08-04T04:56:00.000Z', time_zone: 'Asia/Tokyo', time_zone_basis: 'place' });
    expect(accepted('【美国】已收件', 'ZZ123456785US')).toMatchObject({ description: 'Accepted', local_time: '2026-08-04T13:56:00' });
    expect(accepted('【美国】已收件', 'ZZ123456785US')).not.toHaveProperty('time');
    // So are the customs there, until the item is scanned at an office in China, whose own release keeps China's clock.
    const inward = parse17TrackResponse(reply([{ provider: { key: 3011, name: 'China Post', country: 'CN' }, events: [
      row('2026-08-09', '10:20:00', '+08:00', '海关放行'), row('2026-08-08', '09:15:00', '+08:00', '【示例市】已到达', '示例市'),
      row('2026-08-06', '15:30:00', '+08:00', '海关放行'), row('2026-08-05', '08:10:00', '+08:00', '发送到境外海关部门'),
      row('2026-08-04', '13:56:00', '+08:00', '【日本】已收件')] }], 'CN', 'ZZ123456785JP'), 'ZZ123456785JP').events!;
    expect(inward.map((event) => event.time)).toEqual(['2026-08-09T02:20:00.000Z', '2026-08-08T01:15:00.000Z',
      '2026-08-06T06:30:00.000Z', '2026-08-04T23:10:00.000Z', '2026-08-04T04:56:00.000Z']);
    // An airline scan naming a country lends it before the destination does, though a transit hub's can be the wrong one.
    expect(held(reply([nzLeg('Japan')], 'CN'))).toMatchObject({ time: '2026-08-14T03:47:00.000Z', time_zone: 'Asia/Tokyo', time_zone_basis: 'neighbour' });
    // A lender on several clocks leaves the wall time; with none at all, NZ Post's Auckland reading stays.
    expect(held(reply([nzLeg('United States')], 'CN'))).toMatchObject({ local_time: '2026-08-14T12:47:00' });
    expect(held(reply([nzLeg(null)]))).toMatchObject({ time: '2026-08-14T00:47:00.000Z', time_zone: 'Pacific/Auckland', time_zone_basis: 'carrier' });
    // An origin on several clocks keeps 17TRACK's reading of the exchange scan.
    expect(parse17TrackResponse(reply([chinaPostLeg('CN')], null, 'ZZ123456785US'), 'ZZ123456785US').events?.[0]?.time)
      .toBe('2026-08-05T22:09:00.000Z');
  });

  it("reads China Post's copies of the destination post's scans on that post's clock, and its own on China's", () => {
    const row = (date: string, time: string, description: string) => ({
      time_iso: `${date}T${time}+08:00`, time_utc: null, time_raw: { date, time, timezone: null },
      description, location: '', stage: null, sub_status: 'InTransit_Other' });
    const reply = (recipient: string) => ({ meta: { code: 200 }, shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country: recipient } },
      tracking: { providers: [{ provider: { key: 3011, name: 'China Post', country: 'CN' }, events: [
        row('2026-11-05', '09:26:00', '送交境外进口海关'),
        row('2026-11-05', '09:25:00', '到达寄达地处理中心'),
        row('2026-11-04', '19:37:00', '到达寄达地'),
        row('2026-11-04', '13:17:00', '飞机进港'),
      ] }] } } }] });
    const times = (recipient: string) => parse17TrackResponse(reply(recipient), number).events?.map((e) => [e.description, e.time]);
    // Correos dated the arrival at its exchange office 09:25 Madrid time; the landing is on China's clock.
    expect(times('ES')).toEqual([
      ['Presented to import customs abroad', '2026-11-05T08:26:00.000Z'],
      ['Arrival at processing center in the destination country', '2026-11-05T08:25:00.000Z'],
      ['Arrive at the place of destination', '2026-11-04T18:37:00.000Z'],
      ['Plane has landed', '2026-11-04T05:17:00.000Z'],
    ]);
    expect(parse17TrackResponse(reply('ES'), number).events?.map((e) => [e.time_zone, e.time_zone_basis])).toEqual([
      ['Europe/Madrid', 'destination'], ['Europe/Madrid', 'destination'], ['Europe/Madrid', 'destination'], [undefined, undefined]]);
    // An airline dates a landing in Australia or New Zealand on the airport's clock.
    expect(times('NZ')?.at(-1)).toEqual(['Plane has landed', '2026-11-04T00:17:00.000Z']);
    expect(times('AU')?.at(-1)).toEqual(['Plane has landed', '2026-11-04T02:17:00.000Z']);
    // Import customs' release, on the minute Saudi Post cleared the item, and the scans that name no place after it.
    const cleared = { meta: { code: 200 }, shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country: 'SA' } },
      tracking: { providers: [{ provider: { key: 3011, name: 'China Post', country: 'CN' }, events: [
        row('2026-11-07', '12:10:00', '到达境外自提点'),
        row('2026-11-06', '13:02:00', '到达境外经转局'),
        row('2026-11-05', '03:44:00', '境外进口海关放行'),
      ] }] } } }] };
    expect(parse17TrackResponse(cleared, number).events?.map((e) => [e.description, e.time])).toEqual([
      ['Arrived at a pickup point abroad', '2026-11-07T09:10:00.000Z'],
      ['Arrived at a transit office abroad', '2026-11-06T10:02:00.000Z'],
      ['Released by import customs abroad', '2026-11-05T00:44:00.000Z'],
    ]);
    // A destination on several clocks leaves the destination post's wall clock, as China Post's adapter reads it: Correios's
    // hold at customs in Curitiba showed at its Brasília digits under +08:00.
    const local = (recipient: string) => parse17TrackResponse(reply(recipient), number).events?.map((e) => e.time ?? `local ${e.local_time}`);
    expect(local('BR')).toEqual(['local 2026-11-05T09:26:00', 'local 2026-11-05T09:25:00', 'local 2026-11-04T19:37:00', '2026-11-04T05:17:00.000Z']);
    // Argentina's post writes them on UTC.
    expect(times('AR')?.slice(0, 2)).toEqual([
      ['Presented to import customs abroad', '2026-11-05T09:26:00.000Z'],
      ['Arrival at processing center in the destination country', '2026-11-05T09:25:00.000Z'],
    ]);
    // The US's keep 17TRACK's reading, as China Post relays USPS's rows on Beijing's clock.
    expect(local('US')?.[1]).toBe('2026-11-05T01:25:00.000Z');
    // Russian Post's copies, which name no office, keep Moscow's clock, as other copies of its rows do.
    expect(times('RU')?.[1]).toEqual(['Arrival at processing center in the destination country', '2026-11-05T06:25:00.000Z']);
  });

  it("reads China Post's copy of a row placed by the destination post's office on that town's clock, and a place in Chinese on China's", () => {
    const row = (date: string, time: string, description: string, location: string) => ({
      time_iso: `${date}T${time}+08:00`, time_utc: null, time_raw: { date, time, timezone: null },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const reply = { meta: { code: 200 }, shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country: null } },
      tracking: { providers: [{ provider: { key: 3011, name: 'China Post', country: 'CN' }, events: [
        row('2026-12-05', '00:00:00', 'In transit', 'Москва 44'),
        row('2026-11-25', '22:24:59', 'Departure from processing center', '阿拉木图'),
        row('2026-11-20', '19:02:12', 'Departure from processing center', 'CHANGSHA'),
      ] }] } } }] };
    const events = parse17TrackResponse(reply, number).events!;
    // Russian Post's Moscow office: midnight on Moscow's clock, not the evening before.
    expect(events.map((e) => [e.time, e.time_zone, e.time_zone_basis])).toEqual([
      ['2026-12-04T21:00:00.000Z', 'Europe/Moscow', 'place'],
      ['2026-11-25T14:24:59.000Z', undefined, undefined],
      ['2026-11-20T11:02:12.000Z', undefined, undefined],
    ]);
    // USPS's rows China Post relays, placed in Latin letters, keep Beijing's clock: on Salt Lake City's the
    // facility's arrival fell hours after the lookup that returned it.
    const usps = { ...reply, shipments: [{ ...reply.shipments[0]!, shipment: { ...reply.shipments[0]!.shipment, tracking: { providers: [{
      provider: { key: 3011, name: 'China Post', country: 'CN' }, events: [
        row('2026-12-11', '13:16:25', 'Arrival at processing center', 'Salt Lake City, UT 84104'),
        row('2026-12-10', '07:14:45', 'In transit', 'Montebello, CA 90640'),
        row('2026-12-04', '05:44:36', 'Departure from processing center', 'Los Angeles USA'),
      ] }] } } }] };
    expect(parse17TrackResponse(usps, number).events!.map((e) => [e.time, e.time_zone])).toEqual([
      ['2026-12-11T05:16:25.000Z', undefined],
      ['2026-12-09T23:14:45.000Z', undefined],
      ['2026-12-03T21:44:36.000Z', undefined],
    ]);
  });

  it("reads the destination post's scans placed under China Post's short name, and its place-less attempt, on its clock", () => {
    const row = (date: string, time: string, description: string) => ({
      time_iso: `${date}T${time}+08:00`, time_utc: null, time_raw: { date, time, timezone: null },
      description, location: '', stage: null, sub_status: 'InTransit_Other' });
    const reply = (events: unknown[]) => ({ meta: { code: 200 }, shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'Delivered' }, shipping_info: { recipient_address: { country: 'AE' } },
      tracking: { providers: [{ provider: { key: 3011, name: 'China Post', country: 'CN' }, events }] } } }] });
    const abroad = [
      row('2026-10-17', '19:58:00', '【阿联酋】已妥投'),
      row('2026-10-17', '13:35:00', '已试投/投递失败（/已通知客户）'),
      row('2026-10-17', '13:34:00', '已到达【阿联酋】投递局'),
      row('2026-10-16', '20:26:00', '离开【阿联酋】处理中心'),
      row('2026-10-16', '20:25:00', '寄达地海关允许进口'),
      row('2026-10-16', '15:55:00', '到达寄达地处理中心'),
    ];
    const read = (events: unknown[]) => parse17TrackResponse(reply(events), number).events?.map((e) => [e.description, e.time, e.location]);
    // Dubai's clock, four hours behind China's label: the attempt stays after the arrival at the delivery office.
    expect(read([...abroad, row('2026-10-10', '15:55:49', '中国邮政已收取邮件')])).toEqual([
      ['Delivered', '2026-10-17T15:58:00.000Z', '阿联酋'],
      ['Delivery attempted, not delivered', '2026-10-17T09:35:00.000Z', undefined],
      ['Arrived at the delivery office', '2026-10-17T09:34:00.000Z', '阿联酋'],
      ['Departure from processing center', '2026-10-16T16:26:00.000Z', '阿联酋'],
      ['Import allowed by destination customs', '2026-10-16T16:25:00.000Z', undefined],
      ['Arrival at processing center in the destination country', '2026-10-16T11:55:00.000Z', undefined],
      ['China Post has received the mail', '2026-10-10T07:55:49.000Z', undefined],
    ]);
    // An attempt after a scan at a Chinese office, the item home again, is China Post's own.
    const home = read([row('2026-10-25', '10:00:00', '已试投/投递失败'), row('2026-10-24', '09:00:00', '邮件到达【示例市处理中心】'), ...abroad]);
    expect(home?.[0]).toEqual(['Delivery attempted, not delivered', '2026-10-25T02:00:00.000Z', undefined]);
  });

  it("reads the destination post's place-less hold at its delivery office on its clock", () => {
    const row = (date: string, time: string, description: string) => ({
      time_iso: `${date}T${time}+08:00`, time_utc: null, time_raw: { date, time, timezone: null },
      description, location: '', stage: null, sub_status: 'InTransit_Other' });
    const reply = (events: unknown[]) => ({ meta: { code: 200 }, shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country: 'FR' } },
      tracking: { providers: [{ provider: { key: 3011, name: 'China Post', country: 'CN' }, events }] } } }] });
    const read = (events: unknown[]) => parse17TrackResponse(reply(events), number).events?.map((e) => [e.description, e.time]);
    // La Poste's arrival at its delivery site came at 09:14 Paris time, as China Post's copy gives it.
    expect(read([
      row('2026-11-12', '10:06:00', '【法国】安排投递'),
      row('2026-11-12', '09:14:00', '境外投递点留存'),
      row('2026-11-07', '15:04:00', '送交境外进口海关'),
      row('2026-11-01', '10:00:00', '中国邮政已收取邮件'),
    ])).toEqual([
      ['Out for delivery', '2026-11-12T09:06:00.000Z'],
      ['Held at the delivery office abroad', '2026-11-12T08:14:00.000Z'],
      ['Presented to import customs abroad', '2026-11-07T14:04:00.000Z'],
      ['China Post has received the mail', '2026-11-01T02:00:00.000Z'],
    ]);
    // Before any destination scan, it is no copy of the destination post's.
    expect(read([row('2026-11-12', '09:14:00', '境外投递点留存'), row('2026-11-01', '10:00:00', '中国邮政已收取邮件')])?.[0])
      .toEqual(['Held at the delivery office abroad', '2026-11-12T01:14:00.000Z']);
  });

  it("stages China Post's final and import customs labels that 17TRACK files under generic transit, on its leg and on XC's", () => {
    const row = (time: string, description: string) => ({
      time_iso: `2026-10-17T${time}+08:00`, time_utc: null, time_raw: { date: '2026-10-17', time, timezone: null },
      description, location: '', stage: null, sub_status: 'InTransit_Other' });
    const read = (key: number, name: string) => parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'InTransit' },
      tracking: { providers: [{ provider: { key, name, country: 'CN' }, events: [
        row('19:58:00', '【西班牙】已妥投'), row('13:35:00', '已试投/投递失败(/已通知客户)'), row('13:34:00', '已到达【西班牙】投递局'),
        row('09:20:00', '寄达地海关允许进口'), row('09:10:00', '境外进口海关留存待验(等待提交给边境机构/安全部门)'),
        row('09:00:00', '送交境外进口海关'),
      ] }] } } }] }, number).events?.map((e) => [e.stage, e.description, e.location]);
    const staged = [
      ['delivered', 'Delivered', '西班牙'], ['failed_attempt', 'Delivery attempted, not delivered', undefined],
      ['in_transit', 'Arrived at the delivery office', '西班牙'], ['in_transit', 'Import allowed by destination customs', undefined],
      ['customs', 'Held by import customs abroad for inspection', undefined], ['customs', 'Presented to import customs abroad', undefined],
    ];
    expect(read(3011, 'China Post')).toEqual(staged);
    expect(read(191903, 'XC')).toEqual(staged);
    // Another line's leg keeps its wording; its exact Chinese final scan still gives the stage.
    expect(read(190000, 'Example Forwarder')?.slice(0, 2)).toEqual([
      ['delivered', '【西班牙】已妥投', undefined], ['failed_attempt', '已试投/投递失败(/已通知客户)', undefined]]);
  });

  it("reads the origin post's scans Japan Post relays on that post's clock, and Japan Post's own on Tokyo's", () => {
    const row = (date: string, time: string, description: string, location: string) => ({
      time_iso: `${date}T${time}+09:00`, time_utc: null, time_raw: { date, time, timezone: null },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (requested: string) => ({ meta: { code: 200 }, shipments: [{ number: requested, code: 200, shipment: {
      latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key: 10021, name: 'Japan Post', country: 'JP' }, events: [
        row('2026-11-04', '09:10:00', 'Arrival at inward office of exchange', 'TOKYO INTERNATIONAL'),
        row('2026-10-31', '18:42:00', 'Dispatch from outward office of exchange', 'EXAMPLE EMS'),
        row('2026-10-31', '18:41:00', 'Item returned from export Customs', 'CHINA'),
        row('2026-10-31', '16:28:00', 'Posting/Collection', 'CHINA'),
      ] }] } } }] });
    const times = (requested: string) => parse17TrackResponse(reply(requested), requested).events?.map(e => e.time);
    const returning = reply(`ZZ${'0'.repeat(8)}5CN`);
    returning.shipments[0]!.shipment.tracking.providers[0]!.events[1]!.location = 'Tokyo, Japan';
    expect(parse17TrackResponse(returning, returning.shipments[0]!.number).events?.find(event => event.location === 'Tokyo, Japan')?.time).toBe('2026-10-31T09:42:00.000Z');
    // China Post's acceptance at 16:28 Beijing time, under 17TRACK's +09:00.
    expect(times('ZZ123456785CN')).toEqual(['2026-11-04T00:10:00.000Z', '2026-10-31T10:42:00.000Z', '2026-10-31T10:41:00.000Z',
      '2026-10-31T08:28:00.000Z']);
    // Without a usable issuer clock the unplaced row keeps its label. The rows in China still use Beijing.
    for (const requested of ['ZZ123456785US', 'ZZ123456785JP']) {
      expect(times(requested)).toEqual(['2026-11-04T00:10:00.000Z', '2026-10-31T10:41:00.000Z', '2026-10-31T09:42:00.000Z',
        '2026-10-31T08:28:00.000Z']);
    }
  });

  it("reads the destination post's scans Japan Post relays on an item Japan sends on that country's clock, as Japan Post's adapter does", () => {
    const row = (date: string, time: string, description: string, location: string) => ({
      time_iso: `${date}T${time}+09:00`, time_utc: null, time_raw: { date, time, timezone: null },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const requested = `ZZ${'0'.repeat(8)}0JP`;
    const parsed = (events: unknown[]) => parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number: requested, code: 200, shipment: {
      latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key: 10021, name: 'Japan Post', country: 'JP' }, events }] } } }] },
    requested).events?.map(event => [event.time, event.local_time]);
    // China Post's delivery office at its Beijing digits under 17TRACK's +09:00; Japan Post's own office keeps the label.
    expect(parsed([
      row('2026-12-09', '09:32:00', 'Item out for physical delivery', 'CHINA'),
      row('2026-12-02', '19:58:00', 'Dispatch from outward office of exchange', 'TOKYO INTERNATIONAL'),
    ])).toEqual([['2026-12-09T01:32:00.000Z', undefined], ['2026-12-02T10:58:00.000Z', undefined]]);
    // A country whose post also delivers on other clocks keeps the wall clock alone, as do several clocks' countries.
    expect(parsed([
      row('2026-12-09', '09:32:00', 'Item out for physical delivery', 'FRANCE'),
      row('2026-12-08', '09:32:00', 'Processing at delivery post office', 'UNITED STATES OF AMERICA'),
    ])).toEqual([[undefined, '2026-12-09T09:32:00'], [undefined, '2026-12-08T09:32:00']]);
    // An office abroad 17TRACK names without its country: Hong Kong's air mail centre, an hour before 17TRACK's +09:00.
    expect(parsed([row('2026-11-21', '07:40:00', 'Arrival at inward office of exchange', 'HONG KONG AIR MAIL CENTRE')]))
      .toEqual([['2026-11-20T23:40:00.000Z', undefined]]);
  });

  it("reads the origin post's scans Korea Post, Pakistan Post, Saudi Post, Norway Post and Hongkong Post relay on that post's clock, and their own as labeled", () => {
    const row = (offset: string) => (date: string, time: string, description: string, location: string) => ({
      time_iso: `${date}T${time}${offset}`, time_utc: null, time_raw: { date, time, timezone: null },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const times = (key: number, country: string, events: unknown[], requested: string) => parse17TrackResponse({ meta: { code: 200 },
      shipments: [{ number: requested, code: 200, shipment: { latest_status: { status: 'InTransit' },
        tracking: { providers: [{ provider: { key, name: 'Example Post', country }, events }] } } }] }, requested).events?.map(e => e.time);
    const korea = row('+09:00');
    const koreaRows = [
      korea('2026-11-06', '08:00:00', 'Arrival at inward office of exchange', 'KRSELA'),
      korea('2026-11-05', '04:22:00', 'Ready for dispatch, Dispatch number : CNCANDKRSELBAA0000', 'CNCAND'),
      korea('2026-11-04', '22:46:00', 'Arrival at outward office of exchange', 'CNCANA'),
      korea('2026-11-02', '14:38:00', 'Posting/Collection, Posting office zip code : , , , ', ''),
    ];
    // China Post's scans at Beijing's wall clock, under 17TRACK's +09:00; Korea Post's own on Seoul's.
    expect(times(11051, 'KR', koreaRows, 'ZZ123456785CN')).toEqual(['2026-11-05T23:00:00.000Z', '2026-11-04T20:22:00.000Z',
      '2026-11-04T14:46:00.000Z', '2026-11-02T06:38:00.000Z']);
    // An item Korea Post sends keeps 17TRACK's reading.
    expect(times(11051, 'KR', koreaRows, 'ZZ123456785KR')).toEqual(['2026-11-05T23:00:00.000Z', '2026-11-04T19:22:00.000Z',
      '2026-11-04T13:46:00.000Z', '2026-11-02T05:38:00.000Z']);
    // On an item Korea sends, the destination post's scans after it leaves Korea keep that post's wall clock under +09:00:
    // New Jersey's office of exchange on New York's clock, the US's most-kept, and a scan with no place on the recipient's.
    // The sailing notice before them stays on Seoul's.
    const sent = (recipient: string, events: unknown[]) => parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number: 'ZZ123456785KR',
      code: 200, shipment: { latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country: recipient } },
        tracking: { providers: [{ provider: { key: 11051, name: 'ePOST', country: 'KR' }, events }] } } }] }, 'ZZ123456785KR')
      .events?.map((event) => [event.time, event.time_zone, event.time_zone_basis]);
    const korean = [korea('2026-12-04', '10:53:00', 'Expected arrival time to the port', ''), korea('2026-10-21', '10:15:00', 'Ready for dispatch', 'BUSAN I.P.O'),
      korea('2026-10-20', '10:15:00', 'Posting/Collection', 'KG.EXAMPL6')];
    const seoul = [['2026-12-04T01:53:00.000Z', undefined, undefined], ['2026-10-21T01:15:00.000Z', undefined, undefined],
      ['2026-10-20T01:15:00.000Z', undefined, undefined]];
    expect(sent('US', [korea('2026-12-10', '08:06:00', 'Arrival at inward office of exchange', 'USJECS'), ...korean])).toEqual([
      ['2026-12-10T13:06:00.000Z', 'America/New_York', 'destination'], ...seoul]);
    expect(sent('FR', [korea('2026-12-11', '09:30:00', 'Delivery complete', ''),
      korea('2026-12-10', '08:06:00', 'Arrival at inward office of exchange', 'FRCDGA'), ...korean])).toEqual([
      ['2026-12-11T08:30:00.000Z', 'Europe/Paris', 'destination'], ['2026-12-10T07:06:00.000Z', 'Europe/Paris', 'place'], ...seoul]);
    const pakistan = row('+05:00');
    expect(times(16011, 'PK', [
      pakistan('2026-10-22', '10:00:00', 'Receive item at office of exchange', 'KARACHI'),
      pakistan('2026-10-19', '05:59:00', 'Send item to destination country', 'GUANGZHOU EMS'),
      pakistan('2026-10-19', '05:58:00', 'Return item from customs in origin country', ''),
      pakistan('2026-10-18', '22:17:00', 'Receive item at office of exchange in origin country', 'GUANGZHOU'),
    ], 'ZZ123456785CN')).toEqual(['2026-10-22T05:00:00.000Z', '2026-10-18T21:59:00.000Z', '2026-10-18T21:58:00.000Z',
      '2026-10-18T14:17:00.000Z']);
    const saudi = row('+03:00');
    // Saudi Post's wording says nothing of the origin: its place does.
    expect(times(19071, 'SA', [
      saudi('2026-10-20', '09:00:00', 'Your shipment is on its way to destination', 'RIYADH'),
      saudi('2026-10-13', '05:03:00', 'Your shipment is on its way to destination', 'GUANGZHOU EM'),
    ], 'ZZ123456785CN')).toEqual(['2026-10-20T06:00:00.000Z', '2026-10-12T21:03:00.000Z']);
    // Norway Post's copies of China Post's export scans at Beijing's minute under +01:00; its own scans as labeled.
    const norway = row('+01:00');
    const norwayRows = [
      norway('2026-11-16', '10:00:00', 'The shipment has arrived in Norway.', ''),
      norway('2026-11-11', '03:09:00', 'The shipment has been sent from origin country.', ''),
      norway('2026-11-11', '03:09:00', 'The shipment has cleared export customs.', ''),
      norway('2026-11-10', '23:03:00', 'The shipment has arrived at the export terminal.', ''),
      norway('2026-11-10', '21:58:00', 'The parcel has been collected and is in transit.', ''),
    ];
    expect(times(14081, 'NO', norwayRows, 'ZZ123456785CN')).toEqual(['2026-11-16T09:00:00.000Z', '2026-11-10T19:09:00.000Z',
      '2026-11-10T19:09:00.000Z', '2026-11-10T15:03:00.000Z', '2026-11-10T13:58:00.000Z']);
    expect(times(14081, 'NO', norwayRows, 'ZZ123456785NO')).toEqual(['2026-11-16T09:00:00.000Z', '2026-11-11T02:09:00.000Z',
      '2026-11-11T02:09:00.000Z', '2026-11-10T22:03:00.000Z', '2026-11-10T20:58:00.000Z']);
    // 17TRACK can give Norway Post's own offset as the carrier's: the copies keep China Post's digits.
    const labelled = norwayRows.map(raw => ({ ...raw, time_raw: { ...raw.time_raw, timezone: '+01:00' } }));
    expect(times(14081, 'NO', labelled, 'ZZ123456785CN')).toEqual(['2026-11-16T09:00:00.000Z', '2026-11-10T19:09:00.000Z',
      '2026-11-10T19:09:00.000Z', '2026-11-10T15:03:00.000Z', '2026-11-10T13:58:00.000Z']);
    // Hongkong Post's copies of Japan Post's scans, placed "JAPAN", at Tokyo's digits under +08:00; its own as labeled.
    const hongKong = row('+08:00');
    const hongKongRows = [
      hongKong('2026-11-23', '10:05:00', 'Arrival at delivery office', 'HONG KONG'),
      hongKong('2026-11-20', '15:30:00', 'Departure from outward office of exchange', 'JAPAN'),
    ];
    expect(times(8011, 'HK', hongKongRows, 'ZZ123456785JP')).toEqual(['2026-11-23T02:05:00.000Z', '2026-11-20T06:30:00.000Z']);
    expect(times(8011, 'HK', hongKongRows, 'ZZ123456785HK')).toEqual(['2026-11-23T02:05:00.000Z', '2026-11-20T07:30:00.000Z']);
  });

  it("reads the origin post's scans Correo Argentino relays, marked (Otb) or (EDI-received), on that post's clock", () => {
    const row = (date: string, time: string, description: string) => ({ time_iso: `${date}T${time}+00:00`, time_utc: null,
      time_raw: { date, time, timezone: null }, description, location: 'CHINA', stage: null, sub_status: 'InTransit_Other' });
    const times = (requested: string) => parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number: requested, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key: 1121, name: 'Correo Argentino', country: 'AR' },
        events: [
          row('2026-11-07', '18:40:00', 'Send item abroad (EDI-received)'),
          row('2026-11-05', '16:35:00', 'Receive item at office of exchange (Otb)'),
          row('2026-11-05', '09:12:00', 'Receive item from customer (Otb)'),
        ] }] } } }] }, requested).events?.map(e => e.time);
    // The origin post's receipt at 09:12 and its office of exchange at 16:35 Beijing time, under 17TRACK's +00:00.
    expect(times('ZZ123456785CN')).toEqual(['2026-11-07T10:40:00.000Z', '2026-11-05T08:35:00.000Z', '2026-11-05T01:12:00.000Z']);
    // On an item Argentina sends they are Correo Argentino's own scans, on Argentina's clock.
    expect(times('ZZ123456785AR')).toEqual(['2026-11-07T21:40:00.000Z', '2026-11-05T19:35:00.000Z', '2026-11-05T12:12:00.000Z']);
  });

  it("reads the destination post's scans Correo Argentino relays on an item Argentina sends, marked (Inb), on that post's wall clock", () => {
    const row = (date: string, time: string, description: string, location: string) => ({ time_iso: `${date}T${time}+00:00`, time_utc: null,
      time_raw: { date, time, timezone: null }, description, location, stage: null, sub_status: 'InTransit_Other' });
    const events = (requested: string, location: string) => parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number: requested, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key: 1121, name: 'Correo Argentino', country: 'AR' },
        events: [
          row('2026-11-20', '09:36:00', 'Receive item at delivery office (Inb)', location),
          row('2026-11-19', '11:22:00', 'Receive item at office of exchange (Inb)', location),
          row('2026-11-12', '03:26:00', 'Insert item into bag (Otb)', location),
        ] }] } } }] }, requested).events?.map(({ time, local_time }) => time ?? local_time);
    // Australia keeps several clocks: its post's rows keep their wall clock, and Argentina's own keeps Argentina's.
    expect(events('ZZ123456785AR', 'Australia')).toEqual(['2026-11-20T09:36:00', '2026-11-19T11:22:00', '2026-11-12T06:26:00.000Z']);
    // Spain keeps one on the mainland.
    expect(events('ZZ123456785AR', 'Spain')).toEqual(['2026-11-20T08:36:00.000Z', '2026-11-19T10:22:00.000Z', '2026-11-12T06:26:00.000Z']);
    // On an item from abroad, its marked inward rows are Correo Argentino's own, on UTC, and the origin's
    // outward row keeps China Post's Beijing digits.
    for (const location of ['BUENOS AIRES AVION, Argentina', 'BUENOS AIRES RETURN']) {
      expect(events('ZZ123456785CN', location), location).toEqual(['2026-11-20T09:36:00.000Z', '2026-11-19T11:22:00.000Z', '2026-11-11T19:26:00.000Z']);
    }
  });

  it("reads Mexico Post's rows at the digits Correos de México's tracker shows, which 17TRACK read as UTC", () => {
    // The tracker's digits, which 17TRACK keeps in time_utc and shows six hours earlier under -06:00.
    const row = (shown: string, description: string, location: string, timezone: string | null = null) => {
      const raw = new Date(Date.parse(`${shown}Z`) - 6 * 3_600_000).toISOString().slice(0, 19);
      return { time_iso: `${raw}-06:00`, time_utc: `${shown}Z`, time_raw: { date: raw.slice(0, 10), time: raw.slice(11), timezone },
        description, location, stage: null, sub_status: 'InTransit_Other' };
    };
    const events = (rows: unknown[]) => parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number: 'ZZ123456785MX', code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key: 13141, name: 'Mexico Post', country: 'MX' },
        events: rows }] } } }] }, 'ZZ123456785MX').events?.map(e => [e.time ?? e.local_time, e.time_zone]);
    expect(events([
      row('2026-11-13T14:10:00', 'Llegada a Zona de Aduanas', 'COLOMBIA'),
      row('2026-10-23T08:36:00', 'Pieza depositada en valija y enviada a oficina del País destino', 'Oficina Sintética, Son.'),
      row('2026-10-19T14:19:00', 'En tránsito hacia destino', 'Centro de Distribución Sintético, Yuc.'),
    ])).toEqual([
      // 4-72's wall clock, which the tracker shows on Mexico City's clock, as Correos de México's adapter reads it.
      ['2026-11-14T01:10:00.000Z', 'America/Bogota'],
      // An office off central time keeps the tracker's digits as its wall clock.
      ['2026-10-23T08:36:00', undefined],
      ['2026-10-19T20:19:00.000Z', 'America/Mexico_City'],
    ]);
    // A clock the carrier gave its own offset keeps 17TRACK's reading.
    expect(events([row('2026-10-19T14:19:00', 'En tránsito hacia destino', 'Centro de Distribución Sintético, Yuc.', '-06:00')]))
      .toEqual([['2026-10-19T14:19:00.000Z', undefined]]);
  });

  it('reads Correos de El Salvador\'s scans in UTC, its copies of the origin post\'s and Swiss Post\'s relays on their offices\' clocks', () => {
    const row = (date: string, time: string, offset: string | null, description: string, location: string | null = null) => ({
      time_iso: `${date}T${time}${offset ?? '-05:00'}`, time_utc: null, time_raw: { date, time, timezone: offset },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (requested: string, recipient: string | null) => ({ meta: { code: 200 }, shipments: [{ number: requested, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country: recipient } }, tracking: { providers: [
        { provider: { key: 19031, name: 'Correo El Salvador', country: 'SV' }, events: [
          row('2026-10-08', '18:26:18', null, 'Transferir envío al agente de entrega (entrada)', 'SAN BENITO'),
          row('2026-09-03', '12:20:00', null, 'Recibir envío en oficina de cambio (salida)', 'CHGVAC'),
        ] },
        { provider: { key: 19251, name: 'Swiss Post', country: 'CH' }, events: [
          row('2026-10-08', '12:26:00', '+02:00', 'Sorting - forwarding'),
          row('2026-10-06', '06:45:39', '+02:00', 'Enquiry initiated', 'CH'),
          row('2026-09-03', '12:20:28', '+02:00', 'Forwarding abroad', 'Example, CH 000000'),
        ] },
      ] } } }] });
    const times = (requested: string, recipient: string | null) => parse17TrackResponse(reply(requested, recipient), requested).events
      ?.map(e => `${e.time} ${e.description}`);
    // UPU has the delivery round at 12:26 in El Salvador, -06:00, and Geneva's departure at 12:20 Zurich time.
    expect(times('ZZ123456785CH', 'SV')).toEqual([
      '2026-10-08T18:26:18.000Z Transferir envío al agente de entrega (entrada)', '2026-10-08T18:26:00.000Z Sorting - forwarding',
      '2026-10-06T04:45:39.000Z Enquiry initiated', '2026-09-03T10:20:28.000Z Forwarding abroad',
      '2026-09-03T10:20:00.000Z Recibir envío en oficina de cambio (salida)']);
    // From an origin on several clocks the copy keeps 17TRACK's reading; with no recipient named, so does Swiss Post's relay.
    expect(times('ZZ123456785US', null)).toEqual([
      '2026-10-08T18:26:18.000Z Transferir envío al agente de entrega (entrada)', '2026-10-08T10:26:00.000Z Sorting - forwarding',
      '2026-10-06T04:45:39.000Z Enquiry initiated', '2026-09-03T17:20:00.000Z Recibir envío en oficina de cambio (salida)',
      '2026-09-03T10:20:28.000Z Forwarding abroad']);
  });

  it('reads Correos\'s copies of an origin post\'s scans on that post\'s clock, its own on Madrid\'s', () => {
    // 17TRACK words Correos's rows "PHASE, summary, details" and puts Madrid's offset on their wall clocks.
    const row = (time: string, utc: string, description: string) => ({ time_iso: `${time}+02:00`, time_utc: utc,
      time_raw: { date: time.slice(0, 10), time: time.slice(11), timezone: null }, description, location: null, stage: null,
      sub_status: 'InTransit_Other' });
    const reply = (requested: string) => ({ meta: { code: 200 }, shipments: [{ number: requested, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key: 19181, name: 'Correos Spain', country: 'ES' },
        events: [
          row('2026-10-05T09:11:05', '2026-10-05T07:11:05Z', 'EN CAMINO, Llegada a oficina de cambio, El envío ha llegado a la oficina de cambio'),
          row('2026-09-30T09:00:00', '2026-09-30T07:00:00Z', 'EN CAMINO, Finalizada tramitación aduanera, El envío ha finalizado el proceso aduanero de exportación en origen'),
          row('2026-09-29T17:01:00', '2026-09-29T15:01:00Z', 'EN CAMINO, En aduana de origen, El envío está en la aduana de origen'),
          row('2026-09-29T16:56:00', '2026-09-29T14:56:00Z', 'EN CAMINO, En oficina de cambio, El envío está en la oficina de cambio'),
        ] }] } } }] });
    const times = (requested: string) => parse17TrackResponse(reply(requested), requested).events?.map((e) => e.time ?? `local ${e.local_time}`);
    expect(times('RR123456785IN')).toEqual(['2026-10-05T07:11:05.000Z', '2026-09-30T03:30:00.000Z', '2026-09-29T11:31:00.000Z', '2026-09-29T11:26:00.000Z']);
    // An origin on several clocks gives its main one, and Spain's own items keep Madrid's.
    expect(times('RR123456785US')).toEqual(['2026-10-05T07:11:05.000Z', '2026-09-30T13:00:00.000Z', '2026-09-29T21:01:00.000Z', '2026-09-29T20:56:00.000Z']);
    expect(times('RR123456785ES')).toEqual(['2026-10-05T07:11:05.000Z', '2026-09-30T07:00:00.000Z', '2026-09-29T15:01:00.000Z', '2026-09-29T14:56:00.000Z']);
  });

  it("reads La Poste's copy of a partner post's scan abroad on that office's clock", () => {
    // Public shape: La Poste's feed with its offsets; a partner's scan abroad on a tracked letter shows the office's wall clock as UTC on Paris's clock.
    const row = (time: string, location: string, description: string) => ({ time_iso: time, time_utc: null,
      time_raw: { date: time.slice(0, 10), time: time.slice(11, 19), timezone: time.slice(19) },
      description, location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (requested: string, key = 6051, home = 'MC'): Payload => ({ meta: { code: 200 }, shipments: [{ number: requested, code: 200, shipment: {
      latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key, name: 'La Poste (Colissimo)', country: 'FR' }, events: [
        row('2026-11-02T09:15:00+01:00', home, 'Votre envoi est en cours de livraison.'),
        row('2026-10-29T19:00:00+01:00', 'US', "Votre envoi est en cours d'acheminement."),
        row('2026-10-28T18:03:00+01:00', 'CN', "Votre envoi a été déposé par l'expéditeur chez notre partenaire postal"),
      ] }] } } }] });
    const letter = 'LA876543216CN';
    const parsed = parse17TrackResponse(reply(letter), letter);
    // China Post accepted the letter at 17:03 in Ningbo, 09:03 UTC; La Poste's own scan in Monaco keeps its instant.
    expect(parsed.events?.map((event) => event.time ?? event.local_time)).toEqual(['2026-11-02T08:15:00.000Z', '2026-10-29T18:00:00',
      '2026-10-28T09:03:00.000Z']);
    expect(parsed.events?.[2]).toMatchObject({ time_zone: 'Asia/Shanghai', time_zone_basis: 'place',
      provider_time_iso: '2026-10-28T18:03:00+01:00', time_provenance: 'carrier_reported' });
    // A scan at home that names a town and no country keeps its instant too.
    expect(parse17TrackResponse(reply(letter, 6051, 'EXAMPLE TOWN'), letter).events?.map((event) => event.time ?? event.local_time))
      .toEqual(['2026-11-02T08:15:00.000Z', '2026-10-29T18:00:00', '2026-10-28T09:03:00.000Z']);
    // On a Colissimo parcel La Poste puts Paris's offset on the office's own digits: 18:03 in China, and in the United States 19:00.
    expect(parse17TrackResponse(reply('CA876543216CN'), 'CA876543216CN').events?.map((event) => event.time ?? event.local_time))
      .toEqual(['2026-11-02T08:15:00.000Z', '2026-10-29T19:00:00', '2026-10-28T10:03:00.000Z']);
    // A number that names no product and another feed keep 17TRACK's reading.
    expect(parse17TrackResponse(reply('RA876543216CN'), 'RA876543216CN').events?.[2]?.time).toBe('2026-10-28T17:03:00.000Z');
    expect(parse17TrackResponse(reply(letter, 100999), letter).events?.[2]?.time).toBe('2026-10-28T17:03:00.000Z');
  });

  it('reads the clock and offset 17TRACK shows when its UTC conversion disagrees', () => {
    // An India Post leg: the wall clock under India's offset, and a conversion 30 minutes after it.
    const scan = { time_iso: '2026-07-14T14:40:00+05:30', time_utc: '2026-07-14T09:40:00Z',
      time_raw: { date: '2026-07-14', time: '14:40:00', timezone: null },
      description: 'Item received', location: 'EXAMPLE OFFICE', stage: null, sub_status: 'InTransit_Other' };
    const reply: Payload = { meta: { code: 200 }, shipments: [{ number, code: 200, shipment: { latest_status: { status: 'InTransit' },
      tracking: { providers: [{ provider: { key: 9021, name: 'India Post' }, events: [scan] }] } } }] };
    expect(parse17TrackResponse(reply, number).events?.[0]).toMatchObject({
      time: '2026-07-14T09:10:00.000Z', provider_time_iso: '2026-07-14T14:40:00+05:30',
      reporting_carrier: 'India Post', time_provenance: 'provider_inferred',
    });
    // Agreeing readings, or a shown clock without an offset, leave time_utc in charge.
    const utc = (overrides: Record<string, unknown>) =>
      parse17TrackResponse(postalHistory([{ ...postalScan('InTransit_Other'), ...overrides }]), number).events?.[0]?.time;
    expect(utc({})).toBe('2026-09-20T04:22:00.000Z');
    expect(utc({ time_iso: '2026-09-20T12:22:00' })).toBe('2026-09-20T04:22:00.000Z');
    expect(utc({ time_iso: null })).toBe('2026-09-20T04:22:00.000Z');
    expect(utc({ time_utc: null })).toBe('2026-09-20T04:22:00.000Z');
    expect(() => utc({ time_utc: 'broken' })).toThrow('invalid tracking event');
  });

  it('counts India Post take-offs, landings and unloadings, whose airport clock 17TRACK reads as UTC, without dating them', () => {
    // A Frankfurt take-off at 21:20 local, shown as if 21:20 were UTC.
    const scan = (description: string, time: string) => ({ time_iso: `2026-10-04T${time}+05:30`, time_utc: `2026-10-03T21:${time.slice(3, 5)}:00Z`,
      time_raw: { date: '2026-10-04', time, timezone: null }, description, location: '', stage: null, sub_status: 'InTransit_Other' });
    const reply = (events: Record<string, unknown>[], name = 'India Post'): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200,
      shipment: { latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key: 9021, name }, events }] } } }] });
    const result = parse17TrackResponse(reply([
      scan('Bag unloaded at destination Airport', '04:10:00'), scan('Aircraft arrival in Transit country', '03:40:00'),
      scan('UPLIFT', '02:55:00'), scan('Aircraft Departure', '02:50:00'), scan('Bag dispatched', '01:10:00'),
    ]), number);
    expect(result.events?.map((event) => event.description)).toEqual(['Bag dispatched']);
    // The scans before it still say where the parcel is.
    expect(result).toMatchObject({ current_stage: 'in_transit', undated_event_count: 4 });
    // Other operators, and India Post's other rows, keep 17TRACK's reading.
    expect(parse17TrackResponse(reply([scan('Aircraft Departure', '02:50:00')], 'Example Parcel Co'), number).events)
      .toHaveLength(1);
    expect(parse17TrackResponse(reply([scan('Aircraft departure scheduled', '02:50:00')]), number).events).toHaveLength(1);
  });

  it("reads India Post's rows from the destination's post on that country's clock, or as wall times, not India's", () => {
    // Shape of India Post's leg on an item to Australia: the office of exchange's wall clock under India's offset.
    const scan = (description: string, time: string, location: string) => ({ time_iso: `2026-11-05T${time}+05:30`, time_utc: null,
      time_raw: { date: '2026-11-05', time, timezone: null }, description, location, stage: null, sub_status: 'InTransit_Other' });
    const reply = (country: string | null): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'InTransit' }, ...(country ? { shipping_info: { recipient_address: { country } } } : {}),
      tracking: { providers: [{ provider: { key: 9021, name: 'India Post' }, events: [
        scan('Delivered', '18:16:00', 'Example PO - 3000'), scan('Arrived at the delivery Post office', '16:20:00', 'Example PO - 3000'),
        scan('Item received at office of exchange (Inb)', '14:04:00', 'EXAMPLE EMS'), scan('Dispatched', '11:04:48', 'EXAMPLE EMS')] }] } } }] });
    const read = (country: string | null) => parse17TrackResponse(reply(country), number).events?.map((event) => [event.time, event.local_time]);
    // The delivery office's rows after the inbound mark carry none, and are the destination's too.
    expect(read(null)).toEqual([[undefined, '2026-11-05T18:16:00'], [undefined, '2026-11-05T16:20:00'],
      [undefined, '2026-11-05T14:04:00'], ['2026-11-05T05:34:48.000Z', undefined]]);
    // A recipient country of one clock dates them there; India's own rows keep 17TRACK's reading.
    expect(read('GB')).toEqual([['2026-11-05T18:16:00.000Z', undefined], ['2026-11-05T16:20:00.000Z', undefined],
      ['2026-11-05T14:04:00.000Z', undefined], ['2026-11-05T05:34:48.000Z', undefined]]);
    // An outbound mark starts a way back, which keeps India's label, as do rows of a leg with no inbound mark.
    const back = (events: Record<string, unknown>[]): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'InTransit' }, shipping_info: { recipient_address: { country: 'GB' } },
      tracking: { providers: [{ provider: { key: 9021, name: 'India Post' }, events }] } } }] });
    expect(parse17TrackResponse(back([scan('Item Booked', '20:00:00', 'EXAMPLE NSH'), scan('Item dispatched (Otb)', '19:00:00', 'EXAMPLE EMS'),
      scan('Item received at office of exchange (Inb)', '14:04:00', 'EXAMPLE EMS')]), number).events?.map((event) => event.time))
      .toEqual(['2026-11-05T14:30:00.000Z', '2026-11-05T14:04:00.000Z', '2026-11-05T13:30:00.000Z']);
    expect(parse17TrackResponse(back([scan('Delivered', '18:16:00', 'EXAMPLE NSH')]), number).events?.map((event) => event.time))
      .toEqual(['2026-11-05T12:46:00.000Z']);
  });

  it('requires a completed identity-matched NotFound and an empty history for a negative answer', () => {
    expect(thrown(() => parse17TrackResponse(postalHistory([], 'NotFound'), number)))
      .toMatchObject({ name: 'NotFoundError', kind: 'not_found', status: 404 });
    expect(thrown(() => parse17TrackResponse(postalHistory([]), number))).not.toMatchObject({ kind: 'not_found' });
    expect(thrown(() => parse17TrackResponse(postalHistory([], 'NotFound'), 'OTHER123')))
      .toMatchObject({ kind: 'schema' });
    expect(parse17TrackResponse(postalHistory([postalScan('InTransit_Other')], 'NotFound'), number).current_stage).toBe('in_transit');
  });

  it("leaves out Goodluck Courier's answer to a number it never issued: other customers' consignments", () => {
    const scan = (description: string, location: string, day: string) => ({ description, location, stage: null, sub_status: 'Delivered_Other', time_iso: `${day}T10:00:00-04:00` });
    const first = [scan('Delivered', 'EXAMPLETOWN', '2026-06-03'), scan('On Process', 'MODELPUR', '2026-06-01')];
    const second = [scan('Delivered', 'SAMPLEGARH', '2026-08-03'), scan('On Process', 'EXAMPLETOWN', '2026-08-01')];
    const goodluck = (events: unknown[]) => ({ provider: { key: 100624, name: 'Goodluck Courier Service' }, events });
    const reply = (asked: string, providers: unknown[]): Payload => ({ meta: { code: 200 }, shipments: [{ number: asked, code: 200,
      shipment: { latest_status: { status: 'Delivered' }, tracking: { providers } } }] });
    // A number with letters is none of theirs, and a consignment is delivered once.
    for (const { asked, events } of [{ asked: 'ABC0000000', events: first }, { asked: '000000000', events: [...second, ...first] }]) {
      expect(thrown(() => parse17TrackResponse(reply(asked, [goodluck(events)]), asked)), asked).toMatchObject({ name: 'SeventeenTrackNoHistoryError' });
    }
    expect(parse17TrackResponse(reply('000000000', [goodluck(first)]), '000000000')).toMatchObject({ current_stage: 'delivered', reported_carriers: ['Goodluck Courier Service'] });
    // Another carrier's leg stands without it.
    const other = { provider: { key: 100003, name: 'FedEx' }, events: [scan('Arrived at facility', 'Exampleton, OH', '2026-10-20')] };
    const kept = parse17TrackResponse(reply('ABC0000000', [goodluck(first), other]), 'ABC0000000');
    expect(kept.events).toHaveLength(1);
    expect(kept.reported_carriers).toEqual(['FedEx']);
  });

  it('distinguishes a matching no-history reply from request failure, polling and an invalid number', () => {
    expect(thrown(() => parse17TrackResponse(noHistory(), number)))
      .toMatchObject({ name: 'SeventeenTrackNoHistoryError', kind: 'indeterminate', status: 502, reason: 'no_history', providerCode: 400 });
    expect(thrown(() => parse17TrackResponse({ meta: { code: 400 }, shipments: [] }, number)))
      .toMatchObject({ name: 'SeventeenTrackLookupError', kind: 'transport', reason: 'lookup_unavailable', providerCode: 400 });
    expect(thrown(() => parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 100, shipment: null }] }, number)))
      .toMatchObject({ name: 'SeventeenTrackLookupError', kind: 'transport', reason: 'lookup_pending', providerCode: 100 });
    // The USPS cap is an answer, not an outage: a cooldown for it would cost every other carrier.
    expect(thrown(() => parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 402, shipment: null }] }, number)))
      .toMatchObject({ name: 'SeventeenTrackQuotaError', kind: 'indeterminate', reason: 'usps_quota', providerCode: 402 });
    // So is its refusal of the carrier it picked.
    const refused = thrown(() => parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 403, carrier: 11031, shipment: null }] }, number));
    expect(refused).toBeInstanceOf(NoHistoryError);
    expect(refused).toMatchObject({ name: 'SeventeenTrackRefusedCarrierError', kind: 'indeterminate', reason: 'carrier_refused', providerCode: 403 });
  });

  it.each([
    { params_v2: [{ key: 'postal_code', input_type: 'Text' }] },
    { param: { type: 'PostalCode' } },
    { params: [{ type: 'PostalCode' }] },
  ])('relays a matching postcode prompt without inferring that a supplied postcode worked: %j', fields => {
    const payload = { meta: { code: 200 }, shipments: [{ number, code: 400, shipment: null, ...fields }] };
    expect(thrown(() => parse17TrackResponse(payload, number))).toMatchObject({ kind: 'input_required', provider: '17TRACK', field: 'postcode' });
    expect(thrown(() => parse17TrackResponse(payload, number, '8000'))).toMatchObject({ name: 'SeventeenTrackNoHistoryError' });
    expect(thrown(() => parse17TrackResponse(payload, 'OTHER123'))).toMatchObject({ kind: 'schema' });
    expect(thrown(() => parse17TrackResponse({ ...payload, shipments: [...payload.shipments, ...payload.shipments] }, number))).toMatchObject({ kind: 'schema' });
  });

  it('keeps history ahead of optional postcode metadata and ignores other requested inputs', () => {
    const payload = history();
    payload.shipments[0]!.params_v2 = [{ key: 'postal_code' }];
    expect(parse17TrackResponse(payload, number).current_stage).toBe('delivered');
    for (const fields of [{ params_v2: [{ key: 'phone_number_last_4' }] }, { param: { type: 'ShipDate' } },
      { params_v2: [], param: { type: 'PostalCode' } }]) {
      expect(thrown(() => parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 400, shipment: null, ...fields }] }, number)))
        .toMatchObject({ name: 'SeventeenTrackNoHistoryError' });
    }
  });

  it('asks for a postcode only when the form requires it and no other field', () => {
    const country = { key: 'destination_country', input_type: 'Options', regex: '^([A-Z]{2})$' };
    const postcode = { key: 'postal_code', input_type: 'Text', regex: '^([A-Z0-9\\- ]{4,9})$' };
    const reply = (fields: Record<string, unknown>) => ({ meta: { code: 200 }, shipments: [{ number, code: 400, shipment: null, ...fields }] });
    for (const fields of [{ params_v2: [country, postcode] }, { params_v2: [{ key: 'destination_country' }, postcode] },
      { param: { type: 'DestCountry', format: '^([A-Z]{2})$' }, params: [{ type: 'DestCountry', format: '^([A-Z]{2})$' }, { type: 'PostalCode' }] }]) {
      expect(thrown(() => parse17TrackResponse(reply(fields), number))).toMatchObject({ name: 'SeventeenTrackNoHistoryError' });
    }
    // An optional field beside it leaves the postcode the only input to give.
    for (const fields of [{ params_v2: [{ ...country, regex: '^(|[A-Z]{2})$' }, postcode] }, { params_v2: [postcode] }]) {
      expect(thrown(() => parse17TrackResponse(reply(fields), number))).toMatchObject({ kind: 'input_required', field: 'postcode' });
    }
    // A postcode the form would submit empty is not needed.
    const optional = { ...postcode, regex: '^(|[A-Z0-9\\- ]{4,9})$' };
    for (const fields of [{ params_v2: [optional] }, { param: { type: 'PostalCode', format: '^(|\\d{5})$' } }]) {
      expect(thrown(() => parse17TrackResponse(reply(fields), number))).toMatchObject({ name: 'SeventeenTrackNoHistoryError' });
    }
  });

  it('does not infer no history from another identity, ambiguity, an unknown code or an unexpected payload', () => {
    for (const payload of [noHistory('OTHER123'), { ...noHistory(), shipments: [noHistory().shipments[0], noHistory().shipments[0]] }]) {
      expect(thrown(() => parse17TrackResponse(payload, number))).toMatchObject({ kind: 'schema' });
    }
    for (const shipment of [{ number, code: 500, shipment: null }, { number, code: 400 }, { number, code: 400, shipment: {} }]) {
      expect(thrown(() => parse17TrackResponse({ meta: { code: 200 }, shipments: [shipment] }, number)))
        .toMatchObject({ name: 'SeventeenTrackLookupError', kind: 'transport' });
    }
  });

  it('uses matching history, keeps the reported carrier and the scans\' own wording and places, and leaves out recipient fields', () => {
    const result = parse17TrackResponse(delivered, number);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', tracking_provider: '17TRACK',
      last_update: '2026-08-31T18:50:50.000Z' });
    // The delivery keeps its words and place, signatory and door included: a host shows them only to the parcel's owner.
    expect(result.events?.[0]).toMatchObject({ stage: 'delivered', description: 'Delivered, signed by PRIVATE', location: 'PRIVATE door number 4' });
    expect(hasPrivateDeliveryDetails(result.events![0]!.description!)).toBe(true);
    expect(result.events?.[1]).toMatchObject({ stage: 'out_for_delivery', time: '2026-08-31T17:12:44.000Z',
      location: 'EXAMPLE TOWN, CH' });
    expect(result).toMatchObject({ reported_carriers: ['Swiss Post'], discovered_carrier: 'swiss-post' });
    // The recipient's street and phone and the operator's are never read.
    expect(JSON.stringify({ ...result, last_status_text: undefined, events: result.events?.slice(1) })).not.toContain('PRIVATE');
    expect(JSON.stringify(result)).not.toContain('PRIVATE street');
  });

  it('names DER KURIER Slovakia’s leg by its key, 100777, as 17TRACK writes it with the German network’s name', () => {
    const number = '12345678901';
    const reply = (key: number) => ({ meta: { code: 200 }, shipments: [{ number, code: 200, shipment: {
      latest_status: { status: 'InTransit' },
      tracking: { providers: [{ provider: { key, name: 'Der Kurier', country: 'SK' }, events: [{
        time_iso: '2026-10-17T09:00:00+02:00', time_utc: null, time_raw: { date: '2026-10-17', time: '09:00:00', timezone: null },
        description: 'In transit', location: '', stage: null, sub_status: 'InTransit_Other' }] }] } } }] });
    expect(parse17TrackResponse(reply(100777), number)).toMatchObject({ reported_carriers: ['DER KURIER Slovakia'], discovered_carrier: 'der-kurier-sk' });
    expect(parse17TrackResponse(reply(190000), number)).toMatchObject({ reported_carriers: ['Der Kurier'], discovered_carrier: 'der-kurier' });
  });

  it('names Xuchuan’s leg by its key, 191903, and not by the XC 17TRACK writes for it, which names no carrier alone', () => {
    const xuchuan = 'XC9999999980CN';
    const reply = (key: number) => ({ meta: { code: 200 }, shipments: [{ number: xuchuan, code: 200, shipment: {
      latest_status: { status: 'InTransit' },
      tracking: { providers: [{ provider: { key, name: 'XC', country: 'CN' }, events: [{
        time_iso: '2026-10-17T09:00:00+08:00', time_utc: null, time_raw: { date: '2026-10-17', time: '09:00:00', timezone: null },
        description: '送交境外进口海关', location: '', stage: null, sub_status: 'InTransit_Other' }] }] } } }] });
    const named = parse17TrackResponse(reply(191903), xuchuan);
    const leg = 'Xuchuan International Logistics';
    expect(named).toMatchObject({ reported_carriers: [leg], discovered_carrier: 'xuchuan-logistics' });
    expect(named.events?.[0]).toMatchObject({ reporting_carrier: leg, reporting_carrier_key: 191903, stage: 'customs' });
    // The name alone still names the carrier, as a consumer that reads the names again finds it.
    expect(universalCarrierHints([leg], xuchuan).discovered_carrier).toBe('xuchuan-logistics');
    // Another leg 17TRACK writes XC keeps the name and names nobody.
    expect(carrierIdFromName('XC')).toBeUndefined();
    const other = parse17TrackResponse(reply(190000), xuchuan);
    expect(other.reported_carriers).toEqual(['XC']);
    expect(other.discovered_carrier).toBeUndefined();
    expect(other.events?.[0]).toMatchObject({ reporting_carrier: 'XC', reporting_carrier_key: 190000 });
  });

  it('rejects demos, ambiguity, unfinished polling and verification errors', () => {
    const ambiguous: Payload = { ...delivered, shipments: [delivered.shipments[0]!, delivered.shipments[0]!] };
    for (const payload of [history('TestNumber00017'), ambiguous, { meta: { code: 400 }, shipments: [] }]) {
      expect(() => parse17TrackResponse(payload, number)).toThrow();
    }
    expect(thrown(() => parse17TrackResponse({ meta: { code: -14 }, shipments: [] }, number)))
      .toMatchObject({ name: 'SeventeenTrackVerificationError', reason: 'verification_required', providerCode: -14, status: 403 });
    expect(thrown(() => parse17TrackResponse({ meta: { code: 200 }, shipments: [{ number, code: 100 }] }, number)))
      .toMatchObject({ name: 'SeventeenTrackLookupError', reason: 'lookup_pending', providerCode: 100 });
  });
});

describe('17TRACK carrier choice', () => {
  // GLS France's key in 17TRACK's carrier list; its detection reads such numbers as GLS's group service.
  const GLS_FR = 101272;
  const reply = (key: number, name: string, days: number[]): Payload => ({ meta: { code: 200 }, shipments: [{ number, code: 200, shipment: {
    latest_status: { status: 'InTransit' }, tracking: { providers: [{ provider: { key, name }, events: days.map((day) => ({
      time_iso: `2026-09-${String(day).padStart(2, '0')}T10:00:00+02:00`, time_utc: `2026-09-${String(day).padStart(2, '0')}T08:00:00Z`,
      time_raw: { date: `2026-09-${String(day).padStart(2, '0')}`, time: '10:00:00', timezone: null },
      description: 'Parcel in transit', stage: null, sub_status: 'InTransit_Other' })) }] } } }],
  });
  const chosen = `https://t.17track.net/en#nums=${number}&fc=${GLS_FR}`;
  const lookups = (fetcher: ReturnType<typeof vi.fn<typeof fetch>>) => fetcher.mock.calls.map(([, init]) => JSON.parse(String(init!.body)).url);

  it('asks again for the filed carrier when 17TRACK detects another one, and keeps the fuller answer', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(captured(reply(100005, 'GLS', [20])))
      .mockResolvedValueOnce(captured(reply(GLS_FR, 'GLS (FR)', [20, 19, 18]), { url: chosen }));
    await expect(tracker(fetcher).fetch(number, undefined, undefined, null, 'gls-fr')).resolves.toMatchObject({
      reported_carriers: ['GLS (FR)'], events: [{ reporting_carrier_key: GLS_FR }, {}, {}] });
    expect(lookups(fetcher)).toEqual([`https://t.17track.net/en#nums=${number}`, chosen]);
    // A carrier answer with fewer scans leaves the detected one.
    fetcher.mockReset().mockResolvedValueOnce(captured(reply(100005, 'GLS', [20, 19])))
      .mockResolvedValueOnce(captured(reply(GLS_FR, 'GLS (FR)', [20]), { url: chosen }));
    await expect(tracker(fetcher).fetch(number, undefined, undefined, null, 'gls-fr')).resolves.toMatchObject({ reported_carriers: ['GLS'] });
  });

  it('turns a detection without history, or still polling, into the carrier\'s history, and keeps the first answer when that has none', async () => {
    const polling = { meta: { code: 200 }, shipments: [{ number, code: 100, shipment: null }] };
    for (const first of [noHistory(), polling]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(captured(first))
        .mockResolvedValueOnce(captured(reply(GLS_FR, 'GLS (FR)', [20]), { url: chosen }));
      await expect(tracker(fetcher).fetch(number, undefined, undefined, null, 'gls-fr')).resolves.toMatchObject({ current_stage: 'in_transit' });
    }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(captured(noHistory()))
      .mockResolvedValueOnce(captured(postalHistory([], 'NotFound'), { url: chosen }));
    await expect(tracker(fetcher).fetch(number, undefined, undefined, null, 'gls-fr')).rejects.toMatchObject({ name: 'SeventeenTrackNoHistoryError' });
    fetcher.mockReset().mockResolvedValueOnce(captured(noHistory())).mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(tracker(fetcher).fetch(number, undefined, undefined, null, 'gls-fr')).rejects.toMatchObject({ name: 'SeventeenTrackNoHistoryError' });
  });

  it('says it is still reading the carrier it was asked for, where its detection found nothing', async () => {
    const polling = { meta: { code: 200 }, shipments: [{ number, code: 100, shipment: null }] };
    const skypostal = { url: `https://t.17track.net/en#nums=${number}&fc=100149` };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(captured(noHistory())).mockResolvedValueOnce(captured(polling, skypostal));
    await expect(tracker(fetcher).fetch(number, undefined, undefined, null, 'skypostal')).rejects.toMatchObject({
      name: 'SeventeenTrackLookupError', reason: 'lookup_pending', providerCode: 100 });
    expect(lookups(fetcher)).toEqual([`https://t.17track.net/en#nums=${number}`, skypostal.url]);
    // Another carrier's scans stand while it reads.
    fetcher.mockReset().mockResolvedValueOnce(captured(reply(2151, 'Correios Brazil', [20]))).mockResolvedValueOnce(captured(polling, skypostal));
    await expect(tracker(fetcher).fetch(number, undefined, undefined, null, 'skypostal')).resolves.toMatchObject({ reported_carriers: ['Correios Brazil'] });
  });

  it('asks for the filed carrier when the first answer holds no usable scan of another carrier, or refuses that one', async () => {
    const refused = (carrier: number) => ({ meta: { code: 200 }, shipments: [{ number, code: 403, carrier, shipment: null }] });
    for (const first of [reply(100005, 'GLS', []), refused(100005)]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(captured(first))
        .mockResolvedValueOnce(captured(reply(GLS_FR, 'GLS (FR)', [20, 19]), { url: chosen }));
      await expect(tracker(fetcher).fetch(number, undefined, undefined, null, 'gls-fr')).resolves.toMatchObject({ reported_carriers: ['GLS (FR)'] });
    }
    // An answer about the filed carrier itself stands.
    for (const [first, reason] of [[reply(GLS_FR, 'GLS (FR)', []), 'no_usable_scan'], [refused(GLS_FR), 'carrier_refused']] as const) {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => captured(first));
      await expect(tracker(fetcher).fetch(number, undefined, undefined, null, 'gls-fr')).rejects.toMatchObject({ reason });
      expect(fetcher).toHaveBeenCalledOnce();
    }
  });

  it('leaves a history whose latest scan has no clock inconclusive: the filed carrier\'s older scans don\'t stand in for it', async () => {
    const first = { meta: { code: 200 }, shipments: [{ number, code: 200, shipment: { latest_status: { status: 'InTransit', sub_status: 'InTransit_Other' },
      tracking: { providers: [{ provider: { key: 100001, name: 'DHL Express' }, events: [{ ...postalScan('InTransit_Other'), location: 'EXAMPLE HUB' }] }] } } }] };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(captured(first)).mockResolvedValue(captured(reply(GLS_FR, 'GLS (FR)', [19]), { url: chosen }));
    await expect(tracker(fetcher).fetch(number, undefined, undefined, null, 'gls-fr')).rejects.toMatchObject({ reason: 'undated_history' });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('names Loggi for its codes, which 17TRACK reads as nobody\'s', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(captured(noHistory()))
      .mockResolvedValueOnce(captured(reply(100457, 'Loggi Express BR', [20]), { url: `https://t.17track.net/en#nums=${number}&fc=100457` }));
    await expect(tracker(fetcher).fetch(number, undefined, undefined, null, 'loggi')).resolves.toMatchObject({
      reported_carriers: ['Loggi Express BR'], discovered_carrier: 'loggi' });
    expect(lookups(fetcher)[1]).toBe(`https://t.17track.net/en#nums=${number}&fc=100457`);
  });

  it('keeps Loggi\'s scans, which it dates by the day alone', async () => {
    const days = reply(100457, 'Loggi Express BR', [20, 19]);
    const [{ shipment }] = days.shipments as [{ shipment: { tracking: { providers: [{ events: { time_raw: object }[] }] } } }];
    const scans = shipment.tracking.providers[0].events;
    for (const scan of scans) Object.assign(scan, { time_raw: { ...scan.time_raw, time: null } });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(captured(noHistory()))
      .mockResolvedValueOnce(captured(days, { url: `https://t.17track.net/en#nums=${number}&fc=100457` }));
    await expect(tracker(fetcher).fetch(number, undefined, undefined, null, 'loggi')).resolves.toMatchObject({
      discovered_carrier: 'loggi', events: [{ local_time: '2026-09-20' }, { local_time: '2026-09-19' }] });
  });

  it('asks once when the detected carrier is the filed one, none is listed, or 17TRACK did not answer', async () => {
    // Korea Post is asked for its domestic service; its international one is the same carrier.
    // So is JD Logistics' international feed, which 17TRACK names JD Worldwide.
    for (const [data, carrier] of [[reply(GLS_FR, 'GLS (FR)', [20]), 'gls-fr'], [reply(11051, 'ePOST', [20]), 'korea-post'],
      [reply(190302, 'JD Worldwide', [20]), 'jd-logistics'],
      [noHistory(), null], [noHistory(), 'unknown'],
      [{ meta: { code: -14 }, shipments: [] }, 'gls-fr'], [{ meta: { code: 200 }, shipments: [{ number, code: 402, shipment: null }] }, 'gls-fr'],
    ] as const) {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => captured(data));
      await tracker(fetcher).fetch(number, undefined, undefined, null, carrier).catch(() => null);
      expect(fetcher).toHaveBeenCalledOnce();
    }
  });

  it('forwards the filed carrier from the adapter input and leaves no time-starved second lookup', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => captured(noHistory()));
    const provider = adapter({ trawl: new TrawlClient('http://browser.test', fetcher), recorder: NOOP_RECORDER, env: {}, browserExecutablePath: null });
    await expect(provider.track({ number, carrier: 'gls-fr' })).rejects.toMatchObject({ name: 'SeventeenTrackNoHistoryError' });
    expect(lookups(fetcher)).toEqual([`https://t.17track.net/en#nums=${number}`, chosen]);
    fetcher.mockClear();
    await expect(provider.track({ number, carrier: 'gls-fr' }, { budgetMs: 4_000 })).rejects.toMatchObject({ name: 'SeventeenTrackNoHistoryError' });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

describe('17TRACK browser capture', () => {
  it('preserves completed not-found and malformed matching history errors through capture', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(captured(postalHistory([], 'NotFound')));
    await expect(tracker(fetcher).fetch(number)).rejects.toMatchObject({ kind: 'not_found' });
    fetcher.mockResolvedValue(captured(postalHistory([{ ...postalScan('InTransit_Other'), time_utc: 'broken' }])));
    await expect(tracker(fetcher).fetch(number)).rejects.toMatchObject({ kind: 'schema' });
  });
  it('answers with the completed reply, not with the polling before it, when that reply holds no scan to place', async () => {
    const polling = { url: API, status: 200, body: JSON.stringify({ meta: { code: 200 }, shipments: [{ number, code: 100, shipment: null }] }) };
    const after = (reply: Payload) => vi.fn<typeof fetch>().mockResolvedValue(captured(null, { capturedResponses: [polling, polling,
      { url: API, status: 200, body: JSON.stringify(reply) }] }));
    const answer = tracker(after(postalHistory([], 'InfoReceived'))).fetch(number);
    await expect(answer).rejects.toBeInstanceOf(NoHistoryError);
    await expect(answer).rejects.toMatchObject({ reason: 'no_usable_scan' });
    const unplaced = { meta: { code: 200 }, shipments: [{ number, code: 200, shipment: { latest_status: { status: 'InTransit', sub_status: 'InTransit_Other' },
      tracking: { providers: [{ provider: { key: 100001, name: 'DHL Express' }, events: [{ ...postalScan('InTransit_Other'), location: 'EXAMPLE HUB' }] }] } } }] };
    await expect(tracker(after(unplaced)).fetch(number)).rejects.toMatchObject({ kind: 'indeterminate', reason: 'undated_history' });
    // A USPS cap is no answer about the number.
    await expect(tracker(after({ meta: { code: 200 }, shipments: [{ number, code: 402, shipment: null }] })).fetch(number))
      .rejects.toMatchObject({ reason: 'usps_quota' });
  });

  it('asks the browser service for the page and reads its captured API response', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(captured(delivered));
    await expect(tracker(fetcher, 'http://browser.test/v1').fetch(number)).resolves.toMatchObject({ tracking_provider: '17TRACK' });
    const [url, options] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('http://browser.test/scrape');
    expect(JSON.parse(String(options!.body))).toMatchObject({
      url: `https://t.17track.net/en#nums=${number}`, skipHttp: true, maxTier: 3,
      captureResponses: [API], settleTimeout: 15_000,
    });
    expect(Number.isInteger(JSON.parse(String(options!.body)).maxTimeout)).toBe(true);
  });

  it('forwards adapter input, accepts a bound postcode reply, and records a prompt through telemetry', async () => {
    const prompt = { meta: { code: 200 }, shipments: [{ number, code: 400, shipment: null, params_v2: [{ key: 'postal_code' }] }] };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(captured(prompt));
    const recorder = { step: vi.fn(), lookup: vi.fn() };
    const provider = adapter({ trawl: new TrawlClient('http://browser.test', fetcher), recorder, env: {}, browserExecutablePath: null });
    await expect(provider.track({ number, postcode: null, timezone: null })).rejects.toMatchObject({ kind: 'input_required', field: 'postcode' });
    expect(recorder.lookup).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'input_required', errorType: 'InputRequiredError' }));
    const url = `https://t.17track.net/en#nums=${number}&trawl-postcode=AB1%202CD`;
    fetcher.mockResolvedValue(captured(null, { url, capturedResponses: [
      { url: API, status: 200, body: JSON.stringify(prompt) },
      { url: API, status: 200, body: JSON.stringify(delivered), postcodeSubmitted: true },
    ] }));
    await expect(provider.track({ number, postcode: ' ab1  2cd ', timezone: null })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(JSON.parse(String(fetcher.mock.calls.at(-1)![1]!.body)).url).toBe(url);
    fetcher.mockResolvedValue(captured(null, { url, capturedResponses: [
      { url: API, status: 200, body: JSON.stringify(prompt), postcodeSubmitted: true },
    ] }));
    await expect(provider.track({ number, postcode: 'AB1 2CD', timezone: null })).rejects.toMatchObject({ name: 'SeventeenTrackNoHistoryError' });
  });

  it('does not silently claim a postcode retry when the browser service ignored it', async () => {
    const url = `https://t.17track.net/en#nums=${number}&trawl-postcode=8000`;
    const form = { meta: { code: 200 }, shipments: [{ number, code: 400, shipment: null, params_v2: [{ key: 'postal_code' }] }] };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(captured(form, { url }));
    await expect(tracker(fetcher).fetch(number, undefined, undefined, '8000')).rejects.toMatchObject({ kind: 'transport', reason: 'postcode_not_submitted' });
    // A reply whose form has no postcode field, as when 17TRACK detects no carrier, offered nothing to submit.
    fetcher.mockResolvedValue(captured({ meta: { code: 200 }, shipments: [{ number, code: 400, carrier: 0, shipment: null, params_v2: null }] }, { url }));
    await expect(tracker(fetcher).fetch(number, undefined, undefined, '8000')).rejects.toMatchObject({ name: 'SeventeenTrackNoHistoryError' });
    fetcher.mockResolvedValue(captured(noHistory(), { url }));
    await expect(tracker(fetcher).fetch(number, undefined, undefined, '8000')).rejects.toMatchObject({ name: 'SeventeenTrackNoHistoryError' });
    // Nor did PostNL's form, which also requires a destination country.
    const postnl = [{ key: 'destination_country', regex: '^([A-Z]{2})$' }, { key: 'postal_code', regex: '^(|[A-Z0-9\\- ]{4,9})$' }];
    fetcher.mockResolvedValue(captured({ meta: { code: 200 }, shipments: [{ number, code: 400, carrier: 14041, shipment: null, params_v2: postnl }] }, { url }));
    await expect(tracker(fetcher).fetch(number, undefined, undefined, '8000')).rejects.toMatchObject({ name: 'SeventeenTrackNoHistoryError' });
    fetcher.mockClear();
    await expect(tracker(fetcher).fetch(number, undefined, undefined, '<script>8000')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('needs the browser service and never requests an arbitrary user URL', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(new SeventeenTrackTracker().fetch(number)).rejects.toThrow('tracking browser service');
    await expect(tracker(fetcher).fetch('http://localhost')).rejects.toThrow('Invalid tracking number');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects redirected, unsolved, truncated and binary pages', async () => {
    for (const overrides of [{ url: 'https://evil.test/' }, { statusCode: 403 }, { tier: 1 }, { error: 'browser failed' },
      { capturedResponses: [{ url: API, body: JSON.stringify(delivered), status: 200, truncated: true }] },
      { capturedResponses: [{ url: API, body: JSON.stringify(delivered), status: 200, base64Encoded: true }] }]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(captured(delivered, overrides));
      await expect(tracker(fetcher).fetch(number)).rejects.toThrow();
    }
  });

  it('distinguishes missing capture capability, unreadable bodies and provider lookup failures', async () => {
    for (const [data, overrides, expected] of [
      [null, { capturedResponses: undefined }, { name: 'TrackingCaptureError', reason: 'capture_missing' }],
      [null, { capturedResponses: [{ url: API, status: 200, body: null, error: 'compressed gzip body was not read safely' }] },
        { name: 'TrackingCaptureError', reason: 'capture_unreadable' }],
      [null, { capturedResponses: [{ url: 'https://t.17track.net/other', status: 200, body: '{}' }] },
        { name: 'TrackingCaptureError', reason: 'history_missing' }],
      [{ meta: { code: 200 }, shipments: [{ number, code: 400, shipment: null }] }, {},
        { name: 'SeventeenTrackNoHistoryError', kind: 'indeterminate', reason: 'no_history', providerCode: 400 }],
      [{ meta: { code: -14 }, shipments: [] }, {}, { name: 'SeventeenTrackVerificationError', providerCode: -14 }],
    ] as const) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(captured(data, overrides));
      await expect(tracker(fetcher).fetch(number)).rejects.toMatchObject(expected);
    }
  });

  it('reports no history through telemetry and accepts a later completed history', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(captured(noHistory()));
    const recorder = { step: vi.fn(), lookup: vi.fn() };
    const adapter = new SeventeenTrackTracker({ trawl: new TrawlClient('http://browser.test', fetcher), recorder });
    await expect(adapter.fetch(number)).rejects.toMatchObject({ name: 'SeventeenTrackNoHistoryError', kind: 'indeterminate' });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'indeterminate', errorType: 'SeventeenTrackNoHistoryError' }));
    expect(recorder.lookup).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'indeterminate', errorType: 'SeventeenTrackNoHistoryError' }));
    fetcher.mockResolvedValue(captured(null, { capturedResponses: [
      { url: API, status: 200, body: JSON.stringify(noHistory()) },
      { url: API, status: 200, body: JSON.stringify(delivered) },
    ] }));
    await expect(adapter.fetch(number)).resolves.toMatchObject({ tracking_provider: '17TRACK', current_stage: 'delivered' });
  });

  it('accepts completed matching history after intermediate polling and keeps the API Retry-After', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(captured(null, { capturedResponses: [
      { url: API, status: 200, body: JSON.stringify({ meta: { code: 200 }, shipments: [{ number, code: 100 }] }) },
      { url: API, status: 200, body: JSON.stringify(delivered) },
    ] }));
    await expect(tracker(fetcher).fetch(number)).resolves.toMatchObject({ tracking_provider: '17TRACK' });
    fetcher.mockResolvedValue(captured(null, { capturedResponses: [
      { url: API, status: 429, body: null, headers: { 'retry-after': '300' } },
    ] }));
    await expect(tracker(fetcher).fetch(number)).rejects.toMatchObject({ name: 'UpstreamHttpError', status: 429, retryAfterMs: 300_000 });
    fetcher.mockResolvedValue(captured(null, { capturedResponses: [{ url: API, status: 503, body: null }] }));
    await expect(tracker(fetcher).fetch(number)).rejects.toMatchObject({ name: 'UpstreamHttpError', status: 503 });
  });
});
