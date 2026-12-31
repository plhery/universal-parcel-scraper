import { describe, expect, it } from 'vitest';
import { finishAdapterAnswer } from '../adapter/run.js';
import type { CarrierResult } from './index.js';
import { readWaiting } from './waiting.js';

const scan = (time: string, description: string, stage = 'ready_for_pickup', more = {}) => ({ time, description, stage, stage_source: 'carrier_map', ...more });
const answer = (events: unknown[], more = {}) => {
  const { pickup_point, pickup_deadline } = finishAdapterAnswer('sxw-express', { current_stage: 'ready_for_pickup', events, ...more });
  return [pickup_point, pickup_deadline];
};
const NOTICE = 'Votre envoi est disponible en point de retrait. Il y sera conservé pendant 15 jours calendaires et sera remis au destinataire.';

describe('a waiting parcel whose scans name its point or last day', () => {
  it('takes the point from the sentences that name one', () => {
    for (const [description, point] of [
      ['The parcel has been delivered to 【Example Shop】. Please collect your parcel promptly at 【1 Example Street】 using your pickup code. If you have any questions, please contact the pickup point at 【】.', 'Example Shop\n1 Example Street'],
      ['Arrived, The parcel has been delivered to 【】. Please collect your parcel promptly at 【1 Example Street】 using your pickup code.', '1 Example Street'],
      ['Arrived at pickup location->Name:Example Kiosk,CityName:Exampletown,StreetName:Example 17,HouseNumber:,ZipCode:0,OpeningHours:09:00-13:00', 'Example Kiosk\nExample 17, Exampletown'],
      ['The shipment is available for pickup at retail outlet Beispielallee 17 99999 Beispielstadt.', 'Beispielallee 17 99999 Beispielstadt'],
      ['The parcel has arrived at SuperEksempel Eksempelvej.', 'SuperEksempel Eksempelvej'],
      ['Awaiting collection at Exampletown Post Office Parcel Locker', 'Exampletown Post Office Parcel Locker'],
      ['Awaiting consignee collection from Punct Exemplu 28', 'Punct Exemplu 28'],
      ['Your parcel arrived at 【EXA-Example】. Please come to collect with the Pick-Up Code.', 'EXA-Example'],
      ['Ready For Collection (Received at PostNet - Example Mall)', 'PostNet - Example Mall'],
      ['Delivered to pickup point, Venipak locker, Example pakomāts, Exampletown', 'Example pakomāts, Exampletown'],
      ['AVAILABLE FOR PICKUP (Objeto aguardando retirada no endereço indicado SC RUA EXEMPLO 1 CENTRO)', 'SC RUA EXEMPLO 1 CENTRO'],
      ['סניף דוגמה, דוגמה - נשלח מסרון הגעה ליחידה', 'סניף דוגמה, דוגמה'],
      ['您的快件已到达【示例校园服务站】，联系电话：，请凭取件码及时取件。', '示例校园服务站'],
      ['您的快件已派送至【示例驿站02号】，自提点，请您凭取件码领取快件', '示例驿站02号'],
      ['您的快件已送达至【菜鸟驿站(示例街3号店)】，快递员示例，联系电话：，营业部电话：', '菜鸟驿站(示例街3号店)'],
      ['您的快件已在【示例校园服务站】存放超24小时，请凭取件码尽快取件', '示例校园服务站'],
    ]) expect(answer([scan('2030-01-03T10:00:00+01:00', description!)]), description).toEqual([point, undefined]);
    for (const description of ['The parcel has been delivered to 【】. Please collect your parcel promptly at 【】 using your pickup code.',
      'The shipment is available for pick-up from the retail outlet as of now.', 'The parcel has arrived at the delivery point.', 'Awaiting collection at Service Hub',
      'AVAILABLE FOR PICKUP (Objeto aguardando retirada no endereço indicado)',
      '您的快件已到达【示例服务站】，准备装车', '您的快件已送达至【本人】，快递员示例，联系电话：', '您的快件已送达至【家门口】，感谢使用']) expect(answer([scan('2030-01-03T10:00:00+01:00', description)]), description).toEqual([undefined, undefined]);
  });

  it('takes the street a locker scan has as its place', () => {
    for (const [description, location, point] of [
      ['DELIVERED_TO_LOCKER', 'Esimerkkikatu 9', 'Esimerkkikatu 9'], ['Delivered to the parcel locker', 'Vanha esimerkkitie 12 B', 'Vanha esimerkkitie 12 B'],
      ['DELIVERED_TO_LOCKER', 'VANTAA, VANTAA, FI', undefined], ['DELIVERED_TO_LOCKER', undefined, undefined], ['Ready for collection', 'Esimerkkikatu 9', undefined],
    ]) expect(answer([scan('2030-01-03T10:00:00+01:00', description!, undefined, { location })]), `${description} ${location}`).toEqual([point, undefined]);
  });

  it('counts the last day from the scan that gives a delay, in Paris, and keeps the earliest', () => {
    for (const [description, day] of [
      [NOTICE, '2030-01-18'], ['5 days left to pick up the parcel from the Locker', '2030-01-08'], ['5 jours restants pour retirer le colis en Point Relais', '2030-01-08'],
      ['7 días restantes para retirar el paquete en Punto Pack', '2030-01-10'], ['Dispõe de 11 dias para levantar a sua encomenda no Ponto Pack', '2030-01-14'],
      ["It's waiting to be collected., Please collect your parcel from the InPost Point within 3 days.", '2030-01-06'],
      ['Kept at the branch until and including January 6th', '2030-01-06'],
      ['Die Sendung liegt in der Hermes Box max. 72 Stunden zur Abholung bereit.', '2030-01-06T10:00:00+01:00'],
      ['Reminder of a pending parcel. You still have 12 hours to collect the parcel from the parcel machine.', '2030-01-03T22:00:00+01:00'],
    ]) expect(answer([scan('2030-01-03T10:00:00+01:00', description!)])[1], description).toBe(day);
    expect(answer([scan('2030-01-03T23:30:00+00:00', '5 days left to pick up the parcel from the Locker')])[1]).toBe('2030-01-09');
    expect(answer([scan('2029-12-30T10:00:00+01:00', 'Kept at the branch until and including January 6th')])[1]).toBe('2030-01-06');
    expect(answer([scan('2030-01-05T10:00:00+01:00', NOTICE), scan('2030-01-03T10:00:00+01:00', NOTICE)])[1]).toBe('2030-01-18');
  });

  it('leaves the answer\'s own point and day, a parcel that moved on, and a point it left', () => {
    const shop = scan('2030-01-03T10:00:00+01:00', 'The parcel has arrived at SuperEksempel Eksempelvej.');
    const own = { pickup_point: 'Example Shop', pickup_deadline: '2030-01-09' };
    expect(answer([shop, scan('2030-01-03T09:00:00+01:00', NOTICE)], own)).toEqual(['Example Shop', '2030-01-09']);
    expect(answer([shop, scan('2030-01-03T09:00:00+01:00', NOTICE)], { pickup_point: 'Example Shop' })).toEqual(['Example Shop', '2030-01-18']);
    expect(answer([scan('2030-01-05T10:00:00+01:00', 'Ready for collection'), scan('2030-01-04T10:00:00+01:00', 'Sent on to another point', 'in_transit'), shop])).toEqual([undefined, undefined]);
    expect(answer([scan('2030-01-05T10:00:00+01:00', 'Label printed', 'ready_for_pickup', { stage_source: 'none' }), shop])[0]).toBe('SuperEksempel Eksempelvej');
  });

  it('gives a collected parcel the point it was collected from, and none to one brought to the door', () => {
    const [shop, notice] = [scan('2030-01-03T10:00:00+01:00', 'The parcel has arrived at SuperEksempel Eksempelvej.'), scan('2030-01-03T09:00:00+01:00', NOTICE)];
    const delivered = scan('2030-01-05T10:00:00+01:00', 'Delivered', 'delivered');
    const collected = (...events: unknown[]) => answer(events, { current_stage: 'delivered' });
    expect(collected(delivered, shop, notice)).toEqual(['SuperEksempel Eksempelvej', undefined]);
    expect(collected(scan('2030-01-05T11:00:00+01:00', 'Text message sent', 'pending', { stage_source: 'none' }), delivered, shop)[0]).toBe('SuperEksempel Eksempelvej');
    expect(collected(delivered, scan('2030-01-04T10:00:00+01:00', 'Out for delivery', 'out_for_delivery'), shop)).toEqual([undefined, undefined]);
    expect(collected(delivered, scan('2030-01-04T10:00:00+01:00', 'Example wording', 'in_transit', { stage_source: 'none' }), shop)).toEqual([undefined, undefined]);
    expect(answer([delivered, shop], { current_stage: 'delivered', pickup_point: 'Example Shop' })).toEqual(['Example Shop', undefined]);
    // A notice nothing reads stands between, or the delivery's own words say where the parcel was left.
    expect(collected(delivered, scan('2030-01-04T10:00:00+01:00', 'Example wording', 'pending', { stage_source: 'none' }), shop)[0]).toBeUndefined();
    expect(collected(delivered, scan('2030-01-04T10:00:00+01:00', 'Text message sent', 'pending'), shop)[0]).toBe('SuperEksempel Eksempelvej');
    expect(collected(scan('2030-01-05T10:00:00+01:00', 'Delivered - Left in a safe place', 'delivered'), shop)[0]).toBeUndefined();
    // A point its place names, and a delivery at another or at none it tells.
    const at = (location: string | null, place = 'Example Shop, 1 Example Street') => readWaiting({ current_stage: 'delivered', events: [
      scan('2030-01-05T10:00:00+01:00', 'Delivered', 'delivered', { location }), scan('2030-01-03T10:00:00+01:00', 'Ready', undefined, { location: place })] },
    [(_words, location) => location]).pickup_point;
    expect([at('Example Shop, 1 Example Street'), at(null), at('Example Town depot')]).toEqual(['Example Shop, 1 Example Street', 'Example Shop, 1 Example Street', undefined]);
  });

  it('reads a carrier\'s own form with the readers it is given', () => {
    const result = { current_stage: 'ready_for_pickup', events: [scan('2030-01-03T10:00:00+01:00', 'EXAMPLE FORM: Example Shop')] } as CarrierResult;
    expect(readWaiting(result, [(words) => words.split('FORM: ')[1] ?? '']).pickup_point).toBe('Example Shop');
    expect(readWaiting(result)).toBe(result);
    const placed = { current_stage: 'ready_for_pickup', events: [scan('2030-01-03T10:00:00+01:00', 'Ready', undefined, { location: ' Example Shop ' })] } as CarrierResult;
    expect(readWaiting(placed, [(_words, place) => place]).pickup_point).toBe('Example Shop');
  });
});
