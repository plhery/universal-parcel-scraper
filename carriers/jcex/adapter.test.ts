import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { sameInstantIdentityPolicy } from '../../app.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import type { NoHistoryError } from '../../core/errors/index.js';
import type { CarrierEvent } from '../../core/result/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, JCEX_API, JcexTracker } from './adapter.js';
import { normalizeJcexNumber, parseJcex } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const NUMBER = 'JCZ9900000001DH';
const HANDED_OVER = 'JCZ9900000002DH';
const RELAYED = 'JCZ9900000003DH';
const UNKNOWN = 'JCZ9999999999DH';
const SEA = 'JCZ9900000004IN';
const JCY = 'JCY9900000005DH';
const YQ = 'JCEZK9900000004YQ';
const JCB = 'JCB9900000007YQ';
const JD = 'JC9900000008JD';
const READ = Date.parse('2026-05-01T00:00:00Z');

type Row = Record<string, unknown>;
type Content = Row & { trackDetails: Row[] };
type Envelope = { code: unknown; msg: unknown; data: { number: unknown; content: Content }[] };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Envelope;
const changed = (name: string, change: (content: Content, envelope: Envelope) => void) => {
  const envelope = fixture(name);
  change(envelope.data[0]!.content, envelope);
  return envelope;
};
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json;charset=UTF-8', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('JCEX numbers', () => {
  it('claims JCZ, ten digits and DH or IN, JCE and two letters or JCB, ten digits and YQ, and nothing shorter, longer or under another affix', () => {
    for (const number of [NUMBER, SEA, YQ, JCB]) expect(detectCarrierMatch(number)).toMatchObject({ carrier: 'jcex', confidence: 'high', candidates: ['jcex'] });
    for (const other of ['JCZ990000001DH', 'JCZ99000000011DH', 'JCX9900000001DH', 'JCY9900000001IN', 'JCY990000001DH', 'JCZ9900000001DE', 'JCZ9900000001IM', 'JCZ990000001IN', 'XJCZ9900000001DH', 'JCZ9900000001DHX', 'JCEZ9900000004YQ', 'JCEZK990000004YQ', 'JCEZK99000000041YQ', 'JCEZK9900000004QQ', 'JCXZK9900000004YQ', 'JCEZ19900000004YQ', 'JCB990000007YQ', 'JCB99000000071YQ', 'JCBZ9900000007YQ', 'JCB9900000007YP', 'JCA9900000007YQ']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('jcex');
    }
  });

  it('suggests JCEX and Huayutong at low confidence for JCY, ten digits and DH, and asks both trackers', () => {
    expect(normalizeJcexNumber(JCY)).toBe(JCY);
    expect(detectCarrierMatch(JCY)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['huayutong', 'jcex'] });
    expect(recognitionAskedCarriers(JCY)).toEqual(['jcex', 'huayutong']);
  });

  it('suggests JCEX at low confidence for JC, ten digits and JD, and asks its tracker to confirm', () => {
    expect(normalizeJcexNumber(` ${JD.toLowerCase()} `)).toBe(JD);
    expect(detectCarrierMatch(JD)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['jcex'] });
    expect(recognitionAskedCarriers(JD)).toEqual(['jcex']);
    for (const other of ['JC990000008JD', 'JC99000000081JD', 'JC9900000008DH', 'JC9900000008YQ', 'JCZ9900000008JD', 'JC9900000008JDX', 'XJC9900000008JD', 'JD9900000008JC']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('jcex');
      expect(() => normalizeJcexNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('suggests JCEX at low confidence for ten digits and DH typed without JCZ, and asks its tracker to confirm', () => {
    const typed = NUMBER.slice(3);
    expect(normalizeJcexNumber(` ${typed.toLowerCase()} `)).toBe(NUMBER);
    expect(detectCarrierMatch(typed)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['jcex'] });
    expect(recognitionAskedCarriers(typed)).toEqual(['jcex']);
    expect(recognitionAskedCarriers(NUMBER)).not.toContain('jcex');
    for (const other of ['990000001DH', '99000000011DH', '9900000001IN', '9900000004YQ', 'X9900000001DH']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('jcex');
      expect(() => normalizeJcexNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('reads the number out of a link to its tracker', () => {
    for (const link of [`https://track.jcex.com/?nums=${NUMBER}`, `https://track.jcex.com?nums=${NUMBER}`]) {
      expect(parseTrackingInput(link)).toMatchObject({ trackingNumber: NUMBER, carrier: 'jcex' });
    }
  });
});

describe('JCEX HTTP adapter', () => {
  it('asks the tracking page’s lookup for the whole number once, through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new JcexTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' jcz-9900-0000-01dh ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(JCEX_API);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), dispatcher: expect.anything(),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Origin: 'https://track.jcex.com', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(JSON.parse(String(init!.body))).toEqual({ numberList: [NUMBER] });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'jcex', step: 'origin', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('looks up ten digits and DH typed without JCZ as the waybill, gives it as the parcel\'s own number and recognizes it', async () => {
    const typed = NUMBER.slice(3);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('delivered')));
    await expect(carrier(fetcher).track({ number: typed })).resolves.toMatchObject({ canonical_tracking_number: NUMBER, current_stage: 'delivered' });
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]!.body))).toEqual({ numberList: [NUMBER] });
    await expect(carrier(fetcher).track({ number: NUMBER })).resolves.not.toHaveProperty('canonical_tracking_number');
    await expect(carrier(fetcher).recognize!(typed, { budgetMs: 3000 })).resolves.toMatchObject({ known: true });
    const missing = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('not-found')));
    await expect(carrier(missing).recognize!(UNKNOWN.slice(3), { budgetMs: 3000 })).resolves.toEqual({ known: false });
    expect(JSON.parse(String(missing.mock.calls[0]![1]!.body))).toEqual({ numberList: [UNKNOWN] });
    const asked = vi.fn<typeof fetch>();
    await expect(carrier(asked).recognize!('9900000001IN', { budgetMs: 3000 })).resolves.toEqual({ known: false });
    expect(asked).not.toHaveBeenCalled();
  });

  it('tracks a waybill ending in IN, which JCEX names as the shipment\'s waybill and order number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(JSON.stringify(fixture('delivered')).replaceAll(NUMBER, SEA)));
    await expect(carrier(fetcher).track({ number: SEA.toLowerCase() })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]!.body))).toEqual({ numberList: [SEA] });
  });

  it('tracks a waybill of JCE and two letters or JCB, ten digits and YQ, or of JC, ten digits and JD, which JCEX names as the shipment\'s waybill and order number', async () => {
    for (const waybill of [YQ, JCB, JD]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(JSON.stringify(fixture('delivered')).replaceAll(NUMBER, waybill)));
      await expect(carrier(fetcher).track({ number: waybill.toLowerCase() })).resolves.toMatchObject({ current_stage: 'delivered' });
      expect(JSON.parse(String(fetcher.mock.calls[0]![1]!.body))).toEqual({ numberList: [waybill] });
    }
  });

  it('reads back the quotes and ampersands the tracker escapes for HTML in wordings and places', () => {
    const envelope = changed('delivered', (content) => {
      const row = content.trackDetails.find((candidate) => candidate.eventTime === '2026-04-18 13:07:00')!;
      row.eventDetailEn = 'Warehouse scanned &amp; bagged';
      row.location = 'Example&#039;s Hub';
    });
    const events = parseJcex(envelope, NUMBER, READ).events!;
    expect(events.find((event) => event.description === 'Warehouse scanned & bagged')).toBeDefined();
    expect(JSON.stringify(events)).not.toMatch(/&amp;|&#0*39;/);
  });

  it('dates a scan on its place’s clock and keeps the clocks no place settles', () => {
    const result = parseJcex(fixture('delivered'), NUMBER, READ);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: '2026-04-20T10:05:00-05:00', delivered_at: '2026-04-20T10:05:00-05:00',
      expected_delivery: null, destination_country: 'US' });
    expect(result.last_update_local).toBeUndefined();
    expect(result.events!.map((event) => [event.time ?? event.local_time, event.provider_code ?? null, event.stage, event.location ?? null])).toEqual([
      ['2026-04-20T10:05:00-05:00', 'Delivered_Other', 'delivered', 'EXAMPLE, MO, 00000'],
      ['2026-04-20T06:44:00-05:00', 'OutForDelivery_Other', 'out_for_delivery', 'EXAMPLE, MO, 00000'],
      ['2026-04-20T06:33:00-05:00', 'InTransit_Other', 'in_transit', 'EXAMPLE, MO, 00000'],
      ['2026-04-18T13:07:00-05:00', 'InTransit_Other', 'in_transit', 'EXAMPLE CITY KS DISTRIBUTION CENTER'],
      ['2026-04-18T04:10:00-05:00', null, 'in_transit', 'EXAMPLE TOWN IL DISTRIBUTION CENTER'],
      // The United States keeps several clocks, and these rows name no state.
      ['2026-04-17T11:10:00', 'InTransit_Other', 'in_transit', 'US'],
      ['2026-04-17T02:23:58', 'InTransit_CustomsReleased', 'in_transit', 'US'],
      ['2026-04-16T13:19:52', 'InTransit_CustomsProcessing', 'customs', 'US'],
      // The Hong Kong hub's rows carry the destination's offset, which Hong Kong does not keep.
      ['2026-04-15T13:47:40', null, 'in_transit', 'HK'],
      // The timeline JCEX wrote after the receipt, on :21 every time, is set aside.
      // The origin warehouse's receipt, which the shared rules would read as a parcel waiting for collection; it comes twice.
      ['2026-04-11T01:09:38+08:00', 'InTransit_Other', 'in_transit', 'CN'],
      // JCEX's order data, filed under neither a country nor a place, is on Beijing's clock.
      ['2026-04-08T12:01:25+08:00', 'InfoReceived', 'registered', null],
    ]);
    expect(result.receiver_address).toBe('SAMPLEVILLE, MO, 99999');
    // The shipment's reference is never read.
    expect(JSON.stringify(result)).not.toMatch(/9900000000001/);
  });

  it('reads the handover to the delivering partner as transit and orders the rows by their clocks', () => {
    const result = parseJcex(fixture('handed-over'), HANDED_OVER, Date.parse('2026-11-01T00:00:00Z'));
    expect(result).toMatchObject({ current_stage: 'failed_attempt', current_stage_source: 'carrier_map',
      last_update: null, last_update_local: '2026-10-19T13:00:46', destination_country: 'FR' });
    expect(result.delivered_at).toBeUndefined();
    expect(result.events!.map((event) => [event.time ?? event.local_time, event.provider_code, event.stage, event.location ?? null])).toEqual([
      // Colissimo's rows keep France's wall clock: JCEX gives them China's offset.
      ['2026-10-19T13:00:46', 'Exception_Other', 'failed_attempt', 'FR'],
      ['2026-10-19T08:34:41', 'OutForDelivery_Other', 'out_for_delivery', 'FR'],
      ['2026-10-17T15:39:42', 'InTransit_Other', 'in_transit', 'FR'],
      // JCEX lists its handover first and files it as delivered.
      ['2026-10-17T14:47:28', 'Delivered_Other', 'in_transit', 'Exampleville, FR, 00000'],
      ['2026-10-17T07:47:40', 'InTransit_Other', 'in_transit', null],
      ['2026-10-16T22:22:29+08:00', 'InTransit_Departure', 'in_transit', 'CN'],
      ['2026-10-09T09:14:17+08:00', 'InTransit_Departure', 'in_transit', 'CN'],
      ['2026-10-07T19:55:12+08:00', 'InTransit_PickedUp', 'accepted', 'GUANG ZHOU'],
      ['2026-10-06T10:21:14+08:00', 'InfoReceived', 'registered', null],
      // Colissimo's announcement, at the time JCEX received the order on France's clock.
      ['2026-10-06T04:21:14', 'InTransit_Other', 'registered', 'FR'],
    ]);
    expect(result.receiver_address).toBe('SAMPLEVILLE, SAMPLE, 99999');
    expect(JSON.stringify(result)).not.toMatch(/XYZ0000000001/);
  });

  it("leaves out the partner's signer field after a delivery's wording, and GOFO's support line before it", () => {
    const delivered = (wording: string) => parseJcex(changed('delivered', (content) => {
      content.trackDetails[0]!.eventDetailEn = wording;
    }), NUMBER, READ);
    const gofo = delivered('Delivered, Door/Yard. For Delivery Issues & Tracking Support, Contact GOFO at +1 000 000-0000 -track_signperson:OK');
    expect(gofo.events![0]).toMatchObject({ description: 'Delivered, Door/Yard.', stage: 'delivered' });
    expect(gofo.last_status_text).toBe('Delivered, Door/Yard.');
    expect(delivered('Delivered -track_signperson:OK').events![0]).toMatchObject({ description: 'Delivered', stage: 'delivered' });
    for (const mark of ['OK', 'OK.', '.OK']) expect(delivered(`Delivered -track_signperson:${mark}`), mark).not.toHaveProperty('signed_by');
    // The field names who signed.
    expect(delivered('Delivered -track_signperson:Jane Example')).toMatchObject({ signed_by: 'Jane Example', last_status_text: 'Delivered' });
    // A parcel that moved on after a delivery is signed for at its next one.
    const again = parseJcex(changed('delivered', (content) => {
      content.trackDetails.splice(3, 0, { ...content.trackDetails[0]!, eventTime: '2026-04-18 15:07:00', eventTimeUtc: '2026-04-18 20:07:00',
        eventDetailEn: 'Delivered -track_signperson:Jane Example' });
    }), NUMBER, READ);
    expect(again).toMatchObject({ current_stage: 'delivered' });
    expect(again).not.toHaveProperty('signed_by');
    // A wording of the field alone keeps it.
    expect(delivered('-track_signperson:OK').events![0]!.description).toBe('-track_signperson:OK');
  });

  it('tells where the delivering partner left a parcel, and the hours USPS promises on its round', () => {
    const worded = (wording: string, change?: (row: Row) => void) => parseJcex(changed('delivered', (content) => {
      content.trackDetails[0]!.eventDetailEn = wording;
      change?.(content.trackDetails[0]!);
    }), NUMBER, READ);
    for (const [wording, spot] of [
      ['Delivered, In/At Mailbox -> Your item was delivered in or at the mailbox.', 'In/At Mailbox'], ['Delivered, Door/Yard.', 'Door/Yard'],
      ['Delivered. Position: Front door', 'Front door'], ['Delivered - Left in a safe place', 'safe place'],
      ['Delivered, Your parcel has been left at a safe place (ATL)', 'safe place (ATL)'],
    ] as const) expect(worded(wording).delivery_note, wording).toBe(spot);
    expect(viewerText(worded('Delivered. Position: Front door'))).not.toContain('Front door');
    for (const wording of ['Delivered', 'Delivered. Position: Meet customer', 'Delivered, EXAMPLE TOWN', 'Delivered -track_signperson:OK']) expect(worded(wording), wording).not.toHaveProperty('delivery_note');

    const round = (row: Row) => { row.platformEventCode = 'OutForDelivery_Other'; };
    const promised = 'Out for Delivery, Expected Delivery Between 10:15am and 2:15pm';
    expect(worded(promised, round)).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-04-20 10:15–14:15' });
    expect(worded('Out for Delivery', round).expected_delivery).toBeNull();
  });

  it('shows a row in Chinese and in English in English', () => {
    const shown = (wording: string) => parseJcex(changed('delivered', (content) => {
      content.trackDetails[0]!.eventDetailEn = wording;
    }), NUMBER, READ).events![0]!.description;
    expect(shown('货物已清关完成/Import customs clearance complete')).toBe('Import customs clearance complete');
    expect(shown('通关放行，预计到港时间：4-23；Customs clearance, estimated arrival time：4-23')).toBe('Customs clearance, estimated arrival time: 4-23');
    expect(shown('Flight arrived（航班已落地）')).toBe('Flight arrived');
    expect(shown('Card transferring(卡转中)')).toBe('Transfer by truck');
    // A place in brackets is no English half, and a row in Chinese alone stays.
    expect(shown('邮件到达处理中心【Example International Mail Centre】')).toBe('邮件到达处理中心【Example International Mail Centre】');
    expect(shown('站点收到货')).toBe('站点收到货');
  });

  it('counts a delivered code only with wording that reads as a delivery, and other wording by what it reads', () => {
    const handover = parseJcex(changed('handed-over', (content) => {
      content.trackDetails.splice(1, 3);
      content.trackDetails[0]!.eventDetailEn = 'Handed to the last-mile carrier';
    }), HANDED_OVER, Date.parse('2026-11-01T00:00:00Z'));
    expect(handover.events![0]).toMatchObject({ provider_code: 'Delivered_Other', description: 'Handed to the last-mile carrier' });
    expect(handover.current_stage).not.toBe('delivered');
    expect(statusMapAnswer({ carrier: 'jcex', providerCode: 'Delivered_Other', description: 'Handed to the last-mile carrier' }))
      .toEqual({ kind: 'mapped', stage: handover.current_stage });
    expect(statusMapAnswer({ carrier: 'jcex', providerCode: 'Delivered_Other', description: 'Delivered, in mailbox' })).toEqual({ kind: 'mapped', stage: 'delivered' });
    // The delivering partner's depot scan under the same code.
    expect(statusMapAnswer({ carrier: 'jcex', providerCode: 'Delivered_Other',
      description: 'Received and ready for processing, your parcel has arrived at Exampleville depot' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'jcex', providerCode: 'Delivered_Other', description: 'Teleported' })).toEqual({ kind: 'unknown' });
    // The driver has it on board, under the code for movement.
    expect(statusMapAnswer({ carrier: 'jcex', providerCode: 'InTransit_Other', description: 'Onboard for delivery' })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(statusMapAnswer({ carrier: 'jcex', providerCode: 'OutForDelivery_Other', description: 'The shipment is being prepared for delivery in the delivery depot' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // A delivery still to be booked, with the town before it; a round with a town before it stays one.
    expect(statusMapAnswer({ carrier: 'jcex', providerCode: 'OutForDelivery_Other', description: '[EXAMPLE, CA]等待预约派送' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'jcex', providerCode: 'OutForDelivery_Other', description: '[EXAMPLE, CA]派送中' })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    expect(statusMapAnswer({ carrier: 'jcex', providerCode: 'InTransit_Other', description: 'The shipment has been loaded onto the delivery vehicle' })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    // A row with only the label before a row's Chinese names nothing.
    expect(statusMapAnswer({ carrier: 'jcex', providerCode: null, description: '(中文:)' })).toMatchObject({ kind: 'intentional_gap' });
  });

  it("reads China Post's own scans JCEX relays in Chinese without a code, whatever office they name in brackets", () => {
    for (const [description, stage] of [['物流订单已创建', 'registered'], ['中国邮政已收取邮件', 'in_transit'],
      ['离开收寄点【离开收寄机构【示例】】', 'in_transit'], ['邮件到达处理中心【示例国际邮件处理中心】', 'in_transit'],
      ['邮件离开处理中心【示例国际邮件处理中心】', 'in_transit'], ['邮件到达始发地海关【示例海关】，等待清关', 'in_transit'],
      ['出口清关完成【示例海关】', 'in_transit'], ['启运', 'in_transit'], ['抵达', 'in_transit'], ['目的国清关完成【示例】', 'in_transit'],
      ['目的地转运【示例】', 'in_transit'], ['到达收货点', 'in_transit'], ['货物离开操作中心', 'in_transit'], ['邮件到达【示例市国际互换局】', 'in_transit'],
      ['邮件已在【示例营业部】完成分拣，准备发出', 'in_transit'], ['邮件离开【示例营业部】，正在发往【示例国际】', 'in_transit'],
      ['邮件离开【示例市国际互换局】，正在发往下一站', 'in_transit'], ['【示例市国际互换局】已出口直封', 'in_transit'], ['送交出口海关', 'customs'],
      ['出口海关/放行', 'in_transit'], ['送交承运商', 'in_transit']] as const) {
      expect(statusMapAnswer({ carrier: 'jcex', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
  });

  it("reads Česká pošta's rows JCEX relays without a code on the postal line into Czechia: the export on the way, the import's customs as customs", () => {
    for (const [description, stage] of [['Received address and customs clearance details for the consignment.', 'registered'],
      ['The consignment has been handed over for customs clearance in the country of origin.', 'in_transit'],
      ['The customs clearance has been completed.', 'in_transit'], ['The consignment was sent to the destination country.', 'in_transit'],
      ['The consignment was accepted by post office of exchange.', 'in_transit'], ['The consignment is being prepared for customs clearance.', 'customs'],
      ['Communication with the addressee about the consignment being deposited in interim warehouse - asked to prove the value of the goods.', 'customs'],
    ] as const) {
      expect(statusMapAnswer({ carrier: 'jcex', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
    }
  });

  it('keeps a wall clock whose offset its place does not have then', () => {
    const result = parseJcex(changed('delivered', (content) => {
      content.trackDetails[3]!.timeZone = '-06:00';
      content.trackDetails[12]!.timeZone = '-05:00';
      content.trackDetails[13]!.timeZone = '-05:00';
      content.trackDetails[0]!.timeZone = '+05:00';
    }), NUMBER, READ);
    expect(result).toMatchObject({ current_stage: 'delivered', last_update: null, last_update_local: '2026-04-20T10:05:00' });
    expect(result.delivered_at).toBeUndefined();
    expect([0, 3, 9].map((index) => result.events![index]!.local_time)).toEqual(['2026-04-20T10:05:00', '2026-04-18T13:07:00', '2026-04-11T01:09:38']);
  });

  it('reads a place JCEX writes with full-width commas as its town, its state and its postcode', () => {
    const result = parseJcex(changed('delivered', (content) => {
      Object.assign(content.trackDetails[3]!, { location: 'HARRISBURG\uFF0CPA\uFF0C17101', timeZone: '-04:00', countryCode: 'US' });
    }), NUMBER, READ);
    expect(result.events![3]).toMatchObject({ location: 'HARRISBURG, PA, 17101', time: '2026-04-18T13:07:00-04:00' });
  });

  it.each(['深圳集散中心 已收货 , Sample Town,cn', '深圳集散中心 已收货, Another Hub, CN', '已落地'])('reads the uncoded JCEX transit scan %s', (wording) => {
    const result = parseJcex(changed('delivered', (content) => {
      Object.assign(content.trackDetails[0]!, { eventDetailEn: '', eventDetailCn: wording, platformEventCode: '' });
    }), NUMBER, READ);
    expect(result.events!.find(({ description }) => description === wording)).toMatchObject({
      stage: 'in_transit', stage_source: 'carrier_map',
    });
    expect(statusMapAnswer({ carrier: 'jcex', description: wording })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it.each([
    ['InTransit_CustomsProcessing', 'Accepted at USPS Facility', 'in_transit'],
    ['InTransit_CustomsProcessing', 'Package cleared destination customs', 'in_transit'],
    ['InTransit_CustomsProcessing', 'Under Clearance', 'customs'],
    ['AvailableForPickup_Other', 'Arrived at Post Office', 'in_transit'],
    ['AvailableForPickup_Other', 'Awaiting collection at Sample Post Office', 'ready_for_pickup'],
  ])('reads %s worded "%s" as %s', (code, wording, stage) => {
    const result = parseJcex(changed('delivered', (content) => {
      Object.assign(content.trackDetails[3]!, { eventDetailEn: wording, eventDetailCn: '', platformEventCode: code });
    }), NUMBER, READ);
    expect(result.events!.find(({ description }) => description === wording)).toMatchObject({ stage, stage_source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'jcex', providerCode: code, description: wording })).toEqual({ kind: 'mapped', stage });
  });

  it("dates the delivering partner's label by the offset JCEX writes after its state, and its own row on that state's clock", () => {
    const withLabel = (source: Row, copy: Row) => changed('delivered', (content) => {
      const row = (fields: Row) => ({ countryCode: 'US', platformEventCode: 'InfoReceived', eventDetailCn: null, ...fields });
      content.trackDetails.push(row({ eventDetailEn: 'Synthetic order created.', ...source }), row({ eventDetailEn: 'Synthetic order created.;WC;', ...copy }));
    });
    const labels = (events: CarrierEvent[]) => events.filter((event) => event.description!.startsWith('Synthetic order created.'))
      .map((event) => [event.time ?? null, event.local_time ?? null, event.time_zone_basis ?? null, event.location]);
    // JCEX lists the partner's label with its state and country, then again to the minute as
    // "TOWN;ST;POSTCODE;OFFSET": Illinois keeps -05:00 in April, hours after the receipt in China.
    const parsed = parseJcex(withLabel({ eventTime: '2026-04-10 15:30:47', timeZone: '+08:00', location: 'IL,US' },
      { eventTime: '2026-04-10 15:30:00', timeZone: '+08:00', location: ';IL;;-05:00' }), NUMBER, READ);
    // One scan: the row to the second stays, on the offset the copy writes and without the mark after its words.
    expect(labels(parsed.events!)).toEqual([['2026-04-10T15:30:47-05:00', null, null, 'IL, US']]);
    const receipt = parsed.events!.findIndex((event) => event.description === 'Arrive at the delivery point');
    expect(parsed.events!.findIndex((event) => event.description === 'Synthetic order created.')).toBeLessThan(receipt);
    expect(labels(dateLocalClocks('jcex', parsed, READ).events!)).toEqual([['2026-04-10T15:30:47-05:00', null, null, 'IL, US']]);
    // A state named before its country settles the label's offset too.
    expect(labels(parseJcex(withLabel({ eventTime: '2026-04-10 15:30:47', timeZone: '-05:00', location: 'IL,US' },
      { eventTime: '2026-04-10 15:30:00', timeZone: '-05:00', location: 'Example Town;IL;00000;-05:00' }), NUMBER, READ).events!)).toEqual([
      ['2026-04-10T15:30:47-05:00', null, null, 'IL, US'],
      ['2026-04-10T15:30:00-05:00', null, null, 'Example Town, IL, 00000, US'],
    ]);
    // An offset the state does not keep then, or a region no state is, dates nothing.
    for (const [location, local, place] of [[';IL;;-06:00', '2026-04-10T15:30:47', 'IL, US'], [';IL;;+08:00', '2026-04-10T15:30:47', 'IL, US'],
      [';ZZ;;-05:00', '2026-04-10T15:30:00', 'ZZ, US']]) {
      expect(labels(parseJcex(withLabel({ eventTime: '2026-04-10 15:30:47', timeZone: '+08:00', location: 'IL,US' },
        { eventTime: '2026-04-10 15:30:00', timeZone: '+08:00', location: location! }), NUMBER, READ).events!).at(-1), location)
        .toEqual([null, local, null, place]);
    }
    // Listed again on Beijing's clock, the scan is still one, by its instant.
    const instants = parseJcex(withLabel({ eventTime: '2026-04-11 04:30:00', timeZone: '+08:00', location: 'IL,US', platformEventCode: 'InTransit_Other' },
      { eventTime: '2026-04-10 15:30:00', timeZone: '-05:00', location: ';IL;;-05:00', platformEventCode: 'InTransit_Other' }), NUMBER, READ);
    expect(labels(instants.events!)).toHaveLength(1);
    // In a state of two clocks, an offset either keeps dates the scan: East Tennessee's Eastern time, northwest Indiana's
    // Central, as well as each state's main clock. Mountain time is neither's.
    for (const [location, time] of [[';TN;;-04:00', '2026-04-10T15:30:47-04:00'], ['Example Town;TN;;-04:00', '2026-04-10T15:30:00-04:00'],
      [';TN;;-05:00', '2026-04-10T15:30:47-05:00'], [';IN;;-05:00', '2026-04-10T15:30:47-05:00'], [';IN;;-04:00', '2026-04-10T15:30:47-04:00'],
      [';TN;;-06:00', null]]) {
      const state = location!.split(';')[1];
      const copy = parseJcex(withLabel({ eventTime: '2026-04-10 15:30:47', timeZone: '+08:00', location: `${state},US` },
        { eventTime: '2026-04-10 15:30:00', timeZone: '+08:00', location: location! }), NUMBER, READ).events!
        .filter((event) => event.description === 'Synthetic order created.').at(-1);
      expect(copy?.time ?? null, location!).toBe(time);
    }
  });

  it('drops the copies JCEX dates on Beijing\'s clock and keeps the offsets of the scans it relays', () => {
    const departed = 'Package has departed from a particular location in carrier network.';
    const label = 'Package has been created and is ready for pickup at the shippers location. This is a pre-transit status event code.';
    const result = parseJcex(fixture('relayed'), RELAYED, Date.parse('2026-10-01T00:00:00Z'));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-09-22T09:15:20Z',
      delivered_at: '2026-09-22T09:15:20Z', destination_country: 'IT' });
    expect(result.events!.map((event) => [event.time ?? event.local_time, event.description, event.location ?? null])).toEqual([
      // The partner's scans keep UTC, wherever their place and country.
      ['2026-09-22T09:15:20Z', 'Delivered', 'SAMPLECITY, IT, 00000'],
      ['2026-09-22T06:40:10Z', 'Package is out for delivery.', 'IT, Sampleville, Lazio, 00000'],
      // JCEX's copies go: under China's offset at the same instant, under Italy's six hours late.
      ['2026-09-22T00:30:05Z', 'Consignment Received At Transit Point', 'IT, Sampleville, Lazio, 00000'],
      ['2026-09-20T19:12:44Z', departed, 'IT, Exampletown, Lombardy, 00000'],
      // Yanwen's scans in the destination keep its offset, and its words rather than JCEX's.
      ['2026-09-20T15:40:31+01:00', 'Batch delivery to carrier', null],
      ['2026-09-18T12:05:00+01:00', 'Port of destination - Arrival', null],
      // A scan JCEX words again on Beijing's clock under the bare country code keeps the source's words.
      ['2026-09-17T23:30:00+08:00', 'Port of departure - Departure', 'CN'],
      // The partner prints its label seconds after JCEX takes the order in.
      ['2026-09-16T14:10:02Z', label, null],
      ['2026-09-16T22:09:56+08:00', 'Processing information input', null],
    ]);
    expect(JSON.stringify(result)).not.toMatch(/XYZ0000000003/);
    // The partner's receipt on the way is no acceptance: JCEX took the parcel in long before.
    expect(result.events!.find((event) => event.description === 'Consignment Received At Transit Point')?.stage).toBe('in_transit');
  });

  it('drops JCEX\'s rewording of a scan on Beijing\'s clock under any code, and keeps its own row at another time', () => {
    const result = parseJcex(changed('relayed', (content) => {
      const departure = content.trackDetails.find((row) => row.eventDetailEn === 'Port of departure - Departure')!;
      const row = (eventTime: string, platformEventCode: string, eventDetailEn: string, location: string) => ({
        ...departure, eventTime, platformEventCode, eventDetailEn, eventDetailCn: eventDetailEn, location });
      content.trackDetails.push(
        row('2026-09-17 10:00:00', 'InTransit_Other', 'Synthetic pickup scan', 'SH,SH,CN'),
        row('2026-09-17 10:00:00', 'InTransit_PickedUp', 'Synthetic reworded scan', 'CN'),
        row('2026-09-17 12:00:00', 'InTransit_Other', 'Synthetic own scan', 'CN'));
    }), RELAYED, Date.parse('2026-10-01T00:00:00Z'));
    const descriptions = result.events!.map((event) => event.description);
    expect(descriptions).toEqual(expect.arrayContaining(['Synthetic pickup scan', 'Synthetic own scan']));
    expect(descriptions).not.toContain('Synthetic reworded scan');
  });

  it('shows a row at the town its words begin with, else at China, not at JCEX\'s own office, and none for a place that names none', () => {
    const shown = (words: string, location: string) => parseJcex(changed('relayed', (content) => {
      const departure = content.trackDetails.find((row) => row.eventDetailEn === 'Port of departure - Departure')!;
      content.trackDetails.push({ ...departure, eventDetailEn: words, eventDetailCn: words, location });
    }), RELAYED, Date.parse('2026-10-01T00:00:00Z')).events!.find((event) => event.description === words)?.location;
    expect(shown('深圳市 , 邮件离开【示例营业部】,正在发往【示例中心】', 'SH, CN')).toBe('深圳市');
    expect(shown('深圳市, 邮件离开处理中心【深圳市】', 'SHEN ZHEN')).toBe('SHEN ZHEN');
    expect(shown('深圳市 , 邮件离开【示例营业部】,正在发往【示例中心】', '')).toBe('深圳市');
    expect(shown('Example step', 'SH, CN')).toBe('CN');
    for (const none of ['Departure station', 'Port of destination']) expect(shown('Example step', none)).toBeUndefined();
  });

  it('reads a receipt at a transit point as the acceptance when no scan moved the parcel before it', () => {
    const result = parseJcex(changed('relayed', (content) => {
      const departure = content.trackDetails.find((row) => row.eventDetailEn === 'Port of departure - Departure')!;
      content.trackDetails.push({ ...departure, eventTime: '2026-09-17 08:00:00', platformEventCode: 'InTransit_PickedUp',
        eventDetailEn: 'Consignment Received At Transit Point', eventDetailCn: 'Consignment Received At Transit Point', location: 'DONGGUAN' });
      content.trackDetails.push({ ...departure, eventTime: '2026-09-17 09:00:00', platformEventCode: 'InTransit_PickedUp',
        eventDetailEn: 'Carrier received the shipment', eventDetailCn: 'Carrier received the shipment', location: 'SHEN ZHEN' });
    }), RELAYED, Date.parse('2026-10-01T00:00:00Z'));
    const receipts = result.events!.filter((event) => event.description === 'Consignment Received At Transit Point');
    expect(receipts.map((event) => [event.location, event.stage])).toEqual([[expect.not.stringMatching(/DONGGUAN/), 'in_transit'], ['DONGGUAN', 'accepted']]);
    // A receipt after the acceptance, while the flight is being arranged, is on the way.
    expect(result.events!.find((event) => event.description === 'Carrier received the shipment')?.stage).toBe('in_transit');
  });

  it('reads a receipt under the pickup code a day after the warehouse sent the parcel out as transit', () => {
    const result = parseJcex(changed('relayed', (content) => {
      const departure = content.trackDetails.find((row) => row.eventDetailEn === 'Port of departure - Departure')!;
      const row = (eventTime: string, platformEventCode: string, eventDetailEn: string) => ({
        ...departure, eventTime, platformEventCode, eventDetailEn, eventDetailCn: eventDetailEn, location: 'shenzhen' });
      content.trackDetails.push(
        row('2026-09-16 07:58:34', 'InTransit_PickedUp', 'Has entered the warehouse'),
        row('2026-09-16 07:58:34', 'InTransit_Other', 'Out warehouse'),
        row('2026-09-17 11:21:09', 'InTransit_PickedUp', 'Arrive at the processing center'));
    }), RELAYED, Date.parse('2026-10-01T00:00:00Z'));
    const stage = (description: string) => result.events!.find((event) => event.description === description)?.stage;
    expect([stage('Has entered the warehouse'), stage('Out warehouse'), stage('Arrive at the processing center')])
      .toEqual(['accepted', 'in_transit', 'in_transit']);
  });

  it("keeps the delivering partner's scan in its fuller words when JCEX lists it twice at one clock and place", () => {
    const result = parseJcex(changed('relayed', (content) => {
      const delivered = content.trackDetails.find((row) => row.eventDetailEn === 'Delivered')!;
      const row = (platformEventCode: string, eventDetailEn: string, location = 'EXAMPLE TOWN,WA,US,00000') => ({
        ...delivered, timeZone: '-07:00', eventTime: '2026-09-21 05:56:42', countryCode: 'US', platformEventCode, eventDetailEn, eventDetailCn: eventDetailEn, location });
      content.trackDetails.push(
        row('AvailableForPickup_Other', 'Arrived at Post Office'),
        row('InTransit_Other', 'Arrived at Post Office -> Your item arrived at the Post Office at 5:56 am on September 21, 2026 in EXAMPLE TOWN, WA 00000.'),
        row('InTransit_Other', 'Arrived at Facility', 'OTHER TOWN,WA,US,00000'));
    }), RELAYED, Date.parse('2026-10-01T00:00:00Z'));
    const descriptions = result.events!.map((event) => event.description);
    expect(descriptions).not.toContain('Arrived at Post Office');
    expect(result.events!.find((event) => event.description!.startsWith('Arrived at Post Office -> '))).toMatchObject({ stage: 'in_transit' });
    // Another place's scan at the same clock is a scan of its own.
    expect(descriptions).toContain('Arrived at Facility');
  });

  it("reads USPS's label by the map, with or without the sentence that explains it", () => {
    const label = 'In Transit, Arriving On Time';
    const copied = `${label} -> Your package is moving within the network and is on track to be delivered by the expected delivery date. As of September 21, 2026 at 5:56 am, it is currently in transit to the next facility.`;
    const result = parseJcex(changed('relayed', (content) => {
      const delivered = content.trackDetails.find((row) => row.eventDetailEn === 'Delivered')!;
      content.trackDetails.push({ ...delivered, timeZone: '-05:00', eventTime: '2026-09-21 05:56:42', countryCode: 'US', platformEventCode: '', eventDetailEn: copied, eventDetailCn: copied, location: 'US' });
    }), RELAYED, Date.parse('2026-10-01T00:00:00Z'));
    expect(result.events!.find((event) => event.description === copied)).toMatchObject({ stage: 'in_transit', stage_source: 'carrier_map' });
    expect(statusMapAnswer({ carrier: 'jcex', providerCode: '', description: label })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it("keeps the delivering partner's scan to the second when JCEX lists it again to the minute", () => {
    const facility = (zip: string) => `Arrived at Facility -> Your item arrived at our facility in EXAMPLE IL DISTRIBUTION CENTER${zip} on September 21, 2026 at 5:56 am. The item is currently in transit to the destination.`;
    const label = 'Shipping Label Created -> A shipping label has been prepared for your item. A delivery date will be provided when USPS receives the package.';
    const result = parseJcex(changed('relayed', (content) => {
      const delivered = content.trackDetails.find((row) => row.eventDetailEn === 'Delivered')!;
      const row = (eventTime: string, eventDetailEn: string, location: string) => ({
        ...delivered, timeZone: '-05:00', eventTime, countryCode: 'US', platformEventCode: 'InTransit_Other', eventDetailEn, eventDetailCn: eventDetailEn, location });
      content.trackDetails.push(
        row('2026-09-21 05:56:22', facility(' 00000'), 'EXAMPLE IL DISTRIBUTION CENTER, US'), row('2026-09-21 05:56:00', facility(''), 'EXAMPLE IL DISTRIBUTION CENTER'),
        row('2026-09-20 08:10:00', label, 'EXAMPLE TOWN, IL'), row('2026-09-20 08:10:00', `USPS Awaiting Item, ${label}`, 'EXAMPLE TOWN, IL'),
        row('2026-09-21 04:10:00', 'Departed Facility', 'EXAMPLE TOWN, IL'), row('2026-09-21 04:10:30', 'Departed Facility', 'OTHER TOWN, IL'));
    }), RELAYED, Date.parse('2026-10-01T00:00:00Z'));
    const listed = result.events!.filter((event) => /IL\b/.test(event.location ?? '')).map((event) => `${event.description!.split(' ->')[0]} ${event.time?.slice(0, 19)}`);
    expect(listed).toEqual(['Arrived at Facility 2026-09-21T05:56:22', 'Departed Facility 2026-09-21T04:10:30', 'Departed Facility 2026-09-21T04:10:00',
      'Shipping Label Created 2026-09-20T08:10:00']);
  });

  it('gives a sub-status written in place of the words as words', () => {
    const result = parseJcex(changed('relayed', (content) => {
      const delivered = content.trackDetails.find((row) => row.eventDetailEn === 'Delivered')!;
      content.trackDetails.push({ ...delivered, eventTime: '2026-09-17 20:18:00', timeZone: '-07:00', countryCode: 'US', location: 'US',
        platformEventCode: 'InTransit_CustomsProcessing', eventDetailEn: 'InTransit_CustomsProcessing', eventDetailCn: null });
    }), RELAYED, Date.parse('2026-10-01T00:00:00Z'));
    expect(result.events!.find((event) => event.stage === 'customs' && event.description === 'Customs Processing')).toBeDefined();
    const scan = (description: string) => ({ stage: 'customs', description, location: 'US', providerCode: 'InTransit_CustomsProcessing' });
    expect(sameInstantIdentityPolicy('jcex', { supportsScanMatching: true })!.matches!(scan('Customs Processing'), scan('InTransit_CustomsProcessing'))).toBe(true);
  });

  it("orders a row filed under the United States alone on the clock the reply's US places keep, not on China's", () => {
    const reply = (extra: unknown[] = []) => parseJcex(changed('delivered', (content) => {
      const template = content.trackDetails[0]!;
      const row = (eventTime: string, timeZone: string, platformEventCode: string, eventDetailEn: string, countryCode: string, location: string) => ({
        ...template, eventTime, timeZone, platformEventCode, eventDetailEn, eventDetailCn: eventDetailEn, countryCode, location });
      content.trackDetails = [
        ...extra.map((fields) => row(...(fields as Parameters<typeof row>))),
        row('2026-04-14 11:30:26', '-05:00', 'InTransit_CustomsProcessing', 'In clearance process', 'US', ''),
        // A landing in California under the offset JCEX gives every US row: the wall clock is California's.
        row('2026-04-14 09:43:26', '-05:00', 'InTransit_Arrival', 'Arrive at destination airport', 'US', 'EXAMPLE TOWN,CA,US'),
        row('2026-04-13 16:42:06', '+08:00', 'InTransit_Departure', 'Depart from origin airport', 'CN', 'EXAMPLE,CN'),
      ];
    }), NUMBER, READ);
    const parsed = reply();
    expect(parsed.events!.map((event) => event.description)).toEqual(['In clearance process', 'Arrive at destination airport', 'Depart from origin airport']);
    // The clearance then takes California's clock from the landing before it, two hours after it, not Beijing's from the departure.
    expect(dateLocalClocks('jcex', parsed, READ).events![0]).toMatchObject({ time: '2026-04-14T11:30:26-07:00', time_zone: 'America/Los_Angeles' });
    // With places on two clocks, the row is on the clock of the one before it, as it is dated.
    expect(reply([['2026-04-15 08:00:00', '-05:00', 'InTransit_Other', 'Arrive at sorting center', 'US', 'EXAMPLE TOWN,NY,US']]).events!.map((event) => event.description))
      .toEqual(['Arrive at sorting center', 'In clearance process', 'Arrive at destination airport', 'Depart from origin airport']);
  });

  it("reads a US partner's scan JCEX files under its state's code as a country, or under China, in the US", () => {
    const parsed = (destination: string) => parseJcex(changed('delivered', (content) => {
      const template = content.trackDetails[0]!;
      const row = (eventTime: string, timeZone: string, eventDetailEn: string, countryCode: string, location: string) => ({
        ...template, eventTime, timeZone, platformEventCode: 'InTransit_Other', eventDetailEn, eventDetailCn: eventDetailEn, countryCode, location });
      content.recipientCountryCode = destination;
      content.trackDetails = [
        // California's code read as Canada's, the place written state first, with China's offset: Beijing's clock, as
        // JCEX's other US rows under that offset, and as JCEX states its instant.
        row('2026-04-16 10:21:35', '+08:00', 'The courier has received this parcel', 'CA', 'CA,EXAMPLE TOWN,90000'),
        // Indiana's code read as India's, with India's offset.
        row('2026-04-15 20:10:00', '+05:30', 'Departed facility', 'IN', 'EXAMPLE TOWN,IN'),
        row('2026-04-15 18:30:00', '-05:00', 'Arrived at facility', 'US', 'EXAMPLE PARK,IL'),
        // A place JCEX files under the US in another row, filed under China with China's offset.
        row('2026-04-15 07:00:00', '+08:00', 'Processed at facility', 'CN', 'EXAMPLE PARK,IL'),
      ];
    }), NUMBER, READ);
    const us = parsed('US');
    expect(us.events!.map((event) => [event.description, event.time ?? event.local_time])).toEqual([
      ['The courier has received this parcel', '2026-04-16T10:21:35+08:00'],
      ['Departed facility', '2026-04-15T20:10:00'],
      ['Arrived at facility', '2026-04-15T18:30:00-05:00'],
      ['Processed at facility', '2026-04-15T07:00:00'],
    ]);
    expect(dateLocalClocks('jcex', us, READ).events!.map((event) => event.time_zone)).toEqual([undefined, 'America/New_York', undefined, 'America/Chicago']);
    // On a parcel to another country, the rows keep the countries JCEX gives them.
    expect(parsed('FR').events!.map((event) => event.time)).toEqual([undefined, '2026-04-15T18:30:00-05:00', '2026-04-15T20:10:00+05:30', '2026-04-15T07:00:00+08:00']);
  });

  it("orders and dates a US partner's row JCEX places at its state's code alone in that state", () => {
    const parsed = parseJcex(changed('delivered', (content) => {
      const template = content.trackDetails[0]!;
      // Under an offset Denver does not keep in April, and not China's, which would date the rows on Beijing's clock.
      const row = (eventTime: string, eventDetailEn: string, location: string) => ({
        ...template, eventTime, timeZone: '-05:00', platformEventCode: 'InTransit_Other', eventDetailEn, eventDetailCn: eventDetailEn, countryCode: 'US', location });
      content.recipientCountryCode = 'US';
      content.trackDetails = [
        // Colorado's code, which is also Colombia's, twenty minutes after Denver's departure on Denver's clock, before it on Bogota's.
        row('2026-04-14 16:30:00', 'In Transit to Next Facility', 'CO'),
        row('2026-04-14 16:09:00', 'Departed from Facility', 'DENVER,CO,80000'),
        row('2026-04-14 13:18:00', 'Processing at Facility', 'DENVER,CO,80000'),
      ];
    }), NUMBER, READ);
    expect(parsed.events!.map((event) => event.description)).toEqual(['In Transit to Next Facility', 'Departed from Facility', 'Processing at Facility']);
    expect(dateLocalClocks('jcex', parsed, READ).events!.map((event) => [event.time, event.time_zone])).toEqual([
      ['2026-04-14T16:30:00-06:00', 'America/Denver'],
      ['2026-04-14T16:09:00-06:00', 'America/Denver'],
      ['2026-04-14T13:18:00-06:00', 'America/Denver'],
    ]);
  });

  it("reads a US partner's rows on the one offset JCEX lists them under when their places' clocks would run them backwards", () => {
    const parsed = (originTransit: string) => parseJcex(changed('delivered', (content) => {
      const template = content.trackDetails[0]!;
      const row = (eventTime: string, platformEventCode: string, eventDetailEn: string, location: string) => ({
        ...template, eventTime, timeZone: '-05:00', platformEventCode, eventDetailEn, eventDetailCn: eventDetailEn, countryCode: 'US', location });
      content.recipientCountryCode = 'US';
      content.trackDetails = [
        row('2026-12-15 10:40:12', 'InTransit_Other', 'The courier has received this parcel', 'NJ,EXAMPLE TOWN,00000-0000'),
        row('2026-12-15 08:12:30', 'InTransit_Arrival', 'Arriving at the destination city, about to deliver', 'EXAMPLE TOWN'),
        row('2026-12-15 06:20:05', 'InTransit_Other', 'Leaving transportation partner department', 'NJ'),
        row('2026-12-15 04:45:50', 'InTransit_Other', 'Arrived Regional Destination Facility', 'NJ'),
        row(originTransit, 'InTransit_Other', 'In Transit to Next Facility', 'NV'),
        row('2026-12-14 23:10:40', 'InTransit_Other', 'Arrived Regional Origin Facility', 'NV'),
        row('2026-12-14 21:05:33', 'InTransit_Other', 'Departed from Facility', 'NV,OTHER TOWN,00000'),
        row('2026-12-14 18:15:02', 'InTransit_Other', 'Processing at Facility', 'NV,OTHER TOWN,00000'),
      ];
    }), NUMBER, Date.parse('2026-12-20T00:00:00Z'));
    // At 02:30 on Nevada's clock the origin's transit would follow the arrival in New Jersey listed above it: every row is on -05:00.
    const one = parsed('2026-12-15 02:30:15');
    expect(one.events!.map((event) => [event.description!.slice(0, 24), event.time ?? event.local_time])).toEqual([
      ['The courier has received', '2026-12-15T10:40:12-05:00'],
      ['Arriving at the destinat', '2026-12-15T08:12:30-05:00'],
      ['Leaving transportation p', '2026-12-15T06:20:05-05:00'],
      ['Arrived Regional Destina', '2026-12-15T04:45:50-05:00'],
      ['In Transit to Next Facil', '2026-12-15T02:30:15-05:00'],
      ['Arrived Regional Origin ', '2026-12-14T23:10:40-05:00'],
      ['Departed from Facility', '2026-12-14T21:05:33-05:00'],
      ['Processing at Facility', '2026-12-14T18:15:02-05:00'],
    ]);
    // When Nevada's clock keeps the order the reply lists, its rows keep their wall clocks.
    const own = parsed('2026-12-15 00:30:15');
    expect(own.events!.filter((event) => event.location === 'NV, US').map((event) => [event.time, event.local_time]))
      .toEqual([[undefined, '2026-12-15T00:30:15'], [undefined, '2026-12-14T23:10:40']]);
    expect(own.events!.find((event) => event.location === 'NJ, US')).toMatchObject({ time: '2026-12-15T06:20:05-05:00' });
  });

  it("reads the rows of a US partner that writes its places state first on Beijing's clock under China's offset, whenever the reply is read", () => {
    const reply = changed('delivered', (content) => {
      const template = content.trackDetails[0]!;
      const row = (eventTime: string, timeZone: string, platformEventCode: string, eventDetailEn: string, location: string) => ({
        ...template, eventTime, timeZone, platformEventCode, eventDetailEn, eventDetailCn: eventDetailEn, countryCode: 'US', location });
      content.recipientCountryCode = 'US';
      content.trackDetails = [
        row('2026-12-16 04:12:31', '+08:00', 'Delivered_Other', 'Delivered', 'NC,EXAMPLE TOWN,00000-0000'),
        row('2026-12-15 22:05:17', '+08:00', 'InTransit_Other', 'The courier has received this parcel', 'NC,EXAMPLE TOWN,00000-0000'),
        row('2026-12-15 13:48:09', '+08:00', 'InTransit_Arrival', 'Arriving at the destination city, about to deliver', 'EXAMPLE TOWN'),
        row('2026-12-15 07:26:44', '+08:00', 'InTransit_Other', 'Leaving transportation partner department', 'NC'),
        // A row under a US offset its place keeps stays on that offset.
        row('2026-12-14 08:55:26', '-05:00', 'InTransit_Other', 'Departed from Facility', 'NY,OTHER TOWN,00000'),
        row('2026-12-14 19:03:52', '+08:00', 'InTransit_Other', 'Processing at Facility', 'NY,OTHER TOWN,00000'),
        // JCEX's own steps, filed under the country alone, are on that country's clock.
        row('2026-12-13 11:20:05', '+08:00', 'InTransit_CustomsReleased', 'Import released', 'US'),
        row('2026-12-13 09:41:37', '+08:00', 'InTransit_CustomsProcessing', 'Under Clearance', 'US'),
        row('2026-12-13 07:15:22', '+08:00', 'InTransit_Arrival', 'Flight arrived', 'US'),
        // The partner's label comes on its state's clock with China's offset.
        row('2026-12-11 10:02:48', '+08:00', 'InfoReceived', 'Shipping Label Created', 'NJ,EXAMPLE CITY,00000'),
      ];
    });
    const shown = (readAt: number) => {
      const parsed = parseJcex(reply, NUMBER, readAt);
      expect(parsed).toMatchObject({ current_stage: 'delivered', delivered_at: '2026-12-16T04:12:31+08:00' });
      return parsed.events!.map((event) => [event.description!.slice(0, 24), event.time ?? event.local_time]);
    };
    const expected = [
      ['Delivered', '2026-12-16T04:12:31+08:00'],
      ['The courier has received', '2026-12-15T22:05:17+08:00'],
      ['Arriving at the destinat', '2026-12-15T13:48:09+08:00'],
      ['Leaving transportation p', '2026-12-15T07:26:44+08:00'],
      ['Departed from Facility', '2026-12-14T08:55:26-05:00'],
      ['Processing at Facility', '2026-12-14T19:03:52+08:00'],
      ['Import released', '2026-12-13T11:20:05'],
      ['Under Clearance', '2026-12-13T09:41:37'],
      ['Flight arrived', '2026-12-13T07:15:22'],
      ['Shipping Label Created', '2026-12-11T10:02:48'],
    ];
    // Read minutes after the delivery, when Eastern time would date it thirteen hours ahead, and days later alike.
    expect(shown(Date.parse('2026-12-15T20:30:00Z'))).toEqual(expected);
    expect(shown(Date.parse('2026-12-20T00:00:00Z'))).toEqual(expected);
    // Their instants carry the offset JCEX states, with no zone deduced for them; JCEX's steps are dated in the US, the label in its state.
    const later = Date.parse('2026-12-20T00:00:00Z');
    const dated = dateLocalClocks('jcex', parseJcex(reply, NUMBER, later), later).events!;
    expect(dated.find((event) => event.description === 'Leaving transportation partner department')).toEqual({
      time: '2026-12-15T07:26:44+08:00', description: 'Leaving transportation partner department', location: 'NC, US', provider_code: 'InTransit_Other',
      stage: 'in_transit', stage_source: 'carrier_map',
    });
    expect(dated.find((event) => event.description === 'Flight arrived')).toMatchObject({ time: '2026-12-13T07:15:22-05:00', local_time: '2026-12-13T07:15:22' });
    expect(dated.at(-1)).toMatchObject({ time: '2026-12-11T10:02:48-05:00', time_zone: 'America/New_York', time_zone_basis: 'place' });
  });

  it("keeps the wall clock of the other rows JCEX files in the US under China's offset, which is their place's own", () => {
    const facility = 'Arrived at Facility -> Your item arrived at our facility in CHICAGO IL LOGISTICS CENTER on December 9, 2026 at 2:14 am. The item is currently in transit to the destination.';
    const rows = [
      // A partner's scan at the state and the country alone.
      ['2026-12-11 08:15:00', 'InTransit_Other', 'Parcel received by Transit Facility.', 'ID,US'],
      ['2026-12-10 21:30:00', 'InTransit_Other', 'In Transit to Next Facility', 'US'],
      ['2026-12-10 06:20:00', 'InTransit_Other', 'Departed Facility', 'SALT LAKE CITY UT DISTRIBUTION CENTER, US'],
      ['2026-12-09 15:45:00', 'InTransit_Other', 'In Transit to Next Facility', 'US'],
      // USPS's sentence states the row's own digits, at its facility.
      ['2026-12-09 02:14:00', 'InTransit_Other', facility, 'CHICAGO IL LOGISTICS CENTER, US'],
      ['2026-12-08 13:05:00', 'InTransit_CustomsReleased', 'Import released', 'New York, US'],
      ['2026-12-08 04:40:00', 'InTransit_Arrival', 'Flight arrived', 'New York, US'],
    ] as const;
    const reply = changed('delivered', (content) => {
      const template = content.trackDetails[0]!;
      const row = (eventTime: string, platformEventCode: string, eventDetailEn: string, countryCode: string, location: string) => ({
        ...template, eventTime, timeZone: '+08:00', platformEventCode, eventDetailEn, eventDetailCn: eventDetailEn, countryCode, location });
      content.recipientCountryCode = 'US';
      content.trackDetails = [
        ...rows.map(([time, code, words, location]) => row(time, code, words, 'US', location)),
        // China's own departure is on that offset.
        row('2026-12-07 23:10:00', 'InTransit_Departure', 'Flight Departed', 'CN', 'SZ,CN'),
      ];
    });
    const read = (readAt: number) => dateLocalClocks('jcex', parseJcex(reply, NUMBER, readAt), readAt);
    const dated = read(Date.parse('2026-12-20T00:00:00Z'));
    expect(dated.events!.map((event) => [event.description!.split(' ->')[0], event.time])).toEqual([
      ['Parcel received by Transit Facility.', '2026-12-11T08:15:00-07:00'],
      ['In Transit to Next Facility', '2026-12-10T21:30:00-07:00'],
      ['Departed Facility', '2026-12-10T06:20:00-07:00'],
      // Between two towns, on the clock of the one before.
      ['In Transit to Next Facility', '2026-12-09T15:45:00-06:00'],
      ['Arrived at Facility', '2026-12-09T02:14:00-06:00'],
      ['Import released', '2026-12-08T13:05:00-05:00'],
      ['Flight arrived', '2026-12-08T04:40:00-05:00'],
      ['Flight Departed', '2026-12-07T23:10:00+08:00'],
    ]);
    expect(dated.last_update).toBe('2026-12-11T08:15:00-07:00');
    // Read minutes after the last scan, the rows are the same.
    expect(read(Date.parse('2026-12-11T15:30:00Z'))).toEqual(dated);
  });

  it("reads two lines' landing and release in the US on Beijing's clock, with the customs steps beside them at the same place", () => {
    const times = (location: string, first: string, last: string) => parseJcex(changed('delivered', (content) => {
      const template = content.trackDetails[0]!;
      const row = (eventTime: string, platformEventCode: string, eventDetailEn: string, place: string) => ({
        ...template, eventTime, timeZone: '+08:00', platformEventCode, eventDetailEn, eventDetailCn: eventDetailEn, countryCode: 'US', location: place });
      content.recipientCountryCode = 'US';
      content.trackDetails = [
        row('2026-12-12 09:30:00', 'InTransit_Other', 'Shipment in transit', location),
        row('2026-12-10 23:25:00', 'InTransit_CustomsReleased', last, location),
        row('2026-12-10 13:50:00', 'InTransit_CustomsProcessing', 'Under Clearance', location),
        row('2026-12-10 11:20:00', 'InTransit_Arrival', first, location),
      ];
    }), NUMBER, Date.parse('2026-12-20T00:00:00Z')).events!.map((event) => event.time ?? event.local_time);
    const beijing = ['2026-12-12T09:30:00', '2026-12-10T23:25:00+08:00', '2026-12-10T13:50:00+08:00', '2026-12-10T11:20:00+08:00'];
    expect(times('Los Angeles, US', 'Flight arrival', 'Customs clearance has been completed')).toEqual(beijing);
    expect(times('EXAMPLE SPRINGS,CA,US', 'Shipment arrived at airport', 'Custom clearance completed')).toEqual(beijing);
    expect(times('US', 'Flight arrival', 'Customs clearance has been completed')).toEqual(beijing);
    // Other lines' wordings of the same steps are on the town's clock.
    expect(times('Los Angeles, US', 'Flight arrived', 'Import released')).toEqual(beijing.map((time) => time.replace('+08:00', '')));
  });

  it('keeps one order notice JCEX lists twice at one second in two wordings', () => {
    const parsed = parseJcex(changed('delivered', (content) => {
      const notice = content.trackDetails.at(-1)!;
      content.trackDetails.push({ ...notice, eventDetailEn: 'The order information has been sent', eventDetailCn: null });
      // A notice at another second is another notice.
      content.trackDetails.push({ ...notice, eventTime: '2026-04-08 12:01:26', eventDetailEn: 'The order information has been sent', eventDetailCn: null });
    }), NUMBER, READ);
    expect(parsed.events!.filter((event) => event.provider_code === 'InfoReceived').map((event) => [event.time, event.description])).toEqual([
      ['2026-04-08T12:01:26+08:00', 'The order information has been sent'],
      ['2026-04-08T12:01:25+08:00', 'Shipment order info received'],
    ]);
  });

  it('keeps a scan JCEX lists at a town and again at the country alone once, at the town', () => {
    const parsed = parseJcex(changed('delivered', (content) => {
      const row = (eventTime: string, platformEventCode: string, eventDetailEn: string, countryCode: string, location: string) => ({
        ...content.trackDetails[0]!, eventTime, timeZone: '-05:00', platformEventCode, eventDetailEn, eventDetailCn: eventDetailEn, countryCode, location });
      content.trackDetails = [
        row('2026-04-14 13:05:00', 'InTransit_CustomsReleased', 'Customs clearance completed, in transit', 'US', 'US'),
        row('2026-04-14 13:05:00', 'InTransit_CustomsReleased', 'Customs clearance completed, in transit', 'US', 'EXAMPLE TOWN, US'),
        // Another scan at the country alone, and one of the same words at another time, are scans of their own.
        row('2026-04-14 12:32:00', 'InTransit_Arrival', 'Arrived at destination port', 'US', 'US'),
        row('2026-04-13 12:32:00', 'InTransit_Arrival', 'Arrived at destination port', 'US', 'EXAMPLE TOWN, US'),
      ];
    }), NUMBER, READ);
    expect(parsed.events!.map((event) => [event.description, event.location])).toEqual([
      ['Customs clearance completed, in transit', 'EXAMPLE TOWN, US'],
      ['Arrived at destination port', 'US'],
      ['Arrived at destination port', 'EXAMPLE TOWN, US'],
    ]);
  });

  it('keeps a scan JCEX lists again with places before its words once, in the row without them', () => {
    const words = '深圳市, 邮件到达处理中心【深圳市】';
    const row = (content: Content, eventDetailEn: string, location: string, eventTime = '2026-04-11 07:15:00') =>
      ({ ...content.trackDetails[12]!, eventTime, eventDetailCn: eventDetailEn, eventDetailEn, location, countryCode: '', platformEventCode: 'InTransit_PickedUp' });
    const read = (...listed: [string, string, string?][]) => parseJcex(changed('delivered', (content) => {
      content.trackDetails = listed.map(([wording, location, time]) => row(content, wording, location, time));
    }), NUMBER, READ).events!.map((event) => [event.description, event.location]);
    expect(read([`【,SHEN ZHE】, 【SHEN ZHEN】, ${words}`, 'SHEN ZHE'], [`【SHEN ZHEN】, ${words}`, 'CA, SAMPLEVILLE'], [words, 'SHEN ZHEN']))
      .toEqual([[words, 'SHEN ZHEN']]);
    // A row at another clock, or whose words stand nowhere without the places, is no copy.
    expect(read([`【SHEN ZHEN】, ${words}`, 'SHEN ZHEN', '2026-04-11 08:15:00'], [words, 'SHEN ZHEN'])).toHaveLength(2);
    expect(read(['【SHEN ZHEN】, 深圳市, 邮件离开处理中心【深圳市】', 'SHEN ZHEN'], [words, 'SHEN ZHEN'])).toHaveLength(2);
  });

  it("shows the ship's schedule without a stage, and the sailing and the arrival as movements", () => {
    const parsed = parseJcex(changed('delivered', (content) => {
      const row = (eventTime: string, platformEventCode: string, eventDetailEn: string, countryCode: string) => ({
        ...content.trackDetails[0]!, eventTime, timeZone: '+08:00', platformEventCode, eventDetailEn, eventDetailCn: eventDetailEn, countryCode, location: countryCode });
      content.trackDetails = [
        row('2026-04-16 08:00:00', 'InTransit_Other', 'SCHEDULE ARRIVAL TIME', 'CN'),
        row('2026-04-12 08:00:00', 'InTransit_Departure', 'SHIP START SAILING', 'CN'),
        row('2026-04-10 08:00:00', 'InTransit_Other', 'SCHEDULE DEPARTURE TIME', 'CN'),
      ];
    }), NUMBER, READ);
    expect(parsed.events!.map((event) => event.stage)).toEqual([undefined, 'in_transit', undefined]);
    expect(parsed.current_stage).toBe('in_transit');
  });

  it('shows the ship of a sea waybill and the day it is expected without a stage, after the postal scans before it', () => {
    const parsed = parseJcex(changed('delivered', (content) => {
      const row = (eventTime: string, eventDetailEn: string) => ({
        ...content.trackDetails[0]!, eventTime, timeZone: '+08:00', platformEventCode: '', eventDetailEn, eventDetailCn: eventDetailEn, countryCode: 'CN', location: '' });
      content.trackDetails = [
        row('2026-04-16 08:00:00', '船名航次：SAMPLE STAR/0001E 箱号：ABCU0000000 预计5月20日到港'),
        row('2026-04-12 08:00:00', '邮件离开【上海市国际互换局】，正在发往下一站'),
      ];
    }), NUMBER, READ);
    expect(parsed.events!.map((event) => event.stage)).toEqual([undefined, 'in_transit']);
    expect(parsed.current_stage).toBe('in_transit');
    for (const [description, kind] of [
      ['船名航次：SAMPLE STAR/0001E 箱号：ABCU0000000 预计2026-05-20到港', 'intentional_gap'],
      ['船名航次：SAMPLE STAR/0001E 预计5月2日开船', 'intentional_gap'],
      ['船名航次：SAMPLE STAR/0001E 箱号：ABCU0000000 已到港', 'unknown'],
      ['船名航次：SAMPLE STAR/0001E 已开船，预计5月20日到港', 'unknown'],
    ] as const) expect(statusMapAnswer({ carrier: 'jcex', providerCode: '', description }).kind, description).toBe(kind);
  });

  it("drops JCEX's placeless copy to the minute of a partner's scan to the second, under its code or in its words without a code", () => {
    const result = parseJcex(changed('relayed', (content) => {
      const delivered = content.trackDetails.find((row) => row.eventDetailEn === 'Delivered')!;
      const row = (eventTime: string, timeZone: string, platformEventCode: string, eventDetailEn: string, countryCode: string, location: string) => ({
        ...delivered, eventTime, timeZone, platformEventCode, eventDetailEn, eventDetailCn: eventDetailEn, countryCode, location });
      content.trackDetails.push(
        row('2026-09-21 09:28:08', '+11:00', 'OutForDelivery_Other', 'Onboard, Our driver has your parcel onboard for delivery', 'AU', 'EXAMPLETOWN'),
        // JCEX's copy: Beijing's wall clock to the minute under the destination's offset, without a place.
        row('2026-09-21 06:28:00', '+11:00', 'OutForDelivery_Other', 'Our driver has your parcel onboard for delivery', 'AU', ''),
        row('2026-09-21 11:17:10', '+11:00', 'Delivered_Other', 'Delivered, Your parcel has been left at the front door', 'AU', 'EXAMPLETOWN, NSW, AU'),
        // And without a code, under China's offset, in the words after the partner's short status.
        row('2026-09-21 08:17:00', '+08:00', '', 'Your parcel has been left at the front door', '', ''),
        // A placed scan of the same code in the same minute is a scan of its own.
        row('2026-09-21 06:28:00', '+11:00', 'OutForDelivery_Other', 'Our driver has your parcel onboard for delivery', 'AU', 'OTHERTOWN'));
    }), RELAYED, Date.parse('2026-10-01T00:00:00Z'));
    const shown = result.events!.map((event) => [event.time ?? event.local_time, event.description]);
    expect(shown).toContainEqual(['2026-09-21T09:28:08+11:00', 'Onboard, Our driver has your parcel onboard for delivery']);
    expect(shown).toContainEqual(['2026-09-21T11:17:10+11:00', 'Delivered, Your parcel has been left at the front door']);
    expect(shown).toContainEqual(['2026-09-21T06:28:00+11:00', 'Our driver has your parcel onboard for delivery']);
    expect(shown.filter(([, description]) => description === 'Our driver has your parcel onboard for delivery')).toHaveLength(1);
    expect(shown.map(([, description]) => description)).not.toContain('Your parcel has been left at the front door');
  });

  it('lets the scan a stored copy repeats take the copy\'s row over, by its instant on Beijing\'s clock or its wording and place', () => {
    const policy = sameInstantIdentityPolicy('jcex', { supportsScanMatching: true });
    expect(policy).toMatchObject({ storedSources: ['jcex'], requireProviderCode: false, matchEachScan: true,
      relabelledFrom: 'Asia/Shanghai', matchWallClock: true });
    const scan = { stage: 'in_transit', description: 'Consignment Received At Transit Point', location: 'IT, Sampleville, Lazio', providerCode: 'InTransit_PickedUp' };
    expect(policy?.matches?.(scan, { ...scan, description: ' consignment received at  transit point ' })).toBe(true);
    for (const other of [{ ...scan, location: 'IT, Exampletown, Lombardy' }, { ...scan, description: 'Package has been picked up by the service provider.' },
      { ...scan, providerCode: 'InTransit_Other' }]) {
      expect(policy?.matches?.(scan, other)).toBe(false);
    }
    // Its flight rows misspell Hong Kong; the row stored so is the same scan.
    const landed = { stage: 'in_transit', description: 'Arrived at Hong Kong Airport (HKG)', location: 'HONGKONG', providerCode: 'InTransit_Other' };
    expect(parseJcex(changed('delivered', (content) => { content.trackDetails[0]!.location = 'HONGKONGN'; }), NUMBER, READ).events!.map((event) => event.location)).toContain('HONGKONG');
    expect(policy?.matches?.(landed, { ...landed, location: 'HONGKONGN' })).toBe(true);
    // A partner's scan stored with its place as JCEX writes it is the same scan read as a place.
    const partner = { stage: 'out_for_delivery', description: 'Out for Delivery', location: 'IL, US', providerCode: '' };
    expect(policy?.matches?.(partner, { ...partner, location: ';IL;;-06:00' })).toBe(true);
    expect(policy?.matches?.({ ...partner, location: 'Example Town, IL, US' }, { ...partner, location: 'Example Town;IL;;-05:00' })).toBe(true);
    expect(policy?.matches?.(partner, { ...partner, location: 'IL' })).toBe(true);
    // So is one stored at JCEX's own office, shown at China.
    const office = { stage: 'in_transit', description: 'Export Released', location: 'CN', providerCode: 'InTransit_Other' };
    expect(policy?.matches?.(office, { ...office, location: 'SH, CN' })).toBe(true);
    // Or at the town its words begin with, which a row stored without a place names too.
    const town = { ...office, description: '深圳市 , 邮件离开【示例营业部】', location: '深圳市' };
    for (const location of ['SH, CN', '']) expect(policy?.matches?.(town, { ...town, location })).toBe(true);
    // So is one stored with the partner's mark after its words.
    expect(policy?.matches?.(partner, { ...partner, description: 'Out for Delivery;WC;', location: ';IL;;-06:00' })).toBe(true);
    // A row stored in both languages is the scan shown in English.
    const flight = { stage: 'in_transit', description: 'Package in transit to destination country', location: 'CN', providerCode: 'InTransit_Other' };
    expect(policy?.matches?.(flight, { ...flight, description: '航班已启运/Package in transit to destination country' })).toBe(true);
    expect(policy?.matches?.({ ...flight, description: 'Customs clearance in progress' }, { ...flight, description: 'Customs held（清关中）' })).toBe(true);
    expect(policy?.matches?.(flight, { ...flight, description: '航班已落地/Package arrived at destination country' })).toBe(false);
    // A row stored without its postcode takes the scan that shows it.
    expect(policy?.matches?.({ ...partner, location: 'EXAMPLE TOWN, IL, 00000' }, { ...partner, location: 'EXAMPLE TOWN, IL' })).toBe(true);
    expect(policy?.matches?.(partner, { ...partner, location: ';TN;;-06:00' })).toBe(false);
    expect(policy?.matches?.(partner, { ...partner, location: 'Example Town;IL;;-05:00' })).toBe(false);
  });

  it('keeps a copy\'s offset when JCEX lists no scan it copies', () => {
    const result = parseJcex(changed('relayed', (content) => {
      content.trackDetails = content.trackDetails.filter((row) => row.timeZone !== '+00:00');
    }), RELAYED, Date.parse('2026-10-01T00:00:00Z'));
    expect(result.events!.slice(0, 2).map((event) => [event.time ?? null, event.local_time ?? null, event.description])).toEqual([
      ['2026-09-22T08:30:05+08:00', null, 'Consignment Received At Transit Point'],
      ['2026-09-21T03:12:44+02:00', null, 'Package has departed from a particular location in carrier network.'],
    ]);
  });

  it('reads JCEX\'s order data on Beijing\'s clock, whatever offset it carries', () => {
    const result = parseJcex(changed('delivered', (content) => { content.trackDetails.at(-1)!.timeZone = '-05:00'; }), NUMBER, READ);
    expect(result.events!.at(-1)).toMatchObject({ time: '2026-04-08T12:01:25+08:00', provider_code: 'InfoReceived' });
  });

  it('reads DHL Paket\'s notice of the sender\'s data on Germany\'s clock, though JCEX writes China\'s offset over its digits', () => {
    const read = (description: string, countryCode: string | null = null) => parseJcex(changed('delivered', (content) => {
      content.trackDetails.push({ eventTime: '2026-04-08 14:20:00', timeZone: '+08:00', location: null, countryCode, platformEventCode: 'InfoReceived',
        eventDetailEn: description, eventDetailCn: null });
    }), NUMBER, READ).events!.find((event) => event.description === description)!.time;
    expect(read('The instruction data for this shipment have been provided by the sender to DHL electronically')).toBe('2026-04-08T14:20:00+02:00');
    expect(read('Parcel Data Received')).toBe('2026-04-08T14:20:00+08:00');
  });

  it("reads a delivering partner's row without a code or a country on the destination's clock, when it states its offset", () => {
    const dated = (timeZone: string, location: string | null, destination = 'CZ') => {
      const result = parseJcex(changed('delivered', (content) => {
        content.recipientCountryCode = destination;
        content.trackDetails.push({ eventTime: '2026-04-19 01:42:01', timeZone, location, countryCode: null, platformEventCode: null,
          eventDetailEn: 'The consignment was sent to the destination country.', eventDetailCn: null });
      }), NUMBER, READ);
      const { time, local_time } = result.events!.find((event) => event.description!.startsWith('The consignment was sent'))!;
      return time ?? local_time;
    };
    expect(dated('+02:00', null)).toBe('2026-04-19T01:42:01+02:00');
    expect(dated('+02:00', 'mezinárodní přeprava')).toBe('2026-04-19T01:42:01+02:00');
    // JCEX's own rows without a code are on Beijing's clock, and so are those under an offset the destination does not keep then.
    expect(dated('+08:00', null)).toBe('2026-04-19T01:42:01+08:00');
    expect(dated('+01:00', null)).toBe('2026-04-19T01:42:01+08:00');
    expect(dated('-05:00', null, 'US')).toBe('2026-04-19T01:42:01+08:00');
  });

  it('holds back rows written ahead of their time', () => {
    const result = parseJcex(fixture('delivered'), NUMBER, Date.parse('2026-04-19T00:00:00Z'));
    expect(result).toMatchObject({ current_stage: 'in_transit', last_update: '2026-04-18T13:07:00-05:00' });
    expect(result.events).toHaveLength(8);
  });

  it('sets aside the timeline JCEX writes once it takes a parcel in, and names it when nothing else is left', () => {
    // Seconds after the receipt, two rows at once, then rows a whole number of six minutes apart on the same second.
    const written: [string, string, string][] = [
      ['2026-04-11 01:09:45', 'Departed from sort facility', 'InTransit_Other'],
      ['2026-04-11 01:09:45', 'Picked up by shipping partner', 'InTransit_Other'],
      ['2026-04-11 13:45:45', 'Hand over to airline', 'InTransit_Other'],
      ['2026-04-12 03:15:45', 'Departed from origin country', 'InTransit_Departure'],
    ];
    const rows = (content: Content) => written.map(([eventTime, eventDetailEn, platformEventCode]) =>
      ({ ...content.trackDetails[12]!, eventTime, eventDetailEn, platformEventCode }));
    const result = parseJcex(changed('delivered', (content) => {
      content.trackDetails.splice(9, 3, ...rows(content));
    }), NUMBER, Date.parse('2026-04-13T00:00:00Z'));
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Arrive at the delivery point', last_update: '2026-04-11T01:09:38+08:00',
      written_ahead: expect.arrayContaining(['2026-04-11T01:09:45+08:00', '2026-04-11T13:45:45+08:00', '2026-04-12T03:15:45+08:00']) });
    // The timeline's rows are steps at those clocks, never scans.
    expect(result.planned_events!.map(({ time, description }) => [time, description])).toEqual(expect.arrayContaining([
      ['2026-04-12T03:15:45+08:00', 'Departed from origin country']]));
    expect([...new Set(result.planned_events!.map((step) => step.time ?? step.local_time))].sort()).toEqual([...result.written_ahead!].sort());
    // Two such rows, or rows whose spacing breaks the six minutes, stay.
    const kept = parseJcex(changed('delivered', (content) => {
      content.trackDetails.splice(9, 3, ...rows(content).slice(1, 3), { ...rows(content)[3]!, eventTime: '2026-04-12 03:16:45' });
    }), NUMBER, Date.parse('2026-04-13T00:00:00Z'));
    expect(kept.events!.slice(0, 3).map((event) => event.description)).toEqual(['Departed from origin country', 'Hand over to airline', 'Picked up by shipping partner']);
    let error: unknown;
    try {
      parseJcex(changed('delivered', (content) => {
        content.trackDetails.splice(0, content.trackDetails.length, ...rows(content));
      }), NUMBER, Date.parse('2026-04-13T00:00:00Z'));
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({ name: 'NoHistoryError', reason: 'written_ahead',
      writtenAhead: ['2026-04-11T01:09:45+08:00', '2026-04-11T13:45:45+08:00', '2026-04-12T03:15:45+08:00'] });
    expect((error as NoHistoryError).plannedEvents!.map(({ time, description }) => [time, description])).toEqual([
      ['2026-04-11T01:09:45+08:00', 'Departed from sort facility'], ['2026-04-11T01:09:45+08:00', 'Picked up by shipping partner'],
      ['2026-04-11T13:45:45+08:00', 'Hand over to airline'], ['2026-04-12T03:15:45+08:00', 'Departed from origin country']]);
  });

  it('sets aside a timeline written after a receipt however many scans fall between its rows', () => {
    // The timeline runs to the destination's customs while the warehouse's own rows, on another second, come between.
    const listed: [string, string, string][] = [
      ['2026-04-11 01:09:45', 'Departed from sort facility', 'InTransit_Other'],
      ['2026-04-11 01:09:45', 'Picked up by shipping partner', 'InTransit_Other'],
      ['2026-04-11 13:45:45', 'Hand over to airline', 'InTransit_Other'],
      ['2026-04-11 20:53:39', 'warehouse and scanning is complete', 'InTransit_PickedUp'],
      ['2026-04-12 03:15:45', 'Departed from origin country', 'InTransit_Departure'],
      ['2026-04-12 10:23:39', 'Waiting for warehouse to send out', 'InTransit_Other'],
      ['2026-04-12 14:15:45', 'Arrived at destination hub', 'InTransit_Arrival'],
      ['2026-04-12 16:23:39', 'The package has been sorted and sent from the warehouse', 'InTransit_Other'],
    ];
    const result = parseJcex(changed('delivered', (content) => {
      content.trackDetails.splice(9, 3, ...listed.map(([eventTime, eventDetailEn, platformEventCode]) =>
        ({ ...content.trackDetails[12]!, eventTime, eventDetailEn, platformEventCode })));
    }), NUMBER, Date.parse('2026-04-13T00:00:00Z'));
    // Rows on one second that follow no receipt count only three or more in a row.
    expect(result.events!.map((event) => [event.time, event.description])).toEqual([
      ['2026-04-12T16:23:39+08:00', 'The package has been sorted and sent from the warehouse'],
      ['2026-04-12T10:23:39+08:00', 'Waiting for warehouse to send out'],
      ['2026-04-11T20:53:39+08:00', 'warehouse and scanning is complete'],
      ['2026-04-11T01:09:38+08:00', 'Arrive at the delivery point'],
      ['2026-04-08T12:01:25+08:00', 'Shipment order info received'],
    ]);
  });

  it('reads a row without a code by its wording, and one with a code the map lacks by the shared rules', () => {
    const result = parseJcex(changed('delivered', (content) => {
      content.trackDetails[0]!.platformEventCode = 'Synthetic_Other';
      content.trackDetails[1]!.eventDetailEn = '';
    }), NUMBER, READ);
    expect(result.events![0]).toMatchObject({ provider_code: 'Synthetic_Other', stage: 'delivered', stage_source: expect.stringMatching(/^wording/) });
    // Without its English text the row reads in Chinese.
    expect(result.events![1]).toMatchObject({ description: '正在派送', stage: 'out_for_delivery', stage_source: 'carrier_map' });
  });

  it('counts a shipment only when the number asked is its own', () => {
    expect(() => parseJcex(fixture('delivered'), UNKNOWN, READ)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseJcex(changed('delivered', (content) => { content.orderNumber = UNKNOWN; content.waybillNumber = UNKNOWN; }), NUMBER, READ))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseJcex(changed('delivered', (_content, envelope) => { envelope.data.push(envelope.data[0]!); }), NUMBER, READ))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // The order number alone binds it.
    expect(parseJcex(changed('delivered', (content) => { content.waybillNumber = null; }), NUMBER, READ)).toMatchObject({ current_stage: 'delivered' });
  });

  it('rejects a changed reply', () => {
    for (const change of [
      (content: Content) => { content.trackDetails[0]!.eventTime = '2026-04-20 10:05'; },
      (content: Content) => { content.trackDetails[0]!.eventTime = '2026-02-30 10:05:00'; },
      (content: Content) => { content.trackDetails[0]!.eventTime = '2026-04-20 24:00:00'; },
      (content: Content) => { content.trackDetails[0]!.eventDetailEn = { en: 'Delivered' }; },
      (content: Content) => { content.trackDetails[0] = 'Delivered' as never; },
      (content: Content) => { content.trackDetails = {} as never; },
      (content: Content) => { content.trackDetails = Array.from({ length: 501 }, () => content.trackDetails[0]!); },
      (content: Content) => { content.waybillNumber = [NUMBER] as never; },
      (_content: Content, envelope: Envelope) => { envelope.data[0]!.content = NUMBER as never; },
      (_content: Content, envelope: Envelope) => { envelope.data = {} as never; },
    ]) {
      expect(() => parseJcex(changed('delivered', change), NUMBER, READ)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    // A shipment without its numbers that is not the unknown-number answer.
    expect(() => parseJcex(changed('delivered', (content) => { content.orderNumber = null; content.waybillNumber = null; }), NUMBER, READ))
      .toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps an unknown number, a waybill without scans, a refused lookup and a browser check apart', async () => {
    const lookup = (body: unknown, number = UNKNOWN, init?: ResponseInit) => carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init))).track({ number });
    await expect(lookup(fixture('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    const without = (content: unknown) => ({ code: 200, msg: '请求成功', data: [{ number: UNKNOWN, content }] });
    await expect(lookup(without(null))).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(without(undefined))).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup(fixture('no-scans'), NUMBER)).rejects.toMatchObject({ kind: 'indeterminate', name: 'NoHistoryError', reason: 'listed' });
    await expect(lookup({ ...fixture('not-found'), code: 500, msg: '系统繁忙' })).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup('<html><script>document.cookie="acw_sc__v2=0"</script></html>')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('<html><title>JCEX</title></html>')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('', UNKNOWN, { status: 302, headers: { Location: 'https://track.jcex.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    // The route answers every number: without it, the service moved.
    await expect(lookup('', UNKNOWN, { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'preserves HTTP %s as %s', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
      await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

  it('rejects numbers JCEX does not issue and pre-aborted lookups without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['JCZ990000001DH', 'JCZ99000000011DH', 'JCZ9900000001D1', 'JCZ9900000001IM', 'JCZ9900000001DH-1', 'JCX9900000001DH', 'JCY9900000001IN', 'JCY990000001DH', '9400100000000000000000']) {
      await expect(carrier(fetcher).track({ number })).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    await expect(carrier(fetcher).track({ number: NUMBER }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeJcexNumber('jcz 9900.0000.01 dh')).toBe(NUMBER);
  });

  it('starts every lookup at the origin, through the supplied transport and the original HTTPS request', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('delivered')));
    const recorder = { step: vi.fn(), lookup: vi.fn() };
    const tracker = new JcexTracker({ fetcher, recorder });
    for (let lookup = 0; lookup < 2; lookup += 1) {
      await expect(tracker.fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    }
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([JCEX_API, JCEX_API]);
    expect(fetcher.mock.calls.every(([, init]) => init !== undefined && 'dispatcher' in init)).toBe(true);
    expect(recorder.step.mock.calls.map(([event]) => [event.step, event.outcome])).toEqual([['origin', 'ok'], ['origin', 'ok']]);
  });

  it('asks the CDN when the origin fails to connect, and starts the next lookup at the origin again', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockImplementation(async () => reply(fixture('delivered')));
    const recorder = { step: vi.fn(), lookup: vi.fn() };
    const tracker = new JcexTracker({ fetcher, recorder });
    await expect(tracker.fetch(NUMBER, { budgetMs: 5000 })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(recorder.step.mock.calls.map(([event]) => [event.step, event.outcome])).toEqual([['origin', 'transport'], ['direct', 'ok']]);
    expect(recorder.step.mock.calls[1]![0]).toMatchObject({ fallbackFrom: 'origin', fallbackReason: 'transport' });
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]?.body))).toEqual({ numberList: [NUMBER] });
    await tracker.fetch(NUMBER, { budgetMs: 5000 });
    expect(fetcher.mock.calls.map(([, init]) => Boolean(init && 'dispatcher' in init))).toEqual([true, false, true]);
  });

  it.each([302, 404, 410])('asks the CDN when the origin answers HTTP %s, as a moved origin would', async (status) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('', { status })).mockResolvedValueOnce(reply(fixture('delivered')));
    await expect(carrier(fetcher).track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher.mock.calls.map(([, init]) => Boolean(init && 'dispatcher' in init))).toEqual([true, false]);
  });

  it('tries the origin once more after both connections fail', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply(fixture('delivered')));
    const recorder = { step: vi.fn(), lookup: vi.fn() };
    await expect(new JcexTracker({ fetcher, recorder }).fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher.mock.calls.map(([, init]) => Boolean(init && 'dispatcher' in init))).toEqual([true, false, true]);
    expect(recorder.step.mock.calls.map(([event]) => [event.step, event.outcome])).toEqual([['origin', 'transport'], ['direct', 'transport'], ['retry', 'ok']]);
    expect(recorder.step.mock.calls[2]![0]).toMatchObject({ fallbackFrom: 'direct', fallbackReason: 'transport' });
  });

  it('tries the CDN once more when the origin moved and the CDN fails to connect', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply(fixture('delivered')));
    await expect(carrier(fetcher).track({ number: NUMBER })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher.mock.calls.map(([, init]) => Boolean(init && 'dispatcher' in init))).toEqual([true, false, false]);
  });

  it.each([
    [changed('not-found', (_content, envelope) => { envelope.data[0]!.number = NUMBER; }), 'not_found'],
    [fixture('no-scans'), 'indeterminate'],
    [changed('delivered', content => { content.waybillNumber = UNKNOWN; content.orderNumber = UNKNOWN; }), 'indeterminate'],
    ['<html><title>Just a moment...</title></html>', 'challenge'],
    ['<html><title>JCEX</title></html>', 'schema'],
  ])('keeps the origin’s definitive or inconclusive answer without asking the CDN', async (body, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(body));
    await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('cancels an origin request without asking the CDN', async () => {
    const controller = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(async (_url, init) => {
      controller.abort(new Error('cancelled'));
      expect(init?.signal?.aborted).toBe(true);
      init?.signal?.throwIfAborted();
      return reply(fixture('delivered'));
    });
    await expect(carrier(fetcher).track({ number: NUMBER }, { signal: controller.signal })).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('ends a hanging read inside the caller’s budget', async () => {
    const fetcher = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    await expect(carrier(fetcher).track({ number: NUMBER }, { budgetMs: 20.5 })).rejects.toThrow();
    // A busy runner can spend the budget before the request starts; a request that did start was aborted.
    expect(fetcher.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
  });

  it('routes a JCEX waybill to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('delivered')));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: NUMBER }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'jcex', source: 'jcex', result: { current_stage: 'delivered' } });
    expect(fetcher.mock.calls.some(([url]) => String(url) === JCEX_API)).toBe(true);
  });
});

describe('JCEX status vocabulary', () => {
  it('records every row the map knows with the stage it gives', () => {
    for (const entry of statuses.entries) {
      const code = 'code' in entry ? entry.code ?? null : null;
      expect(statusMap.stage(code, normalizeStatusWording(entry.wording))).toBe(entry.stage ?? undefined);
      expect(statusMapAnswer({ carrier: 'jcex', providerCode: code ?? '', description: entry.wording }))
        .toMatchObject(entry.stage ? { kind: 'mapped', stage: entry.stage } : { kind: 'intentional_gap' });
    }
    // The English shown for a row in both languages reads as the whole row.
    for (const [providerCode, description, stage] of [['InfoReceived', 'COURIER DISPATCH INFORMATION RECEIVED', 'in_transit'], ['', 'Transfer by truck', 'in_transit'],
      ['Delivered_Other', 'Delivered to warehouse, waiting to be scanned', 'in_transit'], ['', 'Under destuffing, waiting for pickup instructions.', 'in_transit']] as const) {
      expect(statusMapAnswer({ carrier: 'jcex', providerCode, description }), description).toEqual({ kind: 'mapped', stage });
    }
    // The code decides, whatever the wording.
    expect(statusMapAnswer({ carrier: 'jcex', providerCode: 'InTransit_Other', description: 'Synthetic note' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'jcex', providerCode: 'Exception_Returned', description: 'Synthetic note' })).toEqual({ kind: 'mapped', stage: 'returned' });
    // GOFO's round that found the business closed is a missed delivery; another row under the code stays a problem.
    expect(statusMapAnswer({ carrier: 'jcex', providerCode: 'Exception_Other', description: 'Delivery Exception, Business Closed.' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(statusMapAnswer({ carrier: 'jcex', providerCode: 'Exception_Other', description: 'Synthetic note' })).toEqual({ kind: 'mapped', stage: 'exception' });
    expect(statusMapAnswer({ carrier: 'jcex', providerCode: 'SYNTHETIC', description: 'Synthetic note' })).toEqual({ kind: 'unknown' });
    // Rows filed without a code: the line haul leaving China, the flight's manifest, the truck transfer at the destination,
    // and USPS's arrival with its name left out.
    for (const description of ['China, Departure from the starting port', 'Flight Manifested.', 'Card transferring(卡转中)', 'Arrived at  Facility']) {
      expect(statusMapAnswer({ carrier: 'jcex', providerCode: '', description })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // The warehouse's receipt in China, without a code.
    expect(statusMapAnswer({ carrier: 'jcex', providerCode: '', description: 'Goods Receipt.' })).toEqual({ kind: 'mapped', stage: 'accepted' });
    // The airline's handling of the cargo, with whatever range of days JCEX expects it to take.
    for (const description of ['Airline dismantling process, expected to take 2-4 days', 'Cargo handling in progress with the airline,estimated 1–3 days']) {
      expect(statusMapAnswer({ carrier: 'jcex', providerCode: '', description })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'jcex', providerCode: '', description: 'Airline dismantling process' })).toEqual({ kind: 'unknown' });
    // The flight planned for the cargo, whatever its day's layout, is a forecast.
    for (const description of ['Estimated 1-3 flights', 'Estimated 1/3 flights', 'Estimated 1.3 flight']) {
      expect(statusMapAnswer({ carrier: 'jcex', providerCode: '', description }), description)
        .toEqual({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
    }
  });
});
