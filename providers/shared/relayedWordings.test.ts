// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { relayedWordingStage } from './relayedWordings.js';
import { classifyEvent } from './result.js';

describe('whole sentences providers relay', () => {
  it.each([
    ['Order Pre-Alerted', 'registered'],
    ['Client Correct the Information', 'registered'],
    ['It’s booked', 'registered'],
    ['Shipment Created (Shipment Created at PostNet - Sample Park)', 'registered'],
    ['The posting of the item was announced to Deutsche Post by the customer on 07.12.2026.', 'registered'],
    ['The shipment will be forwarded to Hermes. More information will follow as soon as we receive the shipment', 'registered'],
    ["Order(s) ABC123 updated to status 'received'", 'accepted'],
    ['揽收员某某已取件(物流问题可先联系专属服务热线，快速响应、一站式解决)', 'accepted'],
    ['Recevoir les envois du client (Otb)', 'accepted'],
    ['Insérer envoi dans un sac domestique', 'in_transit'],
    ['On Shipping | Paket diproses di Hub JAKARTA TIMUR', 'in_transit'],
    ['Shipped from New Jersey, USA', 'in_transit'],
    ['Out for Collection', 'registered'],
    ['INGRESO AL CORREO', 'accepted'],
    ['EN PODER DEL CARTERO', 'out_for_delivery'],
    ['TOKYO AB1 CD - item shipped', 'in_transit'],
    ['The item is tied to a MAWB and ready for shipment', 'in_transit'],
    ['Received NOA', 'in_transit'],
    ['HUB SCAN', 'in_transit'],
    ['TASK ASSIGNED', 'in_transit'],
    ['International shipment release - Import — Sample City FR', 'in_transit'],
    ['Entered the EU., OTHER', 'in_transit'],
    ['Пратката е в централния склад и ще бъде обработена скоро.', 'in_transit'],
    ['Пратката е на път към местния склад.', 'in_transit'],
    ['到达海关指定机构', 'customs'],
    ['Your parcel is with one of our drivers for delivery', 'out_for_delivery'],
    ['Куриерът ще достави пратката скоро. Ще намерите допълнителни детайли в приложението.', 'out_for_delivery'],
    ['Not Home New Delivery', 'failed_attempt'],
    ['Intervention Receiver Requests Delivery At Another Time Date', 'in_transit'],
    ['5 days left to pick up the parcel from the Pudo', 'ready_for_pickup'],
    ['您的快件已送达至', 'delivered'],
    ['您的快件已离开', 'in_transit'],
    ['正在长途运输中，距离下一站123KM。', 'in_transit'],
    ['Пратката е доставена успешно.', 'delivered'],
    ['In giacenza', 'exception'],
    ['Collection Request Succesfully booked for item', 'registered'],
    ['Order received from the sender----GB', 'in_transit'],
    ["Pick up at shipper's warehouse----CL", 'accepted'],
    ['Scheduled for delivery', 'in_transit'],
    ['Colis reçu par le distributeur', 'in_transit'],
    ['Parcel was scanned by courier before going out of terminal for delivery to consignee.----At the courier', 'out_for_delivery'],
    ['悉尼中心,已收入', 'in_transit'],
    ['EXAMPLE 站点,派送扫描', 'out_for_delivery'],
    ['The consignee is informed by e-mail of the delivery of his parcel today', 'out_for_delivery'],
    ['The consignee is informed by SMS of the delivery of his parcel today', 'out_for_delivery'],
    ['Unsuccessful (physical) delivery', 'failed_attempt'],
    ['CUSTOMER FAILED TO PICK UP PACKAGE', 'exception'],
    ['Importação não autorizada', 'exception'],
    ['Carrier received the shipment ,last mile number 6100000000000', 'registered'],
  ])('reads %s as %s', (wording, stage) => {
    expect(classifyEvent(wording)).toEqual({ stage, stage_source: 'wording:provider' });
    expect(statusMapAnswer({ carrier: 'unknown', providerCode: null, description: wording })).toMatchObject({ stage });
  });

  it('reads a wording as itself when Ship24 adds the place after four dashes', () => {
    for (const wording of ['The parcel is expected to be delivered during the day.', 'The parcel has reached the parcel center.', 'NOA received']) {
      expect(classifyEvent(`${wording}----Poland Example`), wording).toEqual(classifyEvent(wording));
      expect(classifyEvent(wording).stage).not.toBe('pending');
    }
    expect(classifyEvent('----Poland Example')).toEqual({ stage: 'pending', stage_source: 'none' });
  });

  it('matches a sentence whole, so a longer one is left to the other rules', () => {
    expect(relayedWordingStage('Parcel added')).toBe('registered');
    expect(relayedWordingStage('Parcel added to the return bag')).toBeUndefined();
    expect(relayedWordingStage('In distribution center')).toBeUndefined();
    // Paack's step right before its round, not the task Emile makes before it sorts the parcel.
    expect(relayedWordingStage('Courier assigned')).toBeUndefined();
  });

  it.each([
    'Delivery may take longer because of bad weather',
    'Mail notification', 'Notification Colis MET : email', '受异常天气影响，快件时限可能有所延长，请您耐心等待。', 'Last Mile Tracking Number: AB123456789',
    'Пратката беше пренасочена. Тя ще бъде обработена според заявката, веднага щом бъде предадена на куриера.',
    'Delivery notice(Last mile courier=Sample. Tracking No.: AB123456789 Tel: 000)', 'Hora estimada de salida 12/18 18:55',
    'Delivery Delay, Local Weather Issue, Sample City, UT 00000', 'Hold at location', 'Collection',
    'Recipient’s decision: shipment to be picked up in person in DHL ServicePoint',
    "We'll apply your My Account preferences to this parcel delivery",
  ])('leaves %s without a step, with the reason', (wording) => {
    expect(classifyEvent(wording).stage_source).toBe('none');
    const answer = statusMapAnswer({ carrier: 'unknown', providerCode: null, description: wording });
    expect(answer).toMatchObject({ kind: 'intentional_gap', note: expect.stringMatching(/\S/) });
  });

  it('reads a scan abroad whose country a review writes in lower case, and a label that repeats itself in brackets', () => {
    expect(statusMapAnswer({ carrier: 'unknown', providerCode: null, description: 'acceptance, poland' })).toMatchObject({ stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'unknown', providerCode: null, description: '飞机进港(飞机进港)' })).toMatchObject({ stage: 'in_transit' });
  });
});
