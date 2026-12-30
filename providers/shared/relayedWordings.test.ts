// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { relayedWordingStage } from './relayedWordings.js';
import { classifyEvent } from './result.js';

describe('whole sentences providers relay', () => {
  it.each([
    ['Order Pre-Alerted', 'registered'],
    ['Client Correct the Information', 'registered'],
    ['Order printed', 'registered'],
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
    ['Die Sendung wird vom Umschlagzentrum an den nächsten Bestimmungsort versandt', 'in_transit'],
    ['Die Sendung ist verladen und wird Ihnen in Kürze zugestellt', 'out_for_delivery'],
    ['TOKYO AB1 CD - item shipped', 'in_transit'],
    ['The item is tied to a MAWB and ready for shipment', 'in_transit'],
    ['Received NOA', 'in_transit'],
    ['Order submission forecast', 'registered'],
    ['Already placed in warehouse', 'accepted'],
    ['Out of the warehouse', 'in_transit'],
    ['Passed through port', 'in_transit'],
    ['Has taken off', 'in_transit'],
    ['Has landed', 'in_transit'],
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
    ['The consignee is notified by SMS of the availability of his parcel in the Pickup parcelshop', 'ready_for_pickup'],
    ['The consignee is reminded by e-mail about the availability of his parcel in the Pickup parcelshop', 'ready_for_pickup'],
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
    ['Second unsuccessful (physical) delivery', 'ready_for_pickup'],
    ['CUSTOMER FAILED TO PICK UP PACKAGE', 'exception'],
    ['Importação não autorizada', 'exception'],
    ['Carrier received the shipment ,last mile number 6100000000000', 'registered'],
    ['Your package has been dropped off at a postal point', 'accepted'],
    ["Colis déposé par l'expéditeur", 'accepted'],
    ['Your package is being sent to the logistics platform', 'in_transit'],
    ['Your item has been cleared for import into its destination country', 'in_transit'],
    ['Delivery to local carrier', 'in_transit'],
    ['This shipment is waiting flight-已出货,等待航班起飞', 'in_transit'],
    ['AT01 Your order has been received.', 'in_transit'],
    ['On delivery. Scheduled delivery date: 01/22/2026', 'out_for_delivery'],
    ['Your item is with our courier for delivery. It should be with you today', 'out_for_delivery'],
    ['The address on your package is incomplete or incorrect. We are correcting it to ensure proper delivery of your package.', 'exception'],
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
    'Recipient’s decision: shipment to be picked up in person in DHL ServicePoint', 'Notification has been sent to recipient',
    "We'll apply your My Account preferences to this parcel delivery",
    'Courier information is expected to be provided at 16:03 on 2026-01-04', 'First Mile Pickup: Carrier starts delivery', 'CARRIER_PICKUP',
    "First Mile Pickup: A courier has been assigned to pick up the goods. The courier's name is Sam Example, and contact information is 00000",
    'ZIPCODE VALIDATION', 'CONFIRM', 'On going', 'On-going', 'Handled', 'Delivery postponed', 'Quick Pickup', 'Delivery in progress',
    'Scheduled delivery. Estimated delivery date: 01/22/2026', '(Estimate) Gate Out from Outbound Terminal',
    'The recipient has selected a Packstation as the new delivery address', 'Suggested delivery time.',
    'The shipment item will be delivered according to arrangement with the recipient.', 'Information to the driver added by the recipient.',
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
