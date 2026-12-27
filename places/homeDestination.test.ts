import { describe, expect, it } from 'vitest';
import { finishAdapterAnswer } from '../core/adapter/run.js';
import type { CarrierEvent, CarrierResult } from '../core/result/index.js';

// Synthetic answers, newest scan first.
const scan = (stage: string, location?: string, more: Partial<CarrierEvent> = {}): CarrierEvent =>
  ({ time: '2026-01-05T10:00:00Z', description: `${stage} ${location ?? ''}`.trim(), stage, ...(location ? { location } : {}), ...more });
const answer = (events: CarrierEvent[], more: Partial<CarrierResult> = {}): CarrierResult =>
  ({ status: 'in_transit', current_stage: events[0]!.stage!, events, ...more });
const goingTo = (carrier: string, events: CarrierEvent[], more?: Partial<CarrierResult>) =>
  finishAdapterAnswer(carrier, answer(events, more)).destination_country;

describe('the destination of a network of one country', () => {
  it('is its country where the answer names none, with or without a placed scan', () => {
    expect(goingTo('sto', [scan('in_transit', '浙江省杭州市'), scan('accepted', '广东省深圳市')])).toBe('CN');
    expect(goingTo('total-express', [scan('in_transit')])).toBe('BR');
    expect(goingTo('straightship', [scan('out_for_delivery', 'Surrey, BC'), scan('accepted', 'Mississauga, ON')])).toBe('CA');
    expect(goingTo('straightship', [scan('returned', 'Surrey, BC')])).toBeUndefined();
    expect(goingTo('yunda', [scan('in_transit')], { receiver_address: '示例路1号\n杭州市' })).toBe('CN');
    expect(goingTo('zto', [scan('in_transit', '淮安转运中心'), scan('accepted', '天津北辰')])).toBe('CN');
  });

  it('is the country the answer names', () => {
    expect(goingTo('sto', [scan('in_transit', '广东省深圳市')], { destination_country: 'HK' })).toBe('HK');
    expect(finishAdapterAnswer('sto', answer([scan('in_transit')], { destination_country_name: 'Hong Kong' }))).not.toHaveProperty('destination_country');
  });

  it('is not told once a parcel left the country, and is for one that came in', () => {
    expect(goingTo('sto', [scan('in_transit', '香港'), scan('accepted', '广东省深圳市')])).toBeUndefined();
    expect(goingTo('yunda', [scan('in_transit', '广东省深圳市')], { receiver_address: '香港' })).toBeUndefined();
    expect(goingTo('spx-th', [scan('in_transit', 'Shenzhen, China')])).toBe('TH');
    expect(goingTo('spx-th', [scan('in_transit', 'Bangkok'), scan('accepted', 'Shenzhen, China')])).toBe('TH');
  });

  it('is not told for a parcel a transit warehouse sends on under another number', () => {
    for (const description of ['At the transit warehouse, which sends it on under a new number', '您的包裹已送达中转仓，将由中转仓换单发往目的地']) {
      expect(goingTo('zto', [scan('in_transit', '深圳', { description }), scan('accepted', '杭州')]), description).toBeUndefined();
    }
  });

  it('is not told on a return', () => {
    expect(goingTo('ekart', [scan('returned', 'Delhi'), scan('in_transit', 'Mumbai')])).toBeUndefined();
    expect(goingTo('ekart', [scan('exception', 'Delhi', { provider_leg: 'return' })])).toBeUndefined();
    expect(goingTo('total-express', [scan('exception', undefined, { return_state: 'under_way' })])).toBeUndefined();
    expect(goingTo('intelcom', [scan('in_transit')], { sender_name: null })).toBeUndefined();
    expect(goingTo('total-express', [scan('in_transit', undefined, { return_state: 'called_off' }), scan('exception', undefined, { return_state: 'under_way' })])).toBe('BR');
  });

  it('is not told for a network that also delivers abroad, nor for another country\'s service of the same company', () => {
    for (const carrier of ['deppon', 'gls-hu', 'blue-dart', 'econt', 'dragonfly-au', 'dragonfly-nl']) {
      expect(goingTo(carrier, [scan('in_transit')]), carrier).toBeUndefined();
    }
  });
});
