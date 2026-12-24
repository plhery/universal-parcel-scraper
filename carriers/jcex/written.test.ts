import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { NoHistoryError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { templateRow } from '../xyl-ships/status.js';
import { parseJcex } from './parser.js';
import { TEMPLATE_LAST_STEPS, TEMPLATE_STEPS } from './written.js';

const NUMBER = 'JCZ9900000001DH';
const READ = Date.parse('2026-05-01T00:00:00Z');

type Listed = readonly [eventTime: string, wording: string, code?: string];

/** What the adapter makes of a reply listing these rows, given oldest first. */
function read(listed: readonly Listed[]): { scans: string[]; planned: string[]; result?: CarrierResult; error?: NoHistoryError } {
  const reply = JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));
  const { content } = reply.data[0];
  content.trackDetails = listed.map(([eventTime, eventDetailEn, platformEventCode = 'InTransit_Other']) =>
    ({ ...content.trackDetails[12], eventTime, eventDetailCn: eventDetailEn, eventDetailEn, platformEventCode })).reverse();
  try {
    const result = parseJcex(reply, NUMBER, READ);
    return { scans: result.events!.map((event) => event.description ?? '').reverse(), planned: (result.planned_events ?? []).map((step) => step.description), result };
  } catch (caught) {
    const error = caught as NoHistoryError;
    return { scans: [], planned: (error.plannedEvents ?? []).map((step) => step.description), error };
  }
}

describe('the steps JCEX writes from the departure from Shenzhen’s centre', () => {
  const departure: Listed = ['2026-03-02 14:25:00', '深圳市, 邮件离开处理中心【深圳市】'];
  const steps: readonly Listed[] = [
    ['2026-03-02 20:25:00', '深圳市 , 邮件已在【深圳国际直属跨境营业部】完成分拣，准备发出'],
    ['2026-03-02 20:37:00', '深圳市 , 邮件离开【深圳国际直属跨境营业部】，正在发往【广商中心】'],
    ['2026-03-05 20:25:00', '航班起飞', 'InTransit_Departure'],
    ['2026-03-08 15:25:00', '航班抵达目的国 Arrived at destination airport', 'InTransit_Arrival'],
    ['2026-03-09 15:25:00', '清关中', 'InTransit_CustomsProcessing'],
    ['2026-03-10 03:25:00', '清关完成 Customs clearance completed', 'InTransit_CustomsReleased'],
  ];

  it('holds them as planned steps and keeps the departure and the scans after them', () => {
    const all = read([departure, ...steps, ['2026-03-12 09:41:00', 'In Transit']]);
    expect(all.scans).toEqual([departure[1], 'In Transit']);
    expect(all.planned).toHaveLength(6);
    expect(all.result).toMatchObject({ current_stage: 'in_transit', written_ahead: expect.arrayContaining(['2026-03-10T03:25:00+08:00']) });
    // JCEX lists the first two before the others.
    expect(read([departure, ...steps.slice(0, 2)]).scans).toEqual([departure[1]]);
  });

  it('keeps rows to the minute in the same words at other clocks, and a single one on its minute', () => {
    const moved = steps.map(([time, ...row], index): Listed => [time.replace(/\d\d:00$/, `${40 + index}:00`), ...row]);
    expect(read([departure, ...moved]).planned).toEqual([]);
    expect(read([departure, steps[0]!, ...moved.slice(1)]).planned).toEqual([]);
    // Another centre's departure starts no such plan, nor do other words fall under it.
    expect(read([['2026-03-02 14:25:00', '邮件离开处理中心【佛山市】'], ...steps]).planned).toEqual([]);
    expect(read([departure, ['2026-03-02 20:25:00', 'Item processed at sorting facility'], ['2026-03-02 20:37:00', 'In transit to next facility']]).planned).toEqual([]);
  });
});

describe('the route template JCEX shares with XYL-Ships', () => {
  const ownWords = (wording: string) => wording.replace(', ', ',');

  it("holds the steps only the template has, in JCEX's spelling of them, and those it ends on beside them", () => {
    const arrival: Listed = ['2026-03-05 10:12:31', 'Arrived at sorting warehouse'];
    const steps = [...TEMPLATE_STEPS, ...TEMPLATE_LAST_STEPS].map((wording, index): Listed =>
      [`2026-03-${10 + index} 1${index % 8}:2${index % 6}:4${index % 7}`, ownWords(wording)]);
    const { scans, planned, result } = read([arrival, ...steps, ['2026-03-25 11:06:52', 'Insufficient Address,Return to sender', 'DeliveryFailure_Other']]);
    expect(scans).toEqual(['Arrived at sorting warehouse', 'Insufficient Address,Return to sender']);
    expect(planned).toHaveLength(steps.length);
    expect(result!.current_stage).toBe('failed_attempt');
    for (const wording of [...TEMPLATE_STEPS, ...TEMPLATE_LAST_STEPS]) expect(templateRow(wording), wording).toBe(true);
  });

  it('keeps its first steps, its last two without the others, and a delivery', () => {
    const shared: Listed[] = [['2026-03-05 10:12:31', 'Shipment inbound in sorting center'], ['2026-03-06 15:40:08', 'Departed from sorting center'],
      ['2026-03-20 09:33:17', ownWords(TEMPLATE_LAST_STEPS[0])], ['2026-03-21 16:02:45', TEMPLATE_LAST_STEPS[1], 'OutForDelivery_Other']];
    expect(read(shared)).toMatchObject({ planned: [], result: { current_stage: 'in_transit' } });
    const delivered = read([...shared, ['2026-03-18 12:44:09', ownWords(TEMPLATE_STEPS[5])], ['2026-03-22 13:27:36', 'Delivered', 'Delivered_Other']]);
    expect(delivered.scans).toEqual(['Shipment inbound in sorting center', 'Departed from sorting center', 'Delivered']);
    expect(delivered.result!.current_stage).toBe('delivered');
  });
});

describe('the sequence JCEX lists from the first facility to the delivery', () => {
  const steps: readonly Listed[] = [
    ['2026-03-02 21:14:37', 'Processing at Facility'],
    ['2026-03-03 10:52:09', 'Departed from Facility'],
    ['2026-03-03 16:20:48', 'Arrived Regional Origin Facility'],
    ['2026-03-04 11:35:12', 'In Transit to Next Facility'],
    ['2026-03-05 09:48:26', 'Arrived Regional Destination Facility'],
    ['2026-03-06 15:07:53', 'Leaving transportation partner department'],
    ['2026-03-07 10:41:19', 'Arriving at the destination city,about to distribute to the post office', 'InTransit_Arrival'],
    ['2026-03-08 13:29:44', 'The courier has received this parcel'],
    ['2026-03-09 11:16:05', 'Parcel currently being arrived'],
  ];
  const delivered = (time: string): Listed => [time, 'Delivered', 'Delivered_Other'];

  it('holds it with a delivery a whole number of hours after the arrival, to the second', () => {
    for (const time of ['2026-03-09 13:16:05', '2026-03-10 15:16:05']) {
      const { scans, planned, error } = read([...steps, delivered(time)]);
      expect(scans, time).toEqual([]);
      expect(planned, time).toHaveLength(10);
      expect(error, time).toMatchObject({ name: 'NoHistoryError', reason: 'written_ahead' });
      expect(error!.writtenAhead, time).toHaveLength(10);
    }
    const label: Listed = ['2026-03-01 08:03:22', 'Shipment order info received', 'InfoReceived'];
    expect(read([label, ...steps, delivered('2026-03-09 13:16:05')])).toMatchObject({ scans: ['Shipment order info received'], result: { current_stage: 'registered' } });
  });

  it('keeps it, its delivery included, when the clocks prove nothing', () => {
    expect(read(steps).planned).toEqual([]);
    for (const time of ['2026-03-09 13:16:06', '2026-03-09 14:51:33']) {
      expect(read([...steps, delivered(time)]), time).toMatchObject({ planned: [], result: { current_stage: 'delivered' } });
    }
    // Whole minutes are how people enter real rows, and a scan in other words among the steps is a parcel's own.
    expect(read([...steps.slice(0, -1), ['2026-03-09 11:16:00', 'Parcel currently being arrived'], delivered('2026-03-09 13:16:00')]).planned).toEqual([]);
    expect(read([...steps, ['2026-03-06 20:18:31', 'Item processed at sorting facility'], delivered('2026-03-09 13:16:05')]).planned).toEqual([]);
    expect(read([...steps.slice(-4), delivered('2026-03-09 13:16:05')]).planned).toEqual([]);
  });

  const paced: readonly Listed[] = [
    ['2026-03-02 13:05:00', 'We Have Your Package：Arrived at Facility'],
    ...['14:36', '16:06', '17:35'].map((time, index): Listed => [`2026-03-02 ${time}:00`, steps[index]![1]]),
    ...['08:20', '09:51', '11:20', '12:50'].map((time, index): Listed => [`2026-03-03 ${time}:00`, steps[index + 3]![1]]),
    ['2026-03-03 14:21:00', 'The courier has received this parcel for delivery and will set a delivery time shortly', 'OutForDelivery_Other'],
  ];

  it('holds steps an hour and a half apart and keeps the delivery days later', () => {
    const { scans, planned, result } = read([...paced, ['2026-03-05 17:08:00', 'DELIVERED', 'Delivered_Other']]);
    expect(scans).toEqual(['DELIVERED']);
    expect(planned).toHaveLength(paced.length);
    expect(result!.current_stage).toBe('delivered');
    // Rows to the minute at other distances are scans.
    const uneven = paced.map(([time, ...row], index): Listed => [time.replace(/\d\d:00$/, `${String((index * 17) % 60).padStart(2, '0')}:00`), ...row]);
    expect(read(uneven)).toMatchObject({ planned: [], result: { current_stage: 'in_transit' } });
  });
});

describe('rows a whole number of 4 hours 48 minutes apart', () => {
  // The first rows of the public history of JCY1229094295DH.
  const listed: readonly Listed[] = [
    ['2025-12-29 18:12:59', 'Shipment inbound in sorting center'],
    ['2025-12-31 18:12:10', 'Shipment inbound in sorting centerShipment inbound in sorting center'],
    ['2026-01-02 08:36:57', 'Departed from sorting center'],
    ['2026-01-04 08:36:56', 'Departed from sorting centerDeparted from sorting center'],
    ['2026-01-06 18:12:55', 'Hand over to airline'],
    ['2026-01-08 18:12:52', 'Hand over to airlineHand over to airline'],
    ['2026-01-11 03:48:26', 'Departed from origin port', 'InTransit_Departure'],
  ];

  it('holds six or more in a row, whatever their words', () => {
    expect(read(listed)).toMatchObject({ scans: [], error: { reason: 'written_ahead' } });
    expect(read([...listed, ['2026-01-15 07:31:20', 'Arrived at hub']]).scans).toEqual(['Arrived at hub']);
  });

  it('keeps fewer, and rows at one time every day', () => {
    expect(read(listed.slice(0, 5)).planned).toEqual([]);
    expect(read(listed.map(([, ...row], index): Listed => [`2026-01-0${index + 1} 09:30:1${index}`, ...row])).planned).toEqual([]);
  });
});
