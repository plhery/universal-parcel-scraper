// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { withoutMinuteCopies, withoutRepeatedScans } from '../../core/result/repeats.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { withOneWording } from './restated.js';
import { classifyEvent } from './result.js';
import { withScopedWording } from './scoped.js';

const answer = (events: CarrierEvent[], over: Partial<CarrierResult> = {}): CarrierResult => ({
  tracking_provider: 'Ship24', status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'wording:provider',
  discovered_carrier: 'alibaba-com-logistics', reported_carriers: ['Alibaba.com Logistics'],
  last_status_text: events[0]?.description, events, ...over,
});
const scan = (time: string, description: string): CarrierEvent => ({ time, description, ...classifyEvent(description) });
const generic = (time: string, description: string): CarrierEvent => ({ time, description, stage: 'in_transit', stage_source: 'carrier_map',
  provider_code: 'InTransit_Other', reporting_carrier: 'Alibaba.com Logistics' });
const read = (result: CarrierResult, source: string) => withScopedWording(withOneWording(result, source), source);

describe('withOneWording', () => {
  it("gives a step of Alibaba.com's feed one wording, whether it comes in Chinese, as a key or in a provider's English", () => {
    for (const [relayed, english, stage] of [
      ['下单成功，等待包裹全部到仓', 'Order successful, waiting for all packages to arrive at the warehouse', 'registered'],
      ['揽收异常：经客户同意,更改收派时间', 'Pickup exception: the delivery time has been changed with customer approval.', 'registered'],
      ['服务商回传面单', 'Carrier has returned the waybill', 'in_transit'],
      ['包裹已出库，国际快递单号 EXAMPLE0000', 'The package has been dispatched from the warehouse, international express waybill number EXAMPLE0000', 'in_transit'],
      ['ARRIVAL_WAREHOUSE', 'Arrival Warehouse', 'in_transit'],
      ['LEAVE_WAREHOUSE', 'Leave warehouse', 'in_transit'],
      ['CENTER_ARRIVED', 'Center has arrived', 'in_transit'],
      ['CENTER_CHECK_WEIGHT', 'Center check weight', 'in_transit'],
      ['LINE_DELIVER_MAINLINE_SUCCESS', 'Line delivery main line success', 'in_transit'],
      ['HEAD_WAIT_PICKUP', 'Waiting for pickup from the supplier', 'registered'], ['HEAD_PICKUP', 'Picked up from the supplier', 'accepted'],
      ['HEAD_SIGN', 'Received at the warehouse', 'in_transit'], ['PAY_ONLINE', 'Shipping paid online', 'in_transit'],
      ['CENTER_CHARGE_CONFIRM_SUCCESS', 'Shipping charge confirmed', 'in_transit'], ['CENTER_OUTBOUND_SUCCESS', 'Sent out from the center', 'in_transit'],
      ['CENTER_DISPATCH', 'Dispatched from the center', 'in_transit'], ['LINE_RECEIVE_SUCCESS', 'Received by the shipping line', 'in_transit'],
      ['CARRIER_PICKUP', 'Handed to the carrier', 'in_transit'],
      ['航班起飞', 'Flight departure', 'in_transit'], ['Flight take off', 'Flight departure', 'in_transit'],
      ['航班到达', 'Flight arrival', 'in_transit'],
      ['航班已起飞', 'Flight has taken off', 'in_transit'], ['航班已到达', 'The flight has arrived', 'in_transit'],
      ['航班已起飞，实际航班号XX000，实际起飞时间2026-03-05，预计到达时间2026-03-06',
        'The flight has departed. Actual flight number: XX000. Actual departure time: 2026-03-05. Estimated arrival time: 2026-03-06.', 'in_transit'],
      ['航班已到达，实际航班号XX000，实际起飞时间2026-03-05，实际到达时间2026-03-06',
        'The flight has arrived; the actual flight number is XX000; the actual departure time is 2026-03-05; the actual arrival time is 2026-03-06', 'in_transit'],
      ['清关开始', 'Customs clearance begins', 'customs'], ['清关完成', 'Customs clearance completed', 'in_transit'],
      ['目的地清关开始', 'Customs clearance at the destination has started.', 'customs'],
      ['目的地清关完成', 'Customs clearance at the destination is complete.', 'in_transit'],
      ['清关', 'Customs clearance', 'customs'], ['包裹已配载航班', 'The package has been booked on a flight', 'in_transit'],
      ['货物等待中转', 'The package is waiting for transfer', 'in_transit'],
      ['末端承运商已提取', 'The last-mile carrier has picked up the package', 'in_transit'],
      ['末端承运商已提取，待送达', 'The last-mile carrier has picked up the package, which awaits delivery', 'in_transit'],
      ['安排投递', 'Arranged for delivery', 'out_for_delivery'],
      ['快件已签收', 'Delivered', 'delivered'],
    ]) {
      for (const words of [relayed!, english!]) {
        const own = read(answer([scan('2026-03-05T01:39:00.000Z', words)]), 'Ship24');
        expect(own.events, words).toMatchObject([{ description: english, stage }]);
        expect(own.last_status_text, words).toBe(english);
      }
      const coded = read(answer([generic('2026-03-05T01:39:24.000Z', relayed!)], { tracking_provider: '17TRACK' }), '17TRACK');
      expect(coded.events, relayed).toMatchObject([{ description: english, stage }]);
      expect(coded.current_stage, relayed).toBe(stage);
    }
  });

  it('leaves one row of a step an answer lists in two wordings', () => {
    const both = read(answer([scan('2026-03-05T08:40:00.000Z', '清关开始'), scan('2026-03-05T08:40:00.000Z', 'Customs clearance begins'),
      scan('2026-03-04T08:08:06.000Z', 'CENTER_CHECK_WEIGHT'), scan('2026-03-04T08:08:00.000Z', 'Center check weight')]), 'Ship24');
    expect(withoutRepeatedScans(withoutMinuteCopies(both)).events?.map(({ time, description }) => [time, description])).toEqual([
      ['2026-03-05T08:40:00.000Z', 'Customs clearance begins'], ['2026-03-04T08:08:06.000Z', 'Center check weight']]);
  });

  it("keeps two steps apart, a stage 17TRACK's own code gives, and other carriers' words", () => {
    // "Center dispatch" comes hours before the key CENTER_DISPATCH, and a key can share its minute with another step.
    const steps = answer([scan('2026-03-04T12:22:00.000Z', 'CENTER_DISPATCH'), scan('2026-03-04T09:46:00.000Z', 'Center dispatch')]);
    expect(withOneWording(steps, 'Ship24').events?.map((event) => event.description)).toEqual(['Dispatched from the center', 'Center dispatch']);
    const released = answer([{ ...generic('2026-03-05T08:40:00.000Z', '目的地清关完成'), stage: 'in_transit', provider_code: 'InTransit_CustomsReleased' }]);
    expect(withOneWording(released, '17TRACK').events).toMatchObject([{ description: 'Customs clearance at the destination is complete.',
      stage: 'in_transit', stage_source: 'carrier_map' }]);
    // The clearance done, filed under the code for one still under way, is a release all the same; its start under that code is not.
    const processing = (description: string): CarrierEvent => ({ ...generic('2026-03-05T08:40:00.000Z', description), stage: 'customs', provider_code: 'InTransit_CustomsProcessing' });
    for (const [description, stage] of [['清关完成', 'in_transit'], ['Customs clearance completed', 'in_transit'], ['清关开始', 'customs']] as const) {
      expect(read(answer([processing(description)]), '17TRACK').events, description).toMatchObject([{ stage }]);
    }
    const other = answer([scan('2026-03-05T08:40:00.000Z', '清关开始')], { discovered_carrier: 'aliexpress', reported_carriers: ['Cainiao'] });
    expect(withOneWording(other, 'Ship24')).toBe(other);
    const lastMile = answer([{ ...scan('2026-03-05T08:40:00.000Z', '清关开始'), reporting_carrier: 'Chronopost' }]);
    expect(withOneWording(lastMile, 'Ship24')).toBe(lastMile);
  });
});
