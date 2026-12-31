import { describe, expect, it } from 'vitest';
import { finishAdapterAnswer } from '../adapter/run.js';
import { bookedDeliveryDay } from './booked.js';

const scan = (time: string, description: string, stage?: string, more = {}) => ({ time, description, ...(stage ? { stage, stage_source: 'carrier_map' } : {}), ...more });
const answer = (events: unknown[], more = {}) => finishAdapterAnswer('yanwen', { stage: 'in_transit', events, ...more }).expected_delivery;
const BOOKING = scan('2030-01-03T18:40:00+01:00', 'Scheduled to <2030-01-05> .');
const MISSED = scan('2030-01-03T14:10:00+01:00', 'User not at home', 'failed_attempt');

describe('a delivery day a courier books in its words', () => {
  it('is read from iMile\'s, SpeedX\'s, JD\'s, DPD\'s, DHL\'s, FedEx\'s, GEODIS\'s and a sea line\'s sentences, and from no flight or other plan', () => {
    for (const wording of ['Shipment is scheduled to [2030-01-05].', 'Scheduled to <2030-01-05> .', 'Scheduled to 2030-01-05 .', 'SAMPLE CENTRE: Shipment is scheduled to [2030-01-05].',
      'NDR re-delivery audit confirmed,appointment date [2030-01-05]', 'Ndr re-delivery audit confirmed,appointment date [2030-01-05],',
      'Attempted Delivery: No access. The package is undeliverable and schedule to redelivery. Redelivery is Scheduled on January 5, 2030',
      '预计派送时间为：2030-01-05，具体以实际派送时间为准。', '已与收件人约定新的派送时间（2030-01-05 20:00），待再次派送，快递员电话：10000000000',
      '收件人地址休假停止办公，预计下次派送时间：2030-01-05 17:00，快递员电话：10000000000',
      'Your parcel is estimated to be delivered on: Saturday, 05.01.2030', 'The preferred day delivery on 05.01.2030 was ordered by Recipient..',
      'Scheduled delivery. Estimated delivery date: 01/05/2030', 'On delivery. Scheduled delivery date: 01/05/2030',
      'Delivery option requested, Appointment Date Jan 5, 2030 and Time 04:00 PM Set']) expect(bookedDeliveryDay(wording), wording).toBe('2030-01-05');
    for (const wording of ['Scheduled to depart on the next planned movement', 'Scheduled flight on January 5st', 'Shipment is scheduled to [2030-02-31].', 'Redelivery is Scheduled on Someday 5, 2030',
      'First Offered Appointment Date: 01/05/2030', '寄件人已修改寄件信息，预计取件时间是：2030-01-05 09:00:00', 'Your parcel is estimated to be delivered on: Saturday, 31.02.2030',
      'Origin port warehouse receive，Flight Schedule ETD【HKG】2030-01-05 04:05:13']) expect(bookedDeliveryDay(wording), wording).toBeNull();
  });

  it('is the expected delivery until an attempt, a problem or an end follows, and in place of an earlier estimate only', () => {
    expect(answer([BOOKING, MISSED])).toBe('2030-01-05');
    expect(answer([MISSED, BOOKING])).toBe('2030-01-05');
    // The attempt that names the next round's day itself.
    expect(answer([scan('2030-01-03T14:10:00+08:00', '收件人地址休假停止办公，预计下次派送时间：2030-01-05 17:00', 'failed_attempt')])).toBe('2030-01-05');
    // The same words on the way back name the sender's day, until the return is called off.
    const CLOSED = scan('2030-01-04T14:10:00+08:00', '收件人地址休假停止办公，预计下次派送时间：2030-01-05 17:00', 'failed_attempt');
    const GOING_BACK = scan('2030-01-02T14:10:00+08:00', '您的快件正在退回寄件人', 'exception');
    expect(answer([CLOSED, scan('2030-01-03T14:10:00+08:00', '快件已到达【示例营业部】', 'in_transit'), GOING_BACK])).toBeUndefined();
    // iMile's parcel only goes back to the depot.
    expect(answer([BOOKING, scan('2030-01-03T14:10:00+01:00', 'Delivery attempt finished,return to Local logistics company warehouse.', 'failed_attempt')])).toBe('2030-01-05');
    expect(answer([BOOKING, scan('2030-01-02T18:40:00+01:00', 'Return to sender cancelled', 'in_transit'), GOING_BACK])).toBe('2030-01-05');
    expect(answer([scan('2030-01-04T08:00:00+01:00', 'Arrived at the station', 'in_transit'), BOOKING])).toBe('2030-01-05');
    expect(answer([scan('2030-01-05T14:10:00+01:00', 'User not at home', 'failed_attempt'), BOOKING])).toBeUndefined();
    expect(answer([scan('2030-01-06T08:00:00+01:00', 'Arrived at the station', 'in_transit'), BOOKING])).toBeUndefined();
    expect(answer([BOOKING], { expected_delivery: '2030-01-02' })).toBe('2030-01-05');
    expect(answer([BOOKING], { expected_delivery: '2030-01-07' })).toBe('2030-01-07');
    // An own estimate for a sooner day than the booked one can be the newer word, until it passes.
    expect(answer([BOOKING], { expected_delivery: '2030-01-04T16:00:00+01:00' })).toBe('2030-01-04T16:00:00+01:00');
    expect(answer([scan('2030-01-05T08:00:00+01:00', 'Arrived at the station', 'in_transit'), BOOKING], { expected_delivery: '2030-01-04' })).toBe('2030-01-05');
    expect(answer([BOOKING], { expected_delivery: '2030-01-03' })).toBe('2030-01-05');
    // A round on the booked day goes with it, one that goes out earlier is the delivery's day itself.
    expect(answer([scan('2030-01-05T08:00:00+01:00', 'Out for delivery', 'out_for_delivery'), BOOKING])).toBe('2030-01-05');
    expect(answer([scan('2030-01-04T08:00:00+01:00', 'Out for delivery', 'out_for_delivery'), BOOKING])).toBeUndefined();
    // A day without a year is one within the month after its scan, and none under a scan without a clock.
    expect(answer([scan('2029-12-31T09:22:47+08:00', '邮件于1月1日投递')])).toBe('2030-01-01');
    expect(answer([scan('2030-01-04T09:22:47+08:00', '预计1月5日为您派送，如有疑问可联系派送部门电话')])).toBe('2030-01-05');
    expect(bookedDeliveryDay('邮件于1月5日投递')).toBeNull();
    expect(bookedDeliveryDay('邮件于1月5日投递', '2030-01-06')).toBeNull();
    expect(bookedDeliveryDay('邮件于1月5日投递失败', '2030-01-04')).toBeNull();
    // Chronopost's "lundi prochain", as La Poste and DPD pass it on: the coming Monday at the end of a week, no day before,
    // nor on the way back.
    const monday = (time: string, more = {}) => scan(time, 'Livraison prévue lundi prochain', 'in_transit', more);
    for (const day of ['2030-01-04', '2030-01-05', '2030-01-06']) expect(answer([monday(`${day}T05:20:00+01:00`)]), day).toBe('2030-01-07');
    expect(answer([monday('2030-01-03T05:20:00+01:00')])).toBeUndefined();
    expect(answer([monday('2030-01-05T05:20:00+01:00', { provider_leg: 'return' })])).toBeUndefined();
    expect(answer([scan('2030-01-08T05:20:00+01:00', 'Tri effectué', 'in_transit'), monday('2030-01-05T05:20:00+01:00')])).toBeUndefined();
    // SpeedX books the day in the failed attempt itself.
    expect(answer([scan('2030-01-03T14:10:00-05:00', 'Attempted Delivery: No access. Redelivery is Scheduled on January 5, 2030', 'failed_attempt')])).toBe('2030-01-05');
  });
});
