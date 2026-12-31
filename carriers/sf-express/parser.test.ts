import { describe, expect, it } from 'vitest';
import { viewerText } from '../../testing/viewerText.js';
import fixture from './fixtures/delivered.json' with { type: 'json' };
import { normalizeSfExpressNumber, parse } from './parser.js';
import { sfExpressEventStatus, sfExpressSummaryStatus } from './status.js';

const NUMBER = 'SF0000000000001';
const copy = () => structuredClone(fixture);

describe('SF Express public route parsing', () => {
  it('dates every scan on UTC+08:00, the newest as the last update and the delivery as delivered', () => {
    const result = parse(copy(), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Your express has been delivered',
      last_update: '2026-01-08T11:20:00+08:00', delivered_at: '2026-01-08T11:20:00+08:00', expected_delivery: null });
    expect(result.events).toHaveLength(6);
    expect(result.events?.[0]).toEqual({ time: '2026-01-08T11:20:00+08:00', description: 'Your express has been delivered', provider_code: '80', stage: 'delivered' });
    expect(result.events?.[1]?.stage).toBe('out_for_delivery');
    expect(result.events?.at(-1)?.time).toBe('2026-01-04T12:00:00+08:00');
    expect(result.events?.every((event) => event.local_time === undefined && event.time?.endsWith('+08:00'))).toBe(true);
    expect(result.last_update_local).toBeUndefined();
    expect(result.timezone).toBeUndefined();
  });

  it('reads a scan abroad, in Hong Kong or without a site on the same clock as a mainland one, in every season', () => {
    const value = copy(); const routes = value.result[0]!.routes;
    // A mainland site, Hong Kong, a site abroad on summer time, and a scan without a site.
    routes[0]!.zoneCode = '755XA'; routes[1]!.zoneCode = '852XA'; routes[2]!.zoneCode = 'LHR01R';
    routes[2]!.scanDateTime = '2026-07-06 15:00:00'; routes[3]!.scanDateTime = '2026-07-07 10:00:00';
    routes[4]!.scanDateTime = '2026-07-08 07:50:00'; routes[5]!.scanDateTime = '2026-07-08 11:20:00';
    delete (routes[3] as { zoneCode?: string }).zoneCode;
    const times = parse(value, NUMBER).events!.map((event) => event.time);
    expect(times).toEqual(['2026-07-08T11:20:00+08:00', '2026-07-08T07:50:00+08:00', '2026-07-07T10:00:00+08:00',
      '2026-07-06T15:00:00+08:00', '2026-01-05T14:00:00+08:00', '2026-01-04T12:00:00+08:00']);
  });

  it('gives a scan the same instant on every check, whatever the rest of the reply says', () => {
    const first = parse(copy(), NUMBER).events!;
    expect(parse(copy(), NUMBER).events).toEqual(first);
    const value = copy(); const shipment = value.result[0]!;
    shipment.mainlandToMainland = true; shipment.origin = 'Synthetic origin'; shipment.routes.reverse();
    shipment.routes.forEach((route) => { route.zoneCode = 'ZZZ99Z'; });
    shipment.routes.push({ ...shipment.routes[0]!, scanDateTime: '2026-01-09 08:00:00', opCode: '31', remark: 'Later movement' });
    const later = parse(value, NUMBER);
    expect(later.events!.slice(1)).toEqual(first);
    expect(later).toMatchObject({ last_update: '2026-01-09T08:00:00+08:00', delivered_at: '2026-01-08T11:20:00+08:00' });
  });

  it('keeps scans of one instant in the carrier\'s order', () => {
    const value = copy(); const routes = value.result[0]!.routes;
    routes[3]!.scanDateTime = routes[2]!.scanDateTime;
    expect(parse(value, NUMBER).events!.map((event) => event.provider_code)).toEqual(['80', '204', '14', '106', '30', '950']);
  });

  it('reads a delivery with an empty first part in brackets as delivered, signed by the name after it', () => {
    const value = copy(); const delivered = value.result[0]!.routes.find((route) => route.opCode === '80')!;
    delivered.remark = 'Delivered (，Example Person)';
    const result = parse(value, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', last_status_text: 'Delivered', signed_by: 'Example Person' });
    expect(result.events?.[0]).toMatchObject({ description: 'Delivered', stage: 'delivered' });
    // Brackets that name something else stay in the wording, and name nobody.
    delivered.remark = 'Delivered(collected from Hive Box). Thank you for using SF Express.';
    expect(parse(value, NUMBER)).not.toHaveProperty('signed_by');
    expect(parse(value, NUMBER).events?.[0]?.description).toBe(delivered.remark);
  });

  it('names the courier of the round with their number, and the third party who signed', () => {
    const value = copy(); const routes = value.result[0]!.routes;
    const round = routes.find((route) => route.opCode === '204')!; const delivered = routes.find((route) => route.opCode === '80')!;
    const named = (name: string, phone: string) => `The shipment has been handed over to and is being delivered by ${name} (contact number: ${phone}. `
      + 'Please answer the call at ease as your privacy is properly protected by "safety call"!)';
    round.remark = named('Example Courier', '00000000000');
    delivered.remark = 'Signed by 3rd party (Example Desk). Thank you for using SF Express.';
    const result = parse(value, NUMBER);
    expect(result).toMatchObject({ courier_name: 'Example Courier', courier_phone: '00000000000', signed_by: 'Example Desk' });
    expect(result.events?.map((event) => event.description)).toEqual(expect.arrayContaining([round.remark, delivered.remark]));
    for (const detail of ['Example Courier', '00000000000', 'Example Desk']) expect(viewerText(result)).not.toContain(detail);
    round.remark = named('Example Courier', '');
    expect(parse(value, NUMBER)).toMatchObject({ courier_name: 'Example Courier' });
    expect(parse(value, NUMBER)).not.toHaveProperty('courier_phone');
    delivered.remark = 'Signed by 3rd party. Thank you for using SF Express.';
    for (const remark of [named('the courier', '00000000000'), 'The shipment has been handed over to and is being delivered by the courier']) {
      round.remark = remark;
      const unnamed = parse(value, NUMBER);
      for (const field of ['courier_name', 'courier_phone', 'signed_by']) expect(unnamed, remark).not.toHaveProperty(field);
    }
    round.remark = named('Example Courier', '00000000000');
    // A parcel back at a site after the round has no courier yet.
    const later = structuredClone(value); later.result[0]!.signed = false;
    later.result[0]!.routes.splice(later.result[0]!.routes.findIndex((route) => route.opCode === '80'), 1,
      { ...round, scanDateTime: '2026-01-09 10:00:00', opCode: '208', remark: 'Status updated' });
    expect(parse(later, NUMBER).current_stage).toBe('in_transit');
    expect(parse(later, NUMBER)).not.toHaveProperty('courier_name');
    // The courier who takes the parcel back to the sender is not the recipient's.
    routes.splice(routes.indexOf(round), 0, { ...round, scanDateTime: '2026-01-08 07:00:00', opCode: '517',
      remark: "At the customer's request, the shipment return application has been submitted" });
    expect(parse(value, NUMBER)).not.toHaveProperty('courier_name');
  });

  it('dates no delivery before the parcel is delivered', () => {
    const value = copy(); value.result[0]!.signed = false; value.result[0]!.routes.pop();
    expect(parse(value, NUMBER)).toMatchObject({ status: 'out_for_delivery', last_update: '2026-01-08T07:50:00+08:00' });
    expect(parse(value, NUMBER).delivered_at).toBeUndefined();
    value.result[0]!.signed = true;
    expect(parse(value, NUMBER)).toMatchObject({ status: 'delivered', last_update: '2026-01-08T07:50:00+08:00' });
    expect(parse(value, NUMBER).delivered_at).toBeUndefined();
  });

  it('normalizes only supported public number formats', () => {
    expect(normalizeSfExpressNumber('sf 0000000000001')).toBe(NUMBER);
    expect(normalizeSfExpressNumber('1234-5678-9012')).toBe('123456789012');
    for (const value of ['', 'SF123', '1234567890123', 'SF0000000000001/other']) {
      expect(() => normalizeSfExpressNumber(value)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('requires one independently matching result and does not follow sibling identities', () => {
    const wrong = copy(); wrong.result[0]!.id = 'SF0000000000002';
    expect(() => parse(wrong, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const duplicate = copy(); duplicate.result.push(duplicate.result[0]!);
    expect(() => parse(duplicate, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const mixed = copy(); mixed.result.unshift(wrong.result[0]!);
    expect(parse(mixed, NUMBER).events).toHaveLength(6);
  });

  it('keeps an empty success envelope inconclusive', () => {
    expect(() => parse({ ...fixture, result: [] }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', reason: 'portal_not_found' }));
  });

  it('keeps verification failures and server errors distinct from unknown shipments', () => {
    expect(() => parse({ code: 1, result: null, detailMessage: 'Captcha  verification failure' }, NUMBER))
      .toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parse({ code: 70000, result: null }, NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parse({ code: 60000, result: null, detailMessage: '运单路由查询被管控' }, NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parse({ code: 500, result: null }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', reason: undefined }));
    for (const value of [null, [], {}, { ...fixture, success: false }, { ...fixture, result: [null] }]) {
      expect(() => parse(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('validates calendars, history shape and operation codes', () => {
    for (const scanDateTime of ['2026-02-30 10:00:00', '2026-01-02 25:00:00', '', '2026-01-01T00:00:00Z']) {
      const value = copy(); value.result[0]!.routes[0]!.scanDateTime = scanDateTime;
      expect(() => parse(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    for (const routes of [[], [null], [{ ...fixture.result[0]!.routes[0], opCode: '' }], [{ ...fixture.result[0]!.routes[0], remark: '' }]]) {
      expect(() => parse({ ...fixture, result: [{ ...fixture.result[0], routes }] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('classifies the codes whose remarks settle their stage, and only those', () => {
    for (const [code, reason, stage, status] of [
      ['208', '', 'in_transit', 'in_transit'], // In transit
      ['98', '', 'in_transit', 'in_transit'], // In transit
      ['649', '', 'in_transit', 'in_transit'], // Shipment in transit at a country or town
      ['310', '', 'in_transit', 'in_transit'], // A truck on a long-distance run near a city
      ['306', '', 'in_transit', 'in_transit'], // The truck held up by traffic, on the best route
      ['115', '', 'in_transit', 'in_transit'], // On the flight between two places
      ['116', '', 'in_transit', 'in_transit'], // A flight's stopover
      ['302', '', 'in_transit', 'in_transit'], // Departed for the next centre
      ['305', '', 'in_transit', 'in_transit'], // Arrived at a centre
      ['570', '', 'in_transit', 'in_transit'], // Vehicle departed, between two centres
      ['690', '', 'in_transit', 'in_transit'], // Departed on the way to a distribution centre
      ['691', '', 'in_transit', 'in_transit'], // Arrived at a distribution centre
      ['605', '', 'customs', 'in_transit'], // Under customs clearance
      ['16', '', 'customs', 'in_transit'], // Under customs clearance, please wait
      ['18', '', 'customs', 'in_transit'], // Under customs clearance, please wait patiently, before code 14's completion
      ['10', '', 'in_transit', 'in_transit'], // Departed from a transit place on a flight
      ['11', '', 'in_transit', 'in_transit'], // Arrived at a transit place off a flight
      ['1105', '', 'in_transit', 'in_transit'], // In transit at an airport or town, please wait
      ['1106', '', 'in_transit', 'in_transit'],
      ['1635', '', 'in_transit', 'in_transit'], // Security check passed at a centre, beside its loading scan
      ['1051', '', 'in_transit', 'in_transit'], // A drone took off between two stations
      ['1061', '', 'in_transit', 'in_transit'], // The drone landed
      ['70', '4', 'failed_attempt', 'exception'], // The receiver's address could not be reached
      ['70', '222', 'ready_for_pickup', 'out_for_delivery'], // Left at a post office or pickup point
      ['70', '5', 'out_for_delivery', 'out_for_delivery'], // The frontend's delivery-round group
      ['70', '65', 'out_for_delivery', 'out_for_delivery'],
    ] as const) {
      expect(sfExpressEventStatus(code, reason)).toEqual({ stage, status });
    }
    // Code 99 is read by its remark.
    expect(sfExpressEventStatus('99', '', 'The shipment is being returned')).toEqual({ stage: 'exception', status: 'exception' });
    expect(sfExpressEventStatus('99', '', 'The shipment is being forwarded')).toEqual({ stage: 'in_transit', status: 'in_transit' });
    for (const remark of ['', 'The shipment is being returned to the hub for sorting', 'Status updated']) expect(sfExpressEventStatus('99', '', remark)).toBeUndefined();
    // So is code 77: a parcel queuing for space on a flight.
    expect(sfExpressEventStatus('77', '', 'The shipment is queuing up for flight resources，please wait patiently')).toEqual({ stage: 'in_transit', status: 'in_transit' });
    // And code 72: the airline's allocation of space slows the parcel down, after its flight landed.
    for (const remark of ['Affected by airline allocation resource, the transit time will be increased . Please wait patiently,thank you for your understanding!',
      'Affected by airline allocation resource, the reference transit time will be increased . Please wait patiently,thank you for your understanding!']) {
      expect(sfExpressEventStatus('72', '', remark), remark).toEqual({ stage: 'in_transit', status: 'in_transit' });
    }
    // Or customs inspecting it.
    expect(sfExpressEventStatus('72', '', 'The parcel is inspecting or waiting for inspection, please wait patiently, thank you for your understanding!'))
      .toEqual({ stage: 'customs', status: 'in_transit' });
    expect(sfExpressEventStatus('72', '', 'Status updated')).toBeUndefined();
    // The return the customer asked for, accepted: an exception, whichever apostrophe the remark has.
    for (const remark of ['At the customer’s request, the shipment return application has been submitted and is currently under processing.',
      "At the customer's request, the shipment return application has been submitted"]) {
      expect(sfExpressEventStatus('517', '', remark), remark).toEqual({ stage: 'exception', status: 'exception' });
    }
    // The recipient's request to send it on to another address, accepted: still on its way, not a new acceptance.
    expect(sfExpressEventStatus('517', '', 'At the recipient’s request, the shipment forwarding application has been submitted and is currently '
      + 'under processing. We have accepted your request.')).toEqual({ stage: 'in_transit', status: 'in_transit' });
    expect(sfExpressEventStatus('517', '', 'Status updated')).toBeUndefined();
    // Code 125 in a Hive Box locker waits for the recipient, whatever its remark: SF's list says the courier put it there.
    expect(sfExpressEventStatus('125', '', 'The shipment has been delivered to HIVE BOXPlease pick up your shipment at 【示例丰巢柜】 with the pickup code.'))
      .toEqual({ stage: 'ready_for_pickup', status: 'out_for_delivery' });
    expect(sfExpressEventStatus('125', '', 'Status updated')).toEqual({ stage: 'ready_for_pickup', status: 'out_for_delivery' });
    // Code 657 at an SF CVS partner store waits there for the recipient; another remark is left unread.
    expect(sfExpressEventStatus('657', '', 'The shipment has been handed over to SF CVS (示例便利店). The CVS will contact you for delivery or '
      + 'self-pickup. Please keep the phone available.')).toEqual({ stage: 'ready_for_pickup', status: 'out_for_delivery' });
    expect(sfExpressEventStatus('657', '', 'Status updated')).toBeUndefined();
    // Code 658 is the recipient's collection there; another remark is left unread.
    expect(sfExpressEventStatus('658', '', 'The shipment has been claimed successfully')).toEqual({ stage: 'delivered', status: 'delivered' });
    expect(sfExpressEventStatus('658', '', 'Status updated')).toBeUndefined();
    // Code 33 back at SF's warehouse after a failed delivery, waiting for instructions, is a failed attempt; another remark is left unread.
    expect(sfExpressEventStatus('33', '', 'The shipment has been returned to SF warehouse due to unsuccessful delivery, waiting for handling '
      + 'instructions from customer')).toEqual({ stage: 'failed_attempt', status: 'exception' });
    expect(sfExpressEventStatus('33', '', 'Status updated')).toBeUndefined();
    // Its queue for a flight, worded as code 77's, is on its way.
    expect(sfExpressEventStatus('33', '', 'The shipment is queuing up for flight resources，please wait patiently')).toEqual({ stage: 'in_transit', status: 'in_transit' });
    // The shipment given up ends the delivery.
    expect(sfExpressEventStatus('33', '', 'The shipment has been abandoned')).toEqual({ stage: 'exception', status: 'exception' });
    expect(sfExpressEventStatus('77', '', 'Status updated')).toBeUndefined();
    // Papers the export or import still needs keep the parcel at customs.
    expect(sfExpressEventStatus('77', '', 'Export or import needed information still waiting to be provided or checked,Please wait patiently.')?.stage).toBe('customs');
    // Code 70 with a reason it does not know is read by its remark.
    for (const remark of [
      'The shipment has arrived at the warehouse and is waiting for inspection and acceptance. Please wait patiently.',
      'The customer service representative confirms the inbound service expenses or pays the service expenses in advance',
    ]) expect(sfExpressEventStatus('70', '', remark), remark).toEqual({ stage: 'out_for_delivery', status: 'out_for_delivery' });
    // A failed delivery's remark is a failed attempt, even under a reason the frontend groups with the round.
    expect(sfExpressEventStatus('70', '5', 'Delivery failed (as the receiver could not be reached due to unavailability/power-off/no signal). Delivery to be rescheduled.'))
      .toEqual({ stage: 'failed_attempt', status: 'exception' });
    // SF's list words code 70 as a delivery that did not succeed, so a reason it gives without a known remark is a failed attempt.
    expect(sfExpressEventStatus('70', '999')).toEqual({ stage: 'failed_attempt', status: 'exception' });
    // Code 99 needs a known remark, 70 a reason or a known remark.
    for (const [code, reason] of [['99', ''], ['70', ''], ['70_5', '']] as const) expect(sfExpressEventStatus(code, reason)).toBeUndefined();
    const value = copy(); value.result[0]!.signed = false; value.result[0]!.routes.pop();
    value.result[0]!.routes.push({ ...value.result[0]!.routes[0]!, scanDateTime: '2026-01-08 18:00:00', opCode: '70', stayWhyCode: '222',
      remark: 'The shipment has been placed at the self-pickup location, waiting for the customer to pick it up' });
    expect(parse(value, NUMBER)).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup' });
    value.result[0]!.routes.at(-1)!.opCode = '208';
    expect(parse(value, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });

  it('names the locker or the store where the parcel waits or was collected', () => {
    const LOCKER = 'The shipment has been delivered to HIVE BOXPlease pick up your shipment at 【示例丰巢柜】 with the pickup code.';
    const STORE = 'The shipment has been handed over to SF CVS (示例便利店). The CVS will contact you for delivery or self-pickup. Please keep the phone available.';
    const waiting = (opCode: string, remark: string) => {
      const value = copy(); const shipment = value.result[0]!; shipment.signed = false; shipment.routes.pop();
      shipment.routes.push({ ...shipment.routes[0]!, scanDateTime: '2026-01-08 10:00:00', opCode, remark });
      return value;
    };
    expect(parse(waiting('125', LOCKER), NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: '示例丰巢柜' });
    expect(parse(waiting('657', STORE), NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: '示例便利店' });
    expect(parse(waiting('125', LOCKER.replace('柜】', '柜，Address：示例路1号】')), NUMBER).pickup_point).toBe('示例丰巢柜\n示例路1号');
    // A store's address and phone in the same brackets: the phone is no part of where it stands.
    expect(parse(waiting('657', STORE.replace('便利店', '便利店，示例市示例镇示例路1号，示例超市隔壁，联系电话：13000000000')), NUMBER).pickup_point)
      .toBe('示例便利店\n示例市示例镇示例路1号，示例超市隔壁');
    const collected = waiting('125', LOCKER);
    collected.result[0]!.signed = true;
    collected.result[0]!.routes.push(copy().result[0]!.routes.at(-1)!);
    expect(parse(collected, NUMBER)).toMatchObject({ current_stage: 'delivered', pickup_point: '示例丰巢柜' });
    const back = waiting('125', LOCKER);
    back.result[0]!.routes.push({ ...back.result[0]!.routes[0]!, scanDateTime: '2026-01-09 10:00:00', opCode: '208', remark: 'Status updated' });
    expect(parse(back, NUMBER)).not.toHaveProperty('pickup_point');
    // Taken back to a site and delivered from there, no round between, or left at another point the remark does not name.
    const delivered = { ...copy().result[0]!.routes.at(-1)!, scanDateTime: '2026-01-10 10:00:00' };
    back.result[0]!.routes.push(delivered);
    back.result[0]!.signed = true;
    expect(parse(back, NUMBER)).toMatchObject({ current_stage: 'delivered' });
    expect(parse(back, NUMBER)).not.toHaveProperty('pickup_point');
    back.result[0]!.routes.splice(-1, 1, { ...delivered, opCode: '70', stayWhyCode: '222', remark: 'The shipment has been placed at the self-pickup location, waiting for the customer to pick it up' });
    back.result[0]!.signed = false;
    expect(parse(back, NUMBER)).toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(parse(back, NUMBER)).not.toHaveProperty('pickup_point');
  });

  it('does not turn warehouse dispatch, redirects, returns or ambiguous codes into delivery', () => {
    expect(sfExpressEventStatus('202', '')).toMatchObject({ status: 'in_transit' });
    expect(sfExpressEventStatus('626', '')).toMatchObject({ status: 'in_transit' });
    expect(sfExpressEventStatus('8000', '4')).toMatchObject({ status: 'exception', stage: 'returned' });
    expect(sfExpressEventStatus('8000', '')).toBeUndefined();
    expect(sfExpressEventStatus('8000', '__proto__')).toBeUndefined();
    expect(sfExpressEventStatus('612', '', 'Under customs clearance, please wait patiently.')).toMatchObject({ stage: 'customs' });
    expect(sfExpressSummaryStatus('__proto__', false)).toBeUndefined();
    expect(sfExpressSummaryStatus('4', true)).toMatchObject({ stage: 'returned' });
    expect(sfExpressSummaryStatus('99', true)).toMatchObject({ stage: 'in_transit' });
    const value = copy(); value.result[0]!.signed = false;
    value.result[0]!.routes = [{ ...value.result[0]!.routes[0]!, opCode: 'NEW_CODE', remark: 'Unrecognized movement' }];
    expect(parse(value, NUMBER)).toMatchObject({ status: 'unknown', last_status_text: 'Unrecognized movement' });
    expect(parse(value, NUMBER).events?.[0]!.stage).toBeUndefined();
    value.result[0]!.expressState = '99';
    expect(parse(value, NUMBER).status).toBe('in_transit');
    value.result[0]!.routes[0]!.opCode = '204';
    expect(parse(value, NUMBER).status).toBe('out_for_delivery');
  });

  it('drops proof-access rows and the reply’s personal detail fields, and keeps the names a remark gives', () => {
    const value = copy();
    value.result[0]!.routes[0]!.remark = 'Collected <a id="opr_phone" href="tel:000000000">Synthetic Person</a><script>private()</script>';
    value.result[0]!.routes[5]!.remark = 'Delivered to Synthetic Person';
    value.result[0]!.routes.push({ ...value.result[0]!.routes[5]!, remark: '<a href="https://example.invalid/private">AWB Info &amp; POD</a>', scanDateTime: '' });
    const result = parse({ ...value, recipient: 'Synthetic Person', proof: 'https://example.invalid/private' }, NUMBER);
    expect(result.events).toHaveLength(6);
    expect(result).toMatchObject({ last_status_text: 'Delivered to Synthetic Person' });
    expect(result.events!.map((event) => event.description)).toEqual(expect.arrayContaining(['Collected Synthetic Person', 'Delivered to Synthetic Person']));
    expect(result).not.toHaveProperty('receiver_name');
    expect(JSON.stringify(result)).not.toMatch(/private|opr_phone|zoneCode|promiseTime|waybillNo/);
  });

  it('keeps the English name of a site the English remark also names in Chinese', () => {
    const value = copy(); const routes = value.result[0]!.routes;
    routes[2]!.remark = 'The shipment has arrived at 【Sample Town】 and is ready for transportation to 【样本中转场99R（ZZ Sample Gateway 99R ）】';
    routes[3]!.remark = 'Arrived at 【样本营业点(Sample Point)】, then 【样本站】 and 【样本（站）】';
    const events = parse(value, NUMBER).events!;
    expect(events[3]).toMatchObject({
      description: 'The shipment has arrived at 【Sample Town】 and is ready for transportation to 【ZZ Sample Gateway 99R】',
      provider_code: fixture.result[0]!.routes[2]!.opCode,
    });
    // A site without an English name keeps its Chinese one.
    expect(events[2]?.description).toBe('Arrived at 【Sample Point】, then 【样本站】 and 【样本（站）】');
    // The first site a remark names is its scan's.
    expect(events[3]?.location).toBe('Sample Town');
    expect(events[2]?.location).toBe('Sample Point');
  });

  it("places a scan that names no site at the one another scan names under the same site code, on SF's own network alone", () => {
    const value = copy(); const [first] = value.result[0]!.routes;
    const scan = (scanDateTime: string, opCode: string, zoneCode: string, remark: string) => ({ ...first!, scanDateTime, opCode, zoneCode, remark });
    const placed = (...routes: ReturnType<typeof scan>[]) => {
      value.result[0]!.routes = routes;
      return parse(value, NUMBER).events!.map((event) => [event.provider_code, event.location]);
    };
    const pickup = scan('2026-01-04 12:00:00', '950', '579WB01A', 'The shipment has been collected by SF Express');
    const loaded = scan('2026-01-04 13:00:00', '30', '579WB01A', 'Shipment loaded at 【Sample Shop】, prepare to send to 【Sample Hub】');
    const position = scan('2026-01-05 03:00:00', '310', '563', '车辆正在长途运输中，车辆临近【样本市】，请您放心');
    const arrived = scan('2026-01-06 07:00:00', '31', '755CB', 'The shipment has arrived at 【Sample Station】');
    const round = scan('2026-01-06 08:00:00', '204', '755CB', 'Your shipment is being delivered by Example Courier (contact number: 000. Please answer the call)');
    const delivery = scan('2026-01-06 09:00:00', '80', '755CB', 'Your express has been delivered');
    expect(placed(pickup, loaded, position, arrived, round, delivery)).toEqual([['80', 'Sample Station'], ['204', 'Sample Station'],
      ['31', 'Sample Station'], ['310', '样本市'], ['30', 'Sample Shop'], ['950', 'Sample Shop']]);
    // A pickup that names its courier in the brackets is at its site too, and the remark keeps the courier.
    const collected = { ...pickup, remark: 'The shipment has been collected by SF Express【样本人，tel：00000000000】' };
    expect(placed(collected, loaded)).toEqual([['30', 'Sample Shop'], ['950', 'Sample Shop']]);
    expect(placed(collected)).toEqual([['950', undefined]]);
    expect(placed(scan('2026-01-05 03:00:00', '31', '972A', 'The shipment has arrived at 【IL,TEL AVIV Gateway】'))).toEqual([['31', 'IL,TEL AVIV Gateway']]);
    // Nothing is made up: another site of the same town, a truck's position and a locker name no site.
    const locker = scan('2026-01-06 08:30:00', '125', '755CC', 'The shipment has been placed to HIVE BOX. Please pick up your shipment at 【Sample Locker】 with the pickup code.');
    expect(placed(pickup, { ...position, zoneCode: '579' }, { ...arrived, zoneCode: '755CA' }, { ...round, zoneCode: '755CC' }, locker))
      .toEqual([['125', 'Sample Locker'], ['204', undefined], ['31', 'Sample Station'], ['310', '样本市'], ['950', undefined]]);
    // Abroad a delivery keeps the code of the partner's depot, wherever it was made.
    expect(placed({ ...arrived, zoneCode: 'LHR100A' }, { ...delivery, zoneCode: 'LHR100A' })).toEqual([['80', undefined], ['31', 'Sample Station']]);
    // The first name a site had stays its name.
    expect(placed(loaded, pickup, scan('2026-01-04 14:00:00', '36', '579WB01A', 'The shipment has departed from 【Sample Shop 2】'))[2]).toEqual(['950', 'Sample Shop']);
  });

  it('places a line-haul departure at the first town its square brackets name', () => {
    const value = copy(); const routes = value.result[0]!.routes;
    routes[1]!.opCode = '105'; routes[1]!.remark = 'The shipment departs from [Shanghai] and is bound for [Los Angeles]';
    routes[2]!.opCode = '1635'; routes[2]!.remark = '[Security check] The shipment has passed the security check';
    expect(parse(value, NUMBER).events!.filter((event) => ['105', '1635'].includes(event.provider_code!)).map((event) => [event.provider_code, event.location]))
      .toEqual([['1635', undefined], ['105', 'Shanghai']]);
  });

  it('reads the remarks SF words in Chinese only in English, keeping their places', () => {
    const value = copy(); const routes = value.result[0]!.routes;
    const flight = '快件在【样本城】飞往【Sample Hub】航班上，已起飞。';
    routes[1]!.opCode = '105';
    routes[1]!.remark = `${flight}为保障时效，我们已为您配置邻近机场城市的最优航班资源发运，时效更优，安全无忧。`;
    routes[2]!.opCode = '310'; routes[2]!.remark = '车辆正在长途运输中，车辆临近【样本市】，距离下一站约【120】KM，请您放心';
    routes[3]!.opCode = '36'; routes[3]!.remark = '快件离开 【Sample Point】，已在发往样本中转场的路上';
    routes[4]!.opCode = '310'; routes[4]!.remark = '车辆正在长途运输中，车辆临近【样本市】，请您放心';
    const events = parse(value, NUMBER).events!;
    expect(events.slice(1, 5).map((event) => [event.provider_code, event.description, event.location, event.stage])).toEqual([
      ['310', 'The vehicle is on a long-distance run, near 【样本市】.', '样本市', 'in_transit'],
      ['36', 'The shipment has departed from 【Sample Point】 and is on its way to 样本中转场', 'Sample Point', 'in_transit'],
      ['310', 'The vehicle is on a long-distance run, near 【样本市】, about 【120】 km from the next station.', '样本市', 'in_transit'],
      ['105', 'The shipment is on the flight from 【样本城】 to 【Sample Hub】, and the flight has taken off. To keep to the delivery time, '
        + 'we have sent it on the best flight from a nearby airport city.', '样本城', 'in_transit'],
    ]);
    // The flight without the note, and a remark of another wording, as SF gives it.
    routes[1]!.remark = flight; routes[2]!.remark = '车辆正在长途运输中，请耐心等待';
    const plain = parse(value, NUMBER).events!;
    expect(plain[4]?.description).toBe('The shipment is on the flight from 【样本城】 to 【Sample Hub】, and the flight has taken off.');
    expect(plain[3]?.description).toBe('车辆正在长途运输中，请耐心等待');
  });

  it("marks the truck's position on a long-distance run (310) as a timed position, and no other scan", () => {
    const value = copy(); const routes = value.result[0]!.routes;
    routes[2]!.opCode = '310'; routes[2]!.remark = '车辆正在长途运输中，车辆临近【样本市】，距离下一站约【120】KM，请您放心';
    routes[3]!.opCode = '310'; routes[3]!.remark = 'The vehicle is on a long-distance run, near 【Sample City】.';
    const events = parse(value, NUMBER).events!;
    expect(events.filter((event) => event.timed_position).map((event) => event.provider_code)).toEqual(['310', '310']);
    expect(events.filter((event) => event.provider_code !== '310').every((event) => !('timed_position' in event))).toBe(true);
  });

  it('reads the airport cities abroad a flight remark names in Chinese in English, and places a take-off at its first airport', () => {
    const value = copy(); const routes = value.result[0]!.routes;
    routes[1]!.remark = 'The shipment flight temporary stopped in【安克雷奇】, and it will departure to 【罗克福德】 soon.';
    routes[2]!.remark = 'The package is on 【a flight from to , with a stopover at ANC01R 】and has already taken off.';
    routes[3]!.remark = 'The package is on 【a flight from 中国香港国际机场 to 迈阿密国际机场, with a stopover at 安克雷奇国际机场 】and has already taken off.';
    routes[4]!.remark = 'Shipment loaded at 【安克雷奇样本店】, prepare to send to 【罗克福德】';
    const events = parse(value, NUMBER).events!;
    expect(events.slice(1, 5).map((event) => [event.description, event.location])).toEqual([
      ['Shipment loaded at 【安克雷奇样本店】, prepare to send to 【Rockford】', '安克雷奇样本店'],
      ['The package is on 【a flight from Hong Kong International Airport to Miami International Airport, with a stopover at '
        + 'Anchorage International Airport 】and has already taken off.', 'Hong Kong International Airport'],
      ['The package is on a flight and has already taken off.', undefined],
      ['The shipment flight temporary stopped in【Anchorage】, and it will departure to 【Rockford】 soon.', 'Anchorage'],
    ]);
    routes[3]!.remark = 'The package is on 【a flight from 洛杉矶国际机场 to 样本国际机场, with a stopover at 仁川国际机场 】and has already taken off.';
    routes[4]!.remark = 'The package is on 【a flight from 样本国际机场 to 列日机场, with a stopover at 特拉维夫本古里安机场 】and has already taken off.';
    expect(parse(value, NUMBER).events!.slice(1, 3).map((event) => [event.description, event.location])).toEqual([
      ['The package is on 【a flight from 样本国际机场 to Liège Airport, with a stopover at Tel Aviv Ben Gurion Airport 】and has already taken off.', '样本国际机场'],
      ['The package is on 【a flight from Los Angeles International Airport to 样本国际机场, with a stopover at '
        + 'Incheon International Airport 】and has already taken off.', 'Los Angeles International Airport'],
    ]);
  });

  it("keeps a courier's name and number and a service point's address in the remark, and places it without them", () => {
    const value = copy(); const routes = value.result[0]!.routes;
    routes[2]!.remark = 'The shipment has arrived at【Sample Service Point，Address：样本区样本路1号A1-A9）】';
    routes[3]!.remark = 'Arrived at 【样本营业点（Sample Point，Address：样本路2号）】';
    routes[1]!.remark = 'The shipment has been handed over to and is being delivered by 样本人 (contact number: 00000000000. '
      + 'Please answer the call at ease as your privacy is properly protected by "safety call"!)';
    const events = parse(value, NUMBER).events!;
    expect(events[3]).toMatchObject({ description: 'The shipment has arrived at【Sample Service Point，Address：样本区样本路1号A1-A9）】', location: 'Sample Service Point' });
    expect(events[2]).toMatchObject({ description: 'Arrived at 【样本营业点（Sample Point，Address：样本路2号）】', location: 'Sample Point' });
    expect(events[4]?.description).toBe('The shipment has been handed over to and is being delivered by 样本人 (contact number: 00000000000. '
      + 'Please answer the call at ease as your privacy is properly protected by "safety call"!)');
    expect(events[4]).not.toHaveProperty('location');
  });

  it("reads the codes of SF's list the frontend leaves out: an inspection, a store's shelf, a round that failed and a parcel sent back", () => {
    const stages = Object.fromEntries(['619', '130', '833', '128', '631', '655', '147'].map((code) => [code, sfExpressEventStatus(code, '')?.stage]));
    expect(stages).toEqual({ 619: 'customs', 130: 'ready_for_pickup', 833: 'failed_attempt', 128: 'delivered', 631: 'exception', 655: 'accepted', 147: 'in_transit' });
    // A record without a step of the parcel.
    expect(sfExpressEventStatus('135', '')).toBeUndefined();
  });

  it('drops the address and the flight SF leaves empty in a remark, and keeps a flight with one airport', () => {
    const value = copy(); const routes = value.result[0]!.routes;
    routes[1]!.remark = 'The shipment has arrived at【样本营业部05S（US Sampleville Business Station05S），Address：】';
    routes[2]!.remark = 'The shipment has arrived at【 Sample service point ，Address：】';
    routes[3]!.remark = 'The package is on 【a flight from to , with a stopover at ANC01R 】and has already taken off.';
    routes[4]!.remark = 'The package is on 【a flight from Sample Airport to , with a stopover at ANC01R 】and has already taken off.';
    expect(parse(value, NUMBER).events!.slice(1, 5).map((event) => [event.description, event.location])).toEqual([
      ['The package is on 【a flight from Sample Airport to , with a stopover at ANC01R 】and has already taken off.', 'Sample Airport'],
      ['The package is on a flight and has already taken off.', undefined],
      ['The shipment has arrived at【 Sample service point】', 'Sample service point'],
      ['The shipment has arrived at【US Sampleville Business Station05S】', 'Sampleville Business Station05S, US'],
    ]);
  });

  it('names no place for a remark about a person, a number or a time in brackets or a delivery', () => {
    const value = copy(); const routes = value.result[0]!.routes;
    routes[2]!.remark = 'Out for delivery by courier 【Synthetic Person】';
    routes[3]!.remark = 'About 【120】 km to the next station';
    routes[1]!.remark = 'Shipment loaded at 【Sample Hub】, prepare to send to next station';
    routes[0]!.remark = 'Due to long transportation distance, we will update your shipment status at 【22日凌晨】. Please rest assured.';
    routes[0]!.zoneCode = '755XB';
    const events = parse(value, NUMBER).events!;
    expect(events[3]).not.toHaveProperty('location');
    expect(events[2]).not.toHaveProperty('location');
    expect(events[4]?.location).toBe('Sample Hub');
    expect(events[5]).toMatchObject({ description: routes[0]!.remark });
    expect(events[5]).not.toHaveProperty('location');
    expect(events[0]).not.toHaveProperty('location');
  });

  it("leaves a depot's code out of the place a remark waits in transit at", () => {
    const value = copy(); const route = value.result[0]!.routes[2]!;
    const place = (waited: string) => {
      route.remark = `Shipment in transit at ${waited}, please wait in patience`;
      const event = parse(value, NUMBER).events!.find(({ description }) => description === route.remark);
      expect(event, waited).toBeDefined();
      return event!.location;
    };
    expect(place('NL,Sample Town,NL0001')).toBe('Sample Town, NL');
    expect(place('FR,Sample Town,FR0002')).toBe('Sample Town, FR');
    expect(place('PT,Sample Town,PT P03')).toBe('Sample Town, PT');
    expect(place('PT,Sample Town,P03')).toBe('Sample Town, PT');
    expect(place('DE,DE 004')).toBe('DE');
    // A depot with a name, and a town with a number, stay.
    expect(place('US,SAMPLE TOWN,LAX HUB')).toBe('LAX HUB, SAMPLE TOWN, US');
    expect(place('ES,Sample Town 21')).toBe('Sample Town 21, ES');
  });

  it('names the place a remark waits in transit at without brackets, town first, and no place for a country given twice', () => {
    const value = copy(); const routes = value.result[0]!.routes;
    routes[2]!.remark = 'Shipment in transit at AU,SAMPLE TOWN, please wait in patience';
    routes[3]!.remark = 'Shipment in transit at AU,AU, please wait in patience';
    routes[1]!.remark = 'The shipment has arrived at the transit place【AU,AU】, flight arrival';
    routes[0]!.zoneCode = '755XB';
    const events = parse(value, NUMBER).events!;
    expect(events[3]).toMatchObject({ description: 'Shipment in transit at AU,SAMPLE TOWN, please wait in patience', location: 'SAMPLE TOWN, AU' });
    expect(events[2]).toMatchObject({ description: 'Shipment in transit at AU,AU, please wait in patience' });
    expect(events[2]).not.toHaveProperty('location');
    expect(events[4]).not.toHaveProperty('location');
    // An operation centre's departure and arrival name it without brackets; another code's remark names none so.
    Object.assign(routes[2]!, { opCode: '302', remark: 'The shipment has departed from 样本国际件操作中心 ,has been sent to CN Sample Province Sample Parcels Center' });
    Object.assign(routes[3]!, { opCode: '305', remark: 'The shipment has arrived atCN Sample Province Sample Parcels Center' });
    Object.assign(routes[1]!, { opCode: '31', remark: 'The shipment has arrived at the next station' });
    routes[0]!.remark = 'Shipment in transit at US,EX,Sample Town, please wait in patience';
    routes[4]!.remark = 'Shipment in transit at Sample Town, please wait in patience';
    const centres = parse(value, NUMBER).events!;
    expect(centres[3]).toMatchObject({ description: routes[2]!.remark, location: '样本国际件操作中心' });
    expect(centres[2]).toMatchObject({ description: routes[3]!.remark, location: 'Sample Province Sample Parcels Center, CN' });
    expect(centres[4]).not.toHaveProperty('location');
    expect(centres[5]).toMatchObject({ description: routes[0]!.remark, location: 'Sample Town, EX, US' });
    expect(centres[1]).toMatchObject({ description: routes[4]!.remark, location: 'Sample Town' });
  });

  it('names no place for a node SF names by country and node code alone, and keeps the scan', () => {
    const value = copy(); const routes = value.result[0]!.routes;
    routes[2]!.remark = 'The shipment has arrived at 【ZZ CB Subcontractor01AB】';
    routes[3]!.remark = 'Shipment loaded at 【ZZ CB 02A】, prepare to send to next station';
    routes[1]!.remark = 'The shipment has arrived at 【ZZ Sample Town Subcontractor 03A】';
    const events = parse(value, NUMBER).events!;
    expect(events[3]).toMatchObject({ description: routes[2]!.remark });
    expect(events[3]).not.toHaveProperty('location');
    expect(events[2]).toMatchObject({ description: routes[3]!.remark });
    expect(events[2]).not.toHaveProperty('location');
    expect(events[4]?.location).toBe('Sample Town Subcontractor 03A, ZZ');
  });

  it('reads customs clearance before the first flight as the export clearance, in transit, and customs after it as customs', () => {
    const value = copy(); const routes = value.result[0]!.routes;
    const scan = (scanDateTime: string, opCode: string, remark: string) => ({ ...routes[0]!, scanDateTime, opCode, remark });
    value.result[0]!.routes = [
      scan('2026-01-04 12:00:00', '950', 'The shipment has been collected by SF Express'),
      scan('2026-01-05 11:38:36', '605', 'Under customs clearance, please wait patiently.'),
      scan('2026-01-05 12:10:00', '77', 'Export or import needed information still waiting to be provided or checked,Please wait patiently.'),
      scan('2026-01-05 19:44:00', '105', 'The package is on a flight and has already taken off.'),
      scan('2026-01-07 09:00:00', '605', 'Under customs clearance, please wait patiently.'),
    ];
    expect(parse(value, NUMBER).events!.map((event) => [event.provider_code, event.stage])).toEqual([
      ['605', 'customs'], ['105', 'in_transit'], ['77', 'in_transit'], ['605', 'in_transit'], ['950', 'accepted']]);
    // Without a later flight, a clearance may be an import by road: it stays customs.
    value.result[0]!.routes = value.result[0]!.routes.slice(0, 2);
    Object.assign(value.result[0]!, { expressState: '99', signed: false });
    expect(parse(value, NUMBER)).toMatchObject({ current_stage: 'customs', events: [{ provider_code: '605', stage: 'customs' }, {}] });
  });

  it("reads SF's estimate on the scans' clock while its promise holds, and its service, but not the end of the day it is asked on", () => {
    const value = copy(); const [shipment] = value.result;
    shipment!.routes = shipment!.routes.slice(0, 3);
    Object.assign(shipment!, { signed: false, delay: false, productCode: 'SE0001', productName: 'SF Standard Express' });
    const ask = (terms: Record<string, unknown> | null, readAt: string) => {
      Object.assign(shipment!, { pisDeliveryTm: terms });
      return parse(value, NUMBER, Date.parse(readAt));
    };
    const terms = { queryPromise: '2026-01-09 12:00:00', promiseTime: '2026-01-09 06:59:00' };
    expect(ask(terms, '2026-01-07T09:00:00Z')).toMatchObject({ current_stage: 'in_transit', expected_delivery: '2026-01-09T12:00:00+08:00', service_name: 'SF Standard Express' });
    // SF can add its offset to the time.
    expect(ask({ ...terms, queryPromise: '2026-01-09 12:00:00+08:00' }, '2026-01-07T09:00:00Z').expected_delivery).toBe('2026-01-09T12:00:00+08:00');
    // Past the promise, or out for delivery before it, the estimate is the end of whatever day it is asked on.
    const rolling = { ...terms, queryPromise: '2026-01-14 18:00:00' };
    expect(ask(rolling, '2026-01-14T02:00:00Z').expected_delivery).toBeNull();
    expect(ask({ queryPromise: '2026-01-08 18:00:00', promiseTime: '2026-01-10 07:00:00' }, '2026-01-07T21:45:00Z').expected_delivery).toBeNull();
    expect(ask({ queryPromise: '2026-01-08 18:00:00', promiseTime: '2026-01-08 18:00:00' }, '2026-01-07T21:45:00Z').expected_delivery).toBe('2026-01-08T18:00:00+08:00');
    // The day's other slots roll the same way, and after the last one the next noon; earlier in the day that noon is an estimate.
    for (const [queryPromise, readAt] of [['2026-01-08 12:00:00', '2026-01-08T01:00:00Z'], ['2026-01-08 20:00:00', '2026-01-08T11:00:00Z'],
      ['2026-01-08 22:00:00', '2026-01-08T11:27:00Z'], ['2026-01-09 12:00:00', '2026-01-08T15:58:00Z']] as const) {
      expect(ask({ queryPromise, promiseTime: '2026-01-10 07:00:00' }, readAt).expected_delivery, `${queryPromise} at ${readAt}`).toBeNull();
    }
    expect(ask({ queryPromise: '2026-01-09 12:00:00', promiseTime: '2026-01-10 07:00:00' }, '2026-01-08T10:00:00Z').expected_delivery).toBe('2026-01-09T12:00:00+08:00');
    expect(ask(terms, '2026-01-12T02:00:00Z').expected_delivery).toBeNull();
    for (const missing of [null, {}, { ...terms, queryPromise: '' }, { ...terms, queryPromise: '2026-02-30 12:00:00' }, { ...terms, promiseTime: null }]) {
      expect(ask(missing, '2026-01-07T09:00:00Z').expected_delivery).toBeNull();
    }
    // SF is working the estimate out again.
    Object.assign(shipment!, { delay: true });
    expect(ask(rolling, '2026-01-14T02:00:00Z')).toMatchObject({ expected_delivery: null, expected_delivery_withdrawn: true });
    // A parcel on its way back has none, and a shipment without a product no service.
    Object.assign(shipment!, { delay: false, expressState: '4', productCode: '' });
    expect(ask(rolling, '2026-01-14T02:00:00Z')).toMatchObject({ current_stage: 'returned', expected_delivery: null });
    expect(parse(value, NUMBER)).not.toHaveProperty('service_name');
  });

  it('reads the scans after SF turns the parcel back as the way back to the sender', () => {
    const value = copy(); const [shipment] = value.result; const routes = shipment!.routes;
    const scan = (day: string, opCode: string, remark: string) => ({ scanDateTime: `2026-01-${day} 09:00:00`, remark, zoneCode: '755XA', opCode, stayWhyCode: '' });
    const back = [...routes.slice(0, 5), scan('09', '99', 'The shipment is being returned'), scan('10', '204', 'Out for delivery')];
    Object.assign(shipment!, { signed: false, expressState: '99', routes: back, pisDeliveryTm: { queryPromise: '2026-01-12 12:00:00', promiseTime: '2026-01-12 06:59:00' } });
    const moving = parse(value, NUMBER, Date.parse('2026-01-10T09:00:00Z'));
    expect(moving).toMatchObject({ status: 'exception', current_stage: 'exception', expected_delivery: null });
    expect(moving.events!.slice(0, 3).map((event) => event.stage)).toEqual(['exception', 'exception', 'out_for_delivery']);
    // The customer's request, accepted, is no return under way yet; the move after it is.
    Object.assign(shipment!, { routes: [...routes.slice(0, 5), scan('09', '517', "At the customer's request, the shipment return application has been submitted"),
      scan('10', '30', 'Shipment has been loaded')] });
    expect(parse(value, NUMBER).events!.slice(0, 2).map((event) => [event.provider_code, event.stage, event.return_state])).toEqual([
      ['30', 'exception', 'under_way'], ['517', 'exception', undefined]]);
    // Signed for at the sender's.
    Object.assign(shipment!, { signed: true, expressState: '100', routes: [...back, scan('11', '80', 'Your express has been delivered')] });
    const home = parse(value, NUMBER);
    expect(home).toMatchObject({ status: 'exception', current_stage: 'returned', events: [{ stage: 'returned' }, {}, {}, {}, {}, {}, {}, {}] });
    expect(home).not.toHaveProperty('delivered_at');
  });

  it('bounds retained and inspected scans, deduplicates exact repeats and sorts like the portal', () => {
    const value = copy(); value.result[0]!.routes.reverse(); value.result[0]!.routes.push(value.result[0]!.routes[0]!);
    expect(parse(value, NUMBER).events).toHaveLength(6);
    expect(parse(value, NUMBER).history_truncated).toBeUndefined();
    const full = Array.from({ length: 100 }, (_, i) => ({ ...value.result[0]!.routes[0]!, remark: `Movement ${i}`, opCode: '31' }));
    value.result[0]!.routes = full;
    expect(parse(value, NUMBER).events).toHaveLength(100);
    expect(parse(value, NUMBER).history_truncated).toBeUndefined();
    value.result[0]!.routes = Array.from({ length: 110 }, (_, i) => ({ ...full[0]!, remark: `Movement ${i}` }));
    expect(parse(value, NUMBER)).toMatchObject({ history_truncated: true });
    expect(parse(value, NUMBER).events).toHaveLength(100);
    value.result[0]!.routes = Array.from({ length: 501 }, () => value.result[0]!.routes[0]!);
    expect(() => parse(value, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});
