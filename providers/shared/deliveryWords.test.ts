// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { classifyWording } from '../../core/status/wording.js';
import type { Stage } from '#catalog';
import { classifyEvent } from './result.js';

/** The stage of a scan its adapter leaves without one, then of the same scan relayed by a universal provider. */
const read = (wording: string): [Stage, Stage] => [classifyWording(wording).stage, classifyEvent(wording).stage];

/** Scans that name a delivery, or a round, or a wait, without the recipient's: read alike on both ways, each beside the scan it must not be taken for. */
describe('who has the parcel in a scan that says "delivered"', () => {
  it.each<[string, Stage]>([
    ['Delivered at the sender', 'returned'], ['CONSEGNATA A MITTENTE', 'returned'], ['CONSEGNATO AL MITT.', 'returned'],
    ['DELIVERED_SENDER', 'returned'], ['DELIVERED_SELLER', 'returned'], ['Package delivered to seller', 'returned'],
    ['Item Delivered(Sender)', 'returned'], ['DELIVERED BY AGENT TO MERCHANT', 'returned'], ['MU - ORDER RTO DELIVERED MIS', 'returned'],
    ['Return & Delivered', 'returned'], ['Delivered — Package returned to shipper', 'returned'],
    ['Item Delivered(Addressee)', 'delivered'], ['Will be delivered back to the seller', 'exception'], ['Not delivered to the consignor', 'exception'],
  ])('its sender: %s is %s', (wording, stage) => { expect(read(wording)).toEqual([stage, stage]); });

  it.each<[string, Stage]>([
    ['Documents delivered', 'ready_for_pickup'], ['Documents delivered to consignee', 'ready_for_pickup'],
    ['Arrival documents delivered to consignee/agent', 'ready_for_pickup'], ['Arrival documentation delivered', 'ready_for_pickup'],
    ['AWB delivered', 'ready_for_pickup'], ['Delivered to consignee', 'delivered'],
  ])('its consignee, or only the papers: %s is %s', (wording, stage) => { expect(read(wording)).toEqual([stage, stage]); });

  it.each<[string, Stage]>([
    ['The package can no longer be delivered', 'exception'], ['Failed Delivered', 'failed_attempt'], ['Recall "delivered"', 'in_transit'],
    ['Recall "delivery failed"', 'in_transit'], ['Delivery-failed status withdrawn by customer service', 'in_transit'],
    ['Partly delivered', 'in_transit'], ['Delivered in part', 'in_transit'], ['Your shipment is part delivered', 'in_transit'],
    ['Part Delivered', 'in_transit'], ['Seu pacote foi entregue parcialmente', 'in_transit'],
    ['Only part of the shipment was successfully delivered, while the remaining items are pending further action.', 'in_transit'],
    ['Shipment delivered with exception - partly delivered', 'in_transit'], ['Delivered', 'delivered'], ['Seu pacote foi entregue', 'delivered'],
  ])('nobody, or not all of it: %s is %s', (wording, stage) => { expect(read(wording)).toEqual([stage, stage]); });

  it.each<[string, Stage]>([
    ['Delivered with Damaged Packaging', 'delivered'], ['Delivered with Damaged Content', 'delivered'], ['The shipment was delivered with an anomaly', 'delivered'],
    ['Przesyłka została doręczona z anomalią', 'delivered'], ['Entregue - Volumes Danificados', 'delivered'],
    ['The item has been damaged and cannot be delivered', 'exception'], ['Damaged packaging', 'exception'],
  ])('its recipient, damaged: %s is %s', (wording, stage) => { expect(read(wording)).toEqual([stage, stage]); });

  it.each<[string, Stage]>([
    ['Shipment delivered to PostNet', 'ready_for_pickup'], ['Delivered to parcel point', 'ready_for_pickup'], ['Package is delivered to the parcelbox', 'ready_for_pickup'],
    ['Shipment delivered to the parcel machine', 'ready_for_pickup'], ['Delivered col. point', 'ready_for_pickup'], ['Delivered to Skroutz Point', 'ready_for_pickup'],
    ['Delivered to Drop-off / Pickup Center', 'ready_for_pickup'], ['Zugestellt im PaketShop', 'ready_for_pickup'],
    ['Sendung in Postempfangsbox zugestellt', 'ready_for_pickup'], ['An UPS Access Point™ zugestellt', 'ready_for_pickup'],
    ['Entregado al punto de venta', 'ready_for_pickup'], ['entregado en punto', 'ready_for_pickup'], ['ENTREGUE PELA DPD NO PONTO DE ENTREGA', 'ready_for_pickup'],
    ['The shipment has been delivered to HIVE BOXPlease pick up your shipment at 【】 with the pickup code.', 'ready_for_pickup'],
    ['Not delivered to the parcel machine', 'failed_attempt'], ['Delivered to the mailbox', 'delivered'], ['Das Paket wurde dem Empfänger zugestellt', 'delivered'],
  ])('a shop, a point or a locker: %s is %s', (wording, stage) => { expect(read(wording)).toEqual([stage, stage]); });

  it.each<[string, Stage]>([
    ['Delivered to branch 【】', 'in_transit'], ['SPEDIZIONE CONSEGNATA ALLA FILIALE', 'in_transit'], ['Delivered at depot', 'in_transit'],
    ['Arrived to destination country: Delivered by airline', 'in_transit'], ['DELIVERED FROM AIRLINE TO OPERATOR', 'in_transit'],
    ['DELIVERED TO CONNECTING LINE', 'in_transit'], ['Entregado Linea Aerea', 'in_transit'], ['Spedizione consegnata', 'delivered'],
  ])('a branch or the next carrier: %s is %s', (wording, stage) => { expect(read(wording)).toEqual([stage, stage]); });
});

describe('a scan that says otherwise that the recipient has the parcel, or that a courier brings it', () => {
  it.each<[string, Stage]>([
    ['Handed over to customer', 'delivered'], ['Shipment is handed over to the customer', 'delivered'],
    ['Impossible to remove the receipt slip, item handed over to the recipient', 'delivered'], ['Container Handed Over To Consignee', 'delivered'],
    ['The shipment has been sent directly from the parcel center to the business customer.', 'delivered'],
    ['Shipment sent directly from parcel center to business customer', 'delivered'],
    ['Zustellung erfolgt (vollständig)', 'delivered'], ['Zustellung ausgefallen – Neue Zustellung', 'failed_attempt'], ['In Zustellung', 'out_for_delivery'],
    ['已签收(丰巢签收),感谢使用顺丰,期待再次为您服务（主单总件数：1件）', 'delivered'], ['您的快件已到达【示例驿站】', 'ready_for_pickup'],
    ['您的快件已到达【示例驻场服务站】，准备装车', 'in_transit'],
  ])('%s is %s', (wording, stage) => { expect(read(wording)).toEqual([stage, stage]); });

  it.each<[string, Stage]>([
    ['Bezorger is onderweg', 'out_for_delivery'], ['Chauffeur is onderweg', 'out_for_delivery'], ['Onze chauffeur is onderweg met uw bestelling.', 'out_for_delivery'],
    ['Onderweg met de bezorger', 'out_for_delivery'], ['Onderweg naar afleveradres', 'out_for_delivery'],
    ['Onze medewerker is onderweg met uw zending', 'out_for_delivery'], ['Pakket is onderweg', 'in_transit'],
    ['Out For Delivery Today', 'out_for_delivery'], ['Out For Delivery To Courier', 'in_transit'],
  ])('%s is %s', (wording, stage) => { expect(read(wording)).toEqual([stage, stage]); });
});

describe('a parcel that waits for its recipient', () => {
  // InPost Poland's notices, as the Polish lines of other carriers copy them.
  const placed = 'Placed in the (collection) parcel machine. It’s done! The parcel will wait for the collection in the Parcel Machine. If the parcel is not collected within this time, it will be returned to the Sender, which will be notified to the Receiver in a separate communication.';
  const reminder = 'Reminder of a pending parcel. You still have 12 hours to collect the parcel from the parcel machine. Then it will be returned to the Sender. Do you want to extend the stay of your parcel for a fee?';

  it('is there while the notice only adds what becomes of it if nobody comes', () => {
    for (const wording of [placed, reminder, 'Final Notice; Item will be returned to sender if not collected within 10 days']) {
      expect(read(wording), wording).toEqual(['ready_for_pickup', 'ready_for_pickup']);
    }
    expect(read('The package was refused by the receiver and will be returned to the sender.')).toEqual(['exception', 'exception']);
  });

  it('is not there in a denial', () => {
    expect(read('Parcel not ready for collection at DHL ServicePoint')).toEqual(['in_transit', 'in_transit']);
    expect(read('not ready for pickup')).toEqual(['in_transit', 'in_transit']);
    expect(read('Parcel ready for collection at DHL ServicePoint')).toEqual(['ready_for_pickup', 'ready_for_pickup']);
  });
});
